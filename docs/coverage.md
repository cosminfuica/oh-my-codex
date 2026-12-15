# OMO Native coverage audit

**The two hosts are not identical.** This report distinguishes tested instruction delivery from host behavior and output quality. Its baseline is [the Native component list at 5.1.118](https://github.com/code-yeongyu/oh-my-openagent/blob/2b26fb86d1b15480bd6113f721b51bdf2bf2d9a4/packages/omo-senpi/src/extension/component-list.ts) and Senpi `2026.12.14-2`. It covers the Native extension under default registration flags. Other providers, the OpenCode extension, account enrollment, launchers, installers and updaters are outside this baseline.

The [machine-readable inventory](../test/fixtures/native-registry.json) combines the ordered factories from source with the registrations made by the packaged extension against an isolated test host. It records **38 components, 40 direct tools, 22 commands and 3 MCP servers**, as well as events, flags, RPC names, renderers, skills and input file hashes. Registration proves what the extension declares. It does not exercise every event, user configuration, server or session lifecycle. For example, a registered tool can be unavailable until the user signs in or a platform feature becomes active.

## What reached Codex

The rows follow upstream registration order. **Adapted** identifies an implemented Codex equivalent with translated inputs or delivery. **Partial** means part of the behavior is absent. **Host** means the closest behavior belongs to Codex and depends on its client and permissions. **Omitted** means the port provides no equivalent. The labels describe the implementation and do not assign a quality score.

| Native component | Status | Implementation and boundary |
| --- | --- | --- |
| `config-startup` | Adapted | [Settings](operations.md) layer personal and workspace JSONC with Native and Codex sections. Invalid settings produce warnings. Provider and launcher config stay outside this plugin. |
| `model-profile` | Partial | [Roles](../plugins/oh-my-codex/lib/roles.mjs) select GPT presets, reasoning grades, category aliases and personal overrides. Codex selects the actual model. No profile-switching RPC, provider chain or automatic fallback. |
| `bundled-skills` | Partial | 26 of the 28 regular names are present. See the skill differences below. |
| `skill-commands` | Adapted | [Skill lookup](../plugins/oh-my-codex/lib/skills.mjs) recognizes `/name`, `/skill:name` and `$oh-my-codex:name` when the host forwards the text, including the `git-master` alias. Codex owns the menu. |
| `native-badge` | Omitted | No Senpi terminal badge or status animation. |
| `onboarding` | Partial | [Onboarding](../plugins/oh-my-codex/skills/onboarding/SKILL.md) checks installation and binding. There are no `onboarding_session_history`, `onboarding_understand` or `onboarding_memory_apply` tools. Session inspection and note saving are explicit. |
| `init-deep-advisor` | Adapted | [Advisor](../plugins/oh-my-codex/lib/advisor.mjs) evaluates tracked sources, coverage, staleness and suggestion history at startup. |
| `onboarding-scan` | Omitted | No automatic scanning of old projects and sessions or onboarding RPC to apply findings. |
| `side-panel` | Host | Codex displays work, tool activity and agents. `omo_status` provides run details and the paged ledger. No Senpi panel. |
| `telemetry` | Omitted | No Native usage or feedback collection. Codex and individually invoked services have their own policies. |
| `ultrawork` | Adapted | [Keyword logic](../plugins/oh-my-codex/lib/keywords.mjs) and [hooks](../plugins/oh-my-codex/lib/hooks.mjs) supply the model directive, reminders and compaction recovery. The host retains its own instructions. |
| `skill-pointers` | Adapted | Quoting, negation, composite modes and bindings guide the lead to the relevant installed skill. `disabled_skills` suppresses plugin expansion. |
| `ulw-execute-continuation` | Partial | [Execution](../plugins/oh-my-codex/lib/execution.mjs) reconciles the plan and verifies attempts. Stop reminders are bounded, turn-scoped and interruptible. No background restart after Codex ends a turn. |
| `ulw-loop` | Adapted | [The shared goal toolkit](../plugins/oh-my-codex/lib/native/ulw-loop) runs with the Native policy through `omo_loop`. Codex supplies the thread id and resume events. |
| `evidence-retention` | Omitted | No automatic expiry or deletion of old evidence. Review and remove obsolete captures explicitly. |
| `js-kernel-guard` | Host | The `js_kernel_guard` tool targets Senpi's eval kernel. Codex owns its execution environment and approvals. |
| `todo-fanout-reminder` | Adapted | After a successful visible plan update in an armed session, remind the lead once to size independent tasks. Reset on compaction. Delegation must be authorized. |
| `question-gates` | Partial | The Native matcher flags decisions on supported question calls. The hook advises waiting for an explicit answer. Codex controls how replies arrive. |
| `claim-receipt` | Adapted | [Receipt matching](../plugins/oh-my-codex/lib/receipts.mjs) uses observed lead checks, edits and claim classes. The Native nudge flag defaults to false. Optional nudges and explicit workflow evidence gates are separate mechanisms. |
| `git-master-attribution` | Omitted | No automatic co-author or trailer for another host. Follow repository and user attribution rules. |
| `github-cli-reminder` | Adapted | A visible `gh` invocation can trigger one [GitHub reminder](../plugins/oh-my-codex/skills/github/SKILL.md) per request. Respect `github_cli_reminder.enabled`. |
| `fallback-architect` | Omitted | No Senpi refusal-driven model fallback event or automatic architect notice. Architectural review remains an explicit role. |
| `ast-grep` | Adapted | The `_ast_grep` server carries the [Native operations](../plugins/oh-my-codex/lib/native/ast-grep) for `search`, `rewrite` and `scan`. Local binary, workspace checks and preview rules apply. |
| `builtin-mcps` | Adapted | `context7` and `grep_app` use [local catalogs and on-demand HTTP](../plugins/oh-my-codex/lib/mcp/remote.mjs) at the upstream URLs. Startup and discovery make no remote request. |
| `lsp` | Partial | [Six tools](../plugins/oh-my-codex/lib/mcp/lsp.mjs) on `oh_my_codex` retain the Native names and position conventions. Uses installed language servers, explicit rename application and bounded diagnostics. No shared daemon, automatic Bun lint or editor widget. A post-edit hook suggests checks without running project code. |
| `x-search` | Omitted | The conditional X search integration requires a different provider. |
| `computer-use` | Host | Use the available, authorized Codex computer surface. There is no Native `computer` tool or `/computer` menu. |
| `feedback` | Omitted | No `/feedback` or `/bug` submission RPC to Native. |
| `device-service` | Omitted | No device registration, pairing or remote daemon. |
| `remote` | Omitted | No `/remote` command, Senpi remote terminal or relay service. |
| `browser-bridge` | Host | The [browser skill](../plugins/oh-my-codex/skills/browser/SKILL.md) uses supported browser and search tools. No `omo_browser_bridge` or private browser runtime. |
| `desktop-toolkit` | Host | Use authorized Codex desktop tools if available. No `omo_desktop_toolkit` process. |
| `claude-code` | Omitted | Outside the OpenAI-only scope. |
| `comment-checker` | Adapted | Built-in warnings cover suppressions and placeholder comments. The [optional checker](../plugins/oh-my-codex/lib/comments.mjs) uses the upstream patch parser, local binary protocol and per-turn deduplication. No automatic download. Findings are summarized instead of inserting raw stderr. |
| `task` | Partial | [Role expansion](../plugins/oh-my-codex/lib/guards.mjs), [handoffs](../plugins/oh-my-codex/lib/handoffs.mjs), [graphs](../plugins/oh-my-codex/lib/graph.mjs) and ledgers work with Codex agents. No independent scheduler, persistent team mailboxes or automatic worker processes. |
| `thread` | Host | Codex supplies thread and worker controls. [Session inspection](../plugins/oh-my-codex/skills/coding-agent-sessions/SKILL.md) can read explicitly supplied same-project history. No remote thread or device manager. |
| `memory` | Partial | [Local Git-backed notes](../plugins/oh-my-codex/lib/memory.mjs) support explicit writes, search, recall, history and forgetting. No background extraction, reflection, personal knowledge graph, model-driven retrieval or cross-device sync. |
| `config-watch` | Adapted | Reads settings on subsequent hooks or tool calls. No long-running file watcher or reload bus. A new thread may be needed for host-cached catalogs. |

### Direct tools and commands

The [source snapshot](../test/fixtures/native-registry.json) includes the complete inventory. The following groups account for the longer lists in the table. These are upstream spellings, not Codex aliases.

- **Language tools** use `lsp_diagnostics`, `lsp_goto_definition`, `lsp_find_references`, `lsp_symbols`, `lsp_prepare_rename` and `lsp_rename`. [Tests](../test/lsp.test.mjs) cover an actual TypeScript 7 server when installed. Other language servers require their own installations. The adapter requires integer positions and adds an optional `apply` flag to rename. See [position and edit rules](operations.md#language-tools).
- **Tasks** use Codex agent calls for `task`, `task_send`, `task_cancel` and `task_output`. The lead translates `workflow`, `task_create`, `task_get`, `task_list` and `task_update` to `omo_workflow`, `omo_task` and `omo_status`. There is no Native `workpool`, `team_create` or `team_delete` service. The closest operations to `/tasks`, `/task-kill` and `/dag` are the host's agent list, interrupt and the project graph. Cancelling a ledger cannot stop an agent. The lead must do both.
- **Threads** depend on host support for `thread_create`, `thread_list`, `thread_read`, `thread_send`, `thread_interrupt`, `thread_retract`, `thread_close`, `thread_handoff`, `thread_rename`, `thread_set_model`, `thread_set_reasoning` and `thread_archive`. The plugin does not implement these APIs, `harnesses` or `devices`. It cannot confer permission to delegate or guarantee background delivery.
- **Memory** is exposed as `omo_memory`. Native's `memory` tool, `/memory`, `/remember` and `/search` have local note operations. `/palace`, `/memfs`, `/init`, `/doctor`, `/recompile`, `/memory-repository`, `/sleeptime`, `/reflect`, `/dream`, `/people`, `/facts` and `/agreements` have no matching Native memory service here. The CLI's `doctor` checks plugin setup.

The plugin has 27 skills. It includes adapted editions of 26 regular Native skills and an additional `memory` skill. `omo-relay` and `ultimate-browsing` depend on external device or browser services. The conditional `x-search` skill is excluded. Matching a directory name does not establish that the text and all backends are identical. Senpi's own web search, fetch, shell, file and evaluation tools are host features, separate from the three extension MCP registrations.

## Reproduce the audit

From the checkout run `npm run audit:native` for the snapshot checks. This compares the report to every registered component, tool and command, compares the skill sets, matches the three server names and two URLs, checks LSP inputs and exercises selected default settings. `npm run check` includes this check and the [Codex integration test](../test/codex-smoke.mjs). No upstream checkout, credentials or model calls are required.

For an **independent upstream check**, use a trusted checkout at `2b26fb86d1b15480bd6113f721b51bdf2bf2d9a4` and its matching unpacked binary release. Use Node 24.24.0 and set `OMO_CHECKOUT` and `OMO_RELEASE` explicitly. The following maintainer commands stage only packaged assets in a fresh temporary directory. The npm step contacts the registry for the probe dependencies. None ship in the plugin.

```sh
STAGE=$(mktemp -d)
BASE="$STAGE/release"
mkdir -p "$BASE/plugin"
for item in package.json extensions skills skills-conditional runtime
do
  cp -R "$OMO_RELEASE/plugin/$item" "$BASE/plugin/"
done
printf '{"private":true,"type":"module"}\n' > "$BASE/package.json"
npm install --prefix "$BASE" --ignore-scripts --no-audit --no-fund --omit=optional --no-save \
  'typebox@1.3.34' '@code-yeongyu/senpi@2026.12.14-2' \
  '@earendil-works/pi-tui@npm:@code-yeongyu/senpi-tui@2026.12.14-2' \
  '@earendil-works/pi-ai@npm:@code-yeongyu/senpi-ai@2026.12.14-2'
node scripts/capture-native.mjs "$OMO_CHECKOUT" "$BASE/plugin"
node scripts/compare-ast.mjs "$BASE/plugin"
node scripts/compare-upstream.mjs "$OMO_RELEASE"
```

Inspect the temporary directory and remove it when finished. [Registration capture](../scripts/capture-native.mjs) loads trusted release code under Node permissions with an empty home, no inherited credentials or child processes, and a recording extension API. It performs registration without a model session. The default compares with the committed snapshot. `--write` is reserved for a reviewed baseline change.

The [AST comparison](../scripts/compare-ast.mjs) runs both stdio implementations against the same local ast-grep executable. It compares tool schemas excluding descriptions and annotations, 14 complete results excluding duration, and resulting files. The [input comparison](native.md#input-comparison) drives the original executable and Codex independently against loopback responses. The optional `npm run test:mcp:live` contacts Context7 and grep.app with fixed public examples to verify the two catalogs and three tool results. It sends no API key or project context.

### Reading the evidence

The paired [coding examples](../test/benchmark/README.md) measure past single-agent outcomes. The offline checks measure specific behaviors of the current code. Neither compares private reasoning. For hard tasks, differences in model routing, hidden instructions, retrieval, tool access, context compression, scheduling, approvals and independent review can change the result. A new live comparison should use identical task prompts and independent grading, disclose model routing and record any denied calls.
