import { isDeepStrictEqual } from "node:util"
import { checkDecision } from "./decisions.mjs"
import { getRun } from "./run-store.mjs"
import { hostFailure, revokeClaim } from "./worker-lifecycle.mjs"
import { check, childBinding, digest, interrupted, pinnedChild, retain } from "./storage.mjs"
import { expired } from "./execution.mjs"

export function claimedJob(job) {
  return Boolean(job.claimed || job.key || /__g_[a-f0-9]{12}_/.test(job.name))
}

// During startup the private job can be one callback ahead of the run.
// Neither a second identity nor a changed reservation can extend its scope.
export function matchesReservation(state, claim, launch, mode = "startup") {
  if (!launch) return !claim.tool && !state.dispatches?.some((j) => j.name === claim.name)
  const jobs = state.dispatches?.filter(
    (j) => j.name === launch.name || j.tool === launch.tool || (launch.child && j.worker === launch.child),
  )
  const job = jobs?.[0]
  const matches =
    jobs?.length === 1 &&
    job.claimed === true &&
    (mode === "retry" || claim.active === true) &&
    claim.tool === launch.tool &&
    claim.name === launch.name &&
    ["tool", "name", "key", "id", "attempt", "role", "category"].every((key) => claim[key] === job[key]) &&
    claim.worker === launch.child &&
    (!launch.confirmed || job.confirmed === true) &&
    (!launch.child || launch.child === job.worker) &&
    (!launch.handle || launch.handle === job.handle)
  if (!matches || mode === "startup") return matches
  if (
    job.conflict ||
    job.interrupted ||
    launch.interrupted ||
    launch.handle !== job.handle ||
    launch.child !== job.worker ||
    launch.delivery !== job.delivery ||
    launch.terminal !== Boolean(job.terminal) ||
    launch.confirmed !== Boolean(job.confirmed) ||
    launch.technical !== job.technical
  ) {
    return false
  }
  if (job.technical === true) {
    return (
      mode === "retry" &&
      job.terminal === true &&
      job.status === "failed" &&
      launch.status === job.status &&
      isDeepStrictEqual(launch.alternatives, job.routing?.alternatives ?? [])
    )
  }
  return (
    job.confirmed === true &&
    job.worker &&
    job.handle &&
    !job.failure &&
    (mode === "retry" || (!job.revoked && !launch.revoked)) &&
    (job.terminal
      ? job.status === "stopped" && launch.status === "stopped"
      : !job.status && launch.status === "running")
  )
}

// A worker can start reading before the lead records assign. Require both
// the private dispatch receipt and the matching live launch in the run.
export function workerTask(ctx, run) {
  const { owner } = childBinding(ctx.data, ctx.session) ?? {}
  const jobs = owner?.dispatches?.filter((j) => j.worker === ctx.session)
  const job = jobs?.[0]
  const denied = "Result unavailable"
  check(
    owner?.cwd === ctx.root &&
      owner.session === run.session &&
      run.status === "active" &&
      jobs?.length === 1 &&
      job.claimed &&
      job.key === run.key &&
      job.confirmed &&
      !job.terminal &&
      !job.failure &&
      !job.revoked &&
      !job.conflict &&
      !job.interrupted,
    denied,
  )
  const claim = liveClaim(ctx, owner, job.name, run)
  const node = run.nodes.find((n) => n.id === job.id)
  const launch = node?.launch
  check(
    claim &&
      node?.status === "running" &&
      node.dispatchName === job.name &&
      launch?.session === owner.session &&
      launch.tool === job.tool &&
      launch.name === job.name &&
      launch.child === ctx.session &&
      launch.handle === job.handle &&
      (!node.worker || node.worker === job.handle) &&
      launch.confirmed &&
      !launch.revoked &&
      !launch.terminal &&
      launch.status === "running" &&
      (job.marker
        ? job.handle === ctx.session
        : job.handle === "/root/" + job.name &&
          job.delivery &&
          launch.delivery === job.delivery &&
          job.delivery === digest([job.tool, job.worker, job.digest].join("\0")).slice(0, 16)),
    denied,
  )
  return { node, dependencyHash: claim.dependencyHash }
}

