import { spawnSync } from "node:child_process"
import { config } from "./config.mjs"
import { check, childBinding, safePath, sessionContext, sessionFile, slug, stat, string } from "./storage.mjs"
import { canRun } from "./mcp/workspace.mjs"
import { memoryReads } from "./memory/schema.mjs"
import { scope } from "./memory/identity.mjs"
import { updateMemory } from "./memory/learning.mjs"
import { sensitive, stale } from "./memory/note.mjs"
import { rank, rebuild, similar } from "./memory/rank.mjs"
import { preview, expiredPreview, understand } from "./memory/onboarding.mjs"
import { exportNote } from "./memory/transfer.mjs"
import { walkthrough } from "./memory/walkthrough.mjs"
import { reviewQueue } from "./memory/review.mjs"
import { gitExecutable, notes, repository } from "./memory/store.mjs"

function audit(ctx, all) {
  const cache = new Map()
  const expired = all.filter((note) => stale(ctx.root, note, cache)).map((n) => n.key)
  const related = []
  for (const [index, note] of all.entries()) {
    if (note.unsafe) continue
    for (const other of all.slice(index + 1)) {
      if (!other.unsafe && similar(note, other)) related.push([note.key, other.key])
      if (related.length > 25) break
    }
    if (related.length > 25) break
  }
  return {
    stale: expired,
    related: related.slice(0, 25),
    truncated: related.length > 25,
    guidance:
      "Review related topics before consolidating. Recheck sources before refreshing stale notes. No notes changed.",
  }
}

// A CLI inside a known Codex thread inherits restrictions but never gains
// the authority to reflect or approve a proposal.
function active(ctx, write) {
  let bound = ctx
  if (!ctx.hostBound && ctx.data && process.env.CODEX_THREAD_ID === ctx.session) {
    check(!childBinding(ctx.data, ctx.session), "Only the lead may use private notes")
    if (stat(safePath(ctx.data, sessionFile(ctx.session)))) bound = sessionContext(ctx.data, ctx.session)
  }
  check(!bound.child && bound.root === ctx.root, "Wrong project or worker binding")
  const live = canRun(bound)
  check(!bound.memoryDisabled && !live?.memoryTurn?.disabled, "Memory disabled for this turn")
  check(!live || live.inputId === bound.inputId, "User request changed before memory operation")
  if (write && live) {
    check(
      !live.planOnly && !["plan", "read-only"].includes(live.permission),
      "OMO mutations are disabled in Codex Plan mode or read-only",
    )
    check(ctx.hostBound || !live.memoryTurn?.decision, "Use the bound Codex lead for memory decisions")
  }
  return live?.memoryTurn
}

export function memory(ctx, args, settings) {
  const { action } = args
  check(!args.candidates || action === "understand", "Use candidates only with understand")
  check(
    args.bundle === undefined || ["preview", "propose"].includes(action),
    "Only preview or propose a transfer",
  )
  check(!args.step || action === "onboard", "Use onboard to choose a step")
  if (action === "onboarding" || action === "onboard") {
    check(
      Object.keys(args).every((k) => k === "action" || k === "step"),
      "Unexpected onboarding field",
    )
  }
  const writing = !memoryReads.has(action)
  const turn = active(ctx, writing)
  const target = scope(ctx, settings, args.workspaceOnly)
  const policy = target.settings.memoryPolicy
  if (action === "readiness") {
    const enabled = Boolean(target.settings.memory && policy.valid !== false)
    const executable = gitExecutable(ctx.root)
    const probe =
      executable &&
      spawnSync(executable, ["--version"], {
        timeout: 1500,
        killSignal: "SIGKILL",
        maxBuffer: 4096,
        encoding: "utf8",
      })
    const git = probe?.status === 0 && /^git version \d+\./.test(probe.stdout)
    const storage = Boolean(ctx.data && stat(ctx.data)?.isDirectory())
    const setup = enabled && storage && !target.settings.disabledSkills.includes("onboarding")
    return {
      ready: enabled && git && storage,
      enabled,
      git,
      storage,
      activeLead: Boolean(ctx.hostBound && turn),
      identity: target.shared ? "git" : "path",
      background: false,
      sync: false,
      guidance: [
        "No files selected or notes opened.",
        setup && "For an optional walkthrough send onboarding start. Check progress with action onboarding.",
        enabled &&
          storage &&
          "In a Codex lead turn send preview memory <relative project file> to start. Stop before proposing to cancel.",
        "No automatic history or personal profile import.",
      ]
        .filter(Boolean)
        .join(" "),
    }
  }
  check(
    target.settings.memory && ctx.data,
    "Project memory is disabled or no plugin data directory is available",
  )
  if (
    writing ||
    ["health", "preview", "understand", "rebuild", "onboarding", "export", "browse"].includes(action)
  ) {
    check(policy.valid !== false, "Memory disabled until privacy settings are valid")
  }
  // Git can outlive a policy change or a host interruption. Check again
  // before returning private data or advancing the private branch.
  target.guard = (note) => {
    const live = active(ctx, writing)
    const fresh = scope(ctx, config(ctx.root, ctx.home, ctx.model), args.workspaceOnly)
    check(
      fresh.settings.memory &&
        (!["onboard", "understand"].includes(action) ||
          !fresh.settings.disabledSkills.includes("onboarding")) &&
        target.project === fresh.project &&
        target.stamp === fresh.stamp &&
        fresh.settings.recall === target.settings.recall &&
        JSON.stringify(fresh.settings.memoryPolicy) === JSON.stringify(policy) &&
        live?.decision === turn?.decision &&
        live?.selected === turn?.selected,
      "Memory disabled or project, policy or user decision changed. Retry in the active turn.",
    )
    if (note) check(!stale(ctx.root, note), "Stale memory source. Recheck before writing.")
  }
  if (writing) {
    check(
      !args.workspaceOnly || ["remember", "forget", "accept", "reject"].includes(action),
      "Reflect in the current project scope",
    )
    return updateMemory(target, args)
  }
  const result = inspect(ctx, target, args, turn)
  target.guard()
  return result
}

