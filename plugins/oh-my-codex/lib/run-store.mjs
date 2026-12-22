import { taskSuffix } from "./dispatch-name.mjs"
import { showWithdrawals } from "./decisions.mjs"
import { checkDelivery, deliveryView, operations, stages } from "./delivery.mjs"
import { nextStep } from "./recovery.mjs"
import { check, json, list, locked, now, slug, write } from "./storage.mjs"
import { poolPage } from "./pool.mjs"
import { teamPage, wait } from "./team.mjs"
import { graphCheck, readResult } from "./handoffs.mjs"
import { overlaps, ready, settle, validate } from "./graph.mjs"
import { planProjection } from "./plans.mjs"
import { expireCheckpoints, expired, mirrorLedger, withWriter } from "./execution.mjs"

const runs = ".oh-my-codex/runs"
export const library = ".oh-my-codex/library"
export const planDir = ".oh-my-codex/plans"
const runPath = (key) => `${runs}/${slug(key)}.json`
export const lock = ".oh-my-codex/write.lock"

// A CLI request inherits the host's revocations under both locks without
// acquiring the host's reviewer, decision or delivery credentials.
export function withRunWriter(ctx, action, work) {
  if (ctx.cliBinding) return withWriter(ctx.cliBinding, lock, action, (_, authorize) => work(ctx, authorize))
  return withWriter(ctx, lock, action, (live, authorize) => {
    const result = work(live, authorize)
    ctx.onSaved?.(result)
    return result
  })
}

export function getRun(root, key) {
  const run = json(root, runPath(key))
  if (!run) return null
  check(run.version === 1 && run.key === key && Array.isArray(run.ledger), "Invalid run or key case mismatch")
  validate(run.nodes)
  return run
}

// Called under the workspace lock before storing a new host reservation.
// A paused or cancelled run can still own a writer until the host stops it.
export function checkWriter(root, run, node) {
  if (!node.writes.length) return
  for (const key of list(root, runs, ".json")) {
    if (key === run.key) continue
    const other = getRun(root, key)
    for (const prior of other.nodes) {
      if (!prior.launch || prior.launch.terminal) continue
      check(
        !node.writes.some((p) => prior.writes.some((q) => overlaps(p, q))),
        "An unresolved worker in another run owns this write scope. Verify host termination before dispatch.",
      )
    }
  }
}

export const reviewPrefix = (run, node) => "verify_" + taskSuffix(run, node).split("_")[1] + "_"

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
        ...(run.goal?.independentReview || run.profile === "standard"
          ? { reviewPrefix: reviewPrefix(run, n) }
          : null),
        worker: n.worker ?? n.launch?.handle ?? job?.handle,
        launch: n.launch,
        cancelling: n.cancelling,
        dispatchStatus:
          n.delivery || n.launch?.confirmed || job?.confirmed
            ? "confirmed"
            : n.worker
              ? "assigned"
              : "claimed",
        attempt: n.attempt,
        decisionRevision: n.gate?.revision,
        criteria: run.pool ? undefined : n.criteria,
        expired: run.plan ? Boolean(expired(n)) : undefined,
        missing: n.criteria.flatMap((_, i) => (n.proofs[i]?.result === "pass" ? [] : [i + 1])),
      }
    })
  return {
    key: run.key,
    name: run.name,
    retiredAt: run.retiredAt,
    mode: run.mode,
    status: run.status,
    plan: run.plan,
    profile: run.profile,
    goal: run.goal,
    counts,
    decisions: run.nodes
      .filter((n) => n.gate && n.status === "pending")
      .map((n) => ({ id: n.id, status: n.gate.status })),
    pool: run.pool && { closed: run.pool.closed, capacity: Math.min(concurrency, run.pool.capacity) },
    ready: ready(run, concurrency).map((n) => n.id),
    running,
    ...(["paused", "cancelled"].includes(run.status) ||
    running.some((n) => n.launch?.revoked && !n.launch.terminal)
      ? {
          workersToStop: running.flatMap((n) =>
            n.worker && !n.launch?.terminal && (run.status !== "active" || n.launch?.revoked)
              ? [n.worker]
              : [],
          ),
        }
      : null),
    gaps: run.pool
      ? undefined
      : run.nodes
          .filter((n) => ["failed", "blocked"].includes(n.status))
          .map((n) => ({ id: n.id, reason: n.outcome })),
    updatedAt: run.updatedAt,
  }
}

