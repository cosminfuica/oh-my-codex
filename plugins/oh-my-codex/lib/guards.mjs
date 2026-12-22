import { interactionPolicyForAgent } from "./native/agents/interaction-policy.mjs"
import { matchGate } from "./native/question-gates/gate-rule.mjs"
import { observeDecision } from "./decisions.mjs"
import { profile, roleName, roles, verifierRoles } from "./roles.mjs"
import { targetJob } from "./worker-lifecycle.mjs"
import { claimedJob, liveClaim } from "./worker-claim.mjs"
import { childIdentity } from "./worker-identity.mjs"
import { guardedChild, pinnedChild, retain, safePath } from "./storage.mjs"
import { dispatchKey, spawn } from "./dispatch-name.mjs"
import { normalized } from "./plan-observation.mjs"
import { patchBody, patchHeader } from "./rules.mjs"
import { agentType, deny, prepareSpawn } from "./agent-spawn.mjs"

const allowedDocument = /^\.oh-my-codex\/(?:plans|drafts|notepads)\/(?:[\w.-]+\/)*[\w.-]+\.md$/
const evidence = /^\.oh-my-codex\/evidence\/(?:[^./\\][^/\\]*\/)*[^./\\][^/\\]*$/
const message =
  /^(?:(?:collaboration|multi_agent_v1)(?:[.:/]|__)?)?(send_message|send_input|followup_task|resume_agent)$/
const planOnly = (state) => state.modes?.some((mode) => ["ulw-plan", "hyperplan"].includes(mode))
const directEdit = (name, input) =>
  ["apply_patch", "Edit", "Write"].includes(name) ||
  (input.apply === true &&
    /^(?:mcp__)?(?:_?ast_grep(?:__|[.:/])(?:rewrite|scan)|(?:oh_my_codex(?:__|[.:/]))?lsp_rename)$/.test(
      name,
    ))

export function workerAction(event) {
  return (
    event?.hook_event_name === "PreToolUse" &&
    (spawn.test(event.tool_name) ||
      message.test(event.tool_name) ||
      (event.agent_id && directEdit(event.tool_name, event.tool_input ?? {})))
  )
}

// A child may reach PreToolUse before SubagentStart joins its UUID to a
// named launch. A late header may restore a restriction, never grant rights.
function unboundScope(ctx, state, event) {
  const group = state.launchGroup
  const { name } = childIdentity(event, ctx.home)
  const matches = (entry) => !name || entry.name === name
  if (!name && state.children?.includes(event.agent_id)) {
    // A started child in an all-restricted batch may still lack its scope
    // until the host confirms every launch. Never include a mixed native batch.
    if (group?.children.includes(event.agent_id) && group.calls.every((call) => call.scope)) return "pending"
  } else if (
    group?.calls.some((call) => call.scope && matches(call)) ||
    state.workerStarts?.some(matches) ||
    state.dispatches?.some((job) => !job.worker && !job.terminal && matches(job))
  ) {
    return "pending"
  }
  if (!name) return
  const entries = state.workerRoles?.filter((item) => item.worker === "/root/" + name)
  if (entries?.length === 1) return access(entries[0].role)
}

const access = (role) => {
  if (!role || !Object.hasOwn(roles, roleName(role))) return
  if (profile(role).readOnly) return "read"
  if (verifierRoles.has(role)) return "report"
}

// Named Codex spawns return /root/name, but subsequent hook calls identify
// the child by UUID. SubagentStart can arrive on either side of PostToolUse.
// Associate restrictions only within a confirmed, single-policy batch.
// Never infer a particular worker's identity from the order of callbacks.
export function trackLaunch(state, event, decision) {
  if (
    !spawn.test(event.tool_name) ||
    decision?.permissionDecision === "deny" ||
    !event.tool_input?.task_name ||
    !event.tool_use_id
  ) {
    return
  }
  const tool = event.tool_use_id
  const start =
    !event.agent_id &&
    state.workerStarts?.findLast((item) => item.toolId === tool && item.name === dispatchKey(event))
  const group = (state.launchGroup ??= { calls: [], children: [] })
  if (group.calls.length >= 64 || group.calls.some((c) => c.tool === tool)) {
    group.ambiguous = true
    return
  }
  group.calls.push({ tool, name: dispatchKey(event), role: start?.role, scope: access(start?.role) })
}

