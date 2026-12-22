import { categories, categoryName, profile, verifierRoles, workerProfile } from "./roles.mjs"
import { calibration } from "./prompts.mjs"
import { assignmentSkills } from "./skills.mjs"
import { check, digest, now, pinnedChild, retain, slug } from "./storage.mjs"
import { childIdentity } from "./worker-identity.mjs"
import { desktopName, dispatchKey, spawn } from "./dispatch-name.mjs"
import { checkReviewLaunch } from "./review.mjs"
import { checkCapacity } from "./task-limits.mjs"
import { currentRound, neutralContract } from "./plan-dispatch.mjs"
import { claimedJob, confirmMarker, liveClaim, rememberRole } from "./worker-claim.mjs"
import { reserve, revokeClaim, observeLaunch, rejectReview, hostFailure, veto } from "./worker-lifecycle.mjs"

const vocabulary = /^[a-z]+(?:_[a-z]+)*$/

export function desktopRoute(name) {
  if (typeof name !== "string" || !name.startsWith("omo_") || !name.includes("__")) return
  const [roleKey, categoryKey, suffix, extra] = name.slice(4).split("__")
  check(
    extra === undefined && vocabulary.test(roleKey) && vocabulary.test(categoryKey ?? "") && suffix,
    "Expected omo_<role>__<category>__<unique_name>",
  )
  const role = roleKey.replaceAll("_", "-")
  const category = categoryKey.replaceAll("_", "-")
  check(Object.hasOwn(categories, categoryName(category)), "Unknown OMO category")
  check(desktopName({ role, category }, suffix) === name, "Invalid OMO task name")
  return { role, category }
}

function startupText(job, settings, model) {
  const p = profile(job.role, job.category, settings.efforts, model, settings.personas)
  const skills = job.skills?.length
    ? assignmentSkills("[skills:" + job.skills.join(",") + "] See the assigned task.", settings)
    : ""
  return [
    settings.presets && calibration(model, p.kind),
    p.instructions,
    skills,
    job.review && neutralContract(job.review),
  ]
    .filter(Boolean)
    .join("\n\n")
}

// The assignment is opaque on some Codex surfaces. Route by the public task
// name, leave message bytes untouched and deliver the prompt at SubagentStart.
export function desktopSpawn(ctx, state, event, p, settings) {
  const input = event.tool_input
  const name = input.task_name
  check(!event.agent_id && !state.interrupted, "Only an active lead may dispatch a named OMO worker")
  check(event.tool_use_id && input.fork_turns === "none", "Use fork_turns: none for named OMO workers")
  checkCapacity(settings.taskLimits, state, p.model ?? state.model)
  check(
    typeof input.message === "string" && input.message.trim() && !input.items,
    "Supply one worker assignment",
  )
  check(
    !state.dispatches?.some((j) => j.name === name || j.tool === event.tool_use_id),
    "Use a fresh task name for every OMO worker",
  )
  const updatedInput = { ...input, reasoning_effort: input.reasoning_effort ?? p.effort }
  if (p.model && (p.routing.restricted || p.model !== state.model)) updatedInput.model = p.model
  const claim = liveClaim(ctx, state, name)
  if (/__g_[a-f0-9]{12}_/.test(name)) {
    check(claim?.active, "The assignment is no longer active. Claim a fresh attempt.")
    check(
      claim.model === p.model && claim.effort === p.effort,
      "Use the model and effort returned by this claim.",
    )
  }
  const job = {
    name,
    tool: event.tool_use_id,
    role: p.role,
    template: p.template,
    category: p.category,
    at: now(),
    requestedModel: updatedInput.model ?? state.model,
    requestedEffort: updatedInput.reasoning_effort,
    routing: p.routing,
    warnings: p.warnings,
    skills: claim?.skills,
    claimed: Boolean(claim),
    review: p.role === "plan-reviewer" ? currentRound(state, name) : undefined,
  }
  if (job.review) checkReviewLaunch(state, job.review.target)
  job.digest = digest(startupText(job, settings, job.requestedModel))
  if (claim) {
    check(
      !claim.routing || claim.routing.restricted === p.routing.restricted,
      "Worker model restrictions changed before launch",
    )
  }
  reserve(ctx, state, job, claim)
  if (job.review) state.reviewTargets = [...(state.reviewTargets ?? []), name].slice(-256)
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
      updatedInput,
      additionalContext: p.warnings?.join("\n"),
    },
  }
}

