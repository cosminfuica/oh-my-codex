import { check, json, list, now, slug, write } from "./storage.mjs"
import { graphCheck } from "./handoffs.mjs"
import { ready, settle, validate } from "./graph.mjs"
import { planProjection } from "./plans.mjs"
import { expireCheckpoints, expired, mirrorLedger } from "./execution.mjs"

const runs = ".oh-my-codex/runs"
export const library = ".oh-my-codex/library"
export const planDir = ".oh-my-codex/plans"
const runPath = (key) => `${runs}/${slug(key)}.json`
export const lock = ".oh-my-codex/write.lock"

export function getRun(root, key) {
  const run = json(root, runPath(key))
  if (!run) return null
  check(run.version === 1 && run.key === key && Array.isArray(run.ledger), "Invalid run or key case mismatch")
  validate(run.nodes)
  return run
}

export function details(run, concurrency, ctx) {
  const counts = {}
  for (const n of run.nodes) counts[n.status] = (counts[n.status] ?? 0) + 1
  const running = run.nodes
    .filter((n) => n.status === "running")
    .map((n) => {
      const job =
        n.dispatchName &&
        ctx?.dispatches?.findLast((r) => r.name === n.dispatchName && r.claimed && r.at >= n.claimedAt)
      return {
        id: n.id,
        worker: n.worker ?? job?.handle,
        dispatchStatus: n.delivery || job?.confirmed ? "confirmed" : n.worker ? "assigned" : "claimed",
        attempt: n.attempt,
        criteria: n.criteria,
        expired: run.plan ? Boolean(expired(n)) : undefined,
        missing: n.criteria.flatMap((_, i) => (n.proofs[i]?.result === "pass" ? [] : [i + 1])),
      }
    })
  return {
    key: run.key,
    name: run.name,
    mode: run.mode,
    status: run.status,
    plan: run.plan,
    profile: run.profile,
    goal: run.goal,
    counts,
    ready: ready(run, concurrency).map((n) => n.id),
    running,
    ...(["paused", "cancelled"].includes(run.status)
      ? { workersToStop: running.flatMap((n) => (n.worker ? [n.worker] : [])) }
      : null),
    gaps: run.nodes
      .filter((n) => ["failed", "blocked"].includes(n.status))
      .map((n) => ({ id: n.id, reason: n.outcome })),
    updatedAt: run.updatedAt,
  }
}

// Use absolute event positions. While the lead is reading older pages, new
// checkpoints may arrive, so an offset measured from the tail is unstable.
function ledgerPage(ledger, { before = ledger.length + 1, limit = 50 }) {
  check(before <= ledger.length + 1 && limit <= 50, "Invalid ledger cursor or page limit")
  const end = before - 1
  let start = end,
    bytes = 0
  while (start && end - start < limit) {
    bytes += Buffer.byteLength(JSON.stringify(ledger[start - 1]))
    if (start < end && bytes > 48_000) break
    start--
  }
  return {
    ledger: ledger.slice(start, end),
    ledgerPage: {
      first: start < end ? start + 1 : null,
      last: end || null,
      total: ledger.length,
      nextBefore: start > 0 ? start + 1 : null,
    },
  }
}

export function status(ctx, args, settings) {
  const { root, session } = ctx
  if (args.detail === "workers") {
    check(
      !args.key && !args.id && !args.before && !args.limit,
      "Worker status is scoped to the current thread",
    )
    return { workers: ctx.dispatches ?? [], warnings: settings.warnings }
  }
  check(
    (args.before === undefined && args.limit === undefined) || (args.detail === "ledger" && args.key),
    "Pagination requires a run key and ledger detail",
  )
  if (args.key) {
    const run = getRun(root, args.key)
    check(run, "Unknown run")
    const result = { ...details(run, settings.concurrency, ctx), owned: run.session === session }
    if (args.id) {
      result.task = findNode(run, args.id)
      if (run.mode === "graph" && result.task.worker) result.verification = graphCheck(ctx.model, "node")
      result.history = run.ledger.filter((event) => event.id === args.id).slice(-20)
    }
    if (args.detail === "ledger") Object.assign(result, ledgerPage(run.ledger, args))
    if (args.detail === "nodes") result.nodes = run.nodes
    return result
  }
  const workflows = []
  const warnings = [...settings.warnings]
  for (const key of list(root, runs, ".json")) {
    try {
      const run = getRun(root, key)
      workflows.push({
        key,
        mode: run.mode,
        status: run.status,
        owned: run.session === session,
        updatedAt: run.updatedAt,
        plan: run.plan,
      })
    } catch (error) {
      warnings.push(`${key}: ${error.message}`)
    }
  }
  return {
    workspace: root,
    thread: session,
    plans: list(root, planDir, ".md"),
    saved: list(root, library, ".json"),
    runs: workflows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    warnings,
  }
}

export function log(run, event, fields = {}) {
  run.updatedAt = now()
  run.ledger.push({ event, at: run.updatedAt, session: run.session, ...fields })
}

export function commit(ctx, run, recovery = false) {
  const render = planProjection(ctx.root, run, recovery)
  const mirrored = run.mirrored ?? 0
  if (run.plan) run.mirrored = run.ledger.length
  write(ctx.root, runPath(run.key), run)
  try {
    render()
    if (run.plan) mirrorLedger(ctx.root, { ...run, mirrored }, recovery)
  } catch (error) {
    throw new Error(
      `Saved run ${run.key}. Plan mirror failed (${error.message}). Check state and use workflow sync to repair.`,
      { cause: error },
    )
  }
}

export function enforceExpiry(ctx, run) {
  const before = run.ledger.length
  expireCheckpoints(run)
  if (before === run.ledger.length) return
  settle(run)
  commit(ctx, run)
  throw new Error(
    "Four-hour checkpoint limit reached. Inspect gaps and stop the expired workers before continuing.",
  )
}

export function findNode(run, id) {
  const node = run.nodes.find((n) => n.id === id)
  check(node, `Unknown task: ${id}`)
  return node
}
