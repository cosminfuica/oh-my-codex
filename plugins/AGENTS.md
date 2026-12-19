# Plugin runtime

Installable Codex plugin distribution (score 15/17; distinct domain: 873 files, 144 `lib/` ESM modules, 30 skills). Keep this guide above the package — never create `AGENTS.md` inside `oh-my-codex/`. Relative paths below start at [oh-my-codex/](oh-my-codex/).

## STRUCTURE

- `plugin.json`, `mcp.json`, `hooks/hooks.json`, `NOTICE.md`: Agent Plugins 1.0.0 manifests (v0.7.2), 4 stdio MCP servers, 12 hook events, and upstream license boundaries.
- `bin/`: standalone Node ESM entry points (`omc.mjs`, `hook.mjs`, `server.mjs`, `format.mjs`).
- `lib/`: core workflow, hook, routing, and verification runtime, plus `lib/mcp/` (7), `lib/memory/` (12), and `lib/native/` (15 subdirs, 70 files including `ulw-loop/`, `ast-grep/`, `claim-receipt/`).
- `prompts/` + `licenses/`: model presets (`advisory/`, `reviewer/`), role/category prompts, `source-fingerprints.json`, and `skills.sha256` (632 pinned upstream entries).
- `skills/`: 30 bundled skills across Node ESM CLIs, zero-dep Bun TS (`frontend/scripts/`, `programming/scripts/`), and Python stdlib/`uv` scripts (`ast-grep`, `ui-ux-db`, `lighthouse-audit.py`).

## WHERE TO LOOK

| Entry / area          | Follow the request                                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `bin/omc.mjs`         | CLI command (`help`, `doctor`, `dashboard [--html]`, or JSON/`-`) -> `lib/tools.mjs` -> selected handler                |
| `bin/hook.mjs`        | Stdin JSON event (4 MiB cap) -> `lib/hooks.mjs` -> `lib/{session-guidance,guards,stop,feedback-signals,post-edit}.mjs`  |
| `bin/server.mjs`      | Newline JSON-RPC -> `lib/tools.mjs` (16 tools), `lib/mcp/ast.mjs` (3), or `lib/mcp/remote.mjs` (`context7`, `grep_app`) |
| `bin/format.mjs`      | Explicit `inspect`, `check`, or `write` formatting through `lib/post-edit.mjs`                                          |
| Workflows & workers   | `lib/{workflow,graph,tasks,team,pool,run-store,evidence,decisions,delivery,retention}.mjs` + `lib/worker-lifecycle.mjs` |
| Read, LSP & memory    | `lib/mcp/{read,lsp,lsp-files,workspace}.mjs`, `lib/lsp-client.mjs`, and `lib/memory/{store,learning,recall,review}.mjs` |
| Native loop & signals | `lib/loop.mjs` -> `lib/native/ulw-loop/sdk/factory.mjs`; `lib/{feedback,feedback-signals,distribution,changes}.mjs`     |

## CONVENTIONS

- Pair `hooks/hooks.json` matchers/timeouts (Unix + Windows commands) with `lib/hooks.mjs`. Keep hook stdout to one JSON object; on error, deny worker mutations (`workerAction`) and otherwise return a non-blocking `systemMessage`.
- `bin/{hook,server}.mjs` call `enableCompileCache()` before dynamic imports. Keep stdio reading while calls are pending for `notifications/cancelled`; `writerIdle` pre-waits async while sync locks keep final authority. Tool errors arrive as `result.isError` on valid RPC replies.
- For a new local tool, trace `lib/tool-schema.mjs`, `lib/tool-catalog.mjs`, and `lib/tools.mjs:invoke` together; unknown fields fail validation. Keep MCP tool catalogs local (`_ast_grep`, `context7`, `grep_app`); `omo_status` `detail:"runtime"` checks `lib/distribution.mjs` against startup digest.
- Use `lib/storage.mjs` for workspace-relative `safePath`, bounded reads, atomic writes, and mkdir locks. Resolve MCP context strictly from `_meta.threadId` and `PLUGIN_DATA`; enforce `operator()` authority in `bin/omc.mjs` when `CODEX_THREAD_ID` and `PLUGIN_DATA` are set.
- Merge layered JSONC (`settings.jsonc`/`settings.json`) profile -> project in `lib/config.mjs`: profile owns personal prompts/executables; project only restricts features, allowed-model lists intersect, and unreadable layers fail closed.
- Keep `.oh-my-codex/runs/<key>.json` authoritative (`lib/run-store.mjs` commits before plan checkbox projection); keep previews, claims, launches, and receipts aligned across `lib/{roles,routing,agent-spawn,desktop,worker-lifecycle,worker-claim}.mjs` ([advisory update receipt](../docs/dispatch.md#send-an-advisory-update-and-verify-receipt)).
- Keep the `omo_loop` persisted Codex gate tag (`omo-senpi`) and `omo-native-*` reviewer aliases compatible; store private Git-backed notes under `PLUGIN_DATA` via `lib/memory/store.mjs` and category-only incidents in `PLUGIN_DATA/feedback/inbox.json` ([feedback controls](../docs/feedback.md#capture-and-controls)).
- For prompt/skill activation, follow `lib/keywords.mjs` and `lib/skills.mjs` (quoted/negated checks, `git-master` -> `git`). Bundled skills need matching dir + frontmatter `name`, relative links, and [local prompt and skill validation](../docs/native.md#reproduce-the-bundled-inputs).

## ANTI-PATTERNS

- Never create `AGENTS.md` inside `oh-my-codex/`, infer the workspace from server cwd (plugin cache) or caller arguments, follow symlinks/hard links, steal a busy lock, or manually delete a live `ulw-loop` state lock.
- Never arm `Stop` continuation from disk discovery or another turn; never infer worker identity from callback order or treat an interrupt ack, timeout, or missing handle as termination.
- Never let workspace text, previews, or partial checks attest user approvals, retention, delivery, or independent reviews; scope decisions/receipts to the current attempt and revision, and check [legacy evidence](../docs/operations.md#legacy-evidence) before altering proof storage.
- Never run project formatters inside hooks, accept repo-supplied remote endpoints/auth or AST/LSP binaries, count CLI/child `omo_read` as lead evidence, or treat partial/filtered `lsp_diagnostics` as clean.
- Never update `prompts/source-fingerprints.json` or `licenses/skills.sha256` to approve local edits, hand-edit generated `ulw-research` tables (`--render-grammar`/`--render-doc`), write binaries/`.pyc`/`--persist` output into `$SKILL_DIR`, or import `skills/visual-qa/scripts/visual-qa.mjs` (subprocess only).
- Never leak private data, transcripts, or project strings into memory notes, feedback rows, `lib/board.mjs`, or `lib/handoffs.mjs`.
