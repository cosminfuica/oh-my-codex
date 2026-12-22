import { expired } from "./execution.mjs"
import { liveClaim } from "./worker-claim.mjs"
import { check, digest, locked, pendingResult, resumeChild, retain } from "./storage.mjs"
import { checkWriter, commit, getRun, lock, log } from "./run-store.mjs"

// Only structured, explicit host errors qualify. Neither a timeout nor the
// absence of a handle establishes that no worker was started.
const transient = new Set(["server_overloaded", "rate_limit_exceeded", "service_unavailable"])
const denied = new Set(["permission_denied", "user_denied", "policy_refusal", "model_not_allowed"])
const interrupted = new Set(["interrupted", "shutdown", "cancelled", "canceled", "aborted"])

const refusal = /\b(?:user (?:denied|refused)|policy refusal|permission denied)\b/i

// A worker can quote the expected output of a negative test. Keep checking
// the rest of the report, and never apply this exception to host errors.
function workerRefused(message) {
  if (!message) return false
  const text = String(message ?? "")
  for (const { 0: phrase, index } of text.matchAll(new RegExp(refusal, "gi"))) {
    const end = index + phrase.length
    if (!['""', "''", "“”", "‘’", "``"].includes(text[index - 1] + text[end])) return true
    const before = text.slice(Math.max(0, index - 32), index - 1)
    const after = text.slice(end + 1)
    if (!/\b(?:string|literal|expected)\s+$/i.test(before) && !/^\s+as expected\b/i.test(after)) return true
  }
  return false
}

export function hostFailure(response) {
  if (!response) return { status: "unverifiable", reason: "Missing host response" }
  const signals = [response, response.error].filter(Boolean)
  if (
    signals.some((r) => interrupted.has(r.status) || r.cancelled || r.canceled || r.interrupted || r.aborted)
  ) {
    return { status: "interrupted", reason: "Host interruption or cancellation" }
  }
  if (
    signals.some(
      (r) =>
        r.denied ||
        r.refused ||
        ["denied", "refused"].includes(r.status) ||
        denied.has(r.code) ||
        refusal.test(typeof r === "string" ? r : r.message),
    ) ||
    workerRefused(response.last_assistant_message)
  ) {
    return { status: "denied", reason: "Host or worker reported denial" }
  }
  const code = response.error?.code ?? response.code
  if (
    transient.has(code) &&
    signals.every(
      (r) =>
        typeof r === "object" &&
        (!r.code || r.code === code) &&
        !r.ok &&
        !r.success &&
        !r.timed_out &&
        (!r.status || r.status === "failed"),
    )
  ) {
    return { status: "failed", reason: code, technical: true }
  }
  if (
    code ||
    response.isError ||
    response.error ||
    response.ok === false ||
    response.success === false ||
    response.timed_out ||
    response.status === "failed"
  ) {
    return { status: "failed", reason: "Host reported an unclassified failure" }
  }
  if (response.status !== undefined && !["completed", "stopped"].includes(response.status)) {
    return { status: "unverifiable", reason: "Unknown host status" }
  }
}

export function revokeClaim(state, claim) {
  claim.active = false
  const job = state.dispatches?.findLast((j) => j.name === claim.name && j.claimed)
  if (!job) return
  delete job.approved
  if (job.worker && state.children) state.children = state.children.filter((id) => id !== job.worker)
  job.revoked = true
  if (!job.confirmed) job.failure = "The assignment ended before delivery"
  if (state.verifierSpawns) state.verifierSpawns = state.verifierSpawns.filter((r) => r.toolId !== job.tool)
}

// Reserve while the claim is still owned, before PreToolUse allows dispatch.
// Late observations can resolve a reservation after takeover but never a new attempt.
export function reserve(ctx, state, job, claim) {
  const jobs = retain(state.dispatches, job, (entry) => !entry.terminal || pendingResult(state, entry))
  check(
    jobs !== state.dispatches,
    "Wait for a worker to stop or resolve a stopped claim before launching another",
  )
  if (claim) {
    check(!claim.tool, "Stale or duplicate worker launch")
    const { key, id, attempt, routing } = claim
    job.claimed = true
    job.key = key
    job.id = id
    job.attempt = attempt
    job.routing = routing ?? job.routing
    persist(state, job, ctx)
    claim.tool = job.tool
  }
  state.dispatches = jobs
}