function confirm(ctx, state, job) {
  if (state.hostVeto) return
  if (job.failure || job.revoked || !job.handle || !job.delivery || job.confirmed) return
  if (job.terminal && job.status !== "stopped") return
  if (claimedJob(job) && !liveClaim(ctx, state, job.name)) {
    job.failure = "The assignment is no longer active"
    return
  }
  job.confirmed = true
  if (job.review) {
    state.reviewSpawns = [
      ...(state.reviewSpawns ?? []),
      { ...job.review, worker: job.handle, delivery: job.delivery },
    ].slice(-64)
  }
  if (verifierRoles.has(job.role)) {
    const entry = { name: job.name, toolId: job.tool, role: job.role, worker: job.handle, at: job.at }
    state.verifierSpawns = [...(state.verifierSpawns ?? []), entry].slice(-256)
  }
}

function takeEarlyStop(state, worker, name) {
  const early = state.earlyStops?.find((stop) => stop.worker === worker && stop.pending.includes(name))
  if (early) state.earlyStops = state.earlyStops.filter((stop) => stop !== early)
  return early
}

function refusalChild(id) {
  if (!id) return
  try {
    return slug(id, "agent id")
  } catch {
    // An impossible child ID cannot identify a conflicting launch.
    return undefined
  }
}

export function desktopResult(ctx, state, event) {
  if (event.agent_id || !spawn.test(event.tool_name)) return
  const name = dispatchKey(event)
  const matches = (r) => r.toolId === event.tool_use_id && r.name === name
  const start = state.workerStarts?.findLast(matches)
  const { task_name, model, reasoning_effort } = event.tool_input ?? {}
  const job = state.dispatches?.findLast((j) => {
    if (j.tool !== event.tool_use_id) return false
    if (start?.claim) return j.marker && j.name === start.claim
    return (j.marker ? j.markerName : j.name) === task_name
  })
  if (job?.routing) job.routing.sent ??= { model: model ?? null, effort: reasoning_effort ?? null }
  let response = event.tool_response
  if (typeof response === "string") {
    try {
      response = JSON.parse(response)
    } catch {
      response = null
    }
  }
  const envelope = hostFailure(event)
  const result = hostFailure(response)
  const failure = veto(result) ? result : (envelope ?? result)
  const observation = veto(envelope) ? envelope : response
  if (failure && event.tool_use_id) {
    // A replay can withdraw authority, but cannot bind a different child.
    const verify = !start && (!job || job.handle || job.terminal || (!job.marker && veto(failure)))
    const handle = response?.task_name
    const named = typeof handle === "string" && /^\/root\/[a-z0-9_]+$/.test(handle)
    if (verify && named && handle !== "/root/" + task_name) return
    const child = verify ? refusalChild(response?.agent_id) : undefined
    if (job && child !== undefined && child !== job.worker) {
      if (job.worker || job.marker || job.terminal || !veto(failure)) return
      // Only startup can join a named launch to its child. A refusal is not a stop.
      const pending = (job.pendingVetoes ??= [])
      if (pending.some((entry) => entry.child === child)) return
      if (pending.length < 64) {
        pending.push({ child, failure })
        return
      }
      // Too many conflicting identities to retain safely. Withhold this launch.
    }
    if (job?.pendingVetoes && failure.technical) return
    rejectReview(
      state,
      (r) => matches(r) && (child === undefined || child === (job?.worker ?? r.child ?? r.worker)),
    )
    if (job && veto(failure)) {
      if (veto(job)) return
      job.revoked = true
      delete job.approved
      delete job.verdict
      if (job.handle || job.terminal) return observeLaunch(state, job, observation)
    }
    if (job?.handle && (job.review || job.checkpointAt)) job.revoked = true
  }
  if (!start && (!job || job.marker || job.handle)) return
  if (!start && job.terminal && !job.delivery) {
    // A genuine early stop can precede both callbacks. Record identity only.
    if (
      job.claimed &&
      job.worker &&
      !failure &&
      response?.task_name === "/root/" + job.name &&
      (!response.agent_id || response.agent_id === job.worker)
    ) {
      job.handle = response.task_name
      observeLaunch(state, job)
    }
    return
  }
  const early = start && takeEarlyStop(state, response?.agent_id, start.name)
  if (start) {
    const worker = response?.agent_id ?? response?.task_name
    const reused = worker && state.workerRoles?.some((entry) => entry.worker === worker)
    if (failure || reused || (early && early.outcome.status !== "stopped")) rejectReview(state, matches)
    else if (early) {
      const verifier = state.verifierStarts?.findLast(matches)
      if (verifier) Object.assign(verifier, { approved: early.approved, approvedAt: early.approvedAt })
      const review = state.reviewStarts?.findLast(matches)
      if (review) Object.assign(review, { stopped: true, verdict: early.verdict })
    }
  }
  if (start?.claim) {
    if (!job) {
      const child = refusalChild(response?.agent_id)
      if (child) stopStartup(state, child, "missing worker reservation", true)
      return
    }
    if (job.terminal || veto(job)) return
    job.markerName = task_name
    confirmMarker(
      ctx,
      state,
      start,
      event.tool_input,
      envelope ? { ...response, isError: true } : response,
      job,
    )
    if (!failure && early?.approved !== undefined) job.approved = early.approved
    observeLaunch(state, job, observation, early)
    return
  }
  if (!job) return
  if (
    failure ||
    response?.task_name !== "/root/" + job.name ||
    (response.agent_id && job.worker !== response.agent_id)
  ) {
    job.failure ??= "Missing or mismatched Codex launch handle"
    observeLaunch(state, job, observation)
    return
  }
  job.handle = response.task_name
  if (
    reasoning_effort !== job.requestedEffort ||
    (model ?? (job.routing?.restricted ? undefined : state.model)) !== job.requestedModel
  ) {
    job.failure ??= "Codex did not accept the requested model or effort"
    observeLaunch(state, job)
    return
  }
  confirm(ctx, state, job)
  observeLaunch(state, job)
}

