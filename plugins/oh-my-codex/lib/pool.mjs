import { randomUUID } from "node:crypto"
import { check, digest, locked, string } from "./storage.mjs"
import { commit, getRun, lock, log } from "./run-store.mjs"
import { hostFailure, targetJob } from "./worker-lifecycle.mjs"
import { verifierRoles } from "./roles.mjs"
import { ready } from "./graph.mjs"

// 0.6.6 logged a pending cancellation with the last claim's number.
// Retry and takeover clear its dispatch until a new claim increments it.
export function* attemptEvents(run) {
  const reset = new Map()
  for (const n of run.nodes) {
    if (n.status === "cancelled" && n.attempt && !n.dispatchName) reset.set(n.id, n.attempt)
  }
  for (const entry of run.ledger) {
    if (entry.event === "cancel-task" && reset.get(entry.id) === entry.attempt) continue
    yield entry
  }
}

function terminalAttempts(run) {
  const rows = new Map()
  const live = new Set()
  let cancelled = false
  for (const entry of attemptEvents(run)) {
    const { event, id, attempt } = entry
    if (event === "cancel") cancelled = true
    const key = id + "/" + attempt
    // Retry keeps the last attempt number until a new claim. Cancelling
    // that pending task cannot replace or repeat the previous result.
    if (rows.has(key)) continue
    // Older runs logged cancellation before the host stopped. Preserve the
    // order of visible results even when a stop arrives on a later page.
    if (event === "worker" && !entry.launch.terminal) live.add(key)
    if (event === "worker-terminal" && entry.launch.terminal) {
      live.delete(key)
      if (cancelled) rows.set(key, { id, attempt, status: "cancelled" })
    } else if (["complete", "fail", "block", "cancel-task"].includes(event)) {
      if (event === "cancel-task" && live.has(key)) continue
      rows.set(key, entry)
    }
  }
  return [...rows.values()]
}

// Poll by absolute offsets. New attempts append results instead of replacing
// an earlier failure, even when tasks finish out of declaration order.
export function poolPage(run, concurrency, { detail, cursor = 0, limit = 50 }) {
  check(run.pool, "Expected a pool run")
  const rows = detail === "yield" ? terminalAttempts(run) : detail === "updates" ? updates(run) : run.nodes
  const page = boundedPage(rows, cursor, limit, (row) => {
    const { id, attempt, status } = row
    return detail === "yield"
      ? { id, attempt, status, outcome: row.summary, sha256: row.resultHash, untrusted: true }
      : detail === "updates"
        ? row
        : inspect(run, row)
  })
  return {
    key: run.key,
    status: run.status,
    closed: run.pool.closed,
    capacity: Math.min(concurrency, run.pool.capacity),
    ready: ready(run, concurrency).map((n) => n.id),
    ...page,
  }
}

export function boundedPage(rows, cursor, limit, project = (row) => row) {
  check(cursor <= rows.length && limit <= 50, "Invalid cursor or page limit")
  const items = []
  let bytes = 0
  for (const row of rows.slice(cursor, cursor + limit)) {
    const item = project(row)
    bytes += Buffer.byteLength(JSON.stringify(item))
    if (bytes > 45_000) break
    items.push(item)
  }
  check(items.length || cursor === rows.length, "Item exceeds the page budget")
  const end = cursor + items.length
  return { items, total: rows.length, nextCursor: end < rows.length ? end : null }
}

export function taskStatus(run, node) {
  if (run.status === "cancelled" && ["pending", "running"].includes(node.status)) {
    return (node.launch || node.worker) && !node.launch?.terminal ? "stopping" : "cancelled"
  }
  return node.cancelling ? "stopping" : node.status
}

function inspect(run, node) {
  const { id, attempt, launch, worker } = node
  return {
    id,
    attempt,
    status: taskStatus(run, node),
    worker: worker ?? launch?.handle,
    termination: launch?.terminal ? "stopped" : launch || worker ? "unknown" : "not-started",
    host: launch?.status,
    error: launch?.reason ?? node.blockedBy,
    sha256: node.resultHash,
  }
}

function active(node, worker, waitingForHost = false) {
  const launch = node?.launch
  return (
    launch?.confirmed &&
    ((node.status === "running" && launch.status === "running" && !launch.terminal) ||
      (waitingForHost && launch.status === "stopped" && launch.terminal)) &&
    !launch.revoked &&
    node.worker === worker &&
    launch.handle === worker
  )
}

