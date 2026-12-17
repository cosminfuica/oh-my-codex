# Plugin runtime

This scope covers the installable Codex plugin (inventory score 10 for `plugins/`).
Keep this guide above the package so it stays out of the installation. Paths below
start at [oh-my-codex/](oh-my-codex/).

## Where to look

| Entry            | Follow the request                                                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------------- |
| `bin/omc.mjs`    | CLI command or JSON on stdin with `-` → `lib/tools.mjs` → the selected handler                            |
| `bin/hook.mjs`   | One JSON event → `lib/hooks.mjs` → `lib/session-guidance.mjs`, `lib/guards.mjs` or post-tool feedback     |
| `bin/server.mjs` | Newline-delimited JSON-RPC → local catalog or `lib/mcp/{ast,remote}.mjs` according to the server argument |
| `bin/format.mjs` | Explicit inspection, check or write through `lib/post-edit.mjs`                                           |

## Changing a contract

- Pair the event matchers in `hooks/hooks.json` with the handler. Keep hook stdout to one JSON
  response. Malformed input returns a non-blocking system message.
- For a new local tool, trace `lib/tool-schema.mjs`, `lib/tool-catalog.mjs` and `invoke` together.
  Unknown fields fail validation. Language tools come from `lib/mcp/lsp.mjs`.
- Keep server discovery local. Preserve cancellation by allowing the stdio loop to read more
  lines while a call is pending. A tool failure can arrive as `result.isError` on a valid RPC reply.
- For prompt activation, follow `lib/keywords.mjs` and `lib/skills.mjs`. Check quoted, negated
  and maintenance requests. Bundled skills require a matching directory and frontmatter name.
  Keep references relative and validate [local prompt and skill changes](../docs/native.md#reproduce-the-bundled-inputs).
  Never update historical source fingerprints to approve a new prompt.
- For routing, keep previews, claims and launches consistent across `lib/roles.mjs`,
  `lib/routing.mjs`, `lib/agent-spawn.mjs` and `lib/desktop.mjs`. A claim reserves work.
  Match the actual launch and delivery receipt. For a pool update verify the separate
  [worker acknowledgment and result](../docs/dispatch.md#send-an-advisory-update-and-verify-receipt).

## State and failure boundaries

- Use `lib/storage.mjs` for workspace-relative paths, bounded reads, atomic writes and locks.
  Reject linked paths and preserve corrupt state for diagnosis. Never steal a busy lock.
- Resolve local MCP context from the host's `_meta.threadId` and `PLUGIN_DATA` binding.
  The server can start in a cache directory. Never infer the project from that directory or tool input.
- Keep personal prompts and executable overrides in the profile layer. A project may restrict
  features. Respect opt-outs when merging settings in `lib/config.mjs`.
- Follow `lib/workflow.mjs` → `lib/graph.mjs` → `lib/tasks.mjs` for transitions. Preserve session
  ownership and attempt checks. `lib/evidence.mjs` rechecks the HEAD tree, outputs and artifacts.
  `lib/run-store.mjs` saves the run before updating plan projections.
- Keep decisions and reviewer receipts scoped to the current attempt and revision.
  Check [legacy evidence](../docs/operations.md#legacy-evidence) before changing proof storage.
  Preserve the separation between compaction events and context restored on `SessionStart`.
- The Codex goal loop has its own thread state and `ok` result in `lib/loop.mjs`. Keep saved
  ledger identities compatible. Keep private Git-backed notes under plugin data through `lib/memory/store.mjs`.
