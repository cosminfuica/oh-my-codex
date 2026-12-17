import { digest, slug } from "./storage.mjs"
import { recordClaims } from "./receipts.mjs"
import { renderDirective } from "./native/ulw-execute-continuation/directive.mjs"
import { memoryReminder } from "./memory/learning.mjs"
import { continuation } from "./session-guidance.mjs"
import { checkpoints } from "./recovery.mjs"
import { hostFailure } from "./worker-lifecycle.mjs"
import { stalled } from "./feedback-signals.mjs"

const noAction = {}

function blocker(text) {
  if (
    /[?？][*_]{0,3}(?:\s|$)/.test(text) ||
    /(?:^|[.!;\n])\s*(?:please\s+)?(?:choose|select|confirm|decide|let me know)\b/i.test(text)
  ) {
    return "unanswered question"
  }
  if (
    /\b(?:I (?:can['’]t|cannot|won['’]t|will not|can not)|cannot proceed|unable to|(?:need|awaiting|waiting for) (?:your|confirmation|input))\b/i.test(
      text,
    )
  ) {
    return "refusal or user input required"
  }
  // Remove only the resolved phrase. A second requirement can still be pending.
  const remaining = text.replaceAll(
    /\b(?:no longer blocked|no (?:permission|approval) (?:is )?(?:needed|required)|(?:permission|approval) is (?:not|no longer) (?:needed|required))\b/gi,
    "",
  )
  const pending = /\b(?:blocked|waiting for|permission|approval|revoked|withdrawn)\b/i
  const uncertain =
    /\b(?:no|not|never|without|still|awaiting|pending|unless|until|denied|need|waiting|if|once|when|missing|whether|unsure|uncertain)\b|n['’]t\b/i
  const resolved =
    /\b(?:(?:(?:permission|approval)(?: issue)?|blocked(?: task| step)?) (?:is |was |has been )?(?:fixed|resolved|cleared|granted|received)|(?:received|granted) (?:permission|approval))\b/gi
  for (const clause of remaining.split(/[.!?;\n,]|\b(?:but|however)\b/i)) {
    if (!pending.test(clause)) continue
    if (uncertain.test(clause) || pending.test(clause.replaceAll(resolved, ""))) {
      return "blocker or approval pending"
    }
  }
}

function remind({ ctx, state, settings }, progress, reason) {
  const prior = (state.reminders ??= [])
  const signature = digest(JSON.stringify(progress))
  if (settings.feedback && !settings.invalid && state.continued && prior.includes(signature)) {
    stalled(ctx, state, signature)
  }
  if (prior.length >= 8 || prior.includes(signature)) return noAction
  delete state.feedbackStall
  prior.push(signature)
  return { decision: "block", reason: continuation + " " + reason }
}

export function stop(ctx, state, event, settings) {
  if (state.interrupted || state.hostVeto || event.agent_id || !state.turn || state.turn !== event.turn_id) {
    return noAction
  }
  const failure = hostFailure(event)
  if (failure) {
    state.hostVeto = true
    state.hold = failure.reason
    return noAction
  }
  if (!settings.continuation || state.permission === "plan" || event.permission_mode === "plan") {
    return noAction
  }
  const text = event.last_assistant_message
  if (event.stop_hook_active || typeof text !== "string" || !text.trim()) return noAction
  state.hold = blocker(text)
  if (state.hold || state.modes?.some((name) => ["ulw-plan", "hyperplan", "ulw-research"].includes(name))) {
    return noAction
  }
  const { rows, loop } = checkpoints(ctx, state, settings)
  if (loop?.id) {
    return remind(
      { ctx, state, settings },
      ["loop", loop.step],
      `OMO loop has unfinished goals. ${loop.summary} Continue the requested goal or record a specific blocker. Use its native checkpoint before claiming completion.`,
    )
  }
  const item = rows.find((row) => row.checklist?.nextTaskLabel)
  if (item) {
    const { run, step, checklist } = item
    // Notes can change which run is most recent without advancing any task.
    const progress = rows
      .filter((row) => row.run)
      .map(({ run: current }) => [
        current.key,
        current.nodes.map((n) => [
          n.id,
          n.status,
          n.attempt,
          n.launch?.status,
          n.proofs.map((p) => p?.result),
        ]),
      ])
      .sort(([a], [b]) => a.localeCompare(b))
    if (run.mode === "execute" && run.plan) {
      const planName = slug(run.plan, "plan")
      const instruction = renderDirective({
        planName,
        planPath: `.oh-my-codex/plans/${planName}.md`,
        checklist,
        boulderPath: ".oh-my-codex/boulder.json",
        ledgerPath: ".oh-my-codex/ulw-execute/ledger.jsonl",
        sessionId: "codex:" + ctx.session,
        worktreePath: null,
      })
      return remind({ ctx, state, settings }, progress, `Active run ${run.key}. ${step}\n${instruction}`)
    }
    return remind(
      { ctx, state, settings },
      progress,
      `This turn still has unfinished work in ${run.key}. ${step} Check omo_status for that key. Continue only the requested work, or report a concrete blocker and pause the run.`,
    )
  }
  if (state.continued || rows.length || loop) return noAction
  if (settings.checks) {
    const nudge = recordClaims(state, text, settings.claimReceiptNudge)
    if (nudge) return { decision: "block", reason: `${continuation} ${nudge}` }
  }
  const reflection = memoryReminder(ctx, state, settings)
  if (reflection) return { decision: "block", reason: continuation + " " + reflection }
  return noAction
}
