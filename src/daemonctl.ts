// Starting and stopping the ash_agent_tools daemon. Start records the process it started; stop
// signals that process and no other, and refuses when it cannot tell. A machine is often shared:
// the same command line can belong to another session's daemon, so nothing here matches by name.

import { mkdir, readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { ExecOptions, ExecResult } from "./omp-types.ts";

export interface DaemonCtlDeps {
  exec(command: string, args: string[], options?: ExecOptions): Promise<ExecResult>;
  env: Record<string, string | undefined>;
}

export interface Outcome {
  message: string;
  level: "info" | "warn";
}

/** The process a start recorded. */
interface DaemonRecord {
  pid: number;
  /** When that process started: a PID alone can be reused. */
  started: string;
  /** The project it serves. */
  root: string;
}

interface Listeners {
  listening: boolean;
  /** Empty while `listening` when the owner is not visible (another user's process). */
  pids: number[];
}

const EX_EXEC = fileURLToPath(new URL("../plugins/elixir-workbench/bin/ex-exec", import.meta.url));

// Linux: field 22 of /proc/PID/stat (clock ticks since boot), which never drifts. Elsewhere: ps.
const START_TIME = `start_time() {
  if [ -r "/proc/$1/stat" ]; then sed 's/.*) //' "/proc/$1/stat" | cut -d ' ' -f 20
  else LC_ALL=C TZ=UTC ps -o lstart= -p "$1"; fi
}`;

// Runs inside the project's environment. Every later step replaces this process (sh -> mix ->
// erl -> the VM), so its PID is the daemon's.
const SERVE = `${START_TIME}
cd -- "$1" || exit 1
printf '%s\\n%s\\n%s\\n' "$$" "$(start_time $$)" "$1" > "$2"
exec mix ash_agent.serve --port "$3"`;

const info = (message: string): Outcome => ({ message, level: "info" });
const warn = (message: string): Outcome => ({ message, level: "warn" });

function pathsFor(deps: DaemonCtlDeps, port: number): { dir: string; record: string; log: string } {
  const dir = `${deps.env["HOME"] ?? "~"}/.cache/omp-elixir-workbench`;
  return { dir, record: `${dir}/daemon-${port}.pid`, log: `${dir}/daemon-${port}.log` };
}

async function readRecord(path: string): Promise<DaemonRecord | null> {
  const text = await readFile(path, "utf8").catch(() => "");
  const [pid = "", started = "", root = ""] = text.split("\n");
  if (!/^[1-9]\d*$/.test(pid) || started.trim() === "" || root === "") return null;
  return { pid: Number(pid), started: started.trim(), root };
}

/** Whether the recorded process is still the one running under its PID. */
async function isRunning(deps: DaemonCtlDeps, record: DaemonRecord): Promise<boolean> {
  const res = await deps.exec("sh", ["-c", `${START_TIME}\nstart_time "$1"`, "sh", String(record.pid)]);
  return res.stdout.trim() === record.started;
}

/** Who listens on the port, or null when neither ss nor lsof can say. */
async function listenersOn(deps: DaemonCtlDeps, port: number): Promise<Listeners | null> {
  const script = `if command -v ss >/dev/null 2>&1; then echo ss; ss -H -ltnp "sport = :$1"
elif command -v lsof >/dev/null 2>&1; then echo lsof; lsof -nP -iTCP:"$1" -sTCP:LISTEN -t || true
else exit 1; fi`;
  const res = await deps.exec("sh", ["-c", script, "sh", String(port)]);
  if (res.code !== 0) return null;
  const [tool, ...lines] = res.stdout.trim().split("\n");
  const rows = lines.join("\n");
  const pids = [...rows.matchAll(tool === "ss" ? /pid=(\d+)/g : /^(\d+)$/gm)].map((m) => Number(m[1]));
  return { listening: rows.trim() !== "", pids };
}

export async function startDaemon(deps: DaemonCtlDeps, root: string, port: number): Promise<Outcome> {
  const paths = pathsFor(deps, port);
  const existing = await readRecord(paths.record);
  if (existing && (await isRunning(deps, existing))) {
    return info(`ash-agent daemon on :${port} already started for ${existing.root} (PID ${existing.pid})`);
  }
  if ((await listenersOn(deps, port))?.listening) {
    return warn(`:${port} is already in use by a process /ash-daemon did not start; not starting another`);
  }
  await mkdir(paths.dir, { recursive: true });
  await rm(paths.record, { force: true });

  // ex-exec enters the environment of the project EX_PROJECT_DIR is in, whatever this one is.
  const serve = ["env", `EX_PROJECT_DIR=${root}`, EX_EXEC, "sh", "-c", SERVE, "sh", root, paths.record, String(port)];
  if (deps.env["TMUX"]) {
    const session = `ash-agent-${port}`;
    const res = await deps.exec("tmux", ["new-session", "-d", "-s", session, "-c", root, ...serve]);
    if (res.code !== 0) return warn(`could not start tmux session '${session}': ${res.stderr.trim()}`);
    return info(`ash-agent daemon starting in tmux session '${session}' on :${port}`);
  }
  await deps.exec("bash", ["-c", 'log="$1"; shift; nohup "$@" >> "$log" 2>&1 < /dev/null &', "bash", paths.log, ...serve], {
    cwd: root,
  });
  return info(`ash-agent daemon starting on :${port} (log ${paths.log})`);
}

export async function stopDaemon(deps: DaemonCtlDeps, root: string, port: number): Promise<Outcome> {
  const paths = pathsFor(deps, port);
  const refuse = (why: string): Outcome => warn(`not stopping the ash-agent daemon on :${port}: ${why}`);

  const listeners = await listenersOn(deps, port);
  if (!listeners) return refuse("neither ss nor lsof is available to check who owns the port");

  const record = await readRecord(paths.record);
  if (!record || !(await isRunning(deps, record))) {
    if (!listeners.listening) return info(`no ash-agent daemon running on :${port}`);
    const owner = listeners.pids.length > 0 ? `PID ${listeners.pids.join(", ")}` : "a process of another user";
    return refuse(`${owner} owns the port and /ash-daemon did not start it`);
  }
  if (record.root !== root) return refuse(`it was started for ${record.root}; stop it from there`);
  // Nothing listens while it boots; the record alone identifies it then.
  if (listeners.listening && !listeners.pids.includes(record.pid)) {
    return refuse(`PID ${record.pid} was started here, but another process owns the port`);
  }

  const res = await deps.exec("kill", ["-TERM", String(record.pid)]);
  if (res.code !== 0) return warn(`could not stop PID ${record.pid}: ${res.stderr.trim()}`);
  return info(`sent stop signal to ash-agent daemon on :${port} (PID ${record.pid})`);
}
