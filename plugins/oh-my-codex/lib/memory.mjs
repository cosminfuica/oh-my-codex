import { check, safePath, slug, stat, string } from "./storage.mjs"
import { memoryReads } from "./memory/schema.mjs"
import { scope } from "./memory/identity.mjs"
import { updateMemory } from "./memory/learning.mjs"
import { stale } from "./memory/note.mjs"
import { rank, similar } from "./memory/rank.mjs"
import { reviewQueue } from "./memory/review.mjs"
import { notes, repository } from "./memory/store.mjs"

function audit(ctx, all) {
  const cache = new Map()
  const expired = all.filter((note) => stale(ctx.root, note, cache)).map((n) => n.key)
  const related = []
  for (const [index, note] of all.entries()) {
    if (note.unsafe) continue
    for (const other of all.slice(index + 1)) {
      if (!other.unsafe && similar(note, other)) related.push([note.key, other.key])
      if (related.length === 25) break
    }
    if (related.length === 25) break
  }
  return {
    stale: expired,
    related,
    guidance:
      "Review related topics before consolidating. Recheck sources before refreshing stale notes. No notes changed.",
  }
}

export function memory(ctx, args, settings) {
  const { action } = args
  check(!ctx.memoryDisabled, "Memory disabled for this turn")
  const target = scope(ctx, settings, args.workspaceOnly)
  const policy = target.settings.memoryPolicy
  check(
    target.settings.memory && ctx.data,
    "Project memory is disabled or no plugin data directory is available",
  )
  if (!memoryReads.has(action)) {
    check(
      !args.workspaceOnly || ["remember", "forget", "accept", "reject"].includes(action),
      "Reflect in the current project scope",
    )
    return updateMemory(target, args)
  }
  const repo = repository(target, "tool")
  if (action === "history") {
    return {
      changes: repo?.head ? repo.git(["log", "-25", "--format=%h %cs %s", repo.head]).split("\n") : [],
    }
  }
  const all = notes(repo)
  switch (action) {
    case "status":
      return {
        active: all.length,
        pending: reviewQueue(target, repo).pending.length,
        learning: policy.learning,
        search: policy.search,
        recall: target.settings.recall,
        workerRecall: target.settings.recall && policy.workerRecall,
        maxItems: policy.maxItems,
        identity: target.shared ? "git" : "path",
        autoIdentity: policy.autoIdentity,
        legacyPathNotes: target.shared && Boolean(stat(safePath(ctx.data, "memory/" + ctx.project + ".git"))),
        repository: "memory/" + target.project + ".git",
      }
    case "audit":
      return audit(target, all)
    case "review":
      return {
        pending: reviewQueue(target, repo).pending.map((row) => {
          const current = all.find((n) => n.key === row.target)
          return {
            ...row,
            current: current?.unsafe ? undefined : current?.text,
            stale: stale(ctx.root, row.candidate),
          }
        }),
      }
    case "list":
      return {
        keys: all.map((n) => n.key),
        head: repo?.head,
        catalog: all
          .filter((n) => !n.unsafe)
          .map(({ key, kind, tags, pinned }) => ({ key, kind, tags, pinned })),
      }
    case "search":
      check(policy.search, "Project memory search is disabled")
      return { matches: rank(target, all, string(args.query, "query"), { limit: 10 }) }
    case "read": {
      const key = slug(args.key, "memory key")
      const note = all.find((n) => n.key === key)
      check(note, "Unknown memory key")
      check(!note.unsafe, "Note withheld. Check for credentials or transcripts outside the model.")
      return { ...note, stale: stale(target.root, note) }
    }
    default:
      throw new Error("Unknown memory action")
  }
}
