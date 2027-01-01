# omp-elixir-workbench

<!-- package-card:overview:start -->

Helps a coding agent work in Elixir and Ash projects: it runs the tools inside the project's toolchain, steers Ash questions to the compiled app and asks for checks before a session ends.

- **Status:** early. 0.2.0, tagged. Typechecking is advisory.
- **On the [spectrum](https://github.com/lukegalea/ash_enterprise/blob/main/docs/manifesto/08-models-observe-declarations-decide.md#the-spectrum):** underneath it: every rung uses this. Fixed rules steer a model's tool calls.
- **Where it fits:** [the domain map](https://github.com/lukegalea/ash_enterprise/blob/main/docs/DOMAIN-MAP.md).

<!-- package-card:overview:end -->

## The idea in thirty seconds

In [oh-my-pi](https://github.com/oh-my-pi/pi) the extension routes each kind
of question to a tool that can answer it, and asks for verification before
the session ends:

| Question | Route |
|---|---|
| Ash DSL (resources, actions, policies, attributes) | `ash_inspect`, which calls the ash_agent_tools daemon (`ash_describe`, `ash_search`, `ash_context`, `ash_forbidden`) |
| DSL entity edits | `ash_edit`: dry run, digest, then write, through `mix ash_agent.edit` |
| Plain Elixir symbols | omp's `lsp` tool (Expert), or serena when configured |
| Runtime behaviour of the running app | Tidewave (`project_eval`) |
| Verification before done | `ex_check` at `fast`, `focused` or `complete`, with the Iron Laws judge |
| Whole-stack health | `ex_doctor` |

It nudges until those were used (for Ash DSL edits it can block instead), and
it holds a session open when edited Elixir files have no passing check.

For Claude Code there is a separate plugin, `elixir-workbench`. It runs the
Expert language server and serena inside the project's own toolchain and
reports which tools are up. It does not carry the gates.

## Installation

This is not an Elixir package: you install it into your coding agent.

**oh-my-pi**, from the marketplace:

```
omp plugin marketplace add lukegalea/omp-elixir-workbench
omp plugin install omp-elixir-workbench@omp-elixir-workbench
```

or as a path entry to a sibling checkout:

```yaml
# <project>/.omp/config.yml
extensions:
  - ../omp-elixir-workbench
```

Entries that do not resolve are skipped, so people without the checkout are
unaffected. Disable it for a project with
`disabledExtensions: ["extension-module:omp-elixir-workbench"]`.

**Claude Code**:

```sh
claude plugin marketplace add lukegalea/omp-elixir-workbench
claude plugin install elixir-workbench@omp-elixir-workbench
```

[The toolchain guide](docs/toolchain.md) shows how a project enables it for
everyone, pinned to a tag.

The daemon tools need `ash_agent_tools` in your project. serena needs `uvx`.
The environment comes from `devenv`, mise or asdf when the project uses one,
otherwise from PATH.

## Works with

<!-- package-card:works-with:start -->

| With | You get | How it arrives | Where they join |
|---|---|---|---|
| `ash_agent_tools` | The agent asks the compiled Ash app and edits DSL blocks through its daemon and edit task. | joined by the host, or by the other package | [code](src/daemon.ts) |
| `usage_rules` | The doctor reports when generated agent docs are out of step with the locked dependencies. | joined by the host, or by the other package | [code](src/tools.ts) |

<!-- package-card:works-with:end -->

## What it adds

<!-- package-card:surfaces:start -->

| Surface | Kind |
|---|---|
| [`ash_inspect`, `ash_edit`](src/tools.ts) | omp tools for Ash questions and DSL edits |
| [`ex_check`, `ex_doctor`](src/tools.ts) | omp tools: verification ladder and health report |
| [`/ex-doctor`, `/ash-daemon`](src/index.ts) | omp commands |
| [`ex-routing`](skills/ex-routing/SKILL.md) | agent skill |
| [`elixir-workbench`](plugins/elixir-workbench/.claude-plugin/plugin.json) | Claude Code plugin: Expert, serena and a SessionStart hook |
| [`ex-exec`, `ex-doctor`](plugins/elixir-workbench/bin/ex-exec) | launcher and doctor scripts |

<!-- package-card:surfaces:end -->

## See it working

<!-- package-card:journeys:start -->

A worked example that CI runs: [`test/gates.test.ts`](test/gates.test.ts).

<!-- package-card:journeys:end -->

## What it does not do

<!-- package-card:limits:start -->

- The gates are nudges unless `editGate` is `block`, and after two blocks the session gate only advises.
- The gates belong to the omp extension. The Claude Code plugin does not include them.
- `/ash-daemon` starts the daemon in the project's environment (devenv, mise or asdf) and stops only one it started for that project; `ss` or `lsof` must be installed for it to stop one.
- The pinned Expert download covers Linux and macOS, on amd64 and arm64.

<!-- package-card:limits:end -->

## Guides

- [Gates, configuration and the daemon](docs/gates-and-daemon.md): what is nudged or blocked, every setting, and
  `/ash-daemon`.
- [The toolchain layer](docs/toolchain.md): the launcher, the Claude Code plugin, omp and direnv.
- [The routing skill](skills/ex-routing/SKILL.md): what agents read.

## Development

```
bun install
bun test
```

CI also runs shellcheck on the plugin scripts. Typechecking (`tsc --noEmit`)
is advisory; see `.github/workflows/ci.yml`.

## Licence

MIT, see [LICENSE](LICENSE).
