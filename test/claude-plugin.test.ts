// The Claude Code plugin under plugins/elixir-workbench: its manifests, and the launcher's
// behaviour where no project environment applies (the environments themselves need devenv,
// mise or asdf, which CI does not have).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const plugin = join(import.meta.dir, "..", "plugins", "elixir-workbench");
const bin = (name: string) => join(plugin, "bin", name);

function project(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "exwb-"));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}

function run(cmd: string[], cwd: string, env: Record<string, string> = {}) {
  const base = { ...process.env, ...env } as Record<string, string>;
  delete base.DEVENV_ROOT;
  delete base.CLAUDE_PROJECT_DIR;
  delete base.EX_PROJECT_DIR;
  const r = Bun.spawnSync(cmd, { cwd, env: base });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

describe("manifests", () => {
  test("marketplace points at the plugin", () => {
    const m = JSON.parse(readFileSync(join(import.meta.dir, "..", ".claude-plugin", "marketplace.json"), "utf8"));
    const entry = m.plugins.find((p: any) => p.name === "elixir-workbench");
    expect(entry).toBeDefined();
    expect(existsSync(join(import.meta.dir, "..", entry.source, ".claude-plugin", "plugin.json"))).toBe(true);
  });

  test("every server and hook command is a file in the plugin", () => {
    const sub = (s: string) => s.replace("${CLAUDE_PLUGIN_ROOT}", plugin).replaceAll('"', "");
    const lsp = JSON.parse(readFileSync(join(plugin, ".lsp.json"), "utf8"));
    const mcp = JSON.parse(readFileSync(join(plugin, ".mcp.json"), "utf8"));
    const hooks = JSON.parse(readFileSync(join(plugin, "hooks", "hooks.json"), "utf8"));
    const commands = [
      lsp.expert.command,
      mcp.mcpServers.serena.command,
      ...hooks.hooks.SessionStart.flatMap((h: any) => h.hooks.map((x: any) => x.command)),
    ];
    for (const c of commands) expect(existsSync(sub(c))).toBe(true);
  });

  test("the omp package .mcp.json uses the same launcher", () => {
    const mcp = JSON.parse(readFileSync(join(import.meta.dir, "..", ".mcp.json"), "utf8"));
    const cmd = mcp.mcpServers.serena.command.replace("${OMP_PLUGIN_ROOT}", join(import.meta.dir, ".."));
    expect(existsSync(cmd)).toBe(true);
  });

  test("pins.env names a checksum for every release platform", () => {
    const pins = readFileSync(join(plugin, "pins.env"), "utf8");
    for (const p of ["linux_amd64", "linux_arm64", "darwin_amd64", "darwin_arm64"])
      expect(pins).toMatch(new RegExp(`^EXPERT_SHA256_${p}=[0-9a-f]{64}$`, "m"));
    expect(pins).toMatch(/^SERENA_REF=\S+$/m);
  });
});

describe("ex-exec without a project environment", () => {
  test("--where reports the git-less directory and path", () => {
    const dir = project({ "mix.exs": "" });
    const r = run([bin("ex-exec"), "--where"], dir);
    expect(r.out.trim().endsWith(" path")).toBe(true);
  });

  test("runs the command with only its output on stdout and the shims first on PATH", () => {
    const dir = project({ "mix.exs": "" });
    const r = run([bin("ex-exec"), "sh", "-c", 'echo hi; echo "${PATH%%:*}"; env | grep -c "^SHELL=" || true'], dir, { SHELL: "/bin/zsh" });
    const [hi = "", first = "", shell = ""] = r.out.trim().split("\n");
    expect(hi).toBe("hi");
    expect(first.endsWith("/plugins/elixir-workbench/shims")).toBe(true);
    expect(shell).toBe("0");
  });

  test("--print-env prints nothing", () => {
    const r = run([bin("ex-exec"), "--print-env"], project({ "mix.exs": "" }));
    expect(r.code).toBe(0);
    expect(r.out).toBe("");
  });

  // Only where devenv is absent (CI): ex-exec also finds it in the usual Nix profile paths.
  const hasDevenv = Bun.spawnSync(["sh", "-c", "command -v devenv || ls /run/current-system/sw/bin/devenv ~/.nix-profile/bin/devenv"]).exitCode === 0;
  test.skipIf(hasDevenv)("devenv.nix without devenv is reported by the doctor", () => {
    const dir = project({ "mix.exs": "", "devenv.nix": "{ }" });
    const r = run([bin("ex-doctor")], dir);
    expect(r.out).toMatch(/DOWN env -- devenv.nix here but devenv is not installed/);
  });
});

describe("ex-session-start", () => {
  test("is silent outside an Elixir project", () => {
    const r = run([bin("ex-session-start")], project(), { CLAUDE_ENV_FILE: join(tmpdir(), "exwb-none") });
    expect(r.out).toBe("");
    expect(r.code).toBe(0);
  });

  test("prints the doctor in an Elixir project", () => {
    const dir = project({ "mix.exs": "", "mix.lock": '%{\n  "ash_agent_tools": {:git, "x", "y", []},\n}\n' });
    const r = run([bin("ex-session-start")], dir, { ASH_AGENT_URL: "http://127.0.0.1:9", XDG_STATE_HOME: dir });
    expect(r.out).toMatch(/^Elixir agent tooling/);
    expect(r.out).toMatch(/DOWN ash-agent -- nothing at http:\/\/127.0.0.1:9/);
  });
});
