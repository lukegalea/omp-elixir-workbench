// /ash-daemon start and stop, driven through the registered command with real processes: a fake
// `mix` that listens on the port stands in for the daemon, and a fake `pkill` records its calls.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ompElixirWorkbench from "../src/index.ts";

type Handler = (args: string, ctx: unknown) => Promise<void>;

let root = "";
let home = "";
let bin = "";
let server = "";
const savedEnv = { ...process.env };
const children: Bun.Subprocess[] = [];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "daemonctl-"));
  home = join(root, "home");
  bin = join(root, "bin");
  server = join(root, "server.ts");
  await mkdir(home);
  await mkdir(bin);
  // Stands in for the daemon: argv ends in `--port N`, and it says which environment it runs in.
  await writeFile(
    server,
    `import { writeFileSync } from "node:fs";
writeFileSync(process.cwd() + "/env.txt", process.env.FAKE_ENV ?? "none");
Bun.serve({ hostname: "127.0.0.1", port: Number(process.argv.at(-1)), fetch: () => Response.json({ jsonrpc: "2.0", id: 1, result: {} }) });
`,
  );
  await script(join(bin, "pkill"), `echo "$@" >> "${root}/pkill.log"`);
  process.env["HOME"] = home;
  process.env["PATH"] = `${bin}:${process.env["PATH"]}`;
  delete process.env["TMUX"];
  delete process.env["OMP_EXWB_DISABLE"];
  delete process.env["OMP_EXWB_DAEMON_URL"];
});

afterAll(async () => {
  for (const child of children) child.kill();
  process.env = savedEnv;
  await rm(root, { recursive: true, force: true });
});

async function script(path: string, body: string): Promise<void> {
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
}

function command(name: string): Handler {
  let handler: Handler | undefined;
  const schema: unknown = new Proxy(() => schema, { get: () => schema, apply: () => schema });
  const pi = {
    zod: schema,
    setLabel() {},
    on() {},
    registerTool() {},
    appendEntry() {},
    registerCommand(n: string, cmd: { handler: Handler }) {
      if (n === name) handler = cmd.handler;
    },
    async exec(cmd: string, args: string[], options?: { cwd?: string }) {
      const proc = Bun.spawn([cmd, ...args], {
        cwd: options?.cwd,
        env: process.env,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      return { stdout, stderr, code, killed: false };
    },
  };
  ompElixirWorkbench(pi as never);
  if (!handler) throw new Error(`command ${name} not registered`);
  return handler;
}

async function run(project: string, sub: string): Promise<string> {
  const said: string[] = [];
  await command("ash-daemon")(sub, { cwd: project, ui: { notify: (m: string) => said.push(m) } });
  return said.join("\n");
}

function freePort(): number {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const port = probe.port!;
  probe.stop(true);
  return port;
}

async function project(name: string, port: number): Promise<string> {
  const dir = join(root, name);
  await mkdir(join(dir, ".omp"), { recursive: true });
  await writeFile(join(dir, "mix.exs"), "");
  await writeFile(join(dir, ".omp", "ex-workbench.json"), JSON.stringify({ daemonUrl: `http://127.0.0.1:${port}` }));
  return dir;
}

async function up(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}`);
    return true;
  } catch {
    return false;
  }
}

async function until(port: number, wanted: boolean): Promise<boolean> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if ((await up(port)) === wanted) return true;
    await Bun.sleep(50);
  }
  return false;
}

/** A daemon some other session started by hand: same command line, no record. */
async function foreignDaemon(dir: string, port: number): Promise<Bun.Subprocess> {
  const child = Bun.spawn([process.execPath, server, "ash_agent.serve", "--port", String(port)], { cwd: dir });
  children.push(child);
  expect(await until(port, true)).toBe(true);
  return child;
}

const pkillCalls = async (): Promise<string> => readFile(join(root, "pkill.log"), "utf8").catch(() => "");

describe("/ash-daemon", () => {
  test("stop leaves a daemon it did not start alone", async () => {
    const port = freePort();
    const dir = await project("foreign", port);
    const child = await foreignDaemon(dir, port);

    const said = await run(dir, "stop");

    expect(await pkillCalls()).toBe("");
    expect(child.exitCode).toBeNull();
    expect(await up(port)).toBe(true);
    expect(said).toContain("not stopping");
  }, 20_000);

  test("start enters the project's environment, and stop ends what it started", async () => {
    const port = freePort();
    const dir = await project("devenv", port);
    await writeFile(join(dir, "devenv.nix"), "{ }\n");
    // `mix` exists only inside the environment the fake devenv sets up.
    const inside = join(root, "inside");
    await mkdir(inside, { recursive: true });
    await script(join(inside, "mix"), `exec "${process.execPath}" "${server}" "$@"`);
    await script(join(bin, "devenv"), `shift 2\nPATH="${inside}:$PATH" FAKE_ENV=project exec "$@"`);

    await run(dir, "start");
    expect(await until(port, true)).toBe(true);
    expect(await readFile(join(dir, "env.txt"), "utf8")).toBe("project");

    // A second start finds the port taken and keeps the record of the first.
    expect(await run(dir, "start")).toContain("already");

    // Another project configured for the same port cannot stop it.
    const other = await project("other", port);
    expect(await run(other, "stop")).toContain(dir);
    expect(await up(port)).toBe(true);

    expect(await run(dir, "stop")).toContain("stop");
    expect(await until(port, false)).toBe(true);
    expect(await pkillCalls()).toBe("");
  }, 40_000);

  test("stop refuses a record whose PID now belongs to another process", async () => {
    const port = freePort();
    const dir = await project("reused", port);
    const child = await foreignDaemon(dir, port);
    const cache = join(home, ".cache", "omp-elixir-workbench");
    await mkdir(cache, { recursive: true });
    await writeFile(join(cache, `daemon-${port}.pid`), `${child.pid}\nanother start time\n${dir}\n`);

    expect(await run(dir, "stop")).toContain("not stopping");
    expect(child.exitCode).toBeNull();
    expect(await up(port)).toBe(true);
  }, 20_000);
});
