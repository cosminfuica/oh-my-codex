import { basename, relative, resolve, sep } from "node:path"
import { shellSegments } from "./native/claim-receipt/shell-words.mjs"
import { evaluateInvocationGuard, PLAN_GATED_AGENT_NAMES } from "./native/agents/invocation-guard.mjs"
import { interactionPolicyForAgent } from "./native/agents/interaction-policy.mjs"
import { resolvePlanReviewTarget, buildPlanReviewPrompt } from "./native/tools/task/plan-review-contract.mjs"
import { matchGate } from "./native/question-gates/gate-rule.mjs"
import { profile, roles, workerMessage } from "./roles.mjs"
import { completedResult, unsupported } from "./receipts.mjs"
import { assignmentSkills } from "./skills.mjs"
import { digest, json, now, read, safePath } from "./storage.mjs"

const patchHeader = /^\*\*\* (?:Add File|Update File|Move to|Delete File): (.+)$/gm
const allowedDocument = /^\.oh-my-codex\/(?:plans|drafts|notepads)\/(?:[\w.-]+\/)*[\w.-]+\.md$/
const evidence = /^\.oh-my-codex\/evidence\/(?:[^./\\][^/\\]*\/)*[^./\\][^/\\]*$/
const plan = /^\.oh-my-codex\/plans\/[\w.-]+\.md$/
const normalized = (root, path) => relative(root, resolve(root, path.trim())).split(sep).join("/")
// Current codex-rs builds concatenate the namespace without a separator.
const spawn = /^(?:(?:(?:collaboration|multi_agent_v1)(?:[.:/]|__)?)?spawn_agent|Agent)$/
const message =
  /^(?:(?:collaboration|multi_agent_v1)(?:[.:/]|__)?)?(send_message|send_input|followup_task|resume_agent)$/
const planOnly = (state) => state.modes?.some((mode) => ["ulw-plan", "hyperplan"].includes(mode))
const directEdit = (name, input) =>
  ["apply_patch", "Edit", "Write"].includes(name) ||
  (input.apply === true &&
    /^(?:mcp__)?(?:_?ast_grep(?:__|[.:/])(?:rewrite|scan)|(?:oh_my_codex(?:__|[.:/]))?lsp_rename)$/.test(
      name,
    ))
const deny = (permissionDecisionReason) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason,
  },
})

// Codex exposes two agent protocols depending on the selected model. The
// UUID-based one has no task_name, but the call id survives both tool hooks.
function dispatchKey(event) {
  const task = event.tool_input?.task_name
  if (typeof task === "string" && task) return task
  if (event.tool_use_id) return "call_" + digest(String(event.tool_use_id)).slice(0, 24)
}

const access = (role) => {
  if (!role || !Object.hasOwn(roles, role)) return
  if (profile(role).readOnly) return "read"
  if (["qa", "qa-executor", "gate-reviewer", "code-reviewer"].includes(role)) return "report"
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
  group.calls.push({ tool, scope: access(start?.role) })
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
  state.childScopes = [
    ...(state.childScopes ?? []),
    ...group.children.map((worker) => ({ worker, scope })),
  ].slice(-256)
}

function validPlan(root, path) {
  try {
    return plan.test(path) && Boolean(read(root, path, 2_097_152)?.trim())
  } catch {
    return false
  }
}

function scopedEdit(root, name, input, allowed) {
  const targets = []
  if (name === "apply_patch") {
    const body = input.command ?? input.patch ?? input.input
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
      if (!allowed.test(path)) return false
      try {
        safePath(root, path)
        return true
      } catch {
        return false
      }
    })
  )
}

const readers = new Set([
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "rg",
  "grep",
  "sed",
  "awk",
  "tee",
  "bat",
  "nl",
])
function planAccess(ctx, state, cmd, response, add) {
  if (!/(?:\.oh-my-codex\/plans\/|scaffold-plan\.mjs|ulw-execute\/SKILL\.md)/.test(cmd)) return
  // Match executable and argument tokens, never paths mentioned in echo,
  // comments, a heredoc or an inline script. Use only successful observations.
  for (const [command, ...args] of shellSegments(cmd.slice(0, 32_768))) {
    const exe = basename(command)
    if (
      exe === "node" &&
      args[0] &&
      basename(args[0]) === "scaffold-plan.mjs" &&
      /^[a-z0-9][a-z0-9-]{0,79}$/.test(args[1] ?? "") &&
      !args.includes("--draft-only")
    ) {
      add(`.oh-my-codex/plans/${args[1]}.md`)
    }
    if (!readers.has(exe) || (response === "" && exe !== "tee")) continue
    // The first operand of a search command is its expression.
    const operands = args.filter((arg) => arg && !arg.startsWith("-"))
    if (["rg", "grep", "sed", "awk"].includes(exe)) operands.shift()
    for (const file of operands) {
      if (/(?:^|\/)skills\/ulw-execute\/SKILL\.md$/.test(file)) state.executing = true
      if (file.endsWith(".md")) add(file)
    }
  }
}

