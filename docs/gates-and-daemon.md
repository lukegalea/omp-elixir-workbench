# Gates, configuration and the daemon

For the oh-my-pi extension. Back to the [README](../README.md).

## Configuration

Project file `<project>/.omp/ex-workbench.json` (all keys optional, unknown
keys ignored; malformed JSON falls back to defaults):

```jsonc
{
  "daemonUrl": "http://127.0.0.1:4197",
  "tidewaveUrl": "http://localhost:4000/tidewave/mcp", // what ex_doctor checks
  "symbolRoute": "lsp",            // "lsp" | "serena" — nudge wording + doctor reporting
  "editGate": "nudge",             // "nudge" | "block" | "off" (Ash-declaring files only)
  "sessionGate": true,             // session-stop verification gate
  "usageLookback": 15,             // tool calls considered "recent"
  "checks": {
    "complete": ["mix", "precommit"] // argv array (or a single string split on spaces)
  }
}
```

Configured `complete` entries whose argv starts with `mix` run through the
project's resolved mix invocation (`devenv shell -- mix` on devenv projects,
where bare `mix` is not on PATH) with a 30-minute timeout; other entries run
verbatim with the 10-minute default.

Environment overrides (highest precedence):

- `OMP_EXWB_DAEMON_URL` — daemon base URL
- `TIDEWAVE_URL` — Tidewave MCP URL (the shell `ex-doctor` reads it too)
- `OMP_EXWB_SYMBOL_ROUTE` — `lsp` | `serena`
- `OMP_EXWB_EDIT_GATE` — `nudge` | `block` | `off`
- `OMP_EXWB_SESSION_GATE` — `0`/`false` disables
- `OMP_EXWB_DISABLE` — any value kills the extension at load (registers nothing)

## Gates

- **DSL search nudge** (trusted context): grepping/finding over Ash DSL
  markers (`actions do`, `policies do`, `use Ash.Resource`, …) steers to
  `ash_inspect`/`ash_search` — text search cannot see transformer-injected
  declarations or the compiled contract.
- **Edit nudge/block**: editing an Ash-declaring `.ex` file without recent
  `ash_*` tool usage → nudge naming `ash_inspect` + `ash_edit`; editing a
  `lib/**/*.ex` file without recent symbol-tool usage → nudge toward
  `lsp` references/symbols. `editGate: "block"` hardens the Ash branch into
  a block. Test files are low-risk (never nudged).
- **Session-stop completion gate** (main sessions only): blocks finishing
  when `.ex` files were edited but no matching `ex_check` evidence exists
  (evidence must be at level `focused`/`complete`, for the same HEAD and
  dirty count, taken after the last edit). After 2 blocks for the same
  digest the block downgrades to advisory context — the session can never
  be wedged.
  Edits and evidence are tracked **per Mix project root** (the nearest
  ancestor of the edited file holding a `mix.exs`), so edits made in a
  sibling checkout, a linked worktree or by a subagent are judged against
  that checkout's own HEAD and working tree. Verify one with
  `ex_check` `{ level, dir }`; `dir` defaults to the session cwd's project.
  The block names every unverified root.

## Daemon lifecycle

`ash_inspect`/`ash_edit`/`ex_doctor` talk to the ash_agent_tools MCP daemon
(`mix ash_agent.serve --port 4197`, loopback, compile-only VM — keep it out
of the `iex -S mix phx.server` VM).

- `/ash-daemon start` — starts it in the project's environment, through `ex-exec` (tmux session
  `ash-agent-4197` when inside tmux, else nohup; log at `~/.cache/omp-elixir-workbench/daemon-4197.log`).
  It records the PID, its start time and the project in `daemon-4197.pid` beside the log, and does not
  start a second daemon on a port in use.
- `/ash-daemon stop` — signals that PID and nothing else. It refuses, and says why, when it did not start
  the process on the port, when the PID now belongs to another process, when the daemon was started for
  another project, or when neither `ss` nor `lsof` is there to say who owns the port. Stop a daemon you
  started by hand where you started it.
- `/ash-daemon status` — whether the daemon answers

The `ex_doctor` tool reports daemon reachability, source-freshness (`ash_reload`
when stale), tidewave, the `expert` LSP binary, serena config, `mix`,
the `ash_agent_tools` dep, and usage-rules sync drift
(`MIX_ENV=dev mix usage_rules.sync --check` — the same gate a host app's CI
runs, surfaced before an agent reasons from stale AGENTS.md text). It
never boots the application itself.