export function startupJob(state, identity) {
  const pending = (state.dispatches ?? []).filter((j) => !j.worker && !j.marker)
  if (identity.kind === "named") return pending.find((j) => j.name === identity.name)
  if (identity.kind !== "absent" || state.requiresWorkerIdentity) return
  const group = state.launchGroup
  if (!group || group.ambiguous || group.calls.length !== 1 || group.children.length) return
  if (pending.some((j) => j.tool !== group.calls[0].tool && !j.terminal)) return
  return pending.find((j) => j.tool === group.calls[0].tool && !j.routing?.restricted)
}

function ambiguousRoles(state) {
  const calls = state.launchGroup?.calls ?? []
  if (state.dispatches?.some((j) => !j.worker && !j.terminal)) {
    return true
  }
  // Old marker clients with two differently scoped OMO workers cannot
  // identify their UUIDs. Leave ordinary Codex launches alone.
  return calls.every((c) => c.role) && new Set(calls.map((c) => c.scope)).size > 1
}

function stopStartup(state, worker, reason, marker) {
  state.childScopes = retain(state.childScopes, { worker, scope: "read", marker }, (s) =>
    pinnedChild(state, s.worker),
  )
  return "OMO " + reason + ". Stop without edits and report to the lead."
}

export function checkStartupSettings(ctx, state, job, settings) {
  check(settings.tasks, "OMO worker dispatch is disabled. Check effective settings.")
  checkCapacity(settings.taskLimits, state, job.model, job)
  check(!job.failure, job.failure)
  check(!job.terminal && !job.revoked && !state.interrupted && !state.hostVeto, "Assignment has ended")
  check(!claimedJob(job) || liveClaim(ctx, state, job.name), "The assignment is no longer active")
  check(!job.requestedModel || job.requestedModel === job.model, "Unexpected child model")
  if (job.routing?.restricted || settings.restricted) {
    check(job.routing?.restricted && settings.restricted, "Worker model restrictions changed before launch")
    workerProfile(
      { role: job.role, category: job.category, model: job.model, reasoning_effort: job.requestedEffort },
      settings,
      state.model,
    )
  }
  if (job.review) checkReviewLaunch(state, job.review.target)
  const text = startupText(job, settings, job.model)
  check(job.digest === digest(text), "Worker settings changed before launch")
  return text
}