export function prepareUpdate(ctx, run, node, args) {
  const worker = string(args.worker, "worker", 128)
  const ttl = args.ttl ?? 300
  check(
    run.pool &&
      ctx.hostBound &&
      !ctx.interrupted &&
      !verifierRoles.has(node.role) &&
      active(node, worker) &&
      ctx.dispatches?.some(
        (j) =>
          j.tool === node.launch.tool &&
          j.name === node.dispatchName &&
          j.worker === node.launch.child &&
          j.handle === worker &&
          j.confirmed &&
          !j.failure &&
          !j.revoked &&
          !j.terminal,
      ),
    "Undelivered update. Assign a confirmed live pool worker first",
  )
  check(ttl <= 86_400, "Update ttl cannot exceed one day")
  const token = randomUUID()
  const message =
    string(args.message, "update") +
    "\nIf received, include this exact line in your final report:\nOMO ACK " +
    token
  const update = {
    id: node.id,
    attempt: node.attempt,
    worker,
    token,
    sha256: digest(message),
    expiresAt: Date.now() + 1000 * ttl,
  }
  log(run, "update", update)
  return { send: { target: worker, message }, update: { ...update, status: "pending", delivered: false } }
}

function updates(run, waitingForHost = false) {
  const table = new Map()
  for (const entry of run.ledger) {
    if (entry.event === "update") table.set(entry.token, { ...entry, status: "pending" })
    if (entry.event === "update-status") {
      Object.assign(table.get(entry.token), {
        status: entry.status,
        tool: entry.tool,
        transport: entry.transport,
      })
    }
  }
  const nodes = new Map(run.nodes.map((n) => [n.id, n]))
  for (const row of table.values()) {
    const n = nodes.get(row.id)
    row.delivered = row.status === "acknowledged"
    if (row.delivered || row.status === "failed") continue
    if (row.expiresAt <= Date.now()) row.status = "expired"
    else if (
      ["paused", "cancelled"].includes(run.status) ||
      n?.attempt !== row.attempt ||
      !active(n, row.worker, waitingForHost || row.status === "received")
    ) {
      row.status = "undelivered"
    }
  }
  return [...table.values()]
}

const send = /^(?:(?:collaboration|multi_agent_v1)(?:[.:/]|__)?)?send_message$/

function sendResult(event) {
  if (hostFailure(event)) return "failed"
  let response = event.tool_response
  // Codex 0.178 emits an empty completion for collaboration sends, with no queue receipt.
  if (response === "" && event.tool_name === "collaborationsend_message") return "awaiting-ack"
  if (typeof response === "string") {
    try {
      response = JSON.parse(response)
    } catch {
      return "failed"
    }
  }
  return response?.ok === true && Object.keys(response).length === 1 ? "accepted" : "failed"
}

// A host queue receipt is not a worker acknowledgment. Require both callbacks
// for the exact outgoing payload and the assigned child's final receipt line.
export function observeUpdate(state, event) {
  const stop = event.hook_event_name === "SubagentStop"
  const post = event.hook_event_name === "PostToolUse"
  if (
    stop &&
    !(typeof event.last_assistant_message === "string" && event.last_assistant_message.includes("OMO ACK "))
  ) {
    return
  }
  const input = event.tool_input
  const tool = event.tool_use_id
  if (
    state.interrupted ||
    (!stop && (event.agent_id || !send.test(event.tool_name) || !tool || typeof input?.message !== "string"))
  ) {
    return
  }
  const job = targetJob(state, stop ? event.agent_id : input?.target)
  if (
    !job?.claimed ||
    !job.confirmed ||
    (job.terminal && !((post || stop) && job.status === "stopped")) ||
    job.revoked ||
    job.failure ||
    (stop ? job.worker !== event.agent_id : job.handle !== input.target)
  ) {
    return
  }
  locked(state.cwd, lock, () => {
    const run = getRun(state.cwd, job.key)
    if (!run?.pool || run.session !== state.session || ["paused", "cancelled"].includes(run.status)) return
    const node = run.nodes.find((n) => n.id === job.id && n.attempt === job.attempt)
    if (
      !active(node, job.handle, post || stop) ||
      node.launch.tool !== job.tool ||
      node.launch.child !== job.worker
    ) {
      return
    }
    const before = run.ledger.length
    const lines = stop ? new Set(event.last_assistant_message?.split(/\r?\n/)) : null
    const sha256 = stop ? null : digest(input.message)
    for (const row of updates(run, post || stop)) {
      if (row.id !== node.id || row.attempt !== node.attempt || row.worker !== job.handle) continue
      let status
      if (stop) {
        if (
          !["sending", "accepted", "awaiting-ack"].includes(row.status) ||
          !lines.has("OMO ACK " + row.token)
        ) {
          continue
        }
        status = row.status === "sending" ? "received" : "acknowledged"
      } else if (row.sha256 !== sha256) continue
      else if (event.hook_event_name === "PreToolUse" && row.status === "pending") status = "sending"
      else if (
        post &&
        ["sending", "received"].includes(row.status) &&
        row.tool === tool &&
        row.transport === event.tool_name
      ) {
        status = sendResult(event)
        if (status !== "failed" && row.status === "received") status = "acknowledged"
      } else continue
      log(run, "update-status", {
        id: node.id,
        attempt: node.attempt,
        token: row.token,
        status,
        tool: row.tool ?? tool,
        transport: row.transport ?? event.tool_name,
      })
    }
    if (before !== run.ledger.length) commit({ root: state.cwd }, run)
  })
}
