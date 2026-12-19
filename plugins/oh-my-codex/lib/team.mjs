import { setTimeout as delay } from "node:timers/promises"
import { checkCurrentAttempts, checkWorkerResult, showWithdrawals } from "./decisions.mjs"
import { checkDelivery } from "./delivery.mjs"
import { currentLead } from "./execution.mjs"
import { ready, settle } from "./graph.mjs"
import { attemptEvents, boundedPage } from "./pool.mjs"
import { commit, details, findNode, getRun, log } from "./run-store.mjs"
import { check, json, sessionFile, string } from "./storage.mjs"

// An interrupt receipt only acknowledges the request. Match the private
// dispatch even for interrupted jobs, which can never authorize a retry.
function stopped(ctx, run, node) {
  const { id, attempt, worker } = node
  // A retry resets the node but keeps the previous attempt number until claim.
  const previous =
    node.status === "pending" &&
    attempt &&
    run.ledger.findLast((e) => e.id === id && e.attempt === attempt && e.launch)
  const launch = node.launch ?? previous?.launch
  if (!launch) {
    checkWorkerResult(ctx, run, node, "retry")
    check(!worker, "Cannot verify termination of a manually assigned worker")
    return true
  }
  const claimed = run.ledger.findLast((e) => e.event === "claimed" && e.id === id && e.attempt === attempt)
  const state = ctx.data && claimed && json(ctx.data, sessionFile(claimed.session))
  const jobs = state?.dispatches?.filter(
    (j) => j.tool === launch.tool || j.name === launch.name || (launch.child && j.worker === launch.child),
  )
  const job = jobs?.[0]
  check(
    ctx.hostBound &&
      state?.cwd === ctx.root &&
      state.session === launch.session &&
      claimed.session === launch.session &&
      claimed.dispatch === launch.name &&
      (previous ? launch.terminal : node.dispatchName === launch.name) &&
      jobs?.length === 1 &&
      job.claimed &&
      !job.conflict &&
      job.key === run.key &&
      job.id === id &&
      job.attempt === attempt &&
      job.tool === launch.tool &&
      launch.name === job.name &&
      job.handle === launch.handle &&
      (!worker || worker === job.handle) &&
      job.worker === launch.child &&
      Boolean(job.terminal) === launch.terminal,
    "Cannot verify current host assignment or termination",
  )
  return job.terminal === true
}

export function recordCancellation(run, { id, status, attempt }, summary) {
  // After reset the counter still belongs to the superseded claim.
  if (status === "pending" && attempt > 0) {
    log(run, "cancel-pending", { id, status: "cancelled", summary })
  } else {
    log(run, "cancel-task", { id, attempt, status: "cancelled", summary })
  }
}

export function cancelTask(ctx, run, args, concurrency, authorize) {
  const node = findNode(run, args.id)
  const { id, attempt } = node
  const reason = string(args.reason, "cancellation reason")
  check(run.mode === "graph", "Individual cancellation requires a graph")
  check(node.attempt === args.attempt && ["pending", "running"].includes(node.status), "Stale task attempt")
  const terminal = stopped(ctx, run, node)
  const status = terminal ? "cancelled" : "stopping"
  if (terminal || !node.cancelling) {
    if (node.launch) node.launch.revoked = true
    if (node.gate) node.gate.status = "revoked"
    if (terminal) {
      recordCancellation(run, node, reason)
      node.status = status
      node.outcome = reason
      delete node.cancelling
    } else {
      node.cancelling = true
      log(run, "stop-requested", { id, attempt, status, summary: reason })
    }
    settle(run)
    commit(ctx, run, false, authorize)
  }
  return {
    ...details(run, concurrency, ctx),
    cancellation: { id, attempt, status, target: terminal ? undefined : node.launch.handle },
  }
}

export function retire(ctx, run, concurrency, authorize) {
  check(run.session === ctx.session && run.mode === "graph", "Expected an owned graph")
  checkDelivery(run)
  check(!run.delivery?.unresolved && run.delivery?.stage !== "intent", "Reconcile delivery before retirement")
  check(
    (!run.pool || run.pool.closed) &&
      (["completed", "cancelled"].includes(run.status) ||
        (run.status === "blocked" && run.nodes.every((n) => !["running", "pending"].includes(n.status)))),
    "Close the pool and finish or cancel active work before retirement",
  )
  for (const n of run.nodes) {
    if (n.status === "running" || (n.launch && !n.launch.terminal)) {
      check(stopped(ctx, run, n), "Verify host termination before retirement")
    }
    if (run.status === "cancelled" && ["pending", "running"].includes(n.status)) {
      n.status = "cancelled"
      delete n.cancelling
    }
  }
  log(run, "retire", { status: run.status })
  run.retiredAt = run.updatedAt
  commit(ctx, run, false, authorize)
  return details(run, concurrency, ctx)
}

function summary(run, concurrency) {
  const { key, name, status, retiredAt, pool } = run
  const idle = !run.nodes.some(
    (n) =>
      (n.status === "running" && status !== "cancelled") ||
      ((n.launch || n.worker) && !n.launch?.terminal && n.status === "running"),
  )
  return {
    key,
    name,
    status,
    retiredAt,
    closed: pool?.closed,
    position: run.ledger.length,
    idle,
    ready: ready(run, concurrency).map((n) => n.id),
  }
}

