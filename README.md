# Oh My Codex

A Codex plugin that brings the **OMO Native** workflows from [oh-my-openagent 5.1.132](https://github.com/code-yeongyu/oh-my-openagent/tree/8917105d166d7290ae9d0faa288b307af469d183/packages/omo-senpi) to OpenAI models. It packages the Senpi GPT instructions, agent prompts, planning and execution skills, native goal loop, review guards and evidence checks. Codex runs the model and its agents. The plugin runs locally with Node.

**Standalone since 0.2.0.** The [plugin directory](plugins/oh-my-codex) includes the complete runtime. It never launches OMO, reads its settings or checks for upstream updates. Installing, updating or removing OMO leaves Oh My Codex unchanged. Fresh installations work with built-in defaults. Optional personal settings live in `~/.codex/oh-my-codex/settings.jsonc` and project files live under `.oh-my-codex/`.

**Scope.** The [coverage audit](docs/coverage.md) maps all 38 Native components to their Codex implementation or limitation. Model instructions and worker messages can be checked directly. The clients differ in tool access, scheduling, memory, browser integration and host instructions. The plugin cannot guarantee identical reasoning or results.

## Install from this checkout

Use Node.js 22.14 or newer on the host's PATH and a Codex build with plugin hooks. Git is needed for project memory, repository analysis and the verification suite. Tested on macOS with Codex CLI 0.177.4, the desktop app’s 0.178.0-alpha.5 executable and Node 22.14.0, 24.12.0 and 26.15.0. No package installation, OMO runtime or additional model credentials are required.

From the root of this repository, run

```sh
npm run omc -- doctor
codex plugin marketplace add "$PWD"
codex plugin add oh-my-codex@oh-my-codex
npm run verify:installed
```

1. Open `/hooks` in Codex CLI or **Settings → Hooks** in the desktop app. Inspect and trust the plugin hooks you want to use. Codex skips unreviewed hooks. Review changed hooks again after upgrades. See [Codex hooks](https://learn.chatgpt.com/docs/hooks). Rerun `npm run verify:installed` to check that the cached plugin matches the checkout and all eight hooks are trusted.
2. Start a fresh thread in the project you want to work on. Select your preferred OpenAI model and reasoning effort in Codex. Ask **“Use Oh My Codex onboarding to check this installation.”** The workspace returned by `omo_status` should match the project. The terminal doctor checks the local files and configuration. It cannot verify trust inside a running thread.
3. Use a normal prompt with a keyword below or select a plugin skill from Codex. Allow the requested local MCP writes if you want durable checkpoints. If your client denies writes, the model may still implement a change, but cannot certify it through the denied tool.

## Choose worker settings

A fresh specialist can use its own prompt, listed Codex model and reasoning effort. See [worker profiles and desktop verification](docs/dispatch.md) for a settings example and fallback order. With trusted hooks, ask “Use fresh Explore and Gate Reviewer workers with my configured profiles. Verify their public OMO receipts and report the model and effort for each.” The lead should check the returned handles against `omo_status` detail `workers` and the app's settings. A role preview alone creates no worker.

## Remember project decisions

Ask “What does Oh My Codex remember about how we run tests? Verify it against this checkout.” Private Git-backed notes survive new chats. The [project memory guide](docs/memory.md) shows how to enable automatic learning from verified work, review corrections, share a clone's linked worktrees and send relevant excerpts to selected workers. Fresh installs use explicit writes and lead-only recall. Codex's own memory can stay enabled.

## Included tools

The [manifest](plugins/oh-my-codex/mcp.json) registers four MCP servers with 21 tools. Three correspond to Native registrations. Codex loads the catalogs locally.

| Server        | Use                                                                   | Requirements                                                                              |
| ------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `oh_my_codex` | Workspace text reads, eight OMO workflow tools and six language tools | Trusted hooks for the project binding. Language operations also need an installed server. |
| `_ast_grep`   | Structural search, rewrite and rule scans                             | A local `ast-grep` executable. Preview before applying edits.                             |
| `context7`    | Resolve a library ID and look up its documentation                    | An explicit tool call sends the query to Context7.                                        |
| `grep_app`    | Find code examples on public GitHub repositories                      | An explicit tool call sends the query to grep.app.                                        |

For repeated reads, [`omo_read`](docs/operations.md#workspace-text) opens workspace text in the running local server. It reads the current file each time and returns a line offset for the next page. Shell commands still run their normal hooks.

Keep private code, personal data and credentials out of remote queries. See [settings and opt-outs](docs/operations.md#mcp-servers) for endpoints, local requirements and limits.

## Choose a workflow

| Try this prompt                                                                | Expected behavior                                                                                     |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `ulw Fix the CSV parser. Reproduce the bug and test the CLI.`                  | Size the risk, register criteria, implement, exercise the real interface, clean up and review.        |
| `ulw-plan Add an offline export. Stop after the reviewed plan.`                | Explore, resolve material decisions, write one Markdown plan and run the requested review.            |
| `hyperplan Design a resumable import with no duplicate records.`               | Compare approaches through five specialist roles before producing a plan.                             |
| `ulw-execute offline-export`                                                   | Read `.oh-my-codex/plans/offline-export.md`, claim ready rows, record proof and synchronize progress. |
| `ulw-loop Repair the streaming parser and verify recovery after interruption.` | Work through a durable brief, per-goal criteria, steering, evidence and review checkpoints.           |
| `run mass ulw on the three independent adapters and their integration tests`   | Schedule a dependency graph with exclusive write scopes and verify the combined result.               |
| `use ulw-research to compare these releases against their changelogs`          | Track claims, disagreements and sources, verify figures and check the promised deliverables.          |
| `init-deep Refresh the guidance for this repository.`                          | Measure the tree and suggest or update scoped `AGENTS.md` files.                                      |

Use `stop` or `pause` to disarm continuation. For a durable handoff, ask the lead to pause the run, account for workers and report the run key. Resume by key in the same project. Resume a native loop in its original thread.

## What matches OMO

The [implementation map](docs/native.md) identifies source modules, Codex adaptations and limits. It includes the [agent dispatch contract](plugins/oh-my-codex/skills/ultrawork/references/agents.md), [workflow protocol](plugins/oh-my-codex/skills/ultrawork/references/runs.md) and [goal loop](plugins/oh-my-codex/skills/ulw-loop/SKILL.md). The [settings and state guide](docs/operations.md) covers private role settings, opt-outs, project files, permissions and recovery. The `omo_*` tool names and `[omo:role]` markers refer to this plugin's own handlers.

Two earlier paired coding tasks using the `gpt-6.3-astra` label at `high` passed **33 of 33 checks on each client**. These recorded single-agent runs predate the current MCP integrations. The first Codex run had two denied checkpoint writes. The second completed the workflow. The upstream model snapshot behind the Native proxy was unverified. See [the comparison, source patches and caveats](test/benchmark/README.md).

## Verify the checkout

```sh
npm test
npm run test:codex
npm run benchmark:replay
```

The first command runs local tests, including the [Native registration audit](test/coverage.test.mjs). The second installs the plugin in a disposable Codex home, drives a real app server against local synthetic responses and verifies hook, MCP and child-agent behavior. The last replays the recorded solutions against independent graders. None uses model quota. `npm run check` runs the first two. Tests report whether ast-grep and TypeScript 7 could run locally. `npm run test:mcp:live` is separate and sends fixed public examples to both external services.

The [standalone tests](test/standalone.test.mjs) run a copy of the plugin with an empty executable search path, compare hook and worker messages with an absent, present, changed and removed external installation, and resume work after its removal. The Codex test checks nine model inputs across eight presets, 20 marker cases and 24 named worker launches. The separate [upstream input comparison](docs/native.md#input-comparison) is for maintainers who want to inspect a particular release. All normal checks run without upstream sources or binaries.

## Development checks

Use Node.js 24 to match [CI](.github/workflows/static-checks.yml). The development tools also support Node.js 22.18+ on the 22.x line. The installed plugin still runs on Node.js 22.14+ without npm dependencies.

```sh
npm ci
npm run format:check
npm run lint
npm run knip
```

- `npm run format` applies [Biome formatting](biome.json) to the plugin and marketplace manifests, runtime modules, helper modules, maintainer scripts, test harnesses and repository documentation.
- [Oxlint](oxlint.config.ts) uses the Cloudflare preset with type-aware rules. Short inline guards are allowed. Commands can print results and errors, input validators can match control characters, and test fixtures can define local helpers.
- [Knip](knip.json) checks for unused files, exports and dependencies. Register new commands launched through manifests, skill instructions or subprocesses as entry points when Knip cannot discover them. Codex, mise and the optional TypeScript language server come from the host.

Both checks focus on maintained code. They exclude imported skill bundles and recorded benchmark inputs. Oxlint skips the [generated Native modules](docs/native.md#reproduce-the-bundled-inputs). Knip follows their imports but allows unused upstream exports.

## Attribution

This is an independent, modified port of OMO Native, targeting OpenAI Codex. See the [notices](plugins/oh-my-codex/NOTICE.md) and [upstream Sustainable Use License](plugins/oh-my-codex/licenses/oh-my-openagent.md) before redistribution. The repository's [Apache 2.0 license](LICENSE) applies to original contributions. Upstream components retain their own licenses.
