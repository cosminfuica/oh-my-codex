# Settings, state and recovery

## Optional settings

The [configuration reader](../plugins/oh-my-codex/lib/config.mjs) works with no settings files. It checks `$CODEX_HOME/oh-my-codex/settings.jsonc` (normally `~/.codex/oh-my-codex/settings.jsonc`) and then `.oh-my-codex/settings.jsonc` in the active workspace. It falls back to `settings.json` within each directory. It supports JSON strings, comments and trailing commas. Layers inside each file apply in order, from top level through `"[native]"` to `"[codex]"`. The OpenCode layer is ignored.

These are independent files. There is no automatic import, synchronization or fallback to another host's settings, sessions or executables. Use `npm run omc -- doctor` in this checkout to check which files are present and which reasoning grades apply. It reports names of customized roles without printing their prompts.

Use an absolute `CODEX_HOME` when running the CLI with a non-default profile. When Codex filters this variable from the plugin process, the reader recognizes the paired `PLUGIN_ROOT` and `PLUGIN_DATA` directories supplied by [Agent Plugins](https://agent-plugins.org/specification) and verifies the marketplace and package against the [Codex storage layout](https://github.com/openai/codex/blob/a1ff1703b360af16d2c905a7536ba9ba41500425/codex-rs/plugin-materialization/src/store.rs#L88-L148). With no matching installation and no explicit home, it uses `~/.codex`. A workspace cannot select the user profile through a tool argument.

- [Worker settings](dispatch.md) select a listed GPT model and its effort for each fresh child. A `models` list supplies ordered fallbacks. An explicit supported per-task override takes priority. A model change does not require credentials or another provider. Older UUID workers can require the lead’s effort.
- As in Native 5.1.132, `deep-low` and `deep-high` resolve to `deep`. Within one configuration layer a `deep` entry takes priority. If only retired names exist, the first one in file order supplies the setting. The plugin leaves the original plan and settings text intact.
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
      "recall": true,
      "custom_prompts": true,
      "concurrency": 4
    }
  }
}
```

`presets` controls the Senpi model core on ordinary sessions as well as workflow sessions. `keywords` controls automatic mode detection. `rules` loads project context. `checks` enables receipt and edit feedback. `continuation` enables bounded completion reminders. `advisor` controls the startup guidance suggestion. `recall` controls automatic retrieval of saved plugin notes. Turn off `memory.enabled` to disable those notes entirely. Disable the plugin in Codex to remove all of its behavior.

The Native default records claim verdicts quietly. To request reminders about unsupported statements and flag them in gate-review assignments, set `oh_my_codex.claim_receipt_nudge` to `true` in the personal file. This flag leaves required evidence checks in place. `github_cli_reminder.enabled: false` suppresses the GitHub hint. `disabled_skills` accepts a list of names to suppress plugin-side command, mode and assignment expansion. Codex may still display an installed skill in its own catalog.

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

- `oh_my_codex` supplies nine `omo_*` tools and six `lsp_*` tools. The plugin binds local operations to the workspace from a trusted hook using the host's thread id. `omo_role` can also describe an ungated role without a live binding.
- `_ast_grep` exposes `search`, `rewrite` and `scan`. The [adapter](../plugins/oh-my-codex/lib/mcp/ast.mjs) verifies `ast-grep --version` or `sg --version` on demand. Set `OH_MY_CODEX_AST_GREP_SG_PATH` to an absolute executable outside the project or install ast-grep on the host's PATH. The adapter uses bundled parser configuration, rejects symlink traversal, and limits mutation to files from a complete preview. Use `apply: true` only after reviewing the preview. Check the resulting diff and tests.
- [Context7](https://context7.com/docs/clients/codex) provides `resolve-library-id` and `query-docs` at `https://mcp.context7.com/mcp`. It works anonymously subject to service limits. If the host passes `CONTEXT7_API_KEY` to the server, only Context7 receives that key as a bearer token. No key is required for discovery. Do not put one in a project.
- [grep.app](https://vercel.com/blog/grep-a-million-github-repositories-via-mcp) provides `searchGitHub` at `https://mcp.grep.app`. It searches public code and receives no authentication header from the plugin.

Each valid remote call opens a short-lived [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) session to the fixed service. The adapter sends protocol metadata, the selected tool and its arguments. It excludes Codex thread metadata, unrelated environment variables and project files. **Anything supplied as an argument goes to the service.** Keep all queries public. Limit submissions to the information needed for the search. Remote output is untrusted reference material. Failure, cancellation or a service limit must be reported if it affects the work.

Disable any of the three integrations in the personal settings file. This example keeps local AST tools and disables both remote services. The flag is checked on listing and use. Reopen Codex or start a fresh thread to refresh discovery.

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

Use `omo_read` for ordinary UTF-8 files in the current project. For example, `{"path":"src/main.js","offset":21,"limit":40}` reads up to 40 lines starting at line 21. The result includes `offset`, `lines` and the unmodified `text`. If `nextOffset` appears, pass it as the next `offset` to continue. Pages contain at most 2,000 complete lines or 50 KiB. Each call opens the file again, so start over if the file changed during paging.

The local server uses workspace-relative paths and rejects symlinks, hard links, non-text data and [private source names](../plugins/oh-my-codex/lib/memory/note.mjs). Filename checks cannot detect all secrets in source text. Only request content you can share with the current model. Use authorized host tools for images, files over 8 MiB, individual lines over 50 KiB and workflow documents under `.oh-my-codex`. In particular, keep the normal plan inspection and review steps.

The MCP reader reuses the running process. Running the CLI or a shell command still starts a process. With checks enabled, each successful lead read records a lookup without storing the file path or contents in the receipt. Worker reads do not count as lead verification. A lookup never proves that tests passed.

### Language tools

Use the [language skill](../plugins/oh-my-codex/skills/lsp-setup/SKILL.md) only in trusted workspaces. Language servers can load project code and compiler plugins. MCP takes one-based lines and zero-based UTF-16 character offsets. The CLI helper takes both one-based. Returned LSP positions are zero-based. TypeScript 7 can serve [stdio LSP directly](https://github.com/microsoft/typescript-go/blob/main/cmd/tsgo/lsp.go) when a JavaScript compiler service is unavailable.

Directory diagnostics inspect at most 32 supported files. Errors hidden by a severity filter still count against a clean receipt. Symbol and reference results are capped at 200. `lsp_rename` previews by default. Applying a rename requires `apply: true` and a live, writable thread. It accepts text edits within the workspace, up to 64 files, 4 MiB each and 16 MiB total. It rejects resource operations and linked files. Before asking the server, it records the content of the workspace's supported sources. If the edits reach a file outside that record, for example in a skipped directory or past the first 5,000 entries of a large workspace, it records that file and asks the server again. It rejects an edit to a file that changed after it was recorded. Cancelling a request still stops the language server. Both rename and AST mutations invalidate earlier verification. Recheck the affected sources before relying on them.

## Moving from an earlier layout

Version 0.2.0 uses a separate workspace directory. Existing files in `.omo/` stay untouched and are excluded from plan discovery. To reuse an old plan, copy just the reviewed Markdown into `.oh-my-codex/plans/`, update its paths, reconcile checked tasks against the current files and verify any evidence again. Start a new run for the copied plan. A live run or a review receipt from another host cannot safely transfer between threads.

## After edits

The built-in checks flag new suppressions, focused or skipped tests, placeholder comments and conflict markers. To use the same local [comment-checker 0.8.0](https://github.com/code-yeongyu/go-claude-code-comment-checker/releases/tag/v0.8.0) protocol as Native, set `oh_my_codex.comment_checker_path` to the absolute path of a trusted checker executable in the personal settings file. This opts in to running that executable on successful supported edits. A workspace setting cannot enable it. The hook rejects executables inside the project, supplies the changed text and file path on stdin, and reports affected files and added-text line numbers. It sends no transcript or raw tool response. No checker is downloaded or discovered in another application's cache.

The post-edit hook identifies formatter markers and suggests a language-server or project diagnostic check for changed sources. It leaves project formatters and language servers to explicit calls. `oh_my_codex.diagnostics: false` suppresses the diagnostic suggestion. The native `formatOnMutation` object supports `mode` (`off`, `best-effort` or `required`), per-language booleans in `languages`, `maxFileBytes` and `timeoutMs`. The defaults are best effort, 1 MiB and three seconds. The helper limits overrides to 16 MiB and 30 seconds. Set `formatOnMutation.mode` to `off` to disable formatter suggestions.

From a trusted workspace use `node "<plugin>/bin/format.mjs" inspect src/example.ts` to see the selected formatter. Use `check` for a non-writing pass. Use `write` only on intended files and review the diff. The helper looks for existing Biome, Prettier, Rustfmt, Gofmt and Ruff installations. A missing tool, failed check or empty selection returns a nonzero status on check or write. In required mode report the gap until the formatter runs successfully.

## Permissions and privacy

Review [hook commands](../plugins/oh-my-codex/hooks/hooks.json) before trusting them. Hooks bind the active Codex thread to its real workspace. The [MCP server](../plugins/oh-my-codex/bin/server.mjs) uses the host-provided thread identifier. Tool arguments cannot select another working directory. `omo_read`, `omo_status` and `omo_role` are advertised as reads. Tools capable of mutation may require an approval even when inspecting state. An unattended client with approvals disabled can reject them. Use interactive review for initial setup. Do not change global approval policy to fix one denied call.

The project folder is the root of the current thread. Start at the intended repository root. Read only trusted project content, and keep confidential information out of plans, prompts for workers, evidence and notes. Project rules and notes are sent to the active model as context. The plugin never automatically imports conversations or OMO memory, reads provider credentials or calls an inference API. Skill-driven research and project commands use the host's available tools and permissions.

For an explicitly requested history lookup, the [session handoff skill](../plugins/oh-my-codex/skills/coding-agent-sessions/SKILL.md) includes an optional read-only JSONL reader for Codex and OMO. Supply a specific session directory. Results require an exact workspace match. Discovery checks up to 10,000 directory entries, four levels deep, and the newest 256 candidate files. The file cap is 128 MiB and the search budget is 256 MiB. The reader skips records over 2 MiB and clips returned messages at 2,048 characters. It cannot guarantee removal of personal information. No history is copied into plugin storage.

| Location                                                             | Contents                                                                                    |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `.oh-my-codex/plans`, `.oh-my-codex/drafts`, `.oh-my-codex/notepads` | Human-readable project plans, planning notes and execution context                          |
| `.oh-my-codex/boulder.json`, `.oh-my-codex/ulw-execute/ledger.jsonl` | Active plan and execution progress compatible with the Native layout                        |
| `.oh-my-codex/{runs,library,reviews,research}`                       | Run state, saved graphs, review rounds and claim ledgers                                    |
| `.oh-my-codex/ulw-loop/<thread>`, `.oh-my-codex/evidence`            | Durable goals, steering, revisions and QA captures                                          |
| `.oh-my-codex/init-deep.json`                                        | Optional guidance snapshot written by explicit inventory request                            |
| `PLUGIN_DATA/threads`, `PLUGIN_DATA/children`, `PLUGIN_DATA/advisor` | Codex workspace and child bindings, mode, check metadata, agent handles and last suggestion |
| `PLUGIN_DATA/memory`                                                 | Private, per-workspace Git history of plugin notes                                          |

`PLUGIN_DATA` is supplied by the plugin host. A child identified by its own thread id can inspect the bound project using status, workspace text reads, AST search and language tools. The child binding is read-only. Workflow changes and direct memory access remain with the lead. Named workers can receive explicitly scoped, relevant excerpts when enabled. Observed final worker stops and lead interrupts revoke these bindings. Tool visibility and approval are separate host decisions.

Notes use the real project path by default. The [memory guide](memory.md) covers verified Git worktrees, ranked retrieval, automatic learning, approvals and recovery. Default recall returns up to three excerpts. Forgetting a note removes it from the active index and retains Git history. No plugin note is staged in the project or pushed to a remote. The repository's [ignore list](../.gitignore) is an example for transient output. The plugin does not edit your projects' ignore files on install.

The [rules reader](../plugins/oh-my-codex/lib/rules.mjs) recognizes `CONTEXT.md` and `.oh-my-codex/rules/*.md` or `*.mdc`. Use frontmatter with `alwaysApply: true` or a simple `paths` or `globs` list such as `["src/**/*.ts"]`. Matching rules are supplied after the first observed change to a relevant path. Discovery is best effort: an unreadable rules directory is skipped, and matching stops at a fixed work budget, so a very large rule set may not match in full. Use the project's own `AGENTS.md` for instructions that must be known before any edit.

## Inspection and recovery

`npm run verify:installed` queries Codex's plugin, skill and hook catalogs and compares each bundled file with the local cache. `complete` confirms matching files, skill and hook names and declared MCP servers. `trusted` means all eight hooks are enabled and reviewed or managed. Use `npm run verify:installed -- --strict` to fail on missing trust. This inspection leaves trust untouched and starts no model turn. Check the running tools with `omo_status` and the onboarding skill in a new thread.

Add `--runtime` to ask Codex to initialize the enabled servers after checking the installation. The script checks the owning plugin, the reported name and version, capabilities and tool names. It never submits a remote query. A successful inspection outside a thread reports `initialized`. The [disposable host test](../test/codex-smoke.mjs) also checks the actual `connected` state within a running thread.

After an upgrade, run `npm run verify:installed -- --runtime --strict`. A conversation that was already open can keep an older server process even after a successful check. If a role lookup refers to a removed version under `plugins/cache`, an AST search reports a missing `sgconfig.yml`, or the six `lsp_*` tools are absent, review the updated hooks and start a **new thread**. There is no need to add an AST configuration file to your project for this test.

To check the active thread in a trusted clone of this repository, ask Codex to run these read-only operations without changing files or calling external services.

1. Call `omo_status` and confirm that the workspace is the clone.
2. Call `omo_role` with role `explore` and confirm that it returns the role instructions.
3. If ast-grep is installed, search for `sessionContext($$$ARGS)` in `plugins/oh-my-codex/bin/server.mjs` with language `javascript`. Expect one match.
4. With a JavaScript language server installed, call `lsp_symbols` with scope `document` on that file. Check for the `handle` function.

Run the following examples at the root of the plugin checkout. To inspect another project, change to its directory and invoke the absolute path to the checkout's `plugins/oh-my-codex/bin/omc.mjs` with Node.

```sh
npm run omc -- doctor
npm run omc -- help workflow
npm run omc -- status
npm run omc -- role '{"role":"explore"}'
npm run omc -- help task
```

The CLI accepts a JSON argument or `-` for JSON on stdin. Standalone calls use `CODEX_THREAD_ID` when available and otherwise the session `local`. They do not inherit Codex's live permission state or automatically bind a thread. Use the MCP tools inside Codex for workflow ownership, live plan review, notes and automatic continuation.

- **Tools missing or unbound** — Check Node on Codex's PATH, inspect `/hooks`, enable the plugin and start a fresh turn. Discover tools under `oh_my_codex`. On clients that cache local plugins, reinstall the updated checkout and review any changed hooks.
- **Interrupted run** — Inspect `omo_status` with the run's `key`, then `detail: "ledger"`. Pass `ledgerPage.nextBefore` as `before` to read older pages until the cursor is null. Account for live workers before retrying or transferring ownership. Use `omo_workflow` action `resume`, with `takeover: true` only after confirming the old lead has stopped. A paused or cancelled ledger cannot terminate running processes.
- **Plan drift or interrupted projection** — Read the live plan and run state together. Use action `sync` to repair an interrupted projection. Conflicting manual edits require reconciliation before a checkpoint can proceed. Keep one lead per plan.
- **Interrupted review** — Inspect `omo_plan` for the plan slug. Close a stranded launch without a receipt as inconclusive. A changed plan requires a fresh revision and reviewer. A real user decision is required to continue after five rounds.
- **Stale proof** — Rerun the affected check and replace the criterion proof. Output snapshots record content, type, executable bits and whether a path was absent. Final Ultrawork review rechecks earlier captures and outputs, including deletions. Claim a later task with the intended write paths before changing a checked output. If it takes over one file in a directory, the other files remain protected. Restore unintended changes or add a task to verify the intended revision.
- **Busy state** — Let the active writer finish. A lock whose writer process has exited, or an empty lock directory older than 30 seconds, is recovered automatically. If a lock stays busy with no writer running, remove only that lock directory. Preserve the plan, captures and ledgers.

To uninstall, use `codex plugin remove oh-my-codex@oh-my-codex`. Check `codex plugin marketplace list` before optionally removing the local marketplace. Project artifacts remain in their workspaces. Back up any local notes you want to keep before removing plugin data.
