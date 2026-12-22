# Oh My Codex

Oh My Codex **0.9.0** adapts [OMO Native 5.1.183](https://github.com/code-yeongyu/oh-my-openagent/tree/d2b7c7f56a22ecd40a3b7aba69b2e5d07a535690/packages/omo-senpi) workflows to Codex. Ask for `ulw` to implement and verify a change, `ulw-plan` to design one, or `mass ulw` to coordinate dependent work. Codex runs the model and its agents. The plugin supplies 30 skills, 12 lifecycle hooks, a local workflow ledger and 22 tools on four local servers.

**Standalone since 0.2.0.** The [plugin directory](plugins/oh-my-codex) includes the complete runtime. It never launches OMO, reads its settings or checks for upstream updates. Installing, updating or removing OMO leaves Oh My Codex unchanged. Fresh installations work with built-in defaults. Optional personal settings live in `~/.codex/oh-my-codex/settings.jsonc` and project files live under `.oh-my-codex/`.

**Scope.** The [coverage audit](docs/coverage.md) maps all 38 Native components to their Codex implementation or limitation. Model instructions and worker messages can be checked directly. The clients differ in tool access, scheduling, memory, browser integration and host instructions. The plugin cannot guarantee identical reasoning or results.

The 0.9.0 candidate combines local and external research in [Explore](docs/dispatch.md#upgrading-existing-worker-settings), preserves older category names on input and checks for changed instructions before applying a saved edit. See [the comparison](docs/coverage.md#registration-index-and-release-identity) for the reference versions and verification limits.

## Install from GitHub

With Git, Node.js 22.14+ and a Codex CLI that supports plugins and hooks on your PATH, run these commands from any directory. No manual clone, `npm install`, OMO runtime or extra model credentials are required.

**For an unpublished candidate, [install from this checkout](#install-from-this-checkout) in a disposable profile.** The GitHub commands install the published source. If you already use a local checkout, the first command switches the marketplace source to GitHub. [Pause and back up your work before upgrading](docs/operations.md#upgrade-and-rollback).

```sh
codex plugin marketplace add cosminfuica/oh-my-codex
codex plugin add oh-my-codex@oh-my-codex
```

### Enable hooks and check the installation

1. Open `/hooks` in Codex CLI or **Settings → Hooks** in the desktop app. Inspect the [hook commands](plugins/oh-my-codex/hooks/hooks.json) before trusting them. Codex skips unreviewed hooks. Review changes again after upgrades. See [Codex hooks](https://learn.chatgpt.com/docs/hooks).
2. Start a fresh thread in your project and ask **“Use Oh My Codex onboarding to check this installation.”** The workspace returned by `omo_status` should match your project.
3. Try a [workflow prompt](#choose-a-workflow) or select a plugin skill in Codex. Allow the requested local MCP writes if you want durable checkpoints. If your client denies writes, the model may still implement a change, but cannot certify it through the denied tool.

## Install from this checkout

To use local changes, run these commands from the repository root instead of the GitHub commands. Then [review the hooks and run onboarding](#enable-hooks-and-check-the-installation).

```sh
npm run omc -- doctor
codex plugin marketplace add "$PWD"
codex plugin add oh-my-codex@oh-my-codex
npm run verify:installed
```

The terminal doctor checks local files and configuration. After reviewing hooks, run `npm run verify:installed -- --runtime --strict` from the checkout to check the cached files, all twelve enabled and trusted hooks and the enabled server catalogs. This leaves trust unchanged. Ask for `omo_status` detail `runtime` in a fresh thread to compare the responding MCP server’s startup and current digests with the checked release.

**Upgrading from 0.6.x?** The 0.6.1 candidate failed [authorization checks](docs/operations.md#decisions-and-evidence-retention). In 0.6.2, restoring an old run could revive a [stale worker assignment](docs/operations.md#upgrade-and-rollback), and [filtered Node tests](docs/coverage.md#reading-the-evidence) could produce misleading receipts.

Before replacing an active version, pause work and verify worker stops. For versions with `omo_status` detail `restart`, inspect outstanding callbacks and file changes first. [Upgrade and rollback](docs/operations.md#upgrade-and-rollback) explains the recovery checks.

## Choose worker settings

For a new lead, preview a [model profile](docs/dispatch.md#select-the-lead-model) with `npm run omc -- --model-profile geeky-heavy`. Use `npm run omc -- launch geeky-heavy` from a terminal to start Codex in this checkout. For another project run the installed CLI by absolute path from that project.

Run `npm run omc -- doctor --models` to preview all roles and categories. From a bound thread, `omo_status` detail `routes` also knows the lead model. A fresh specialist can use its own prompt, listed Codex model and reasoning effort. See [worker profiles and desktop verification](docs/dispatch.md) for a settings example and fallback order. With trusted hooks, ask “Use fresh Explore and Gate Reviewer workers with my configured profiles. Verify their public OMO receipts and report the model and effort for each.” The lead should check the returned handles against `omo_status` detail `workers` and the app's settings. A role preview alone creates no worker.

## Remember project decisions

Ask “What does Oh My Codex remember about how we run tests? Verify it against this checkout.” Private Git-backed notes survive new chats. The [project memory guide](docs/memory.md) shows how to enable automatic learning from verified work, review corrections, share a clone's linked worktrees and send relevant excerpts to selected workers. Fresh installs use explicit writes and lead-only recall. Codex's own memory can stay enabled. Use the [walkthrough](docs/memory.md#save-or-resume-a-walkthrough) for setup or browse by topic. The Lead can transfer one explicitly selected, approved note after checking the destination and current sources.

## Included tools

The [manifest](plugins/oh-my-codex/mcp.json) registers four MCP servers with 22 tools. Three correspond to Native registrations. Codex loads the catalogs locally.

| Server        | Use                                                                          | Requirements                                                                              |
| ------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `oh_my_codex` | Workspace reads, local feedback, eight workflow tools and six language tools | Trusted hooks for the project binding. Language operations also need an installed server. |
| `_ast_grep`   | Structural search, rewrite and rule scans                                    | A local `ast-grep` executable. Preview before applying edits.                             |
| `context7`    | Resolve a library ID and look up its documentation                           | An explicit tool call sends the query to Context7.                                        |
| `grep_app`    | Find code examples on public GitHub repositories                             | An explicit tool call sends the query to grep.app.                                        |

For known files or ranges, send one [`omo_read`](docs/operations.md#workspace-text) request with `files`. It reads fresh text, checks each continuation against the previous version and keeps private workflow files outside this reader.

Keep private code, personal data and credentials out of remote queries. See [settings and opt-outs](docs/operations.md#mcp-servers) for endpoints, local requirements and limits.

[Everyday feedback](docs/feedback.md) is on by default across projects in one profile. Leads and runtime checks record suspected plugin problems locally using fixed categories. To disable capture, set `oh_my_codex.feedback` to `false`. Maintainers can inspect the inbox with `npm run --silent feedback` in this checkout. GitHub publication requires separate authorization.

The 30 [packaged skills](plugins/oh-my-codex/skills) include [chat handoff](plugins/oh-my-codex/skills/omo-relay/SKILL.md), [browser verification](plugins/oh-my-codex/skills/ultimate-browsing/SKILL.md) and [public post research](plugins/oh-my-codex/skills/x-search/SKILL.md). Their local helpers work offline. Connected actions depend on Codex tools, permissions and verified results.

## Choose a workflow

[Monitor a team](docs/operations.md#monitor-a-team) with `omo_status` detail `overview`, `team`, `dag` or `wait`. For an offline filterable snapshot of a run owned by the current CLI session use `npm run --silent omc -- dashboard run-export --html > progress.html`. Replace `run-export` with the actual run key.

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

For an owned run, use `omo_status` detail `notepad` to read notes. Use the [dashboard](docs/operations.md#monitor-a-team) to follow a run in the terminal or explore its dependencies in a local HTML file.

## What matches OMO

The [5.1.183 comparisons](docs/coverage.md#replay-release-outputs) cover generated files, frontend findings, recall excerpts and GitHub reminders. The [implementation map](docs/native.md) identifies source modules, Codex adaptations and limits. It includes the [agent dispatch contract](plugins/oh-my-codex/skills/ultrawork/references/agents.md), [workflow protocol](plugins/oh-my-codex/skills/ultrawork/references/runs.md) and [goal loop](plugins/oh-my-codex/skills/ulw-loop/SKILL.md). The [settings and state guide](docs/operations.md) covers private role settings, opt-outs, project files, permissions and recovery. The `omo_*` tool names and `[omo:role]` markers refer to this plugin's own handlers.

[Six signed-in CLI pairs](docs/cli-comparison.md) compared a frozen 0.8.0 test build with OMO Native 5.1.162. Both passed 33 independent coding checks and returned the expected values for all 30 structured fields. The candidate returned strict JSON on four of four tasks and OMO on two. The clients used different provider routes. General output parity, multi-agent quality and later changes to the candidate remain outside that sample. See the [earlier measurements](docs/coverage.md#reading-the-evidence) for other host and quality results.

## Verify the checkout

```sh
npm test
npm run test:codex
npm run benchmark:replay
```

The first command runs local tests, including the [Native registration audit](test/coverage.test.mjs). The second installs the plugin in a disposable Codex home, drives a real app server against local synthetic responses and verifies hook, MCP and child-agent behavior. The last replays the recorded solutions against independent graders. None uses model quota. `npm run check` runs the first two. Tests report whether ast-grep and TypeScript 7 could run locally. `npm run test:mcp:live` is separate and sends fixed public examples to both external services.

The [standalone tests](test/standalone.test.mjs) run a copy of the plugin with an empty executable search path, compare hook and worker messages with an absent, present, changed and removed external installation, and resume work after its removal. The [Codex host checks](docs/native.md#input-comparison) exercise prompt delivery, worker launches and compaction with synthetic replies. They cannot establish signed-in behavior or model quality. All normal checks run without upstream sources or binaries.

To package a reviewed checkout offline run `node scripts/package.mjs`. The command produces a reproducible local marketplace archive under `.oh-my-codex/dist`, including the entire plugin, licenses and marketplace entry. It prints the plugin and archive digests and refuses to replace a different archive of the same version. Review every file under the plugin directory before packaging. The installed plugin needs no packaging script or checkout.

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

Both checks exclude selected skill bundles and recorded benchmark inputs. Oxlint skips `lib/native` in the plugin. Knip follows its imports but allows unused exports there. [Maintain the bundled inputs locally](docs/native.md#reproduce-the-bundled-inputs).

## Attribution

This is an independent, modified port of OMO Native, targeting OpenAI Codex. See the [notices](plugins/oh-my-codex/NOTICE.md) and [upstream Sustainable Use License](plugins/oh-my-codex/licenses/oh-my-openagent.md) before redistribution. The repository's [Apache 2.0 license](LICENSE) applies to original contributions. Upstream components retain their own licenses.
