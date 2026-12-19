# omp-elixir-workbench

Ash + Elixir coding-workflow enforcement for [oh-my-pi](https://github.com/oh-my-pi/pi).
One routing layer that makes the right capability unavoidable at the right
moment — for both Ash DSL code and plain Elixir:

| Question | Route |
|---|---|
| Ash DSL (resources, actions, policies, attributes…) | `ash_inspect` / `ash_search` / `ash_validate` / `ash_forbidden` (ash_agent_tools daemon) |
| DSL entity edits (add/replace/remove an action, attribute…) | `ash_edit` — semantic, dry-run → digest handshake → write, post-edit gate |
| Plain Elixir symbols (definitions, references, rename) | OMP native `lsp` tool (Expert) — or serena when configured |
| Runtime behavior of the running app | Tidewave (`project_eval`) |
| Verification before done | `ex_check` levels `fast` / `focused` / `complete` + iron-laws judge |
| Whole-stack health | `ex_doctor` |

The plugin does not replace those tools; it nudges (or, for Ash DSL edits,
optionally blocks) until they were used, and records verification evidence at
session stop.

## Install

Marketplace (any machine):

```
omp plugin marketplace add lukegalea/omp-elixir-workbench
omp plugin install omp-elixir-workbench@omp-elixir-workbench
```

Path entry (sibling checkout, e.g. next to your Elixir project):

```yaml
# <project>/.omp/config.yml
extensions:
  - ../omp-elixir-workbench
```

Entries that do not resolve are skipped, so cloners without the sibling
checkout are unaffected. Disable per project with
`disabledExtensions: ["extension-module:omp-elixir-workbench"]`.

## Configuration

Project file `<project>/.omp/ex-workbench.json` (all keys optional, unknown
keys ignored; malformed JSON falls back to defaults):

```jsonc
{
  "daemonUrl": "http://127.0.0.1:4197",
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

- `/ash-daemon start` — starts it (tmux session when inside tmux, else nohup;
  log at `~/.cache/omp-elixir-workbench/daemon-4197.log`)
- `/ash-daemon status` / `/ash-daemon stop`
- or a service manager: `devenv run ash-agent` equivalent

`ex_doctor` reports daemon reachability, source-freshness (`ash_reload`
when stale), tidewave, the `expert` LSP binary, serena config, `mix`,
the `ash_agent_tools` dep, and usage-rules sync drift
(`MIX_ENV=dev mix usage_rules.sync --check` — the same gate a host app's CI
runs, surfaced before an agent reasons from stale AGENTS.md text). It
never boots the application itself.

## The toolchain layer, for Claude Code and omp

`plugins/elixir-workbench/` is a Claude Code plugin, and its launcher is what omp
uses too. It starts the Elixir tools inside the project's own toolchain, so they use
the project's elixir, `MIX_HOME` and database settings rather than the host's.

| Piece | What it does |
|---|---|
| `bin/ex-exec CMD` | runs CMD at the project root (git top level) inside the project's environment: `devenv shell` when there is a `devenv.nix`, `mise exec` or asdf's shims for `.tool-versions`, else PATH. stdout stays clean for LSP and MCP. |
| `bin/ex-exec --expert` | the Expert language server at the version `pins.env` names, downloaded once into `~/.cache/elixir-workbench/` and checked against its sha256 (an `expert` already on PATH at that version is used as is) |
| `bin/ex-exec --serena` | serena at the tag `pins.env` names, over `uvx`; context `claude-code` under Claude Code, `ide` elsewhere (`SERENA_CONTEXT` overrides) |
| `shims/expert` | first on PATH inside `ex-exec`, so serena and any shell get the pinned Expert, not an older host copy |
| `bin/ex-session-start` | Claude Code SessionStart hook: writes the project environment's variables to `CLAUDE_ENV_FILE`, so every later Bash call runs with them; warms Expert and serena in the background; prints `ex-doctor` |
| `bin/ex-doctor` | one line per tool (environment, Expert, serena, the ash_agent_tools daemon, Tidewave), with the command that fixes each one that is down. Never boots mix. |

### Claude Code

A project enables it for everyone who trusts the folder, in `.claude/settings.json`:

```json
{
  "extraKnownMarketplaces": {
    "omp-elixir-workbench": {
      "source": { "source": "github", "repo": "lukegalea/omp-elixir-workbench", "ref": "v0.2.0" }
    }
  },
  "enabledPlugins": { "elixir-workbench@omp-elixir-workbench": true }
}
```

or by hand: `claude plugin marketplace add lukegalea/omp-elixir-workbench`, then
`claude plugin install elixir-workbench@omp-elixir-workbench`. The plugin brings the
`expert` LSP server, the `serena` MCP server and the SessionStart hook, so the project's
own `.mcp.json` keeps only its runtime servers (Tidewave, the ash_agent_tools daemon) and
drops any serena entry of its own. A `.serena/project.yml` with
`language_servers: ["elixir"]` keeps serena on Elixir in a repository with other languages.

### omp

The package's `.mcp.json` gives omp the same serena through the same launcher. Start omp
inside the environment so its native `lsp` tool, its shell and `ex_check` see the project's
toolchain and the pinned Expert:

```
~/omp-elixir-workbench/plugins/elixir-workbench/bin/ex-exec omp
```

Projects also pin the language server in `.omp/lsp.json`, which works whichever way omp
was started:

```json
{ "expert": { "command": "sh", "args": ["-c", "exec \"$HOME/omp-elixir-workbench/plugins/elixir-workbench/bin/ex-exec\" --expert --stdio"] } }
```

### direnv

With a `.envrc` of `use devenv` (or mise's or asdf's direnv integration) and `direnv allow`,
a terminal in the project already has the environment, and an agent started from it
inherits it; `ex-exec` then runs commands as they are.

## Development

```
bun install
bun test
```

Typecheck (`tsc --noEmit`) is advisory — see `.github/workflows/ci.yml`.
