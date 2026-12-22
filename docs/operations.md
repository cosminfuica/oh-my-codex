# Settings, state and recovery

## Optional settings

The [configuration reader](../plugins/oh-my-codex/lib/config.mjs) works with no settings files. It checks `$CODEX_HOME/oh-my-codex/settings.jsonc` (normally `~/.codex/oh-my-codex/settings.jsonc`) and then `.oh-my-codex/settings.jsonc` in the active workspace. It falls back to `settings.json` within each directory. It supports JSON strings, comments and trailing commas. Layers inside each file apply in order, from top level through `"[native]"` to `"[codex]"`. A personal `oh_my_codex.profile` can select [named overlays](dispatch.md#inspect-or-select-a-named-profile). The OpenCode layer is ignored.

These are independent files. There is no automatic import, synchronization or fallback to another host's settings, sessions or executables. Use `npm run omc -- doctor` in this checkout to check which files are present and which reasoning grades apply. It reports names of customized roles without printing their prompts.

Use an absolute `CODEX_HOME` when running the CLI with a non-default profile. When Codex filters this variable from the plugin process, the reader recognizes the paired `PLUGIN_ROOT` and `PLUGIN_DATA` directories supplied by [Agent Plugins](https://agent-plugins.org/specification) and verifies the marketplace and package against the [Codex storage layout](https://github.com/openai/codex/blob/a1ff1703b360af16d2c905a7536ba9ba41500425/codex-rs/plugin-materialization/src/store.rs#L88-L148). With no matching installation and no explicit home, it uses `~/.codex`. A workspace cannot select the user profile through a tool argument.

- [Worker settings](dispatch.md) select a listed GPT model and its effort for each fresh child. A `models` list supplies ordered fallbacks. An explicit supported per-task override takes priority. A model change does not require credentials or another provider. Older UUID workers can require the lead’s effort.
- The [worker settings migration](dispatch.md#upgrading-existing-worker-settings) resolves six retired categories and the former Librarian role. Existing plan and settings files stay intact.
- User-level agent `prompt` replaces the body. `prompt_append` appends an instruction for an agent or applicable category. `disable` prevents dispatch. These inline settings are limited to the home file. Workspace overrides and `file://` references cannot replace a persona. To use the bundled prompts unchanged, set `oh_my_codex.custom_prompts` to `false` in your home configuration.
- Keyword and memory opt-outs in either file are honored. Any applicable `false` below disables the feature. An opt-out cannot be re-enabled by a project. Concurrency is an integer from 1 to 32. The host can impose a smaller limit.
- The [LSP helper](../plugins/oh-my-codex/skills/lsp-setup/SKILL.md) prefers the project TypeScript compiler. An optional `lsp.typescript.initialization.tsserver.fallbackPath` at the top level of the personal file may point to a local `tsserver.js`. No helper installs a server automatically.
- The optional [AST search helper](../plugins/oh-my-codex/skills/ast-grep/SKILL.md) supports `OH_MY_CODEX_AST_GREP_SG_PATH` or `OH_MY_CODEX_AST_GREP_BIN_DIR`, its own cache and system installations. The bundled workflows run without this helper.

The following optional layer shows the defaults. Merge only the settings you want to change into an existing file.

```json
{
  "[codex]": {
    "memory": { "enabled": true },
    "oh_my_codex": {
      "presets": true,
      "keywords": true,
      "rules": true,
      "checks": true,
      "claim_receipt_nudge": false,
      "continuation": true,
      "advisor": true,
      "diagnostics": true,
      "lsp": true,
      "ast": true,
      "remote": true,
      "recall": true,
      "custom_prompts": true,
      "concurrency": 4
    }
  }
}
```

`presets` controls bundled model-specific guidance on ordinary sessions as well as workflow sessions. `keywords` controls automatic mode detection. `rules` loads project context. `checks` enables receipt and edit feedback. `continuation` enables bounded completion reminders. `advisor` controls the startup guidance suggestion. `recall` controls automatic retrieval of saved plugin notes. Turn off `memory.enabled` to disable those notes entirely. Disable the plugin in Codex to remove all of its behavior.

Use `omo_status` with `{"detail":"controls"}` for current features, disabled skills, listed models, routing and a settings revision. A project can narrow personal opt-outs. Set a boolean under `oh_my_codex` to `false` to suppress the associated operation.

| Setting                               | Scope                                                                                                           |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `skills`, `commands`                  | Packaged skill expansion and guidance for commands forwarded in user text. Codex controls its own menus.        |
| `tasks`, `profiles`                   | Worker dispatch, lead profiles and project routing. Cancellation, pause and essential cleanup remain available. |
| `progress`, `reminders`, `fallback`   | Progress lines, planning reminders and technical failure suggestions.                                           |
| `feedback`, `handoff`                 | Local reports. `feedback` also controls [default local incident capture](feedback.md). No automatic transfer.   |
| `retention`, `decisions`              | Evidence cleanup and new decision requests. Pending decisions keep their original conditions.                   |
| `comments`, `attribution`             | Optional external comment checks and explicitly requested Git attribution.                                      |
| `ast`, `remote`, `lsp`, `diagnostics` | Optional integrations and diagnostic operations. See [server controls](#mcp-servers).                           |

Only a personal `oh_my_codex.activity: true` enables per-thread counts of observed events, failed tools and available model usage. A project can turn it off. A disabled overview hides those counts and the next processed event clears the tally. Counts can omit actions the client did not report. They exclude commands, arguments and response bodies. This is separate from task evidence and from the host's own policies.

### Change project routing

For a future [lead launch](dispatch.md#select-the-lead-model), preview `{"action":"configure","configuration":{"modelProfile":"geeky-normal"}}`. Review the returned `target`. With the user's authorization, apply it using the same revision procedure as for workers below. `modelProfile: "reset"` restores the selection from settings. Change only one of `modelProfile` or `routing` at a time. Both preferences live in the same project file. Neither operation changes an active Codex model.

1. Preview with `omo_workflow` and `{"action":"configure","configuration":{"routing":"weighted"}}`. Choose `inherit` for the lead's model or `reset` for the policy from settings. These are project preferences for subsequent worker requests.
2. If the user requested the change, send the same choice with `"apply":true` and the preview's `"revision"` inside `configuration`. This writes only `.oh-my-codex/routing.json`. Check `effective` and re-read controls. A different turn, modified profile or repeated apply can invalidate the preview. Preview again after a hold.
3. Check the actual dispatch separately. Model availability, explicit pins, limits and host approval still apply. No action changes the active lead or grants permission to retry a refused tool.

The Native default records claim verdicts quietly. To request reminders about unsupported statements and flag them in gate-review assignments, set `oh_my_codex.claim_receipt_nudge` to `true` in the personal file. This flag leaves required evidence checks in place. `github_cli_reminder.enabled: false` suppresses the GitHub hint. `disabled_skills` accepts a list of names to suppress plugin-side command, mode and assignment expansion. Use `enabled_skills` for an explicit list of permitted skills. An empty list disables expansion. Each applied list narrows the previous one, and any disable wins. The `git-master` alias maps to `git`. This affects command pointers, worker assignments and plugin hints. Codex may still display an installed skill in its own catalog.

For example, the following personal settings raise the effort of the search worker and add a review instruction. Edit only the relevant keys if the profile already has overrides. Keep the personal file private. No provider, API key or model path belongs here.

```json
{
  "agents": {
    "explore": { "reasoning": "high" },
    "plan-reviewer": { "prompt_append": "Check every referenced path against the current tree." }
  },
  "categories": { "deep": { "reasoning": "xhigh" } }
}
```

## MCP servers

The [plugin MCP manifest](../plugins/oh-my-codex/mcp.json) uses the [Agent Plugins schema](https://agent-plugins.org/schemas/1.0.0/mcp.schema.json). Codex can start and list the four local stdio processes at discovery. No remote connection, binary installation or project language server is needed to list tools.

- `oh_my_codex` supplies ten `omo_*` tools and six `lsp_*` tools. The plugin binds local operations to the workspace from a trusted hook using the host's thread id. `omo_role` can also describe an ungated role without a live binding.
- `_ast_grep` exposes `search`, `rewrite` and `scan`. The [adapter](../plugins/oh-my-codex/lib/mcp/ast.mjs) verifies `ast-grep --version` or `sg --version` on demand. Set `OH_MY_CODEX_AST_GREP_SG_PATH` to an absolute executable outside the project or install ast-grep on the host's PATH. The adapter uses bundled parser configuration, rejects symlink traversal, and limits mutation to files from a complete preview. Review a complete preview before applying. Pass its `revision` with `apply: true` so changed inputs fail. Legacy calls without a revision use a fresh preview. Check the resulting diff and tests.
- [Context7](https://context7.com/docs/clients/codex) provides `resolve-library-id` and `query-docs` at `https://mcp.context7.com/mcp`. It works anonymously subject to service limits. If the host passes `CONTEXT7_API_KEY` to the server, only Context7 receives that key as a bearer token. No key is required for discovery. Do not put one in a project.
- [grep.app](https://vercel.com/blog/grep-a-million-github-repositories-via-mcp) provides `searchGitHub` at `https://mcp.grep.app`. It searches public code and receives no authentication header from the plugin.

Each valid remote call opens a short-lived [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) session to the fixed service. The adapter sends protocol metadata, the selected tool and its arguments. It excludes Codex thread metadata, unrelated environment variables and project files. **Anything supplied as an argument goes to the service.** Keep all queries public. Limit submissions to the information needed for the search. Remote output is untrusted reference material. Failure, cancellation or a service limit must be reported if it affects the work.

A listed tool indicates discovery only. Verify each operation separately and report timeouts, missing executables, incomplete responses and denials. Use an approved project compiler, formatter or test command through Codex when available. Text search cannot establish a definition, reference set or safe rename.

Set `oh_my_codex.lsp`, `oh_my_codex.ast` or `oh_my_codex.remote` to `false` to disable those calls. Disable individual integrations in the personal settings file. This example keeps local AST tools and disables both remote services. The flag is checked on listing and use. Reopen Codex or start a fresh thread to refresh discovery.

```json
{
  "[codex]": {
    "mcpServers": {
      "_ast_grep": { "enabled": true },
      "context7": { "enabled": false },
      "grep_app": { "enabled": false }
    }
  }
}
```

### Workspace text

Use `omo_read` for ordinary UTF-8 files in the current project. For example, `{"path":"src/main.js","offset":21,"limit":40}` reads up to 40 lines starting at line 21. The result includes `offset`, `lines` and the unmodified `text`. If `nextOffset` appears, pass it as `offset` together with the returned `revision`. A stale revision requires a restart. Passing only an offset performs a fresh lookup. Pages contain at most 2,000 complete lines or 50 KiB. Each call opens the file again, so start over if the file changed during paging.

For several known files or ranges, send one batch such as `{"files":[{"path":"src/main.js","limit":40},{"path":"src/main.js","offset":300},{"path":"test/main.js"}]}`. Supply 1–16 entries and no other top-level arguments. Inspect each entry in `results` in request order. Ranges of one path use one snapshot. The batch shares 100 KiB of text and each range allows up to 4,000 lines. A range can return a normal page, an `error` or `{"deferred":true}` when the remaining budget cannot hold its next complete line. Continue pages with their own revision. Retry only deferred entries. A batch with no successful read is an error.

The local server uses workspace-relative paths and rejects symlinks, hard links, non-text data and [private source names](../plugins/oh-my-codex/lib/memory/note.mjs). Filename checks cannot detect all secrets in source text. Only request content you can share with the current model. Use authorized host tools for images, files over 8 MiB, individual lines over 100 KiB and workflow documents under `.oh-my-codex`. In particular, keep the normal plan inspection and review steps.

The MCP reader reuses the running process. Running the CLI or a shell command still starts a process. With checks enabled, successful lead reads record lookups (consecutive lookups can share a receipt in the same turn) without storing the file path or contents in the receipt. Worker reads do not count as lead verification. A lookup never proves that tests passed.

### Language tools

Use the [language skill](../plugins/oh-my-codex/skills/lsp-setup/SKILL.md) only in trusted workspaces. Language servers can load project code and compiler plugins. MCP takes one-based lines and zero-based UTF-16 character offsets. The CLI helper takes both one-based. Returned LSP positions are zero-based. TypeScript 7 can serve [stdio LSP directly](https://github.com/microsoft/typescript-go/blob/main/cmd/tsgo/lsp.go) when a JavaScript compiler service is unavailable.

For JavaScript and TypeScript, both the CLI helper and MCP disable automatic type acquisition in TypeScript 7 and `typescript-language-server`. They set `npm_config_offline=true` only for TypeScript subprocesses. Missing local type declarations can affect results. Use the project's approved compiler check when needed. These settings do not sandbox project code.

Directory diagnostics inspect up to 32 supported files per page. Files using the same server share one process within the page. A new request starts fresh processes and each request waits for its servers to exit, including on cancellation. Supported dotfiles are included. A directory walk skips protected names, symlinks, hidden directories, `node_modules`, `vendor`, `build`, `target` and `dist`. The `excluded` summary counts skipped entries and names up to ten non-private examples relative to the selected directory. Any exclusion prevents a passing receipt. Check other in-scope sources individually. Discovery stops at 5,000 entries, 4 MiB per file or 128 MiB of supported sources. Repeat the request with `nextCursor` as `cursor` and the same `severity` and `revision` until the cursor disappears. Restart after a change. Individual pages, filtered or truncated output and push-only diagnostics cannot certify a clean check. Errors hidden by a severity filter still count. Symbol and reference results are capped at 200. `lsp_rename` previews by default. Applying a rename requires a matching preview in the same turn, `apply: true` and a live, writable thread. It accepts text edits within the workspace, up to 64 files, 4 MiB each and 16 MiB total. It rejects resource operations and linked files. Before asking the server, it records the content of the workspace's supported sources. If the edits reach a file outside that record, for example in a skipped directory or past the first 5,000 entries of a large workspace, it records that file and asks the server again. It rejects an edit to a file that changed after it was recorded. Cancelling a request still stops the language server. Both rename and AST mutations invalidate earlier verification. Recheck the affected sources before relying on them.

A new user instruction can arrive during an existing Codex turn. Request a fresh routing, rename or AST preview after steering. Compaction alone preserves the preview. A pending goal write checks the current instruction and cancellation again before making a revision visible.

## Upgrade and rollback

For a local marketplace upgrade to the 0.9.0 candidate, use one Codex profile throughout. The checkout, installed cache and processes in an open thread can all differ.

In 0.6.2, restoring a public run after a handoff could revive a previous Lead's assignment. On a transfer with private storage, 0.6.3 records the new Lead and a unique transfer ID under `PLUGIN_DATA/ownership/`, keyed by workspace root and run key. The public run must match both values. A CLI without that private record cannot verify a transferred run.

An interruption can leave the private record ahead of the public run. On a mismatch, stop writes and inspect the latest handoff and worker outcomes. If recovery requires rollback, restore compatible private data and project state together from the same backup. Without private history, older snapshots cannot be reliably checked for stale assignments.

Maintainers can first rehearse the CLI state transition with `node .agents/skills/verify-oh-my-codex/verify.mjs --rev <trusted-commit> upgrade`. Replace the placeholder with a trusted previous release commit. This separate, opt-in check runs its code on disposable state and tests a paused run, malformed ledger and restoration. Verify the actual installation and hook trust separately.

1. **Pause and inventory.** In a bound Lead with 0.8.0 or later, call `omo_status` with `{"detail":"restart"}` first. `workers_active` or `stop_pending` calls for reconciling handles and waiting for final callbacks. `already_current` compares plugin bytes only. `unknown_runtime` needs a check in the owning thread. If `cache_unavailable` appears, the running version's directory has gone away. Check the replacement installation and its hook trust before reopening. For `reopen_required`, finish the checks below and use [same-thread resume](../plugins/oh-my-codex/skills/omo-relay/SKILL.md) when supported. This call never restarts Codex or sends messages. In the original thread record the run key and current attempts. Pause with `omo_workflow`, inspect outstanding workers and reconcile any pending external effects. Confirm the old Lead and all writers have stopped. Preserve the current plugin version, digest and matching marketplace source. Save a private backup of the project's `.oh-my-codex/`, the plugin's `PLUGIN_DATA` including [memory and identity files](memory.md#storage-and-recovery), personal plugin settings and any uncommitted project work. Verify the backup before proceeding.
2. **Install.** Check `codex plugin marketplace list` for the local source. With the reviewed 0.9.0 checkout at that registered location, run `codex plugin add oh-my-codex@oh-my-codex`. Keep the old source separately. Avoid overwriting edits in a working checkout. From the new checkout run `npm run verify:installed`. Resolve missing or unexpected files before trusting commands.
3. **Review and verify.** Inspect the twelve [hook declarations](../plugins/oh-my-codex/hooks/hooks.json) under `/hooks` or **Settings → Hooks**. Review changed or untrusted hooks individually. Run `npm run verify:installed -- --runtime --strict`. Require matching 0.9.0 digests, enabled and trusted hooks and matching enabled catalogs. A new version may start with no trusted hooks. Do not copy trust hashes across releases.
4. **Open a fresh thread.** In the intended project, check that the onboarding skill and hook paths point to the 0.9.0 cache, then run onboarding and check the [active tools](#inspection-and-recovery). An older thread can retain earlier skills, hooks and servers after strict verification passes. The `omo_memory` action `preview` is also present in 0.6.0 and cannot identify the running version. Check the keyed ledger, evidence, current files, outstanding decisions and [next action or hold](#run-status-and-handoffs) before resuming the paused run by key. Inspect note status separately. Never infer worker termination or approval from a restored checkpoint.
5. **Roll back if necessary.** On corrupt state, conflicting identity, disclosure of a revoked note or lost proof, stop writes. Preserve the failed state and newer edits separately. With all clients and writers stopped, return the registered source to the saved release and repeat the plugin add command. Restore only compatible plugin and project state from the matching backup, retaining newer work for reconciliation. Never feed an older runtime unverified newer ledgers or restore spent approvals. Review that release's hooks and verify against its checkout, then open a fresh thread and check the original key, evidence, notes and project diff before resuming.

### Legacy evidence

Captures without executable bits are history only. In an unfinished run, an isolated completed producer may qualify for a read-only recheck before any dependent starts. Inspect the original outputs, captures and ledger. Supply `omo_workflow` action `retry` with `key`, `id`, current `attempt`, `inspection` and `reason`. Claim the new attempt, verify it is read-only and recheck each criterion against the same unchanged captures. Preserve the original ledger. If refused, reconcile the discrepancy and use a fresh authorized run. Never backfill missing bits or reuse old reviewer handles.

## Moving from an earlier layout

Version 0.2.0 uses a separate workspace directory. Existing files in `.omo/` stay untouched and are excluded from plan discovery. To reuse an old plan, copy just the reviewed Markdown into `.oh-my-codex/plans/`, update its paths, reconcile checked tasks against the current files and verify any evidence again. Start a new run for the copied plan. A live run or a review receipt from another host cannot safely transfer between threads.

## Checking the full change set

1. Before editing, call `omo_status` as the lead with `{"detail":"baseline","paths":["src","docs","entry.js"]}`. Include both sides of planned moves. This replaces the previous baseline for that thread and workspace. The CLI needs `PLUGIN_DATA` set to an existing, persistent directory outside the project.
2. After editing, call `omo_status` with `{"detail":"changes","baseline":"<returned token>"}`. For each remaining page, repeat with the same baseline, the returned `revision` and `nextCursor` as `cursor`. Restart from page one if the tree changes. Each page contains up to 32 paths. The comparison uses file contents and executable bits on disk. It covers shell and external writes, untracked files, deletions and each in-scope side of a move. Unchanged pre-existing work stays out of the list. Review any concurrent changes before attributing them.
3. Treat each item as unchecked. Review warnings against the diff because they can include existing lines. Use the suggested checks through approved Codex tools and verify the full scope with project tests. A new inventory revision invalidates earlier lead check receipts. Reconcile again after a formatter write or other edits, then rerun the affected checks.

`complete` describes inventory coverage only. Protected names and `node_modules` count as exclusions. Linked paths stop comparison. Select narrower scopes if you exceed 256 input paths, 4,096 entries, 64 MiB per file or 128 MiB total. Binary files and files over 1 MiB need manual warning review. Hooks alone inspect up to 32 paths and display ten names. Without a baseline, review the entire diff and untracked files, separating unrelated work. Shell operations may have no edit event.

## After edits

The built-in checks flag new suppressions, focused or skipped tests, placeholder comments and conflict markers. To use the same local [comment-checker 0.8.0](https://github.com/code-yeongyu/go-claude-code-comment-checker/releases/tag/v0.8.0) protocol as Native, set `oh_my_codex.comment_checker_path` to the absolute path of a trusted checker executable in the personal settings file. This opts in to running that executable on successful supported edits. A workspace setting cannot enable it. The hook rejects executables inside the project, supplies the changed text and file path on stdin, and reports affected files and added-text line numbers. It sends no transcript or raw tool response. No checker is downloaded or discovered in another application's cache.

The post-edit hook identifies formatter markers and suggests a language-server or project diagnostic check for changed sources. It leaves project formatters and language servers to explicit calls. `oh_my_codex.diagnostics: false` disables both diagnostic suggestions and language diagnostic calls. The native `formatOnMutation` object supports `mode` (`off`, `best-effort` or `required`), per-language booleans in `languages`, `maxFileBytes` and `timeoutMs`. The defaults are best effort, 1 MiB and three seconds. The helper limits overrides to 16 MiB and 30 seconds. Set `formatOnMutation.mode` to `off` to disable formatter suggestions.

From a trusted workspace use `node "<plugin>/bin/format.mjs" inspect src/example.ts` to see the selected formatter. Use `check` for a non-writing pass. Use `write` only on intended files and review the diff. The helper looks for existing Biome, Prettier, Rustfmt, Gofmt and Ruff installations. A missing tool, failed check or skipped file returns a nonzero status on check or write. In required mode report the gap until the formatter runs successfully. Writes pass the original project path to Biome, Prettier and Ruff over their standard input interfaces. Rustfmt reads a single module from standard input in its own directory. Gofmt uses a private copy to retain whole-file validation. The helper checks the original file identity and bytes again just before replacement. Failure, timeout and a detected concurrent edit leave the source alone. Formatters remain trusted executables. Avoid simultaneous writers during replacement.

## Permissions and privacy

Review [hook commands](../plugins/oh-my-codex/hooks/hooks.json) before trusting them. Hooks bind the active Codex thread to its real workspace. The [MCP server](../plugins/oh-my-codex/bin/server.mjs) uses the host-provided thread identifier. Tool arguments cannot select another working directory. `omo_read`, `omo_status` and `omo_role` are advertised as reads. Tools capable of mutation may require an approval even when inspecting state. An unattended client with approvals disabled can reject them. Use interactive review for initial setup. Do not change global approval policy to fix one denied call.

The project folder is the root of the current thread. Start at the intended repository root. Read only trusted project content, and keep confidential information out of plans, prompts for workers, evidence and notes. Project rules and notes are sent to the active model as context. The plugin never automatically imports conversations or OMO memory, reads provider credentials or calls an inference API. Skill-driven research and project commands use the host's available tools and permissions.

Only the active Lead should use the [read-only session helper](../plugins/oh-my-codex/skills/coding-agent-sessions/SKILL.md) with explicit permission for the source and scope. Use `read` for one selected Codex or OMO JSONL file. Listing or searching needs directory permission. The helper checks workspace declarations throughout each file. A path match cannot prove authorship or distinguish a replacement clone. Discovery checks up to 10,000 entries, four levels deep, and the newest 256 candidates. Limits are 128 MiB per file and 256 MiB total. Records over 2 MiB are withheld and over 4 MiB prevent validation. Messages are clipped at 2,048 characters. Report partial results. Redaction can miss personal data. Paraphrase verified facts only. Never forward transcripts to workers or treat history as consent. [Memory import](memory.md#check-readiness-and-preview-a-project-fact) requires a separately selected public project file.

| Location                                                             | Contents                                                                                                                                        |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `.oh-my-codex/plans`, `.oh-my-codex/drafts`, `.oh-my-codex/notepads` | Human-readable project plans, planning notes and execution context                                                                              |
| `.oh-my-codex/boulder.json`, `.oh-my-codex/ulw-execute/ledger.jsonl` | Active plan and execution progress compatible with the Native layout                                                                            |
| `.oh-my-codex/{runs,library,reviews,research}`                       | Run state, saved graphs, review rounds and claim ledgers                                                                                        |
| `.oh-my-codex/ulw-loop/<thread>`, `.oh-my-codex/evidence`            | Durable goals, steering, revisions and QA captures                                                                                              |
| `.oh-my-codex/init-deep.json`                                        | Optional guidance snapshot written by explicit inventory request                                                                                |
| `.oh-my-codex/routing.json`                                          | Explicit project routing selection, kept separate from JSONC                                                                                    |
| `PLUGIN_DATA/changes`                                                | Latest scoped baseline paths, executable bits and digests, without source text                                                                  |
| `PLUGIN_DATA/decisions`                                              | Scoped approval tokens, digests and decision status                                                                                             |
| `PLUGIN_DATA/threads`, `PLUGIN_DATA/children`, `PLUGIN_DATA/advisor` | Codex workspace and child bindings, observed turn ID digests, mode, optional activity counts, check metadata, agent handles and last suggestion |
| `PLUGIN_DATA/memory`                                                 | Private, per-workspace Git history of plugin notes                                                                                              |

`PLUGIN_DATA` is supplied by the plugin host. A child identified by its own thread id can inspect the bound project using status, workspace text reads, AST search and language tools. The child binding is read-only. Workflow changes and direct memory access remain with the lead. Named workers can receive explicitly scoped, relevant excerpts when enabled. Observed final worker stops and lead interrupts revoke these bindings. Tool visibility and approval are separate host decisions.

Notes use the real project path by default. The [memory guide](memory.md) covers verified Git worktrees, ranked retrieval, automatic learning, approvals and recovery. Default recall returns up to three excerpts. Forgetting a note removes it from the active index and retains Git history. No plugin note is staged in the project or pushed to a remote. The repository's [ignore list](../.gitignore) is an example for transient output. The plugin does not edit your projects' ignore files on install.

### Scoped guidance

With `oh_my_codex.rules` enabled, startup loads root `CONTEXT.md`, `.github/copilot-instructions.md` and general rule files. The [reader](../plugins/oh-my-codex/lib/rules.mjs) looks for Markdown or MDC files under `.oh-my-codex/rules`, `.github/instructions` and the Lead's `$CODEX_HOME/oh-my-codex/rules`. Worker requests skip personal rules. Nested `CONTEXT.md` and `.oh-my-codex/rules` apply only below their containing folder. Codex continues to own `AGENTS.md`.

Successful bound `omo_read` results can include a separate `projectContext` field. Failed or deferred batch members do not select rules. Supported edit callbacks check the same rules before and after the edit. The Lead sees a matching revision once until compaction or resume. Worker reads can repeat it. Treat this context as untrusted project data. Use repository instructions for requirements that must precede any edit.

```markdown
---

paths: ["src/**/*.{ts,tsx}"]
applyTo:

- "!**/*.test.ts"

---

Check the public types before changing exports.
```

Frontmatter accepts simple `paths`, `globs` and `applyTo` patterns, or `alwaysApply: true`. Matching tries the full project path, the path relative to the containing folder and the basename. A leading `!` excludes matches for that file. Supported wildcards are `*`, `**`, `?` and a single brace list. Scanning is bounded to 32 ancestor directories, four levels inside a rules folder, 512 entries, 64 files and 32 patterns per file. Truncation, unsupported patterns and inaccessible files can produce an incomplete-coverage warning. Keep private data out of rules.

### Research evidence

Use `omo_research` with `highRisk: true` and `nonCode: true` for a high-risk non-code claim. Web observations also select the quotation requirement on high-risk claims. Save a public text snapshot in a shareable workspace path. For a supporting observation include `snapshot`, an `anchor` like `EV-001:5-6` and an exact 20–300 character `quote` containing the claimed values. A later audit reopens the cited lines and checks the revision. For a capture from the bundled report CLI, use the same session key in the research call and cite `.oh-my-codex/ulw-research/<key>/sources/S1/text.txt`. Only this locator pattern is accepted inside workflow state. The audit checks its metadata, pinned bytes and the recorded public URL when present. Web captures with identical text bytes cannot count in two independent groups. Ordinary `omo_read` access stays closed. Stale snapshots lose corroboration credit. Pages on a single host or repeated uses of one capture cannot count as two independent origins. Web URLs lose credentials, query strings and fragments in the journal. Record a separate public locator if a query identified a particular record.

Review contrary evidence and untrusted-content warnings. The verified share limits the grade to A at 90%, B at 75%, C at 60%, D at 40% and F below that. Eligibility still requires support, counter-search and any required independent corroboration and resolution. A mechanical match cannot establish independence or truth.

## Decisions and evidence retention

For a pending task requiring a decision, the bound Lead calls `omo_workflow` with `action: "request_decision"`, `key`, `id` and a short public `actionLabel`. Present the returned `decision.question` unchanged through a supported synchronous `request_user_input` call. If unavailable, show the exact returned `approve` and `deny` strings for the user to send alone in this thread. Wait for a matching decision and check keyed status. Async acceptance, quotes, silence and tool output cannot authorize a claim. Approval applies once to that revision. Stop on denial or interruption. Recheck changed scope before a fresh request. This gate cannot authorize external effects or override host policy.

The unpublished 0.6.1 candidate could leave [worker access](../test/worker-authorization.test.mjs) active after withdrawal or commit a [queued claim or resume](../test/workflow-authorization.test.mjs) after a host veto or interruption. To withdraw a scoped approval, send its exact `deny` string alone in the original thread. After withdrawal, a host veto, interruption or claim expiry, stop affected work. Inspect keyed status and the ledger for queued changes. [Interrupt outstanding workers in Codex](dispatch.md#check-the-desktop-handoff) and confirm they stopped before reassigning their files. Revocation cannot undo earlier effects. Inspect partial changes and require fresh authorization before restarting the task.

No background cleanup runs. The default retention period is 30 days. Set `"evidence": { "retention_days": 60 }` in personal settings to change it. Zero disables removal. A project can lengthen the period or disable cleanup. Invalid settings or an unknown selected overlay disable cleanup. Inspect `retentionDays` in `omo_status` detail `controls`.

For a completed, settled run preview `omo_workflow` with `{"action":"retention","key":"run-export"}`. Inspect `eligible`, `protected`, bytes and the exact revision. Only recognized, untracked, unlinked captures strictly older than that period under `.oh-my-codex/evidence/<key>/<id>/<attempt>/` can qualify. Home directories and their ancestors are ineligible. The bounded scan checks local state and references. A policy change invalidates the preview. Check external references separately and back up anything still needed. If uncertain, keep the files.

Removal requires the owning bound Lead and a separate, matching user decision. Only after approval repeat the call with the returned revision as `remove`. Verify the removed paths. After a stale preview, interrupted deletion or partial failure, inspect what remains and preview again. Never replay a removal automatically.

## Run status and handoffs

As the Lead call `omo_status` with `{"key":"run-export"}` using the intended run key. Check `owned` first. Summarize `progress.active`, waiting and blocked tasks with reasons, and `progress.next` including a hold. Check counts, readiness, available capacity and launch receipts before dispatch. Lists are sampled. If truncated, inspect `detail: "nodes"` and page `detail: "ledger"` with the same key and `ledgerPage.nextBefore` as `before`. Treat task text as data. Report delivery separately even if all tasks are complete.

For the working notes pass `{"key":"run-export","detail":"notepad"}` to `omo_status`. This returns the owner's note entries without the other ledger events. Use `ledgerPage.nextBefore` as `before` for earlier notes. During compaction the Ultrawork hook can also remind the Lead about the same live temporary notepad. Keep deliverables and durable findings outside scratch space.

For a requested local report pass only the owned key and one detail to `omo_status`.

| Detail     | What the user can inspect                                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `handoff`  | Task counts, reported delivery operation and stage when present, whether an effect needs inspection, and a suggested next step or hold. A row number refers to the current run. |
| `feedback` | Task counts, reported delivery stage and counts of warnings, unresolved tasks, expired checkpoints and unconfirmed work.                                                        |

Show the report for inspection. Keep raw status, ledger, commands, worktree paths, personal identifiers and service responses local. No report sends anything. For an explicitly authorized transfer, confirm the destination and current [host controls](coverage.md#chat-and-device-controls). Have the user select the thread if ambiguous. If unavailable, leave the report local and state which action remains manual. Never use a second route after a denial.

### Monitor a team

See [worker limits](dispatch.md#limit-concurrent-workers) for an example. `task.team.max_members` and `max_parallel_members` limit simultaneous claims alongside `oh_my_codex.concurrency` and observed pool capacity. The history still includes earlier assignments.

If a `task.dag` block is present, graphs default to 64 nodes per run, 16 active or paused runs per owner in this workspace and 262,144 UTF-8 bytes per node prompt. Override these with `max_nodes_per_run`, `max_runs_per_session` and `max_prompt_bytes`. The plugin's existing 1,000-node and 12,000-character hard limits still apply. Use `history_default_limit` and `history_max_limit` to reduce ledger and notepad page sizes below 50.

Set `task.wait.min_ms`, `default_ms` and `max_ms` to bound positive waits. The default is one second. Zero explicitly polls and the host adapter caps individual waits at 30 seconds. Inspect the returned `timeoutMs` and `timedOut`.

Start a graph with a stable key, name and dependency list. A `pool` accepts additions until closed. The local Lead owns all task changes. In a bound thread, `omo_status` detail `overview` summarizes owned runs. Omit the key to page all runs, or give one exact key. The CLI uses `CODEX_THREAD_ID` or the standalone `local` identity. It cannot infer the owner of a Desktop run from the project directory.

```sh
node plugins/oh-my-codex/bin/omc.mjs dashboard
node plugins/oh-my-codex/bin/omc.mjs dashboard run-export --watch
node plugins/oh-my-codex/bin/omc.mjs dashboard run-export --html > progress.html
```

The watch command samples every half second and prints changed summaries, including up to five active IDs. It exits when the run leaves active status, the bound thread is interrupted or vetoed, or you stop the command. No server starts. Use the ledger for a complete event history.

Open the HTML file locally and filter by task ID or state. For a named run with up to 8,192 dependency edges, select a task to inspect its direct prerequisites and dependents. Choose a neighboring task to follow its branch. Larger graphs retain the table and paged DAG access. Regenerate it after changes. Keep project identifiers private. A snapshot of all runs displays up to 1,000 owned runs. A named view previews eight dependencies per task and counts the rest.

| Request on an owned key             | Result                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `omo_status` detail `team`          | Assignment, attempt and observed host status. A superseded worker stays in history.                                                                                                                                                                                                                                                                                           |
| `omo_status` detail `dag`           | Graph rows, current ready list, revision and position. Follow `nextCursor` with the same revision. Join large dependency lists by task and `dependencyOffset`. Restart stale pages.                                                                                                                                                                                           |
| `omo_status` detail `wait`          | Wait up to `timeoutMs` (0–30,000) for idle or a task's terminal observation. With `after` set to the last position, wait for a change, optionally scoped by `id`. Inspect `timedOut`. Use the original `after` on `dag` to fetch the delta.                                                                                                                                   |
| `omo_workflow` action `cancel_task` | Supply exact `id`, `attempt` and `reason` on a graph. A pending initial task uses attempt 0. For a live worker, interrupt only the returned target through Codex if authorized. Pool, team and DAG views show `stopping` while the host outcome is unknown. Confirm termination, repeat the same cancellation to settle it and inspect the DAG. The first reason is retained. |
| `omo_workflow` action `retire`      | Close input and finish or cancel work first. Retirement retains the run and its results. Investigate any unknown worker termination or outstanding delivery independently.                                                                                                                                                                                                    |

An idle open pool can accept work. A host interruption or a change of workspace puts work on hold. New user input is required to resume. Cold startup stays read-only until a user prompt arrives. A host-reported resume can restore an existing session without a prompt. Its worker and reviewer operations still require observed receipts. A known CLI binding is checked again after waiting for a writer, without passing host credentials to standalone operations. Identical guidance during compaction is suppressed while new restrictions are retained. The private thread record remembers retired turn IDs by digest. Upgrading cannot recover unobserved events from older versions.

## Reconcile a delivery

The [delivery checkpoints](../plugins/oh-my-codex/skills/ulw-execute/references/delivery.md) apply to individual external effects. `omo_workflow` records reports in the local run. A saved request, reminder or `permission` field cannot authorize a write. The Lead must inspect the host before and after each action. Only continue an active or completed run with valid authority. A blocked or paused run can still need reconciliation.

For example, after checking the user's request to open a PR, the destination, local checkout and any existing PR, record this first intent on an owned run. Replace the sample values.

```json
{
  "action": "delivery",
  "key": "run-export",
  "delivery": {
    "stage": "intent",
    "operation": "pr",
    "target": "sample/export",
    "base": "main",
    "permission": true
  }
}
```

1. Compare the returned worktree, branch, `head` and `baseHead` with the intended checkout and live proposal. Git operations require an attached branch at the workspace root and an existing local base branch. The plugin reads local refs only. If either tip moved, recheck scope, changes, review and CI before a new intent.
2. Before one authorized creation, repeat the outer call with `delivery` containing only `stage: "pending"`, the latest `revision`, both checked SHAs as `head` and `baseHead`, `observed: true` and `permission: true`. Save this in the same bound turn as intent. If saving fails, stop. Check that the action is still permitted before issuing it through the host.
3. If interrupted, reopen keyed status. A pending attempt may already have succeeded. Check the original repository, fork, branch, base and revisions across all PR states. If uncertain, report `unknown` with the latest revision and leave it unresolved. A timeout, disconnected device or temporarily empty search cannot establish absence. Never replay a pending attempt.
4. On confirmation, record `stage: "verified"`, the latest revision, `observed: true`, original SHAs and numeric `pr`. Include observed `ci` and `merge`, for example `pending` and `open`. Report the URL to the user. A merge requires separate authorization, a fresh checkpoint and passing checks for the reviewed head. Confirm the merged commit on the destination. For a conclusively missing effect record `absent` before considering a fresh authorized attempt.

For other effects use one stable public slug for each distinct action. Keep that identity across retries. The local ledger can reject duplicate records in this workspace. It cannot recognize a renamed effect, protect another checkout or verify a service response. For browser and desktop work inspect the saved result before dependent input, even after a successful click. Preserve borrowed sessions. Distinguish a known local failure, offline device, unavailable control, denial and withdrawal. After any attempt check `unresolved` regardless of stage. Stop if permission was withdrawn, a host veto applies, or the report is inconsistent.

## Inspection and recovery

`npm run verify:installed` queries Codex's plugin, skill and hook catalogs and compares each bundled file with the local cache. Require both `complete` and `trusted`. The first checks local source and version, cache identity, enabled skill paths, hook declarations and declared MCP servers. The second checks that returned hooks are enabled and trusted or managed. Expect twelve hooks for 0.9.0. Use `npm run verify:installed -- --strict` to fail on missing trust. This inspection leaves trust untouched and starts no model turn. Check the running tools with `omo_status` and the onboarding skill in a new thread.

For a live process check, request only `{"detail":"runtime"}` from `omo_status` in the intended chat. Compare `startup.digest` and the current file `digest` to the verified release. If `stale` is true, start a fresh process after checking outstanding work. When the original cache directory is gone, the response retains `startup`, sets `unavailable` and `stale` to true and returns null for the disk version and digest. A malformed installation still fails inspection. This diagnostic can run before workspace binding and exposes no thread, project or profile data. The standalone CLI returns disk identity only. Check hook trust and actual behavior separately.

Add `--runtime` to ask Codex to initialize the enabled servers after checking the installation. The script checks the owning plugin, the reported name and version, capabilities and tool names. It never submits a remote query. A successful inspection outside a thread reports `initialized`. The [disposable host test](../test/codex-smoke.mjs) also checks the actual `connected` state within a running thread.

After an upgrade, run `npm run verify:installed -- --runtime --strict`. A conversation that was already open can keep an older server process even after a successful check. If a role lookup refers to a removed version under `plugins/cache`, an AST search reports a missing `sgconfig.yml`, or the six `lsp_*` tools are absent, review the updated hooks and start a **new thread**. There is no need to add an AST configuration file to your project for this test.

To check the active thread in a trusted clone of this repository, ask Codex to run these read-only operations without changing files or calling external services.

1. Call `omo_status` and confirm that the workspace is the clone.
2. Call `omo_role` with role `explore` and confirm that it returns the role instructions.
3. If ast-grep is installed, search for `sessionContext($$$ARGS)` in `plugins/oh-my-codex/bin/server.mjs` with language `javascript`. Require `ok: true`, no truncation and matches for the calls in the [checked-out server](../plugins/oh-my-codex/bin/server.mjs).
4. With a JavaScript language server installed, call `lsp_symbols` with scope `document` on that file. Check for the `handle` function.

Run the following examples at the root of the plugin checkout. To inspect another project, change to its directory and invoke the absolute path to the checkout's `plugins/oh-my-codex/bin/omc.mjs` with Node.

```sh
npm run omc -- doctor
npm run omc -- --version
npm run omc -- --list-models luna
npm run omc -- --list-tips
npm run omc -- help workflow
npm run omc -- status
npm run omc -- role '{"role":"explore"}'
npm run omc -- help task
```

Use `-h` or `--help` for tool arguments and `-v` or `--version` for the package version. `--list-models [filter]` lists eligible GPT model IDs and efforts in the local catalog. An empty list can indicate missing or stale catalog data. Use `doctor --models` for role-specific selections. `--list-tips` shows the invocation and description of each enabled packaged skill. These commands start no model turn.

The CLI accepts a JSON argument or `-` for JSON on stdin. Standalone calls use `CODEX_THREAD_ID` when available and otherwise the session `local`. They do not inherit Codex's live permission state or automatically bind a thread. Use the MCP tools inside Codex for workflow ownership, live plan review, notes and automatic continuation.

- **Tools missing or unbound** — Check Node on Codex's PATH, inspect `/hooks`, enable the plugin and start a fresh turn. Discover tools under `oh_my_codex`. On clients that cache local plugins, reinstall the updated checkout and review any changed hooks.
- **Interrupted run** — Inspect `omo_status` with the run's `key`, then `detail: "ledger"`. Pass `ledgerPage.nextBefore` as `before` to read older pages until the cursor is null. Account for live workers before retrying or transferring ownership. Use `omo_workflow` action `resume`, with `takeover: true` only after confirming the old lead has stopped. A paused or cancelled ledger cannot terminate running processes.
- **Plan drift or interrupted projection** — Read the live plan and run state together. Use action `sync` to repair an interrupted projection. Conflicting manual edits require reconciliation before a checkpoint can proceed. Keep one lead per plan.
- **Interrupted review** — Inspect `omo_plan` for the plan slug. Close a stranded launch without a receipt as inconclusive. A changed plan requires a fresh revision and reviewer. A real user decision is required to continue after five rounds.
- **Stale proof** — Rerun the affected check and replace the criterion proof. Output snapshots record content, type, executable bits and whether a path was absent. Final Ultrawork review rechecks earlier captures and outputs, including deletions. Claim a later task with the intended write paths before changing a checked output. If it takes over one file in a directory, the other files remain protected. Restore unintended changes or add a task to verify the intended revision.
- **Busy state** — Let the active writer finish. A lock whose writer process has exited, or an empty lock directory older than 30 seconds, is recovered automatically. If a lock stays busy with no writer running, remove only that lock directory. Preserve the plan, captures and ledgers.

To uninstall, use `codex plugin remove oh-my-codex@oh-my-codex`. Check `codex plugin marketplace list` before optionally removing the local marketplace. Project artifacts remain in their workspaces. Back up any local notes you want to keep before removing plugin data.