// Use absolute event positions. While the lead is reading older pages, new
// checkpoints may arrive, so an offset measured from the tail is unstable.
function ledgerPage(ledger, args, dag) {
  const { before = ledger.length + 1, limit = dag?.history_default_limit ?? 50 } = args
  check(
    before <= ledger.length + 1 && limit <= (dag?.history_max_limit ?? 50),
    "Invalid ledger cursor or page limit",
  )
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

function recommendation(ctx, run, concurrency) {
  if (ctx.hostVeto || ctx.interrupted) return { hold: ctx.hostVeto ? "host veto" : "interrupted" }
  if (ctx.planOnly || ctx.permission === "plan") return { hold: "planning only" }
  try {
    return nextStep(ctx, run, concurrency)
  } catch {
    return { hold: "Cannot verify checkpoint" }
  }
}

function progress(ctx, run, result, concurrency) {
  const capacity = result.pool?.capacity ?? concurrency
  const byId = new Map(run.nodes.map((n) => [n.id, n]))
  const active = [],
    waiting = [],
    blocked = []
  for (const n of run.nodes) {
    const { id, status } = n
    if (status === "blocked" || status === "failed") {
      const reason = n.outcome || status
      blocked.push({ id, reason: reason.length > 200 ? reason.slice(0, 200) + "…" : reason })
    } else if (status === "running") {
      if (
        run.status !== "active" ||
        n.launch?.revoked ||
        n.launch?.terminal ||
        n.launch?.confirmed === false
      ) {
        const reason =
          n.cancelling && n.launch?.terminal && run.status === "active"
            ? "recheck cancel_task"
            : n.launch?.revoked && !n.launch.terminal
              ? "verify termination"
              : (n.launch?.status ?? run.status)
        waiting.push({ id, reason })
      } else active.push(id)
    } else if (status === "pending") {
      const dep = n.dependsOn.find((key) => {
        const prior = byId.get(key)
        return prior.unresolved || (prior.status !== "completed" && !(n.final && prior.status === "blocked"))
      })
      let reason
      if (run.status !== "active") reason = run.status
      else if (n.gate && n.gate.status !== "approved") reason = "decision " + n.gate.status
      else if (run.plan && expired(n)) reason = "expired checkpoint"
      else if (dep) reason = "dependency " + dep
      else if (result.ready.includes(id)) continue
      else reason = result.running.length + result.ready.length >= capacity ? "capacity" : "write scope"
      waiting.push({ id, reason })
    }
  }
  const { node, action, hold } = recommendation(ctx, run, concurrency)
  return {
    next: node ? { id: node.id, action } : { hold },
    capacity,
    active: active.slice(0, 5),
    waiting: waiting.slice(0, 5),
    blocked: blocked.slice(0, 5),
    truncated: active.length > 5 || waiting.length > 5 || blocked.length > 5,
  }
}

function handoffStep(ctx, run, concurrency, inspectEffect) {
  const { node, hold } = recommendation(ctx, run, concurrency)
  if (["host veto", "interrupted", "planning only"].includes(hold)) return { hold }
  if (inspectEffect) return { hold: "reconcile_delivery" }
  if (run.delivery && !["verified", "absent"].includes(run.delivery.stage)) {
    return { hold: run.delivery.stage }
  }
  if (!node) {
    if (hold === "awaiting input" && run.nodes.some((n) => n.status === "pending" && n.gate)) {
      return { hold: "decision" }
    }
    if (hold.startsWith("plan changed")) return { hold: "plan_changed" }
    if (hold.startsWith("expired checkpoint")) return { hold: "expired" }
    if (hold.startsWith("verify worker")) return { hold: "inspect_worker" }
    if (["awaiting a decision", "awaiting input", "no pool capacity", run.status].includes(hold)) {
      return { hold }
    }
    return { hold: "inspect_status" }
  }
  const row = run.nodes.indexOf(node) + 1
  if (node.status === "pending") return { action: node.gate ? "review_decision" : "check_readiness", row }
  if (node.cancelling && node.launch?.terminal) return { action: "confirm_cancellation", row }
  if (node.launch && !node.launch.terminal) return { action: "wait_for_worker", row }
  return { action: node.worker || node.launch ? "verify_results" : "check_claim", row }
}

// Reports may leave the workspace. Project strings, including keys and error messages, must stay local.
function report(ctx, args, settings) {
  check(args.key && Object.keys(args).length === 2, "Supply only a run key and report detail")
  try {
    const run = getRun(ctx.root, args.key)
    check(run && run.session === ctx.session, "Expected an owned run")
    showWithdrawals(ctx, run)
    checkDelivery(run)
    check(["active", "completed", "paused", "blocked", "cancelled"].includes(run.status), "Invalid status")
    const counts = { running: 0, pending: 0, blocked: 0, failed: 0, completed: 0, cancelled: 0 }
    for (const n of run.nodes) {
      check(typeof n.status === "string" && Object.hasOwn(counts, n.status), "Invalid task status")
      counts[n.status]++
    }
    let delivery = null
    if (run.delivery) {
      const { operation, stage } = run.delivery
      check(operations.includes(operation) && stages.includes(stage), "Invalid delivery")
      delivery = { operation, stage }
    }
    const summary = { report: args.detail, localOnly: true, status: run.status, counts, delivery }
    if (delivery) summary.deliverySource = "reported"
    if (args.detail === "feedback") {
      summary.diagnostics = {
        warnings: settings.warnings.length,
        unresolved: run.nodes.filter((n) => n.unresolved).length,
        expired: run.nodes.filter((n) => run.plan && ["pending", "running"].includes(n.status) && expired(n))
          .length,
        unconfirmed: run.nodes.filter((n) => n.status === "running" && !n.launch?.confirmed && !n.delivery)
          .length,
      }
    } else {
      summary.inspectEffect =
        run.delivery?.unresolved === true || ["pending", "unknown"].includes(delivery?.stage)
      summary.next = handoffStep(ctx, run, settings.concurrency, summary.inspectEffect)
    }
    return summary
  } catch (error) {
    throw new Error("Report unavailable. Check the run and its owner.", { cause: error })
  }
}

export function status(ctx, args, settings, signal) {
  const { root, session } = ctx
  check(args.timeoutMs === undefined || args.detail === "wait", "Use timeoutMs with wait")
  check(args.after === undefined || ["dag", "wait"].includes(args.detail), "Use after with dag or wait")
  if (args.detail === "result") {
    check(
      args.key && args.before === undefined && args.limit === undefined,
      "Supply the result key and use cursor for pages",
    )
    return locked(root, lock, () => {
      let run
      try {
        run = getRun(root, args.key)
      } catch (error) {
        if (ctx.child) throw new Error("Result unavailable", { cause: error })
        throw error
      }
      return readResult(ctx, run, args)
    })
  }
  if (ctx.child) {
    check(!Object.keys(args).length, "Workers may request only direct dependency results")
    return { workspace: root, thread: session }
  }
  if (args.detail === "notepad") {
    check(
      args.key && Object.keys(args).every((k) => ["detail", "key", "before", "limit"].includes(k)),
      "Supply a run key and optional notepad page",
    )
    const run = getRun(root, args.key)
    check(run?.session === session, "Expected an owned run")
    return ledgerPage(
      run.ledger.filter((entry) => entry.event === "note"),
      args,
      settings.taskLimits.dag,
    )
  }
  if (["handoff", "feedback"].includes(args.detail)) return report(ctx, args, settings)
  check(args.attempt === undefined && args.sha256 === undefined, "Use result detail with attempt and sha256")
  if (args.detail === "wait") return wait(ctx, args, settings.concurrency, signal, settings.taskLimits.wait)
  if (["dag", "team"].includes(args.detail)) return teamPage(ctx, args, settings.concurrency)
  if (["pool", "updates", "yield"].includes(args.detail)) {
    check(args.key && !args.id && args.before === undefined, "Supply the pool key and use cursor for pages")
    const run = getRun(root, args.key)
    check(run?.session === session, "Expected an owned pool")
    showWithdrawals(ctx, run)
    return poolPage(run, settings.concurrency, args)
  }
  check(args.cursor === undefined, "Use a cursor for pool or result pages")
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
    showWithdrawals(ctx, run)
    const result = { ...details(run, settings.concurrency, ctx), owned: run.session === session }
    if (result.owned) {
      result.delivery = deliveryView(ctx, run)
      result.progress = progress(ctx, run, result, settings.concurrency)
      if (result.delivery?.invalid) result.progress.next = { hold: "Inspect inconsistent delivery ledger" }
    } else if (args.id || args.detail === "ledger") {
      run.ledger = run.ledger.map((e) => (e.event === "delivery" ? { event: e.event, at: e.at } : e))
    }
    if (args.id) {
      result.task = findNode(run, args.id)
      if (run.mode === "graph" && result.task.worker) result.verification = graphCheck(ctx.model, "node")
      result.history = run.ledger.filter((event) => event.id === args.id).slice(-20)
    }
    if (args.detail === "ledger") Object.assign(result, ledgerPage(run.ledger, args, settings.taskLimits.dag))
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
        name: run.session === session ? run.name : undefined,
        retiredAt: run.retiredAt,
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

export function commit(ctx, run, recovery = false, beforeSave) {
  const render = planProjection(ctx.root, run, recovery)
  const mirrored = run.mirrored ?? 0
  if (run.plan) run.mirrored = run.ledger.length
  beforeSave?.()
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
