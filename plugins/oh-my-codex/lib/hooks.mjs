import { join } from "node:path"
import { mkdirSync, unlinkSync } from "node:fs"
import {
  bindChild,
  check,
  childConflict,
  context,
  digest,
  interrupted,
  interruptFile,
  json,
  locked,
  retain,
  safePath,
  sessionFile,
  stat,
  vetoFile,
  write,
} from "./storage.mjs"
import { config } from "./config.mjs"
import { hostTurn, leadInput, projectSession, staleInput } from "./turns.mjs"
import { calibration, presetCore } from "./prompts.mjs"
import { correlateLaunch, preTool, trackLaunch, workerStop } from "./guards.mjs"
import { agentType, deny } from "./agent-spawn.mjs"
import { observePlanRevision } from "./review.mjs"
import { observePlanning } from "./plan-observation.mjs"
import { bindVerifier, completedResult, observe, observeVerifier } from "./receipts.mjs"
import { observeDecision, publishDenial } from "./decisions.mjs"
import { profile } from "./roles.mjs"
import { TODO_FANOUT_REMINDER } from "./native/todo-fanout-reminder/reminder.mjs"
import { githubCommand } from "./native/github-cli-reminder/detect.mjs"
import { editStamp, matchingRules, patchInfo, reference } from "./rules.mjs"
import { postEditHint } from "./post-edit.mjs"
import { commentFeedback } from "./comments.mjs"
import { graphCheck, readGuidance } from "./handoffs.mjs"
import { checkStartupSettings, clearPending, desktopResult, startWorker } from "./desktop.mjs"
import { childIdentity } from "./worker-identity.mjs"
import {
  deliverLaunch,
  observeFollowup,
  observeLaunch,
  observeStop,
  reconcile,
  targetJob,
  hostFailure,
  rejectReview,
} from "./worker-lifecycle.mjs"
import { observeUpdate } from "./pool.mjs"
import { liveClaim, syncClaims } from "./worker-claim.mjs"
import { observeVerdict } from "./plan-dispatch.mjs"
import { observeCheck, observeCompletion } from "./memory/learning.mjs"
import { matchWorker, prepareWorker, workerRecall } from "./memory/recall.mjs"
import { currentRun, sessionGuidance } from "./session-guidance.mjs"
import { stop } from "./stop.mjs"
import { observeNotepad } from "./recovery.mjs"
import { workerFeedback } from "./feedback.mjs"
import { clearRetry, missingResult, observeShell } from "./feedback-signals.mjs"
import { fallbackHint, progressHint, recordActivity } from "./overview.mjs"

const threadLock = (id) => sessionFile(id) + ".lock"
const noAction = {}

function extra(event, fragments) {
  const additionalContext = fragments.filter(Boolean).join("\n\n")
  return additionalContext ? { hookSpecificOutput: { hookEventName: event, additionalContext } } : noAction
}

// Arm continuation only through a successful tool call in the same turn.
// A repository's boulder file or a different thread can never arm the hook.
export function bindRun(ctx, result, settings, args) {
  if (!ctx.data || (!ctx.turn && !ctx.hostBound)) return
  // withRunWriter still holds the thread lock during registration.
  const file = sessionFile(ctx.session)
  const state = json(ctx.data, file)
  if (state?.cwd !== ctx.root || state.turn !== ctx.turn || interrupted(ctx.data, state)) return
  if (ctx.turn) {
    const keys = new Set(state.active ?? [])
    keys.delete(result.key)
    if (result.status === "active") keys.add(result.key)
    state.active = [...keys]
    state.key = state.active.at(-1) ?? result.key
    if (state.delivery && !state.deliveryKeys?.includes(result.key)) {
      state.deliveryKeys = [...(state.deliveryKeys ?? []), result.key]
    }
  }
  syncClaims(state, result)
  observeCompletion({ ctx, state, settings }, result, args)
  write(ctx.data, file, state)
}

const partial =
  "Partial edit coverage. Hooks inspect up to 32 paths and show 10. Reconcile all paths via omo_status detail changes with your pre-edit baseline. Pass nextCursor as cursor with revision until absent. Without a baseline review the full diff and untracked files, separating prior work."