export function correlateLaunch(state, event) {
  const group = state.launchGroup
  if (!group) return
  if (event.hook_event_name === "SubagentStart") {
    if (!event.agent_id || group.children.includes(event.agent_id)) return
    group.children.push(event.agent_id)
  } else {
    const call = group.calls.find((item) => item.tool === event.tool_use_id)
    if (!call) return
    let response = event.tool_response
    if (typeof response === "string") {
      try {
        response = JSON.parse(response)
      } catch {
        response = null
      }
    }
    if (typeof response?.task_name !== "string" || response.isError) {
      group.calls = group.calls.filter((item) => item !== call)
      if (group.children.length) group.ambiguous = true
    } else call.confirmed = true
  }
  if (group.children.length < group.calls.length || group.calls.some((call) => !call.confirmed)) return
  delete state.launchGroup
  const scope = group.calls[0]?.scope
  if (
    !scope ||
    group.ambiguous ||
    group.children.length !== group.calls.length ||
    !group.calls.every((call) => call.scope === scope)
  ) {
    return
  }
  for (const worker of group.children) {
    state.childScopes = retain(state.childScopes, { worker, scope }, (s) => pinnedChild(state, s.worker))
  }
}

function scopedEdit(root, name, input, allowed) {
  const targets = []
  if (name === "apply_patch") {
    const body = patchBody(input)
    if (typeof body !== "string") return false
    for (const [, file] of body.matchAll(patchHeader)) targets.push(file)
  } else {
    for (const field of ["file_path", "filePath", "path"]) {
      if (Object.hasOwn(input, field)) targets.push(input[field])
    }
  }
  return (
    targets.length > 0 &&
    targets.every((file) => {
      if (typeof file !== "string" || file.split(/[\\/]/).includes("..")) return false
      const path = normalized(root, file)
      if (
        Array.isArray(allowed)
          ? !allowed.some((base) => path === base || path.startsWith(base + "/"))
          : !allowed.test(path)
      ) {
        return false
      }
      try {
        safePath(root, path)
        return true
      } catch {
        return false
      }
    })
  )
}

function missingAssignment(ctx, state, target) {
  return (
    typeof target === "string" &&
    (/^(?:\/root\/)?omo_\w+__g_[a-f0-9]{12}_/.test(target) ||
      state.childScopes?.some((item) => item.worker === target && item.marker) ||
      state.claims?.some((c) => c.worker === target || c.name === target || "/root/" + c.name === target) ||
      guardedChild(ctx, target))
  )
}