function taskState(run, n) {
  const { id, role, category, attempt, worker, launch } = n
  const cancelled = run.status === "cancelled" && ["pending", "running"].includes(n.status)
  const stopping = cancelled ? !launch?.terminal && Boolean(launch || worker) : n.cancelling
  return {
    id,
    role,
    category,
    attempt,
    status: stopping ? "stopping" : cancelled ? "cancelled" : n.status,
    worker: worker ?? launch?.handle,
    confirmed: launch?.confirmed,
    host: launch?.status,
    terminal: launch?.terminal,
    decision: n.gate?.status,
    blockedBy: n.blockedBy,
  }
}

// Old attempts no longer have a node. Read their original claim and
// observations in ledger order, keeping repeated assignments in one row.
function members(run) {
  const nodes = new Map(run.nodes.map((n) => [n.id, n]))
  const rows = new Map()
  for (const e of attemptEvents(run)) {
    const { id, attempt } = e
    const key = id + "/" + attempt
    if (e.event === "claimed") {
      const { role, category } = nodes.get(id)
      rows.set(key, {
        id,
        attempt,
        role,
        category,
        dispatch: e.dispatch,
        model: e.model,
        effort: e.effort,
        status: "superseded",
      })
    }
    const row = rows.get(key)
    if (!row) continue
    if (e.event === "assign") row.worker = e.worker
    if (e.launch) {
      row.worker = e.launch.handle
      row.confirmed = e.launch.confirmed
      row.host = e.launch.status
      row.terminal = e.launch.terminal
    }
    if (row.status === "superseded" && ["complete", "fail", "block", "cancel-task"].includes(e.event)) {
      row.status = e.status
    }
  }
  for (const node of run.nodes) {
    const current = rows.get(node.id + "/" + node.attempt)
    if (current && node.dispatchName) Object.assign(current, taskState(run, node))
  }
  return [...rows.values()]
}

function changesSince(run, after) {
  const changes = run.ledger.slice(after)
  const ids = new Set(changes.map((e) => e.id))
  // Finishing a prerequisite changes downstream readiness without changing
  // the dependent's stored status or emitting an event under its id.
  const completed = new Set(changes.filter((e) => e.event === "complete").map((e) => e.id))
  if (completed.size) {
    for (const task of run.nodes) {
      if (task.dependsOn.some((id) => completed.has(id))) ids.add(task.id)
    }
  }
  return (id) => (id === undefined ? ids.size > 0 : ids.has(undefined) || ids.has(id))
}

function graphRows(run, after) {
  const changed = changesSince(run, after)
  const rows = []
  for (const n of run.nodes) {
    if (!changed(n.id)) continue
    const row = taskState(run, n)
    // A single fan-in may contain 1000 eighty-character keys.
    for (let i = 0; i === 0 || i < n.dependsOn.length; i += 128) {
      rows.push({ ...row, dependencyOffset: i, dependsOn: n.dependsOn.slice(i, i + 128) })
    }
  }
  return rows
}

function owned(ctx, args) {
  const run = getRun(ctx.root, args.key)
  check(run?.session === ctx.session, "Expected an owned run")
  checkCurrentAttempts(ctx, run)
  check((args.after ?? 0) <= run.ledger.length, "Invalid progress position")
  showWithdrawals(ctx, run)
  return run
}

export function teamPage(ctx, args, concurrency) {
  const { detail, cursor = 0, limit = 50, after = 0 } = args
  const run = owned(ctx, args)
  const team = detail === "team"
  check(!team || (run.mode === "graph" && args.after === undefined), "Expected a graph team without after")
  check(args.id === undefined && !args.before, "Use a cursor for pages")
  const revision = [run.key, detail, after, run.ledger.length].join("/")
  check(
    (!cursor || team || args.revision) && (args.revision ?? revision) === revision,
    "Stale page. Restart with the same after position",
  )
  const rows = team ? members(run) : graphRows(run, after)
  return {
    ...summary(run, concurrency),
    revision,
    ...boundedPage(rows, cursor, limit),
  }
}

export async function wait(ctx, args, concurrency, signal, bounds) {
  const { id, after, timeoutMs: requested = bounds?.default ?? 1000 } = args
  check(
    requested <= 30_000 && !args.before && args.cursor === undefined && !args.limit,
    "Wait up to 30000 ms without pagination",
  )
  const timeoutMs = requested && bounds ? Math.max(bounds.min, Math.min(requested, bounds.max)) : requested
  const end = performance.now() + timeoutMs
  for (;;) {
    signal?.throwIfAborted()
    const run = owned(currentLead(ctx, true), args)
    const result = summary(run, concurrency)
    const task = id === undefined ? undefined : taskState(run, findNode(run, id))
    const done =
      after !== undefined
        ? changesSince(run, after)(id)
        : task
          ? task.terminal || !["pending", "running", "stopping"].includes(task.status)
          : result.idle
    const remaining = end - performance.now()
    if (done || remaining <= 0) return { ...result, task, timedOut: !done, timeoutMs }
    await delay(Math.min(remaining, 100), undefined, { signal })
  }
}
