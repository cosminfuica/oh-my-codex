import { categories, profile, verifierRoles } from "./roles.mjs"
import { calibration } from "./prompts.mjs"
import { assignmentSkills } from "./skills.mjs"
import { check, digest, now } from "./storage.mjs"
import { childIdentity } from "./worker-identity.mjs"
import { desktopName, dispatchKey, spawn } from "./dispatch-name.mjs"
import { currentRound, neutralContract } from "./plan-dispatch.mjs"
import { confirmMarker, liveClaim, revokeClaim } from "./worker-claim.mjs"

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
  check(Object.hasOwn(categories, category), "Unknown OMO category")
  check(desktopName({ role, category }, suffix) === name, "Invalid OMO task name")
  return { role, category }
}

function startupText(job, settings, model) {
  const p = profile(job.role, job.category, settings.efforts, model, settings.personas)
  const skills = job.skills?.length
    ? assignmentSkills(
        "[skills:" + job.skills.join(",") + "] See the assigned task.",
        settings.disabledSkills,
      )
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
export function desktopSpawn(state, event, p, settings) {
  const input = event.tool_input
  const name = input.task_name
  check(!event.agent_id && !state.interrupted, "Only an active lead may dispatch a named OMO worker")
  check(event.tool_use_id && input.fork_turns === "none", "Use fork_turns: none for named OMO workers")
  check(
    typeof input.message === "string" && input.message.trim() && !input.items,
    "Supply one worker assignment",
  )
  check(
    !state.dispatches?.some((j) => j.name === name || j.tool === event.tool_use_id),
    "Use a fresh task name for every OMO worker",
  )
  const updatedInput = { ...input, reasoning_effort: input.reasoning_effort ?? p.effort }
  if (p.model && p.model !== state.model) updatedInput.model = p.model
  const claim = liveClaim(state, name)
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
    warnings: p.warnings,
    skills: claim?.skills,
    claimed: Boolean(claim),
    review: p.role === "plan-reviewer" ? currentRound(state, name) : undefined,
  }
  job.digest = digest(startupText(job, settings, job.requestedModel))
  state.dispatches = [...(state.dispatches ?? []), job].slice(-256)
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

function confirm(state, job) {
  if (job.failure || !job.handle || !job.delivery || job.confirmed) return
  if (job.claimed && !liveClaim(state, job.name)) {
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

export function desktopResult(state, event) {
  if (!event.tool_use_id || event.agent_id || !spawn.test(event.tool_name)) return
  const start = state.workerStarts?.findLast(
    (s) => s.toolId === event.tool_use_id && s.name === dispatchKey(event),
  )
  const job = state.dispatches?.findLast(
    (j) => j.tool === event.tool_use_id && j.name === event.tool_input?.task_name,
  )
  if (!start?.claim && (!job || job.handle || job.failure)) return
  let response = event.tool_response
  if (typeof response === "string") {
    try {
      response = JSON.parse(response)
    } catch {
      response = null
    }
  }
  if (start?.claim) return confirmMarker(state, start, event.tool_input, response)
  if (response?.isError || response?.task_name !== "/root/" + job.name) {
    if (response?.isError && !response?.task_name) job.noChild = true
    job.failure = "Missing or mismatched Codex launch handle"
    return
  }
  if (
    event.tool_input.reasoning_effort !== job.requestedEffort ||
    (event.tool_input.model ?? state.model) !== job.requestedModel
  ) {
    job.failure = "Codex did not accept the requested model or effort"
    return
  }
  job.handle = response.task_name
  confirm(state, job)
}

function startupJob(state, identity) {
  const pending = (state.dispatches ?? []).filter((j) => !j.worker)
  if (identity.kind === "named") return pending.find((j) => j.name === identity.name)
  if (identity.kind !== "absent" || state.requiresWorkerIdentity) return
  const group = state.launchGroup
  if (!group || group.ambiguous || group.calls.length !== 1 || group.children.length) return
  if (pending.some((j) => j.tool !== group.calls[0].tool && !j.noChild)) return
  return pending.find((j) => j.tool === group.calls[0].tool)
}

function ambiguousRoles(state) {
  const calls = state.launchGroup?.calls ?? []
  if (state.dispatches?.some((j) => !j.worker && !j.noChild)) {
    return true
  }
  // Old marker clients with two differently scoped OMO workers cannot
  // identify their UUIDs. Leave ordinary Codex launches alone.
  return calls.every((c) => c.role) && new Set(calls.map((c) => c.scope)).size > 1
}

export function startWorker(state, event, options) {
  if (!event.agent_id) return
  if (!state.launchGroup && !state.dispatches?.some((j) => !j.worker)) return
  if (state.interrupted) {
    state.childScopes = [...(state.childScopes ?? []), { worker: event.agent_id, scope: "read" }].slice(-256)
    return "OMO launch interrupted. Stop without edits and report to the lead."
  }
  const identity = childIdentity(event, options.home)
  const job = startupJob(state, identity)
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
      state.childScopes = [...(state.childScopes ?? []), { worker: event.agent_id, scope: "read" }].slice(
        -256,
      )
      return "OMO could not identify this worker safely. Stop without edits and ask the lead to launch one worker at a time."
    }
    return
  }
  if (state.dispatches.some((j) => j.worker === event.agent_id)) return
  job.worker = event.agent_id
  job.model = event.model
  bindRole(state, job.worker, job.template)
  try {
    check(!job.failure, job.failure)
    check(!job.claimed || liveClaim(state, job.name), "The assignment is no longer active")
    check(!job.requestedModel || job.requestedModel === job.model, "Unexpected child model")
    if (job.review) {
      currentRound(state, job.name)
      state.reviewTargets = [...(state.reviewTargets ?? []), job.worker].slice(-256)
    }
    const text = startupText(job, options.settings, job.model)
    check(job.digest === digest(text), "Worker settings changed before launch")
    job.delivery = digest([job.tool, job.worker, job.digest].join("\0")).slice(0, 16)
    confirm(state, job)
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
  state.workerRoles = [...(state.workerRoles ?? []), { worker, role }].slice(-256)
}

export function clearPending(state) {
  // An interrupt can win a race against both callbacks. Any later anonymous
  // startup could belong to the old call, even if its result never arrived.
  const group = state.launchGroup
  if (group && group.calls.length > group.children.length) state.requiresWorkerIdentity = true
  for (const job of state.dispatches ?? []) {
    if (!job.confirmed && !job.failure) job.failure = "Interrupted before delivery"
  }
  delete state.launchGroup
  delete state.workerStarts
  delete state.verifierStarts
  for (const claim of state.claims ?? []) revokeClaim(state, claim)
}