export function startWorker(ctx, state, event, options) {
  if (!event.agent_id) return
  const missingMarker = state.workerStarts?.some(
    (s) => s.claim && !state.dispatches?.some((j) => j.tool === s.toolId && j.name === s.claim),
  )
  const identity = childIdentity(event, options.home)
  const missingNamed =
    identity.kind === "named" &&
    /__g_[a-f0-9]{12}_/.test(identity.name) &&
    !state.dispatches?.some((j) => j.name === identity.name)
  if (
    missingNamed ||
    (identity.kind === "absent" &&
      missingMarker &&
      !state.dispatches?.some((j) => j.worker === event.agent_id))
  ) {
    return stopStartup(state, event.agent_id, "missing worker reservation", true)
  }
  if (!state.launchGroup && !state.dispatches?.length) return
  if (options.conflict) {
    return stopStartup(state, event.agent_id, "launch interrupted or unverifiable")
  }
  const prior = state.dispatches?.find((j) => j.worker === event.agent_id)
  const job = prior ?? startupJob(state, identity)
  const pending = state.dispatches?.filter((j) => !j.worker && !j.terminal)
  const marker =
    identity.kind === "absent" && pending?.length && pending.every((j) => j.marker && claimedJob(j))
  if (state.interrupted) {
    if (job?.claimed && !prior && identity.kind === "named") {
      job.worker = event.agent_id
      observeLaunch(state, job, event, takeEarlyStop(state, event.agent_id, job.name))
    }
    return stopStartup(state, event.agent_id, "launch interrupted", marker)
  }
  if (job?.pendingVetoes) {
    const pending = job.pendingVetoes.find((entry) => entry.child === event.agent_id)
    if (!pending && identity.kind !== "named") {
      return stopStartup(state, event.agent_id, "conflicting worker identity")
    }
    if (pending && !veto(job)) Object.assign(job, pending.failure)
    delete job.pendingVetoes
  }
  const failure =
    hostFailure(event)?.reason || (state.hostVeto && "Host denied this turn") || (veto(job) && job.reason)
  if (failure && job) {
    job.worker = event.agent_id
    job.failure ??= failure
    job.revoked = true
    delete job.approved
    rejectReview(state, (r) => r.toolId === job.tool)
  }
  const early = job && !prior && takeEarlyStop(state, event.agent_id, job.name)
  if (early) {
    job.worker = event.agent_id
    observeLaunch(state, job, event, early)
    return "OMO assignment has ended. Stop without edits."
  }
  if (failure) return stopStartup(state, event.agent_id, failure, marker)
  const named = identity.kind === "named" && state.dispatches?.find((j) => j.name === identity.name)
  if (prior && (prior === named || identity.kind === "absent" || (prior.marker && !named))) return
  if (prior || named?.worker) {
    for (const entry of [prior, named]) {
      if (!entry) continue
      entry.revoked = entry.conflict = true
      entry.reason = "Conflicting worker identities. Verify every host child."
      entry.status = "unverifiable"
      delete entry.approved
      state.verifierSpawns = state.verifierSpawns?.filter((r) => r.toolId !== entry.tool)
      if (entry.worker && state.children) state.children = state.children.filter((id) => id !== entry.worker)
      observeLaunch(state, entry)
    }
    return stopStartup(state, event.agent_id, "conflicting worker identity")
  }
  if (!job) {
    const group = state.launchGroup
    const legacy =
      identity.kind === "named"
        ? group?.calls.find((c) => c.name === identity.name)
        : identity.kind === "absent" &&
            !state.requiresWorkerIdentity &&
            !group?.ambiguous &&
            group?.calls.length === 1 &&
            !group.children.length
          ? group.calls[0]
          : undefined
    if (legacy?.role) {
      bindRole(state, event.agent_id, legacy.role)
      if (verifierRoles.has(legacy.role)) {
        const verifier =
          state.verifierStarts?.findLast((r) => r.toolId === legacy.tool) ??
          state.verifierSpawns?.findLast((r) => r.toolId === legacy.tool)
        if (verifier) verifier.child = event.agent_id
      }
      if (legacy.role === "plan-reviewer") {
        const review =
          state.reviewStarts?.findLast((r) => r.toolId === legacy.tool) ??
          state.reviewSpawns?.findLast((r) => r.toolId === legacy.tool)
        if (review) {
          review.child = event.agent_id
          state.reviewTargets = [...(state.reviewTargets ?? []), event.agent_id].slice(-256)
        }
      }
    } else if (identity.kind !== "named" && ambiguousRoles(state)) {
      // A UUID marker can start before its spawn response identifies the
      // child. Keep only the ordinary read binding until that confirmation.
      stopStartup(state, event.agent_id, "unconfirmed launch", marker)
      if (marker) {
        return "Wait for the host to confirm the assignment before editing or reading dependency results."
      }
      return "OMO could not identify this worker safely. Stop without edits and ask the lead to launch one worker at a time."
    }
    return
  }
  job.worker = event.agent_id
  job.model = event.model
  // SubagentStart exposes the model. A tool argument cannot attest effective effort.
  if (job.routing) job.routing.observed = { model: event.model ?? null, effort: null }
  bindRole(state, job.worker, job.template)
  try {
    const text = checkStartupSettings(ctx, state, job, options.settings)
    if (job.review) {
      currentRound(state, job.name)
      state.reviewTargets = [...(state.reviewTargets ?? []), job.worker].slice(-256)
    }
    job.delivery = digest([job.tool, job.worker, job.digest].join("\0")).slice(0, 16)
    confirm(ctx, state, job)
    return [
      text,
      job.review
        ? "Only if the assignment exactly matches and you reached a verdict, end your reply with this exact line:\nOMO neutral review " +
          job.delivery
        : `OMO worker receipt ${job.delivery} for ${job.role} / ${job.category}. Report this public receipt to the lead if requested.`,
    ].join("\n\n")
  } catch (error) {
    job.failure = error.message
    return "OMO dispatch failed. Stop without acting and tell the lead: " + job.failure
  }
}

