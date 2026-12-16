import { slug } from "./storage.mjs"
import { recordClaims } from "./receipts.mjs"
import { remainingLoop } from "./loop.mjs"
import { renderDirective } from "./native/ulw-execute-continuation/directive.mjs"
import { ready } from "./graph.mjs"
import { memoryReminder } from "./memory/learning.mjs"
import { continuation, currentRun, progress } from "./session-guidance.mjs"

// A Stop event either lets the turn end with no output or blocks it with a
// reason that continues unfinished OMO work.
const noAction = {}

function finalQuestion(text) {
  for (const raw of text.split("\n").reverse()) {
    const line = raw.trim()
    if (/[?？][*_]{0,3}$/.test(line)) return true
    if (line && !/^(?:[-*+]|\d+[.)])\s+\S/.test(line)) return false
  }
  return false
}

export function stop(ctx, state, event, settings) {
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