// Native requires user intent AND actual plan access. A model reading a skill
// or a .oh-my-codex/plans entry already on disk is insufficient. Store paths only.
export function observePlanning(ctx, state, event) {
  if (spawn.test(event.tool_name)) {
    const name = dispatchKey(event)
    const match = (item) => item.name === name && (!item.toolId || item.toolId === event.tool_use_id)
    const verifier = name && state.verifierStarts?.findLast(match)
    const start = name && state.workerStarts?.findLast(match)
    if (name && (start || verifier || state.reviewTargets?.includes(name))) {
      let output = event.tool_response
      if (typeof output === "string") {
        try {
          output = JSON.parse(output)
        } catch {
          return
        }
      }
      const id = output?.agent_id ?? output?.task_name
      if (typeof id === "string" && id.length && id.length <= 128) {
        if (start) {
          state.workerRoles = [...(state.workerRoles ?? []), { worker: id, role: start.role }].slice(-256)
          state.workerStarts = state.workerStarts.filter((item) => item !== start)
        }
        if (verifier) {
          state.verifierSpawns = [...(state.verifierSpawns ?? []), { ...verifier, worker: id }].slice(-256)
          state.verifierStarts = state.verifierStarts.filter((item) => item !== verifier)
          return
        }
        if (!state.reviewTargets?.includes(name)) return
        registerReviewTarget(state, id)
        const pending = state.reviewStarts?.findLast(match)
        if (pending) {
          state.reviewSpawns = [...(state.reviewSpawns ?? []), { ...pending, worker: id }].slice(-64)
          state.reviewStarts = state.reviewStarts.filter((item) => item.name !== name)
        }
      }
    }
    return
  }
  const input = event.tool_input ?? {}
  const cmd = input.command ?? input.patch ?? input.input ?? ""
  if (typeof cmd !== "string" || state.executing || completedResult(event.tool_response).failed) return
  const paths = new Set()
  function add(file) {
    if (typeof file !== "string" || paths.size >= 30) return
    const path = normalized(ctx.root, file)
    if (!paths.has(path) && validPlan(ctx.root, path)) paths.add(path)
  }
  if (event.tool_name === "apply_patch") {
    for (const [, file] of cmd.matchAll(patchHeader)) add(file)
  } else if (["Edit", "Write"].includes(event.tool_name)) {
    add(input.file_path ?? input.filePath ?? input.path)
  } else if (event.tool_name === "Bash") {
    planAccess(ctx, state, cmd, event.tool_response, add)
  }
  if (!paths.size) return
  const refs = new Map((state.planRefs ?? []).map((ref) => [ref.path, ref]))
  for (const path of paths) {
    const count = (refs.get(path)?.count ?? 0) + 1
    refs.delete(path)
    refs.set(path, { path, count, lastTouchedAt: (state.planClock = (state.planClock ?? 0) + 1) })
  }
  state.planRefs = [...refs.values()].slice(-30)
  state.plans = state.planRefs.map((ref) => ref.path)
}

function registerReviewTarget(state, name) {
  state.reviewTargets = [...new Set([...(state.reviewTargets ?? []), name])].slice(-256)
}

export function roleGuard(root, state, role) {
  if (!PLAN_GATED_AGENT_NAMES.has(role)) return
  const result = evaluateInvocationGuard(role, {
    hasInvoked: (name) => name === "ulw-execute" && Boolean(state.executing),
    hasUserRequested: (name) => name === "ulw-plan" && Boolean(state.planning),
    hasPlanArtifact: () => state.plans?.some((path) => validPlan(root, path)) ?? false,
  })
  if (result.kind === "deny") return result.message
}

export function agentType(name) {
  if (typeof name !== "string" || !/^omo[-_]/.test(name)) return
  const role = name.replace(/^omo[-_](?:(?:native|senpi)[-_])?/, "").replaceAll("_", "-")
  return Object.hasOwn(roles, role) ? role : undefined
}