function bindRole(state, worker, role) {
  rememberRole(state, { worker, role })
}

export function clearPending(state) {
  // An interrupt can win a race against both callbacks. Any later anonymous
  // startup could belong to the old call, even if its result never arrived.
  const group = state.launchGroup
  if (group && group.calls.length > group.children.length) state.requiresWorkerIdentity = true
  for (const job of state.dispatches ?? []) {
    if (!job.confirmed && !job.failure) job.failure = "Interrupted before delivery"
    if (!job.terminal) {
      job.interrupted = true
      job.revoked = true
      job.reason = "Parent interrupted. Verify worker termination"
      delete job.approved
      observeLaunch(state, job)
    }
  }
  rejectReview(state, () => true)
  delete state.ordinary
  delete state.reviewStarts
  delete state.launchGroup
  // Both transports need the matching UUID to reconcile a stop before startup.
  state.workerStarts = state.workerStarts?.filter((s) => s.claim)
  const pending = new Set(state.workerStarts?.map((s) => s.name))
  for (const job of state.dispatches ?? []) {
    if (job.claimed && !job.marker && !job.worker && !job.terminal) pending.add(job.name)
  }
  state.earlyStops = state.earlyStops?.filter((stop) => stop.pending.some((name) => pending.has(name)))
  delete state.verifierStarts
  for (const claim of state.claims ?? []) revokeClaim(state, claim)
}
