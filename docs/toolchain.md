# The toolchain layer, for Claude Code and omp

Back to the [README](../README.md).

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

## Claude Code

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

## omp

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

## direnv

With a `.envrc` of `use devenv` (or mise's or asdf's direnv integration) and `direnv allow`,
a terminal in the project already has the environment, and an agent started from it
inherits it; `ex-exec` then runs commands as they are.