function persist(state, job, initial, startup) {
  if (!job.claimed || !job.key) return
  const { key, id, attempt, name, tool, handle, worker } = job
  const { confirmed, delivery, revoked, terminal, reason, status, technical } = job
  const save = () => {
    const run = getRun(state.cwd, key)
    const node = run?.nodes.find((n) => n.id === id && n.attempt === attempt && n.dispatchName === name)
    const prior = node?.launch
    if (initial) {
      check(
        node &&
          !prior &&
          run.session === state.session &&
          run.status === "active" &&
          node.status === "running",
        "Stale or duplicate worker launch",
      )
      checkWriter(state.cwd, run, node)
      check(!expired(node), "The worker checkpoint expired before dispatch")
      check(liveClaim(initial, state, name, run), "The assignment is no longer active")
    } else if (startup) {
      check(
        prior?.tool === tool &&
          prior.session === state.session &&
          prior.name === name &&
          run.session === state.session &&
          run.status === "active" &&
          node.status === "running" &&
          !expired(node) &&
          !prior.confirmed &&
          !prior.terminal &&
          !prior.revoked &&
          !prior.interrupted &&
          !prior.delivery &&
          (!prior.handle || prior.handle === handle) &&
          (!prior.child || prior.child === worker),
        "The worker reservation is no longer active",
      )
    } else if (!prior || prior.tool !== tool || prior.session !== state.session) return
    const launch = {
      session: state.session,
      tool,
      name,
      handle,
      child: worker,
      confirmed: Boolean(confirmed),
      delivery,
      revoked: prior?.revoked || revoked,
      terminal: Boolean(terminal),
      technical,
      interrupted: job.interrupted,
      status: status ?? (confirmed ? "running" : "unconfirmed"),
      reason:
        reason ?? job.failure ?? (!confirmed ? "Awaiting matching host handle and delivery" : undefined),
      alternatives: job.routing?.alternatives ?? [],
    }
    if (JSON.stringify(prior) === JSON.stringify(launch)) return
    node.launch = launch
    log(run, terminal && !prior?.terminal ? "worker-terminal" : "worker", { id, attempt, launch })
    commit({ root: state.cwd }, run, false, startup?.check)
    // Keep an independent negative lookup if dispatch metadata is damaged.
    const claim = state.claims?.find((c) => c.name === name && c.tool === tool)
    if (worker && claim) claim.worker ??= worker
  }
  locked(state.cwd, lock, save, startup?.deadline)
}

export const veto = (result) => result?.status === "interrupted" || result?.status === "denied"

function finish(state, job, outcome, prelaunch = false) {
  if (job.conflict) return
  if (veto(job)) outcome = { status: job.status, reason: job.reason }
  if (job.interrupted) outcome = { status: "interrupted", reason: "Host or parent interrupted" }
  if (outcome.technical && !prelaunch && (!job.confirmed || job.failure || job.revoked)) {
    outcome = { status: "unverifiable", reason: "Technical failure without verified delivery" }
  }
  // A later refusal can veto apparent success or a technical retry, never
  // the reverse. persist records only the first terminal transition.
  if (job.terminal && !supersedes(job, outcome)) return
  delete job.technical
  // A list or wait can establish termination before SubagentStop supplies the final reply.
  Object.assign(job, outcome, { terminal: true })
  if (outcome.status !== "stopped" || job.revoked) {
    delete job.approved
    delete job.verdict
    state.verifierSpawns = state.verifierSpawns?.filter((r) => r.toolId !== job.tool)
  }
  if (job.worker && state.children) state.children = state.children.filter((id) => id !== job.worker)
  persist(state, job)
}

function supersedes(previous, outcome) {
  if (veto(outcome)) return !veto(previous)
  return (
    (previous.status === "stopped" || previous.technical) &&
    outcome.status !== "stopped" &&
    !outcome.technical
  )
}

// Marker launches can have a reviewer receipt without a dispatch job.
export function rejectReview(state, matches) {
  state.verifierStarts = state.verifierStarts?.filter((item) => !matches(item))
  state.verifierSpawns = state.verifierSpawns?.filter((item) => !matches(item))
  for (const list of [state.reviewStarts, state.reviewSpawns]) {
    for (const item of list ?? []) {
      if (!matches(item)) continue
      item.failure = "Host rejected the review"
      delete item.verdict
    }
  }
}