function history(repo, key) {
  if (!repo?.head) return []
  const path = key === undefined ? [] : ["--", slug(key, "memory key") + ".md"]
  const output = repo.git(["log", "-25", "--format=%h %cs %s", repo.head, ...path])
  return output ? output.split("\n") : []
}

function browse(ctx, repo, all, key) {
  const groups = { approved: [], manual: [], verified: [], legacy: [], stale: [] }
  const cache = new Map()
  for (const note of all) {
    if (note.unsafe || (key !== undefined && note.key !== key)) continue
    groups[stale(ctx.root, note, cache) ? "stale" : note.origin].push(note.key)
  }
  const pending = reviewQueue(ctx, repo)
    .pending.filter((r) => key === undefined || r.target === key)
    .map((row) => ({
      id: row.id,
      key: row.target,
      stale: stale(ctx.root, row.candidate, cache) || expiredPreview({ ctx, repo }, row),
    }))
  return {
    ...groups,
    pending,
    recent: history(repo, key).filter(
      (line) => /^[a-f0-9]+ [0-9-]+ (?:remember|forget) [a-zA-Z0-9._-]+$/.test(line) && !sensitive(line),
    ),
    guidance:
      "Use browse with key to narrow the collection. Open a current or stale key with read, compare one pending id with review, or use history with key for its last 25 revisions. Historical and pending text stays out of recall.",
  }
}

function inspect(ctx, target, args, turn) {
  const { action } = args
  const policy = target.settings.memoryPolicy
  if (["preview", "understand", "health", "rebuild", "export", "browse"].includes(action)) {
    check(ctx.hostBound && turn, "An active Codex lead turn is required")
  }
  if (action === "onboarding") return walkthrough(target)
  let repo = repository(target, "tool")
  if (action === "history") {
    return {
      changes: history(repo, args.key),
    }
  }
  let all = notes(repo)
  // Reopen once if a writer advanced main during the batch. Catalog, metadata
  // and excerpts must all belong to the same committed tree.
  if (repo && repo.changed()) {
    repo = repository(target, "tool")
    all = notes(repo)
    check(repo && !repo.changed(), "Memory changed during read. Retry in the active turn.")
  }
  if (args.kind && ["list", "search"].includes(action)) all = all.filter((n) => n.kind === args.kind)
  switch (action) {
    case "understand":
      return understand({ ctx: target, repo, all }, args, turn)
    case "browse":
      return browse(target, repo, all, args.key)
    case "export":
      return exportNote(target, all, args, turn)
    case "preview":
      return preview({ ctx: target, repo, all }, args, turn)
    case "rebuild":
      return rebuild(target, all)
    case "health":
      return {
        head: repo?.head,
        active: all.length,
        pending: reviewQueue(target, repo).pending.length,
        ...audit(target, all),
      }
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
        pending: reviewQueue(target, repo)
          .pending.filter((r) => args.id === undefined || r.id === args.id)
          .map((row) => {
            const current = all.find((n) => n.key === row.target)
            return {
              ...row,
              current: current?.unsafe ? undefined : current?.text,
              stale: stale(ctx.root, row.candidate) || expiredPreview({ ctx: target, repo }, row),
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