export function preTool(ctx, state, event, settings) {
  const name = event.tool_name
  const input = event.tool_input ?? {}
  if (message.test(name)) {
    const target = input.target ?? input.id ?? input.agent_id
    const job =
      targetJob(state, target) ?? state.dispatches?.findLast((j) => !j.marker && target === "/root/" + j.name)
    if ((!job || !claimedJob(job)) && missingAssignment(ctx, state, target)) {
      return deny("Wait for Codex to confirm the OMO worker assignment.")
    }
    if (job && state.hostVeto) return deny("Host veto. Wait for a new request before contacting this worker.")
    if (
      job &&
      (job.terminal || job.failure || job.revoked || (claimedJob(job) && !liveClaim(ctx, state, job.name)))
    ) {
      return deny("Worker assignment ended. Use a fresh authorized attempt.")
    }
    if (
      typeof target === "string" &&
      state.reviewTargets?.some((t) => target === t || target === "/root/" + t)
    ) {
      return deny(interactionPolicyForAgent("plan-reviewer").sendDenialReminder)
    }
  }
  const childRole =
    agentType(event.agent_type) ?? state.workerRoles?.findLast((item) => item.worker === event.agent_id)?.role
  let scope = childRole
    ? access(childRole)
    : state.childScopes?.findLast((item) => item.worker === event.agent_id)?.scope
  if (event.agent_id && (directEdit(name, input) || spawn.test(name))) {
    const job = state.dispatches?.findLast((j) => j.worker === event.agent_id)
    if ((!job || !claimedJob(job)) && missingAssignment(ctx, state, event.agent_id)) {
      return deny("Missing worker assignment.")
    }
    if (job) scope = access(job.template ?? job.role) ?? scope
    if (!job && !childRole && !scope) scope = unboundScope(ctx, state, event)
    if (scope === "pending") {
      return deny("Wait for Codex to confirm the OMO worker assignment before editing or delegating.")
    }
    if (job?.terminal || job?.revoked || job?.failure || (job && spawn.test(name))) {
      return deny("Stop this assignment and return to the lead.")
    }
    if (job && claimedJob(job)) {
      const claim = liveClaim(ctx, state, job.name)
      if (!claim?.active || input.apply === true || !scopedEdit(ctx.root, name, input, claim.writes ?? [])) {
        return deny("This edit is outside the active OMO assignment. Return to the lead.")
      }
    }
  }
  if (event.agent_id && (planOnly(state) || scope === "read")) {
    if (directEdit(name, input)) {
      return deny("OMO advisory workers are read-only. Report findings to the lead.")
    }
    if (spawn.test(name)) return deny("Advisory workers must leave delegation to the lead.")
  }
  if (event.agent_id && scope === "report") {
    if (spawn.test(name)) return deny("Review and QA workers must leave delegation to the lead.")
    if (directEdit(name, input) && (input.apply === true || !scopedEdit(ctx.root, name, input, evidence))) {
      return deny(
        "Review and QA workers may only write their assigned reports and artifacts under .oh-my-codex/evidence/. Return the report inline if needed.",
      )
    }
  }
  if (
    planOnly(state) &&
    directEdit(name, input) &&
    (input.apply === true || !scopedEdit(ctx.root, name, input, allowedDocument))
  ) {
    return deny(
      "OMO planning is read-only outside .oh-my-codex/plans, .oh-my-codex/drafts and .oh-my-codex/notepads Markdown. Stay in planning until the user asks for implementation.",
    )
  }
  if (
    /^(?:(?:functions|message_user)[.:/]?)?(?:request_user_input(?:_async)?|ask_user_question)$/.test(name)
  ) {
    if (!event.agent_id && state.planning && event.turn_id === state.turn) state.reviewQuestion = true
    if (!matchGate(input)) return {}
    observeDecision(ctx, state, event)
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        additionalContext:
          "This decision requires an explicit user response. Keep working only on independent items until it arrives.",
      },
    }
  }
  if (!spawn.test(name)) return {}
  return prepareSpawn(ctx, state, event, settings)
}

export function workerStop(state, event) {
  if (event.stop_hook_active || state.interrupted || !state.modes?.length || !event.agent_id) return {}
  const text = event.last_assistant_message?.trim() ?? ""
  if (
    !text ||
    text.length > 200 ||
    !/^(?:OK|yes|got it|understood|done|completed|on it|I(?:'|’)ll (?:start|look|check|investigate|work)\b.*)[.!]?$/i.test(
      text,
    )
  ) {
    return {}
  }
  if (state.nudged?.includes(event.agent_id)) return {}
  state.nudged = [...(state.nudged ?? []), event.agent_id].slice(-64)
  return {
    decision: "block",
    reason:
      "Return the assigned deliverable and observed evidence, or name the concrete blocker. An acknowledgement alone does not complete this assignment.",
  }
}