// Keep the final permission checks and recall after any wait for the run lock.
export function deliverLaunch(state, job, deadline, validate) {
  if (!job.claimed) return validate()
  check(job.key, "Missing worker reservation")
  persist(state, job, false, { deadline, check: validate })
}

export function observeLaunch(state, job, response, early) {
  if (!job) return
  const failure = response && hostFailure(response)
  if (veto(failure)) {
    if (job.terminal) return finish(state, job, failure)
    Object.assign(job, failure)
  }
  if (early && job.worker) {
    job.stopped = true
    return finish(state, job, early.outcome)
  }
  if (
    response?.isError === true &&
    !job.worker &&
    !job.handle &&
    Object.keys(response).every((k) => ["isError", "code", "error"].includes(k)) &&
    (!response.error ||
      (typeof response.error === "object" && Object.keys(response.error).every((k) => k === "code")))
  ) {
    const code = response.error?.code ?? response.code
    if ((transient.has(code) || denied.has(code)) && (!response.code || response.code === code)) {
      return finish(state, job, failure, true)
    }
  }
  persist(state, job)
}

export function observeStop(state, job, worker, failure) {
  const outcome = failure ?? { status: "stopped", reason: "SubagentStop observed" }
  if (job) {
    job.stopped = true
    return finish(state, job, outcome)
  }
  if (failure) rejectReview(state, (r) => r.worker === worker || r.child === worker)
  // A named startup can still be preparing notes when the host reports stop.
  const pending = [
    ...(state.workerStarts ?? []).map((start) => start.name),
    ...(state.dispatches ?? [])
      .filter((job) => !job.marker && !job.worker && !job.terminal)
      .map((job) => job.name),
  ]
  if (!pending.length) return
  const prior = state.earlyStops?.find((stop) => stop.worker === worker)
  if (prior) {
    if (supersedes(prior.outcome, outcome)) prior.outcome = outcome
    return
  }
  const stop = { worker, outcome, pending }
  state.earlyStops = retain(
    state.earlyStops,
    stop,
    (entry) =>
      entry.pending.some(
        (name) =>
          state.workerStarts?.some((s) => s.claim && s.name === name) ||
          state.dispatches?.some((j) => j.claimed && j.name === name && !j.worker && !j.terminal),
      ),
    64,
  )
  return stop
}

function hostStatus(value) {
  if (typeof value === "object" && (!value || Array.isArray(value) || Object.keys(value).length !== 1)) return
  if (interrupted.has(value) || value === "denied" || value === "refused") {
    return hostFailure({ status: value })
  }
  if (value === "completed" || typeof value?.completed === "string") {
    if (workerRefused(value.completed)) return { status: "denied", reason: "Worker reported denial" }
    return { status: "stopped", reason: "Host reported completion" }
  }
  if (value === "failed" || value === "errored" || value?.errored || value?.failed) {
    return hostFailure({ error: value.errored ?? value.failed, status: "failed" })
  }
  if (value === "not_found") {
    return { status: "lost", reason: "Host cannot locate worker. Termination unconfirmed" }
  }
}

export function targetJob(state, target) {
  if (typeof target !== "string" || !target) return
  return state.dispatches?.findLast((j) => [j.handle, j.worker, j.name].includes(target))
}

const resume = /^(?:(?:collaboration|multi_agent_v1)(?:[.:/]|__)?)?(followup_task|resume_agent|send_input)$/