export function preTool(ctx, state, event, settings) {
  const name = event.tool_name
  const input = event.tool_input ?? {}
  if (message.test(name)) {
    const target = input.target ?? input.id ?? input.agent_id
    if (
      typeof target === "string" &&
      state.reviewTargets?.some((t) => target === t || target === "/root/" + t)
    ) {
      return deny(interactionPolicyForAgent("plan-reviewer").sendDenialReminder)
    }
  }
  const childRole =
    agentType(event.agent_type) ?? state.workerRoles?.findLast((item) => item.worker === event.agent_id)?.role
  const scope = childRole
    ? access(childRole)
    : state.childScopes?.findLast((item) => item.worker === event.agent_id)?.scope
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
    /^(?:(?:functions|message_user)[.:/]?)?(?:request_user_input(?:_async)?|ask_user_question)$/.test(name) &&
    matchGate(input)
  ) {
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        additionalContext:
          "This decision requires an explicit user response. Keep working only on independent items until it arrives.",
      },
    }
  }
  if (!spawn.test(name)) return {}
  const itemIndex = Array.isArray(input.items) ? input.items.findIndex((i) => i?.type === "text") : -1
  const raw = input.message ?? input.items?.[itemIndex]?.text ?? ""
  const marker = typeof raw === "string" && raw.match(/^\[omo:([a-z-]+)(?::([a-z-]+))?\]\s*/)
  const role = marker?.[1] ?? agentType(input.agent_type) ?? agentType(input.task_name)
  if (!role) return {}
  const problem = roleGuard(ctx.root, state, role)
  if (problem) return deny(problem)
  if (!marker && role !== "plan-reviewer") return {}
  if (!Object.hasOwn(roles, role)) return deny("Unknown OMO role. Check omo_role before dispatch.")
  const selected = input.model ?? state.model
  let p
  try {
    p = profile(role, marker?.[2], settings.efforts, selected, settings.personas)
  } catch (error) {
    return deny(error.message)
  }
  if (typeof raw !== "string" || (input.message !== undefined && itemIndex >= 0)) {
    return deny("Use one message or items for this assignment.")
  }
  const key = dispatchKey(event)
  const uuidProtocol =
    "fork_context" in input ||
    name.startsWith("multi_agent_v1") ||
    (name === "spawn_agent" && !input.task_name && !("fork_turns" in input))
  let assignment = raw.slice(marker?.[0].length ?? 0).trim()
  if (role === "plan-reviewer") {
    const refs = (state.planRefs ?? []).filter((ref) => validPlan(ctx.root, ref.path))
    const target = resolvePlanReviewTarget(assignment, { planArtifactReferences: () => refs }, ctx.root)
    if (target.kind === "deny") return deny(target.message)
    const file = normalized(ctx.root, target.path)
    if (!validPlan(ctx.root, file)) return deny("Review one regular workspace plan file.")
    assignment = buildPlanReviewPrompt(target.path)
    if (key) {
      registerReviewTarget(state, key)
      const plan = file.slice(".oh-my-codex/plans/".length, -3)
      let current
      try {
        current = json(ctx.root, `.oh-my-codex/reviews/${plan}.json`)?.rounds?.at(-1)
      } catch {
        return deny("Cannot read the review state. Inspect this plan before dispatching.")
      }
      if (current?.status === "launching" && current.lead === ctx.session) {
        const revision = digest(read(ctx.root, file))
        if (revision !== current.revision) {
          return deny("This review was launched against an earlier revision. Start a fresh round.")
        }
        if (
          state.reviewSpawns?.some((r) => r.launch === current.launch) ||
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
      assignment = assignmentSkills(assignment, settings.disabledSkills)
    } catch (error) {
      return deny(error.message)
    }
  }
  const updatedInput = { ...input }
  // A reviewer must not inherit the lead's claims in conversation history.
  if (role === "plan-reviewer" && name !== "Agent") {
    if (uuidProtocol) updatedInput.fork_context = false
    else updatedInput.fork_turns = "none"
  }
  const fresh = uuidProtocol ? !updatedInput.fork_context : updatedInput.fork_turns === "none"
  // SubagentStart exposes only the default agent type for marked spawns.
  // Send the right core with a clean assignment, avoiding a second lead
  // preset and any need to correlate concurrent callbacks by timing.
  const body = workerMessage(p, [assignment, flags].filter(Boolean).join("\n\n"), {
    name: key,
    parent: ctx.session,
    nested: Boolean(event.agent_id),
    model: settings.presets && fresh ? selected : undefined,
  })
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
  if (!event.agent_id && key) {
    state.workerStarts = [
      ...(state.workerStarts ?? []),
      { name: key, role, toolId: event.tool_use_id },
    ].slice(-64)
  }
  if (
    !event.agent_id &&
    key &&
    fresh &&
    ["gate-reviewer", "code-reviewer", "qa-executor", "qa"].includes(role)
  ) {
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
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput } }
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