function editInfo(root, input = {}) {
  const text = input.command ?? input.patch ?? input.input ?? input.patchText
  return patchInfo(root, typeof text === "string" ? text : "", input)
}

function editFeedback(ctx, state, event, settings, plugin) {
  if (
    /^(?:(?:collaboration|multi_agent_v1)(?:[.:/]|__)?)?wait_agent$|^multi_agent_v1(?:[.:/]|__)?wait$/.test(
      event.tool_name,
    )
  ) {
    if (event.agent_id || completedResult(event.tool_response).failed || event.tool_response?.timed_out) {
      return []
    }
    const run = currentRun(ctx, state)
    if (
      run?.mode === "graph" &&
      run.status === "active" &&
      run.nodes.some((n) => n.worker && n.status === "running")
    ) {
      return [graphCheck(state.model, "node")]
    }
    return []
  }
  if (event.tool_name === "update_plan") {
    if (
      !settings.reminders ||
      !state.armed ||
      state.sized ||
      !event.tool_input?.plan?.length ||
      completedResult(event.tool_response).failed
    ) {
      return []
    }
    state.sized = true
    return [TODO_FANOUT_REMINDER, "Delegate only when the host and user allow it."]
  }
  if (!event.agent_id) {
    const before = state.planClock
    observePlanning(ctx, state, event)
    if (state.planClock !== before) observePlanRevision(ctx, state, before ?? 0)
  }
  const operation =
    settings.checks &&
    settings.githubReminder &&
    !settings.disabledSkills.includes("github") &&
    !event.agent_id &&
    !state.interrupted &&
    !state.hostVeto &&
    (!event.turn_id || state.turn === event.turn_id) &&
    githubCommand(event)
  if (event.tool_name === "Bash" || operation) {
    let hint
    if (event.tool_name === "Bash" && typeof event.tool_input?.command === "string") {
      if (settings.keywords && !settings.disabledSkills.includes("ultrawork")) observeNotepad(state, event)
      if (settings.checks && !event.agent_id) observe(ctx, state, event)
      hint = !event.agent_id && observeCheck(ctx, state, event, settings)
    }
    if (!operation) return [hint]
    return [
      hint,
      `OMO GitHub reminder for gh ${operation.command}. Prefer the connected GitHub operation when available. ${operation.advice} See ${join(plugin, "skills/github/SKILL.md")} for the authorized CLI fallback.`,
    ]
  }
  if (completedResult(event.tool_response).failed) return []
  const { files, warnings, incomplete } = editInfo(ctx.root, event.tool_input)
  if (!files.length && !incomplete) return []
  if (settings.checks) observe(ctx, state, { ...event, incompleteEdit: incomplete }, files)
  const rules = settings.rules && matchingRules(ctx, state, files, event.agent_id)
  if (!settings.checks || state.planOnly) return [rules]
  const notified = new Set(state.postEdit)
  const changed = files.filter((path) => {
    const key = editStamp(ctx.root, path)
    if (!key) return true
    if (notified.has(key)) return false
    notified.add(key)
    return true
  })
  const postEdit = changed.length && postEditHint(ctx.root, changed, settings, plugin)
  if (postEdit) state.postEdit = [...notified].slice(-100)
  const comments =
    files.length &&
    settings.commentChecker &&
    commentFeedback(ctx, state, event, files, settings.commentChecker)
  return [
    (incomplete || changed.length > 10 || changed.some((name) => name.length > 256)) && partial,
    rules,
    postEdit,
    comments,
    ...warnings,
  ]
}

function recordUpdate(ctx, state, event) {
  if (state.hostVeto) return
  const target = event.hook_event_name === "SubagentStop" ? event.agent_id : event.tool_input?.target
  const job = targetJob(state, target)
  if (!job?.claimed || !liveClaim(ctx, state, job.name)) return
  observeUpdate(state, event)
}