// Codex can start a new turn on a stopped ordinary child without another SubagentStart.
export function observeFollowup(ctx, state, event) {
  const tool = resume.exec(event.tool_name)?.[1]
  if (!tool || event.agent_id || !event.tool_use_id || !event.turn_id || event.turn_id !== state.turn) return
  if (state.interrupted || state.hostVeto || state.ended || state.startTurn) return
  const target = event.tool_input?.target ?? event.tool_input?.id
  if (typeof target !== "string" || !target) return
  const matches = state.ordinary?.filter((item) => item.worker === target || item.handle === target)
  if (matches?.length !== 1) return
  const item = matches[0]
  const { worker } = item
  if (!item.idle || targetJob(state, worker) || targetJob(state, target)) return
  if (state.workerRoles?.some((r) => r.worker === worker || r.worker === item.handle)) return
  const key = digest(JSON.stringify([event.turn_id, event.tool_name, event.tool_use_id, target]))
  if (event.hook_event_name === "PreToolUse") {
    item.pending = key
    return
  }
  if (item.pending !== key) return
  delete item.pending
  if (hostFailure(event)) return
  let response = event.tool_response
  if (response === "" && event.tool_name === "collaborationfollowup_task") response = { ok: true }
  if (typeof response === "string") {
    try {
      response = JSON.parse(response)
    } catch {
      return
    }
  }
  const running = tool === "resume_agent" && response?.status === "running"
  const sent = tool === "send_input" && typeof response?.submission_id === "string" && response.submission_id
  if (
    (!running && !sent && response?.ok !== true) ||
    hostFailure(running ? { ...response, status: undefined } : response)
  ) {
    return
  }
  if (response.agent_id && response.agent_id !== worker) return
  if (response.task_name && response.task_name !== item.handle) return
  if (resumeChild(ctx, state, worker, key)) delete item.idle
}

export function reconcile(state, event) {
  if (event.agent_id) return
  const tool =
    /^(?:(?:collaboration|multi_agent_v1)(?:[.:/]|__)?)?(list_agents|wait_agent|wait|interrupt_agent|followup_task|resume_agent)$/.exec(
      event.tool_name,
    )?.[1]
  if (!tool) return
  const target = event.tool_input?.target ?? event.tool_input?.id
  const job = targetJob(state, target)
  // An interrupt withdraws approval even after stop or without a named dispatch.
  if (tool === "interrupt_agent" && typeof target === "string" && target) {
    rejectReview(
      state,
      (r) =>
        [r.worker, r.child, r.name].includes(target) ||
        (job?.tool && r.toolId === job.tool) ||
        (job?.handle && r.worker === job.handle),
    )
  }
  let response = event.tool_response
  if (typeof response === "string") {
    try {
      response = JSON.parse(response)
    } catch {
      return
    }
  }
  const statuses = tool.startsWith("wait") && response?.status && typeof response.status === "object"
  const failed = hostFailure(statuses ? { ...response, status: undefined } : response)
  if (tool === "list_agents" || tool.startsWith("wait")) {
    if (failed || hostFailure(event)) return
    const rows =
      tool === "list_agents"
        ? response?.agents
        : Object.entries(response?.status ?? {}).map(([agent_name, agent_status]) => ({
            agent_name,
            agent_status,
          }))
    if (!Array.isArray(rows)) return
    const observations = new Map()
    for (const row of rows) {
      const target = row?.agent_name
      if (typeof target !== "string" || !target) continue
      const matches = (item) => item.worker === target || item.child === target
      const job =
        targetJob(state, target) ??
        state.verifierSpawns?.findLast(matches) ??
        state.reviewSpawns?.findLast(matches)
      if (!job || (job.tool && (!job.handle || ![job.handle, job.worker].includes(target)))) continue
      if (hostFailure(row) || (row.task_name && row.task_name !== (job.handle ?? job.worker))) {
        observations.set(job, undefined)
        continue
      }
      const ambiguous = observations.has(job) || (row.agent_id && (job.child ?? job.worker) !== row.agent_id)
      observations.set(job, ambiguous ? undefined : row.agent_status)
    }
    for (const [job, status] of observations) {
      const outcome = hostStatus(status)
      if (!outcome) continue
      if (!job.handle) {
        if (outcome.status !== "stopped") rejectReview(state, (r) => r === job)
      } else if (outcome.status !== "lost") finish(state, job, outcome)
      else if (!job.terminal) {
        Object.assign(job, outcome, { revoked: true })
        persist(state, job)
      }
    }
    return
  }
  if (!job || job.terminal) return
  if (tool === "interrupt_agent") {
    job.status = "unconfirmed"
    job.reason = failed ? "Host interrupt failed" : "Interrupt requested. Verify host termination"
    job.revoked = true
    job.interrupted = true
  } else {
    job.reason = failed ? "Host follow-up failed" : "Follow-up sent. Wait for worker"
  }
  persist(state, job)
}

export function availableRoutes(node, routes, settings) {
  const available = routes.filter((id) => {
    const grades = settings.catalog().get(id)
    return grades?.length && (!node.reasoning_effort || grades.includes(node.reasoning_effort))
  })
  check(available.length, "No remaining allowed model route")
  return available
}