// The thread state is a private copy of authorization and skill metadata.
// A later takeover can change the run without touching this lead's state.
export function liveClaim(ctx, state, name, run) {
  try {
    const claims = state.claims?.filter((c) => c.name === name)
    const claim = claims?.[0]
    if (claims?.length !== 1 || claim.active !== true || state.hostVeto || interrupted(ctx.data, state)) {
      return
    }
    run ??= getRun(state.cwd, claim.key)
    if (run?.session !== state.session || run.status !== "active") return
    const node = run.nodes.find((n) => n.id === claim.id)
    if (
      !node?.launch?.revoked &&
      node?.status === "running" &&
      !expired(node) &&
      node.attempt === claim.attempt &&
      node.role === claim.role &&
      node.category === claim.category &&
      matchesReservation(state, claim, node.launch) &&
      isDeepStrictEqual(claim.writes, node.inspection?.recapture ? [] : node.writes) &&
      node.dispatchName === name
    ) {
      checkDecision({ root: state.cwd, data: ctx.data, session: state.session }, run, node, claim)
      return claim
    }
  } catch {
    // A missing or unreadable run must not grant access.
  }
}

export function syncClaims(state, result) {
  for (const claim of state.claims ?? []) {
    if (claim.key !== result.key || !claim.active) continue
    claim.active =
      result.status === "active" &&
      result.running.some((n) => !n.cancelling && n.id === claim.id && n.attempt === claim.attempt)
    if (!claim.active) revokeClaim(state, claim)
  }
  for (const assignment of result.assignments ?? []) {
    const { id, attempt, spawn, skillDigests, missingSkills, writes, model, effort } = assignment
    const skills = [...skillDigests.map((item) => item.name), ...missingSkills]
    const claim = {
      key: result.key,
      id,
      attempt,
      name: spawn.task_name,
      decisionRevision: result.running.find((n) => n.id === id)?.decisionRevision,
      dispatchHash: digest(assignment.dispatch),
      dependencyHash: assignment.dependencyHash,
      routing: assignment.routing,
      role: assignment.role,
      category: assignment.category,
      skills,
      active: true,
      writes,
      model,
      effort,
    }
    state.claims = retain(state.claims, claim, (c) => c.active)
  }
}

export function confirmMarker(ctx, state, start, input, response, job) {
  const worker = response?.agent_id
  if (
    typeof worker === "string" &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(worker) &&
    worker !== state.session &&
    !state.dispatches.some((j) => j.worker === worker)
  ) {
    job.handle = job.worker = worker
  }
  if (job.routing) job.routing.sent = { model: input?.model ?? null, effort: input?.reasoning_effort ?? null }
  const claim = liveClaim(ctx, state, start.claim)
  if (
    !job.worker ||
    hostFailure(response) ||
    response.task_name ||
    !claim ||
    (input?.model ?? state.model) !== claim.model ||
    input?.reasoning_effort !== claim.effort
  ) {
    job.failure = "Missing observed UUID launch with matching settings"
    // Keep the worker's permissions, but issue no assignment or verifier receipt.
    delete start.category
    state.verifierStarts = state.verifierStarts?.filter((s) => s.toolId !== start.toolId)
    return
  }
  // Only the alias can satisfy the assignment. The normal launch observer
  // binds the base role last for permission checks, without a task category.
  job.confirmed = true
  if (claim.role === start.role) return
  rememberRole(state, { worker, role: claim.role, category: claim.category, at: start.at })
}

export function rememberRole(state, entry) {
  state.workerRoles = retain(state.workerRoles, entry, (r) => pinnedChild(state, r.worker))
}
