import { join } from "node:path"
import { mkdirSync, unlinkSync } from "node:fs"
import {
  bindChild,
  context,
  interrupted,
  interruptFile,
  json,
  locked,
  safePath,
  sessionFile,
  slug,
  stat,
  write,
} from "./storage.mjs"
import { config } from "./config.mjs"
import { calibration, presetCore } from "./prompts.mjs"
import { correlateLaunch, preTool, trackLaunch, workerStop } from "./guards.mjs"
import { agentType } from "./agent-spawn.mjs"
import { observePlanning } from "./plan-observation.mjs"
import { completedResult, observe, recordClaims } from "./receipts.mjs"
import { remainingLoop } from "./loop.mjs"
import { profile } from "./roles.mjs"
import { TODO_FANOUT_REMINDER } from "./native/todo-fanout-reminder/reminder.mjs"
import { renderDirective } from "./native/ulw-execute-continuation/directive.mjs"
import { lineRunsGh } from "./native/github-cli-reminder/detect.mjs"
import { patchInfo, projectRules } from "./rules.mjs"
import { postEditHint } from "./post-edit.mjs"
import { commentFeedback } from "./comments.mjs"
import { graphCheck } from "./handoffs.mjs"
import { ready } from "./graph.mjs"
import { clearPending, desktopResult, startWorker } from "./desktop.mjs"
import { syncClaims } from "./worker-claim.mjs"
import { observeVerdict } from "./plan-dispatch.mjs"
import { memoryReminder, observeCheck, observeCompletion } from "./memory/learning.mjs"
import { matchWorker, workerRecall } from "./memory/recall.mjs"
import { continuation, reference, currentRun, progress, sessionGuidance } from "./session-guidance.mjs"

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
  locked(ctx.data, threadLock(ctx.session), () => {
    const file = sessionFile(ctx.session)
    const state = json(ctx.data, file)
    if (state?.cwd !== ctx.root || state.turn !== ctx.turn || interrupted(ctx.data, state)) return
    if (ctx.turn) {
      const keys = new Set(state.active ?? [])
      if (result.status === "active") keys.add(result.key)
      else keys.delete(result.key)
      state.active = [...keys]
      state.key = state.active.at(-1) ?? result.key
    }
    syncClaims(state, result)
    observeCompletion({ ctx, state, settings }, result, args)
    write(ctx.data, file, state)
  })
}

function finalQuestion(text) {
  for (const raw of text.split("\n").reverse()) {
    const line = raw.trim()
    if (/[?？][*_]{0,3}$/.test(line)) return true
    if (line && !/^(?:[-*+]|\d+[.)])\s+\S/.test(line)) return false
  }
  return false
}

function stop(ctx, state, event, settings) {
  if (
    !settings.continuation ||
    state.interrupted ||
    state.continued ||
    event.stop_hook_active ||
    !state.turn ||
    state.turn !== event.turn_id ||
    state.permission === "plan"
  ) {
    return noAction
  }
  const text = event.last_assistant_message ?? ""
  if (
    !text ||
    finalQuestion(text) ||
    /\b(?:blocked|waiting for|need your|permission|approval|cannot proceed|unable to|I (?:can['’]t|cannot|won['’]t) (?:assist|help|comply|continue))\b/i.test(
      text,
    )
  ) {
    return noAction
  }
  if (state.modes?.some((name) => ["ulw-plan", "hyperplan", "ulw-research"].includes(name))) return noAction
  if (state.loop && remainingLoop(ctx)) {
    return {
      decision: "block",
      reason: `${continuation} OMO loop has unfinished goals. Read omo_loop status, continue the requested goal or record a specific blocker. Use its native checkpoint before claiming completion.`,
    }
  }
  const run = currentRun(ctx, state)
  if (
    run?.status === "active" &&
    state.active?.includes(run.key) &&
    (ready(run, settings.concurrency).length || run.nodes.some((n) => n.status === "running"))
  ) {
    if (run.mode === "execute" && run.plan) {
      const planName = slug(run.plan, "plan")
      const instruction = renderDirective({
        planName,
        planPath: `.oh-my-codex/plans/${planName}.md`,
        checklist: progress(run),
        boulderPath: ".oh-my-codex/boulder.json",
        ledgerPath: ".oh-my-codex/ulw-execute/ledger.jsonl",
        sessionId: "codex:" + ctx.session,
        worktreePath: null,
      })
      return { decision: "block", reason: `${continuation} Active run ${run.key}.\n${instruction}` }
    }
    return {
      decision: "block",
      reason: `${continuation} This turn still has unfinished work in ${run.key}. Check omo_status for that key. Continue only the requested work, or report a concrete blocker and pause the run.`,
    }
  }
  if (settings.checks) {
    const nudge = recordClaims(state, text, settings.claimReceiptNudge)
    if (nudge) return { decision: "block", reason: `${continuation} ${nudge}` }
  }
  const reflection = memoryReminder(ctx, state, settings)
  if (reflection) return { decision: "block", reason: continuation + " " + reflection }
  return noAction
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
  if (!event.agent_id) observePlanning(ctx, state, event)
  const command = event.tool_input?.command ?? event.tool_input?.patch ?? event.tool_input?.input ?? ""
  if (typeof command !== "string") return []
  if (event.tool_name === "Bash") {
    if (settings.checks && !event.agent_id) observe(ctx, state, event)
    const hint = !event.agent_id && observeCheck(ctx, state, event, settings)
    if (
      settings.checks &&
      settings.githubReminder &&
      !settings.disabledSkills.includes("github") &&
      !state.githubHint &&
      !event.agent_id &&
      /\bgh\b/i.test(command) &&
      lineRunsGh(command.slice(0, 32_768))
    ) {
      state.githubHint = true
      return [
        hint,
        `OMO GitHub reminder. Use the connected GitHub tools where available. For missing operations use the approved CLI. See ${join(plugin, "skills/github/SKILL.md")} for review, evidence and head checks.`,
      ]
    }
    return [hint]
  }
  if (completedResult(event.tool_response).failed) return []
  const { files, warnings } = patchInfo(ctx.root, command, event.tool_input)
  if (!files.length) return []
  if (settings.checks) observe(ctx, state, event, files)
  const rules = settings.rules ? projectRules(ctx.root, files) : []
  const seen = new Set(state.rules ?? [])
  const fresh = rules.filter((rule) => !seen.has(rule.file))
  state.rules = [...seen, ...fresh.map((rule) => rule.file)].slice(-100)
  const notified = new Set(state.postEdit ?? [])
  const changed = files.filter((path) => !notified.has(path))
  const postEdit =
    settings.checks && changed.length && !state.planOnly
      ? postEditHint(ctx.root, changed, settings, plugin)
      : ""
  if (postEdit) state.postEdit = [...notified, ...changed].slice(-100)
  const comments =
    settings.checks &&
    settings.commentChecker &&
    !state.planOnly &&
    commentFeedback(ctx, state, event, files, settings.commentChecker)
  return [reference("Matching OMO rules", fresh), postEdit, comments, ...(settings.checks ? warnings : [])]
}