export function hook(event, { data, plugin, home, startedAt = performance.now() }) {
  const type = event.hook_event_name
  if (!event.session_id || !event.cwd || !data || !plugin) return noAction
  const leadEvent = type === "SessionStart" || type === "UserPromptSubmit"
  const ending = type === "SessionEnd"
  const modelEvent = type === "PostModelRequest"
  if (event.agent_id && (leadEvent || type === "Interrupt" || ending || modelEvent)) return noAction
  const ctx = { ...context(event.cwd, event.session_id, data), home }
  mkdirSync(data, { recursive: true, mode: 0o700 })
  const file = sessionFile(ctx.session)
  // The host can kill a hook before a contended thread lock times out.
  // Publish cancellation first; the next lock holder can finish revocation.
  const veto = type === "Stop" && !event.agent_id && event.turn_id && hostFailure(event)
  let endingTurn
  if (type === "Interrupt" || ending || veto) {
    const bound = json(data, file)
    if (
      bound?.cwd !== ctx.root ||
      bound.session !== ctx.session ||
      (event.turn_id && event.turn_id !== hostTurn(bound)) ||
      (ending && bound.ended)
    ) {
      return noAction
    }
    if (ending) endingTurn = hostTurn(bound)
    write(data, veto ? vetoFile(bound) : interruptFile(bound), "")
    if (!veto && !ending && stat(safePath(data, threadLock(ctx.session)))) return noAction
  } else if (type === "UserPromptSubmit" || (type === "PostToolUse" && event.tool_input?.questions)) {
    const bound = json(data, file)
    if (type === "UserPromptSubmit" && staleInput(bound, event)) return noAction
    publishDenial(ctx, bound, event)
  }
  // Leave time in the host budget for persisting the receipt and flushing stdout.
  const starting = type === "SubagentStart"
  const deadline = startedAt + (ending ? 2600 : 4700)
  ctx.deadline = deadline - 100
  const prepared = starting && prepareWorker(ctx, json(data, file), event)
  const handle = () => {
    const old = json(data, file)
    if (leadEvent && staleInput(old, event)) return noAction
    if (old && (old.cwd !== ctx.root || old.session !== ctx.session) && !leadEvent) {
      if (type === "PreToolUse" && event.agent_id) {
        return deny("The worker workspace has changed. Return to the lead.")
      }
      return noAction
    }
    const before = JSON.stringify(old)
    const state = projectSession(old, ctx)
    if (leadEvent) leadInput(state, event)
    if (modelEvent) {
      if (!old || state.ended || state.interrupted || !state.turn || state.turn !== event.turn_id) {
        return noAction
      }
      recordActivity(state, config(ctx.root, home), event)
      if (before !== JSON.stringify(state)) write(data, file, state)
      return noAction
    }
    const marker = safePath(data, interruptFile(state))
    const pending = stat(marker)
    if (ending && hostTurn(state) !== endingTurn) return noAction
    // Two shutdown processes can publish the same marker before either gets the lock.
    if (ending && state.ended) {
      if (pending) unlinkSync(marker)
      return noAction
    }
    const vetoMarker = safePath(data, vetoFile(state))
    const vetoed = stat(vetoMarker)
    if (state.startTurn && (pending || vetoed)) state.startHeld = true
    if (pending) {
      delete state.reviewContinuation
      observeDecision(ctx, state, { hook_event_name: "Interrupt" })
      clearPending(state)
      state.children = []
      state.interrupted = true
      state.memoryTurn = { disabled: true }
      state.armed = false
      state.active = []
    }
    if (vetoed) {
      state.hostVeto = true
      for (const worker of state.ordinary ?? []) delete worker.pending
      state.hold = veto?.reason ?? "Host denied this turn"
      state.memoryTurn = { disabled: true }
      rejectReview(state, () => true)
      for (const job of state.dispatches ?? []) {
        if (job.review || job.checkpointAt) job.revoked = true
      }
      observeDecision(ctx, state, { hook_event_name: "Interrupt" })
    } else if (!pending && type !== "UserPromptSubmit" && type !== "PostToolUse") {
      observeDecision(ctx, state)
    }
    const previousPreset = presetCore(state.model)
    if (event.model && leadEvent) state.model = event.model
    const settings = config(ctx.root, home, event.tool_input?.model ?? event.model ?? state.model)
    let output = noAction
    if (leadEvent) {
      const compact = type === "SessionStart" && event.source === "compact"
      output = extra(type, sessionGuidance({ ctx, state, settings, plugin, previousPreset }, event))
      if (compact) {
        if (!pending && stat(marker)) return noAction
        const signature = digest(JSON.stringify(output))
        if (state.compactSignature === signature) output = noAction
        state.compactSignature = signature
      } else delete state.compactSignature
    } else if (ending) {
      clearRetry(ctx)
      state.ended = true
      for (const field of [
        "claimReceipts",
        "rules",
        "postEdit",
        "sized",
        "nudged",
        "progressLine",
        "commentReports",
        "taskGuidance",
        "feedbackGuided",
        "feedbackDisabled",
        "feedbackFallbacks",
        "feedbackStall",
      ]) {
        delete state[field]
      }
    } else if (type === "PreCompact" || type === "PostCompact") {
      // Codex accepts context only on SessionStart(compact).
      if (type === "PreCompact" && !event.agent_id && (!event.turn_id || state.turn === event.turn_id)) {
        delete state.compactSignature
      }
    } else if (type === "Stop") {
      output = stop(ctx, state, event, settings)
      if (output.decision && stat(marker)) return noAction
      if (output.decision) state.continued = digest(output.reason)
    } else if (type === "PreToolUse") {
      output = preTool(ctx, state, event, settings)
      if (output.hookSpecificOutput?.permissionDecision !== "deny") {
        observeFollowup(ctx, state, event)
        if (
          settings.rules &&
          (["Edit", "Write", "apply_patch"].includes(event.tool_name) || event.tool_input?.apply === true)
        ) {
          const { files, incomplete } = editInfo(ctx.root, event.tool_input)
          output = extra(type, [incomplete && partial, matchingRules(ctx, state, files, event.agent_id)])
        }
        recordUpdate(ctx, state, event)
        const hint = bindVerifier(state, event)
        if (hint && output.hookSpecificOutput) {
          const result = output.hookSpecificOutput
          result.additionalContext = [result.additionalContext, hint].filter(Boolean).join("\n")
        }
      }
      trackLaunch(state, event, output.hookSpecificOutput)
      matchWorker(ctx, state, event, settings)
    } else if (type === "PostToolUse") {
      observeFollowup(ctx, state, event)
      observeShell(ctx, state, event, settings)
      desktopResult(ctx, state, event)
      recordUpdate(ctx, state, event)
      reconcile(state, event)
      correlateLaunch(state, event)
      output = extra(type, [
        observeDecision(ctx, state, event),
        ...editFeedback(ctx, state, event, settings, plugin),
        progressHint(ctx, state, event, settings),
        fallbackHint(state, event, settings),
      ])
    } else if (type === "SubagentStop") {
      const job = event.agent_id && state.dispatches?.findLast((j) => j.worker === event.agent_id)
      const failure = state.interrupted
        ? { status: "interrupted", reason: "Parent interrupted" }
        : hostFailure(event)
      output =
        settings.continuation && !job?.terminal && !job?.revoked && !event.status && !failure
          ? workerStop(state, event)
          : noAction
      if (!output.decision && event.agent_id) {
        const plain = state.ordinary?.find((item) => item.worker === event.agent_id)
        if (plain) {
          delete plain.pending
          plain.idle = !failure && !job && state.children?.includes(event.agent_id)
        }
        if (state.children) state.children = state.children.filter((id) => id !== event.agent_id)
        if (!failure && !job?.stopped && !job?.revoked && (!job?.terminal || job.status === "stopped")) {
          if (
            settings.feedback &&
            !settings.invalid &&
            job?.confirmed &&
            !job.failure &&
            state.turn === event.turn_id &&
            !String(event.last_assistant_message ?? "").trim()
          ) {
            missingResult(ctx, state)
          }
          recordUpdate(ctx, state, event)
          observeVerdict(state, job, event)
          observeVerifier(state, job, event)
        }
        const early = observeStop(state, job, event.agent_id, failure)
        if (early && !failure) {
          // Project both possible verdicts without retaining the reply or
          // attributing it to a reviewer before the host returns the UUID.
          const role = state.verifierStarts?.[0]?.role
          if (role) {
            const verifier = { role }
            observeVerifier(state, verifier, event)
            early.approved = verifier.approved
            early.approvedAt = verifier.approvedAt
          }
          if (state.reviewStarts?.length) {
            const plan = { review: true }
            observeVerdict(state, plan, event)
            early.verdict = plan.verdict
          }
        }
      }
    } else if (type === "SubagentStart") {
      if (!pending && stat(marker)) return noAction
      check(performance.now() < deadline, "Worker startup deadline reached")
      const conflict =
        (event.agent_id && childConflict(ctx, event.agent_id)) ||
        (prepared && childIdentity(event, home).name !== prepared.job.name)
      const startup = startWorker(ctx, state, event, { home, settings, conflict })
      const job = event.agent_id && state.dispatches?.findLast((j) => j.worker === event.agent_id)
      const link = bindChild(
        ctx,
        state,
        event,
        job?.claimed || state.childScopes?.some((s) => s.worker === event.agent_id && s.marker),
      )
      if (
        job?.terminal ||
        job?.revoked ||
        job?.failure ||
        state.childScopes?.some(
          (item) => item.worker === event.agent_id && item.scope === "read" && !item.marker,
        )
      ) {
        state.children = state.children?.filter((id) => id !== event.agent_id)
      }
      let memory
      if (startup && job?.delivery && !job.failure && !job.revoked && !job.terminal) {
        deliverLaunch(state, job, deadline, () => {
          memory = reference("Relevant local OMO notes", workerRecall(ctx, state, event, job, prepared))
          checkStartupSettings(ctx, state, job, config(ctx.root, home, job.model))
          check(
            performance.now() < deadline &&
              !interrupted(data, state) &&
              !childConflict(ctx, event.agent_id) &&
              (!event.transcript_path || childIdentity(event, home).name === job.name),
            "Worker startup expired, interrupted or changed",
          )
        })
      } else if (job && !job.terminal) observeLaunch(state, job)
      correlateLaunch(state, event)
      const role = !startup && agentType(event.agent_type)
      const named =
        role && profile(role, undefined, settings.efforts, event.model ?? state.model, settings.personas)
      // Plain Codex workers lack the role instructions delivered through the two OMO transports.
      const plain = !startup && !named && !state.workerRoles?.some((r) => r.worker === event.agent_id)
      if (state.ordinary) state.ordinary = state.ordinary.filter((r) => r.worker !== event.agent_id)
      if (plain && !job && link && !link.guarded && !link.conflict && state.children.includes(link.worker)) {
        const identity = childIdentity(event, home)
        if (identity.kind !== "invalid") {
          const handle = identity.name && "/root/" + identity.name
          state.ordinary = retain(state.ordinary, { worker: link.worker, handle }, (r) => !r.idle)
        }
      }
      output = extra(type, [
        startup,
        named && settings.presets && calibration(event.model ?? state.model, named.kind),
        named?.instructions,
        plain && settings.presets && event.agent_id && event.model && !state.interrupted && readGuidance,
        settings.presets &&
          settings.feedback &&
          !settings.invalid &&
          event.agent_id &&
          event.model &&
          !state.interrupted &&
          !state.hostVeto &&
          workerFeedback,
        memory,
        (state.modes?.length || state.active?.length || named || startup) &&
          "OMO worker — stay inside the lead's scope. Report changed files, actual checks, cleanup and gaps. Leave the shared ledger and further delegation to the lead.",
      ])
    } else if (type !== "Interrupt") return noAction
    recordActivity(state, settings, event)
    if (before !== JSON.stringify(state)) write(data, file, state)
    if (pending) unlinkSync(marker)
    if (vetoed) unlinkSync(vetoMarker)
    return output
  }
  return locked(
    data,
    threadLock(ctx.session),
    handle,
    starting || ending || (type === "PreToolUse" && event.tool_input?.task_name && !event.agent_id)
      ? deadline
      : undefined,
  )
}
