import { resolvePlanReviewTarget, buildPlanReviewPrompt } from "./native/tools/task/plan-review-contract.mjs"
import { categoryName, roleName, roles, verifierRoles, workerMessage, workerProfile } from "./roles.mjs"
import { unsupported } from "./receipts.mjs"
import { assignmentSkills } from "./skills.mjs"
import { desktopRoute, desktopSpawn } from "./desktop.mjs"
import { digest, now, read, retain } from "./storage.mjs"
import { dispatchKey } from "./dispatch-name.mjs"
import { reserve } from "./worker-lifecycle.mjs"
import { liveClaim } from "./worker-claim.mjs"
import { normalized, registerReviewTarget, roleGuard, validPlan } from "./plan-observation.mjs"
import { checkReviewLaunch } from "./review.mjs"

export const deny = (permissionDecisionReason) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason,
  },
})

export function agentType(name) {
  if (typeof name !== "string" || !/^omo[-_]/.test(name)) return
  const role = name.replace(/^omo[-_](?:(?:native|senpi)[-_])?/, "").replaceAll("_", "-")
  return Object.hasOwn(roles, roleName(role)) ? roleName(role) : undefined
}

export function prepareSpawn(ctx, state, event, settings) {
  const name = event.tool_name
  const input = event.tool_input ?? {}
  const itemIndex = Array.isArray(input.items) ? input.items.findIndex((i) => i?.type === "text") : -1
  const raw = input.message ?? input.items?.[itemIndex]?.text ?? ""
  const marker = typeof raw === "string" && raw.match(/^\s*\[omo:([a-z-]+)(?::([a-z-]+))?\]\s*/)
  let route
  try {
    route = desktopRoute(input.task_name)
  } catch (error) {
    return deny(error.message)
  }
  const role = route?.role ?? marker?.[1] ?? agentType(input.agent_type) ?? agentType(input.task_name)
  if (!role) return {}
  if (!settings.tasks) return deny("OMO worker dispatch is disabled. Check effective settings.")
  if (settings.taskLimits.hold) return deny(settings.taskLimits.hold)
  if (!route && (settings.taskLimits.global || settings.taskLimits.lanes)) {
    return deny("Use a fresh named OMO worker to track task concurrency.")
  }
  if (state.hostVeto) return deny("The host denied this turn. Wait for a new user request.")
  if (
    route &&
    ((marker &&
      (marker[1] !== role || (marker[2] && categoryName(marker[2]) !== categoryName(route.category)))) ||
      (input.agent_type && input.agent_type !== "default"))
  ) {
    return deny("Conflicting OMO role selectors. Use the returned task_name and one assignment.")
  }
  const problem = roleGuard(ctx.root, state, role)
  if (problem) return deny(problem)
  const uuidProtocol =
    "fork_context" in input ||
    name.startsWith("multi_agent_v1") ||
    (name === "spawn_agent" && !input.task_name && !("fork_turns" in input))
  if (settings.restricted && (!route || uuidProtocol || name === "Agent" || input.fork_turns !== "none")) {
    return deny("Model restrictions require a fresh named OMO launch with verifiable child identity.")
  }
  if (!route && !marker && role !== "plan-reviewer") return {}
  const updatedInput = { ...input }
  // A reviewer must not inherit the lead's claims in conversation history.
  if (role === "plan-reviewer" && name !== "Agent") {
    if (uuidProtocol) updatedInput.fork_context = false
    else updatedInput.fork_turns = "none"
  }
  if (!uuidProtocol && name !== "Agent" && updatedInput.fork_turns === undefined) {
    updatedInput.fork_turns = "none"
  }
  const fresh = uuidProtocol ? !updatedInput.fork_context : updatedInput.fork_turns === "none"
  if (!fresh && (input.model !== undefined || input.reasoning_effort !== undefined)) {
    return deny("Full-context forks inherit the parent model and effort. Use a fresh worker for overrides.")
  }
  const tag = !route && marker && raw.match(/\n\[claim:(omo_\w+)\]$/)
  const claimed = tag && liveClaim(ctx, state, tag[1])
  if (tag && (!claimed || claimed.dispatchHash !== digest(raw) || event.agent_id || !fresh)) {
    return deny("Use the exact dispatch of an active claim with a fresh context.")
  }
  let p
  try {
    const claim = route ? state.claims?.findLast((c) => c.name === input.task_name) : claimed
    p = workerProfile(
      {
        role,
        category: route?.category ?? marker?.[2],
        inherit: !fresh,
        model: input.model ?? claim?.model,
        reasoning_effort: input.reasoning_effort ?? claim?.effort,
      },
      settings,
      state.model,
    )
    if (route) return desktopSpawn(ctx, state, event, p, settings)
  } catch (error) {
    return deny(error.message)
  }
  if (typeof raw !== "string" || (input.message !== undefined && itemIndex >= 0)) {
    return deny("Use one message or items for this assignment.")
  }
  const key = dispatchKey(event)
  const starts =
    !event.agent_id &&
    key &&
    retain(
      state.workerStarts,
      {
        name: key,
        role: p.template,
        category: role === p.template ? p.category : undefined,
        toolId: event.tool_use_id,
        at: now(),
        claim: claimed?.name,
      },
      (s) => s.claim && state.dispatches?.some((j) => j.tool === s.toolId && !j.terminal),
      64,
    )
  if (starts && starts === state.workerStarts) return deny("Wait for pending worker launches to resolve.")
  let assignment = raw.slice(marker?.[0].length ?? 0, tag ? tag.index : undefined).trim()
  if (role === "plan-reviewer") {
    const refs = (state.planRefs ?? []).filter((ref) => validPlan(ctx.root, ref.path))
    const target = resolvePlanReviewTarget(assignment, { planArtifactReferences: () => refs }, ctx.root)
    if (target.kind === "deny") return deny(target.message)
    const file = normalized(ctx.root, target.path)
    if (!validPlan(ctx.root, file)) return deny("Review one regular workspace plan file.")
    let current
    try {
      current = checkReviewLaunch(state, file)
    } catch (error) {
      return deny(error.message)
    }
    assignment = buildPlanReviewPrompt(target.path)
    if (key) {
      registerReviewTarget(state, key)
      if (current) {
        const revision = digest(read(ctx.root, file))
        if (revision !== current.revision) {
          return deny("This review was launched against an earlier revision. Start a fresh round.")
        }
        if (
          state.reviewSpawns?.some((r) => r.launch === current.launch) ||
          state.dispatches?.some((r) => r.review?.launch === current.launch) ||
          state.reviewStarts?.some((r) => r.launch === current.launch)
        ) {
          return deny(
            "This round already dispatched a reviewer. Wait for its receipt, or mark an interrupted launch inconclusive.",
          )
        }
        state.reviewStarts = [
          ...(state.reviewStarts ?? []),
          {
            name: key,
            toolId: event.tool_use_id,
            target: file,
            revision,
            round: current.round,
            launch: current.launch,
          },
        ].slice(-64)
      }
    }
  }
  if (!assignment) return deny("Supply a concrete assignment after the OMO role marker.")
  const flags =
    role === "gate-reviewer" && settings.checks && settings.claimReceiptNudge
      ? unsupported(state, assignment, true)
      : ""
  if (role !== "plan-reviewer") {
    try {
      assignment = assignmentSkills(assignment, settings)
    } catch (error) {
      return deny(error.message)
    }
  }
  const selected = p.model
  if (fresh && selected && selected !== state.model) updatedInput.model = selected
  // SubagentStart exposes only the default agent type for marked spawns.
  // Send the right core with a clean assignment, avoiding a second lead
  // preset and any need to correlate concurrent callbacks by timing.
  let body
  try {
    body = workerMessage(p, [assignment, flags].filter(Boolean).join("\n\n"), {
      name: key,
      parent: ctx.session,
      nested: Boolean(event.agent_id),
      model: settings.presets && fresh ? selected : undefined,
    })
  } catch (error) {
    return deny(error.message)
  }
  if (itemIndex >= 0 && role !== "plan-reviewer") {
    updatedInput.items = input.items.map((item, i) => (i === itemIndex ? { ...item, text: body } : item))
  } else {
    if (role === "plan-reviewer") delete updatedInput.items
    updatedInput.message = body
  }
  // The UUID interface rejects every explicit effort for a model absent
  // from its catalog, even the parent's current effort. Preserve inheritance
  // for older or custom ids. Never overwrite an explicit caller choice.
  const supportsOverride =
    !uuidProtocol || /(?:^|\/)gpt-(?:6(?:[.-]|$)|5\.5\b|5\.6-luna\b)/i.test(selected ?? "")
  if (fresh && supportsOverride && input.reasoning_effort === undefined) {
    updatedInput.reasoning_effort = p.effort
  }
  if (claimed && (selected !== claimed.model || updatedInput.reasoning_effort !== claimed.effort)) {
    return deny("Use the model and effort returned by this claim.")
  }
  if (claimed) {
    if (!uuidProtocol || !event.tool_use_id) return deny("Use the claimed spawn for named workers.")
    const job = {
      name: claimed.name,
      role,
      category: p.category,
      tool: event.tool_use_id,
      marker: true,
      at: now(),
      requestedModel: selected,
      requestedEffort: p.effort,
    }
    try {
      reserve(ctx, state, job, claimed)
    } catch (error) {
      return deny(error.message)
    }
  }
  if (starts) state.workerStarts = starts
  if (!event.agent_id && key && fresh && verifierRoles.has(role)) {
    state.verifierStarts = [
      ...(state.verifierStarts ?? []),
      {
        name: key,
        role,
        toolId: event.tool_use_id,
        at: now(),
      },
    ].slice(-64)
  }
  // Codex requires 'allow' for updatedInput. This path is exclusive to
  // explicitly marked agent messages, never shell, patch or approval calls.
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
      updatedInput,
      additionalContext: p.warnings?.join("\n"),
    },
  }
}
