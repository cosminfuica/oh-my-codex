import { str, many, oneOf, bool, number, tool } from "../tool-schema.mjs"

export const memoryReads = new Set(["status", "audit", "review", "search", "list", "read", "history"])

export const memoryTool = tool(
  "memory",
  "Private project notes. Search or list topics before writing. Use remember for explicit requests and reflect only after verified work (action alone skips). Review pending changes and wait for the user's exact approve memory <id> or reject memory <id> before accept or reject. Never save private data, transcripts or logs. Forget retains Git history.",
  {
    action: oneOf(
      "list",
      "read",
      "remember",
      "forget",
      "history",
      "search",
      "status",
      "audit",
      "reflect",
      "review",
      "accept",
      "reject",
    ),
    key: str("Note slug"),
    text: str("Durable project fact and check. One paragraph up to 900 characters for reflection."),
    query: str("Search terms"),
    id: str("Pending review id"),
    kind: oneOf("fact", "lesson", "decision", "agreement"),
    tags: many("Up to 12 related terms or aliases for local retrieval"),
    workers: many(
      "Explicit recipients for relevant worker excerpts, e.g. explore, category:deep or *. Default lead only.",
    ),
    sources: many("Up to 4 relative project files to fingerprint for staleness"),
    pinned: bool,
    ttlDays: number("Optional lifetime of 1–3650 days"),
    conflictsWith: str("Key of an existing topic that needs review"),
    workspaceOnly: { ...bool, description: "Address legacy notes private to this exact worktree path" },
  },
  ["action"],
)