export function hook(event, { data, plugin, home }) {
  const type = event.hook_event_name
  if (!event.session_id || !event.cwd || !data || !plugin) return noAction
  const ctx = { ...context(event.cwd, event.session_id, data), home }
  mkdirSync(data, { recursive: true, mode: 0o700 })
  const file = sessionFile(ctx.session)
  // The host can kill Interrupt before a contended thread lock times out.
  // Publish cancellation first; the next lock holder can finish revocation.
  if (type === "Interrupt") {
    const bound = json(data, file)
    if (bound?.cwd !== ctx.root || (event.turn_id && event.turn_id !== bound.turn)) return noAction
    write(data, interruptFile(bound), "")
    if (stat(safePath(data, threadLock(ctx.session)))) return noAction
  }
  return locked(data, threadLock(ctx.session), () => {
    const old = json(data, file)
    if (
      old &&
      old.cwd !== ctx.root &&
      (event.agent_id || !["SessionStart", "UserPromptSubmit"].includes(type))
    ) {
      return noAction
    }
    const before = JSON.stringify(old)
    const state = old?.cwd === ctx.root ? old : { cwd: ctx.root, session: ctx.session }
    const marker = safePath(data, interruptFile(state))
    const pending = stat(marker)
    if (pending) {
      clearPending(state)
      state.children = []
      state.interrupted = true
      state.armed = false
      state.active = []
    }
    const previousPreset = presetCore(state.model)
    if (event.model && ["SessionStart", "UserPromptSubmit"].includes(type)) state.model = event.model
    const settings = config(ctx.root, home, event.tool_input?.model ?? event.model ?? state.model)
    let output = noAction
    if (type === "SessionStart" || type === "UserPromptSubmit") {
      output = extra(type, sessionGuidance({ ctx, state, settings, plugin, previousPreset }, event))
    } else if (type === "Stop") {
      output = stop(ctx, state, event, settings)
      if (output.decision && stat(marker)) return noAction
      if (output.decision) state.continued = true
    } else if (type === "PreToolUse") {
      output = preTool(ctx, state, event, settings)
      trackLaunch(state, event, output.hookSpecificOutput)
      matchWorker(ctx, state, event, settings)
    } else if (type === "PostToolUse") {
      desktopResult(state, event)
      correlateLaunch(state, event)
      output = extra(type, editFeedback(ctx, state, event, settings, plugin))
    } else if (type === "SubagentStop") {
      output = settings.continuation ? workerStop(state, event) : noAction
      if (!output.decision && event.agent_id) {
        if (state.children) state.children = state.children.filter((id) => id !== event.agent_id)
        const job = state.dispatches?.findLast((j) => j.worker === event.agent_id)
        observeVerdict(state, job, event)
        if (job) job.stopped = true
      }
    } else if (type === "SubagentStart") {
      bindChild(ctx, state, event)
      const startup = startWorker(state, event, { home, settings })
      correlateLaunch(state, event)
      const role = !startup && agentType(event.agent_type)
      const named =
        role && profile(role, undefined, settings.efforts, event.model ?? state.model, settings.personas)
      if (state.modes?.length || state.active?.length || named || startup) {
        output = extra(type, [
          startup,
          named && settings.presets && calibration(event.model ?? state.model, named.kind),
          named?.instructions,
          startup && reference("Relevant local OMO notes", workerRecall(ctx, state, event, settings)),
          "OMO worker — stay inside the lead's scope. Report changed files, actual checks, cleanup and gaps. Leave the shared ledger and further delegation to the lead.",
        ])
      }
    } else if (type !== "Interrupt") return noAction
    if (before !== JSON.stringify(state)) write(data, file, state)
    if (pending) unlinkSync(marker)
    return output
  })
}
