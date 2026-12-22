import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { digest, now } from "./storage.mjs"
import { reviewConsent } from "./review.mjs"
import { observeDecision } from "./decisions.mjs"
import { hostFailure } from "./worker-lifecycle.mjs"
import { advice } from "./advisor.mjs"
import { arming, binding, detect, userRequests, wantsStop } from "./keywords.mjs"
import { calibration, directive, presetCore, presetFor } from "./prompts.mjs"
import { recall } from "./memory/recall.mjs"
import { beginMemory } from "./memory/learning.mjs"
import { onboardingHint } from "./memory/walkthrough.mjs"
import { matchingRules, reference } from "./rules.mjs"
import { getRun } from "./run-store.mjs"
import { commandSkills } from "./skills.mjs"
import { shortcuts } from "./shortcuts.mjs"
import { readGuidance, taskUsage } from "./handoffs.mjs"
import { feedbackGuidance, feedbackRetry } from "./feedback.mjs"
import { clearRetry } from "./feedback-signals.mjs"
import { notepadReminder, recovery } from "./recovery.mjs"
import { stripQuotedSpans } from "./native/skill-pointers/strip-quoted-regions.mjs"
import { clearPending } from "./desktop.mjs"

export const continuation = "OMO checkpoint reminder."
const assent =
  /^(?:yes|yeah|yep|yup|y|sure|ok(?:ay)?|alright|all right|fine|agreed?|approved?|lgtm|sounds good|looks good|let['’]s go|please do|no problem|no worries|👍)$/i
const moreReview =
  /^(?:(?:please )?(?:continue|proceed|resume)(?: (?:with )?(?:the )?(?:plan )?review)?|carry on|go (?:ahead|on|for it)|keep (?:going|reviewing|at it)|do it|another (?:round|review|pass)|one more(?: round| review| pass)?|more rounds?|next round|why not)$/i

function reviewReply(ctx, state, event) {
  const prompt = event.prompt
  if (
    !event.turn_id ||
    state.interrupted ||
    state.hostVeto ||
    hostFailure(event) ||
    !state.planning ||
    state.plans?.length !== 1 ||
    typeof prompt !== "string" ||
    prompt.length > 100
  ) {
    return
  }
  const parts = prompt.trim().replace(/[.!]$/, "").split(/, */)
  // After another question a bare "yes" may belong to that question.
  if (state.reviewQuestion && !/\breview(?:ing)?\b/i.test(prompt)) return
  if (
    !(parts.length === 1 && (assent.test(parts[0]) || moreReview.test(parts[0]))) &&
    !(parts.length === 2 && assent.test(parts[0]) && moreReview.test(parts[1]))
  ) {
    return
  }
  try {
    return reviewConsent(ctx, state, event.turn_id)
  } catch {
    // Missing or damaged review history cannot establish a pending decision.
  }
}
const refusal =
  /\b(?:no|not|never|nope|nah|stop|cancel|enough|halt|abort|skip|without|pause|hold on)\b|n['’]t\b/i

function directions(modes, plugin, full, bound = [], browser) {
  if (!modes?.length) return ""
  const paths = modes.map((name) => join(plugin, "skills", name, "SKILL.md"))
  const planning = modes.includes("ulw-plan") || modes.includes("hyperplan")
  return [
    bound.length
      ? `The user explicitly invoked ${bound.join(" and ")}. First read ${paths.join(" and ")} in full and follow the named workflows for this request.`
      : `OMO skill pointer. For a request to run this mode, load ${paths.join(" and ")}. A mere discussion, quote or relay never starts a run.`,
    bound.includes("mass-ulw") &&
      `Read ${join(plugin, "skills/mass-ulw/references/planning.md")}. Schedule each phase with omo_workflow in dependency-ordered waves, preserving Codex delegation restrictions.`,
    "Use the oh_my_codex MCP tools for checkpoints. Keep the lead model and host permissions. For named workers use the spawn arguments from omo_task or omo_role and verify the delivery in omo_status detail workers. Respect host and user limits on overrides.",
    full === undefined ? "" : directive(!full),
    (planning || modes.some((m) => ["ulw-research", "ulw-loop", "ulw-execute", "mass-ulw"].includes(m))) &&
      "Use the named skill's goal, ledger and verification procedure for this work. It replaces the generic Ultrawork registration step. Do not start a duplicate mode:ulw run. When combining skills, mass-ulw schedules the delegated units within the primary workflow.",
    planning
      ? "Planning only. The planning skill owns the goal, document and final review. Stop at the plan. Do not start implementation on a plan request."
      : "",
    modes.includes("ulw-research") &&
      (browser
        ? `For web sources read ${join(plugin, "skills/browser/SKILL.md")} and give web workers this path.`
        : "Browser skill disabled. Use only permitted sources and disclose incomplete access."),
    modes.includes("ulw-research") &&
      "The research protocol owns the deliverable and evidence. Stop at the requested research result.",
  ]
    .filter(Boolean)
    .join("\n\n")
}

export function currentRun(ctx, state) {
  const run = state.key && getRun(ctx.root, state.key)
  return run && run.session === ctx.session ? run : null
}

const local =
  /\b(?:local(?:ly)? only|only local(?:ly)?|keep (?:(?:it|this|everything|(?:this|the) (?:work|changes)) )?local|no publication|(?:revoke|withdraw) (?:my |all )?(?:consent|permission|authorization|approval))\b/i
const deliveryAction =
  /\b(?:ship(?:ping)?|push(?:ing)?|publish(?:ing)?|merg(?:e|ing)|deploy(?:ing)?|send(?:ing)?|delet(?:e|ing)|pr|pull request|delivery|publication)\b/i
const withheld =
  /\b(?:avoid|refrain|defer|wait|hold off|revoke|withdraw|later|approval|permission|sign[- ]?off|confirmation)\b/i

function delivery(text, executing) {
  if (local.test(text)) return "keep local"
  if (refusal.test(text) || withheld.test(text)) {
    return deliveryAction.test(text) ? "keep local" : undefined
  }
  // Only direct imperatives. A mention in a topic, example or condition is not a request.
  const clause = text.split(/(?<=[.!?;])\s+(?=(?:then|please)\s+)/i).at(-1)
  if (
    text.includes("<") ||
    /[?？]|\b(?:if|unless|until|once|when|before|after|whether|provided|example of|as an example)\b/i.test(
      clause,
    )
  ) {
    return
  }
  const request = clause.replace(
    /^(?:(?:then|also|instead|now)[, ]+)?(?:i (?:now )?(?:want|need|authori[sz]e) you to |please )?/i,
    "",
  )
  if (executing) {
    const flag =
      /^(?:(?:run|use) )?(?:\/(?:skill:)?|\$oh-my-codex:)?ulw-execute(?: [\w./-]+)?(?: --worktree [\w./-]+)? (--make-pr|--ship)(?=[.!]?$| --)/i.exec(
        request,
      )
    if (flag) return flag[1]
  }
  const action = request
    .replace(/^(?:(?:mass[- ])?ulw|ultrawork)\s+/i, "")
    .replace(
      /^(?:prepare|implement|fix|build|update|check|inspect|verify|test|review|run|finish)\b.*?(?:,? and(?: then)? |,? then |[.!;] (?:then )?)/i,
      "",
    )
  if (
    /^(?:open|create|make|draft) (?:a |the )?(?:draft )?(?:pr|pull request)(?=$|[.,!;]| (?:for|from|to|with|on|against|in|now|please|and|using|targeting|into|based)\b)/i.test(
      action,
    )
  ) {
    return "pull request"
  }
  if (/^commit and push\b/i.test(action)) return "push"
  // A new direct request can supersede a local-only limit without adding a delivery hint.
  if (/^(?:push|publish|ship|merge|deploy|send|delete)\b/i.test(action)) return null
}

const withdrawal = /^(?:please\s+)?(?:do not|don['’]t|never)\s+(?:continue|resume|proceed|keep working)\b/i
const readOnly =
  /(?:^|[.,!;\n])\s*(?:please\s+)?(?:read[- ]only|no (?:more |further )?(?:edits|changes|writes)|(?:do not|don['’]t|never) (?:edit|modify|write|make (?:any )?(?:more |further )?(?:edits|changes))|(?:only|just) (?:explain|answer|describe))\b/i
const followUp =
  /^(?:please\s+)?(?:(?:continue|resume|keep going|proceed)(?: (?:the|this) (?:work|task))?|also (?:check|inspect|verify|test|review|run|add|include) [^.,;!?？\n]+)[.!]?$/i

function memoryReference(ctx, state, settings, event) {
  try {
    return reference("Relevant local OMO notes", recall(ctx, state, settings, event))
  } catch {
    return "OMO project memory could not be read. Inspect it with omo_memory before relying on it."
  }
}

export function sessionGuidance({ ctx, state, settings, plugin, previousPreset }, event) {
  const enabled = (name) => !settings.disabledSkills.includes(name) && (name !== "memory" || settings.memory)
  const type = event.hook_event_name
  const changed = state.settingsRevision && state.settingsRevision !== settings.revision
  state.settingsRevision = settings.revision
  const reload =
    changed &&
    settings.presets &&
    settings.progress &&
    !state.interrupted &&
    !state.hostVeto &&
    "OMO configuration changed. Review effective options with omo_status detail controls before relying on an earlier routing preview."
  const guide =
    !event.agent_id &&
    (!state.taskGuidance || type === "SessionStart") &&
    settings.presets &&
    state.model &&
    (presetFor(state.model) || settings.catalog().has(state.model))
  const usage = state.taskGuidance ? readGuidance : taskUsage
  const feedback =
    settings.feedback &&
    !settings.invalid &&
    settings.presets &&
    state.model &&
    (!state.feedbackGuided || type === "SessionStart") &&
    feedbackGuidance
  if (feedback) state.feedbackGuided = true
  if (guide) state.taskGuidance = true
  if (type === "SessionStart") {
    state.rules = []
    state.postEdit = []
    const continuing = event.source === "compact" && !state.interrupted
    if (event.source !== "compact") {
      state.active = []
      state.loop = null
    } else {
      state.sized = false
      state.modes = state.modes?.filter(enabled)
      state.bound = state.bound?.filter(enabled)
      state.armed = Boolean(continuing && state.armed && state.modes?.length && settings.keywords)
    }
    const hint = !event.agent_id && event.source !== "fork" && recovery(ctx, state, settings)
    return [
      settings.presets && calibration(state.model),
      guide && usage,
      feedback,
      reload,
      settings.rules && matchingRules(ctx),
      memoryReference(ctx, state, settings, event),
      onboardingHint(ctx, state, settings, event),
      settings.advisor &&
        enabled("init-deep") &&
        !event.agent_id &&
        event.source === "startup" &&
        advice(ctx),
      continuing &&
        settings.keywords &&
        directions(state.modes, plugin, (!hint && state.armed) || undefined, state.bound, enabled("browser")),
      continuing && enabled("ultrawork") && notepadReminder(state),
      hint,
      ...settings.warnings,
    ]
  }
  const prompt = event.prompt ?? ""
  const sameTurn = Boolean(state.turn && state.turn === event.turn_id)
  const freshTurn = !sameTurn && typeof event.turn_id === "string" && event.turn_id.trim() !== ""
  if (freshTurn || !settings.feedback || settings.invalid) {
    clearRetry(ctx)
    delete state.feedbackFallbacks
  }
  if ((state.interrupted || state.hostVeto) && !freshTurn) return []
  const automatic = sameTurn && prompt.startsWith(continuation) && state.continued === digest(prompt)
  // Steering can replace a request without changing the Codex turn ID.
  if (!automatic) {
    state.inputId = randomUUID()
    for (const worker of state.ordinary ?? []) delete worker.pending
    for (const job of state.dispatches ?? []) delete job.memory
  }
  const decision = !automatic && observeDecision(ctx, state, event)
  const text = stripQuotedSpans(prompt.slice(0, 100_000)).trim()
  const instruction = text.replace(/^(?:no|instead|actually)[,!.]?\s+/i, "")
  const stop = withdrawal.test(instruction) || wantsStop(instruction)
  // Only additive instructions can inherit an earlier request to keep working or publish.
  const revising = sameTurn && !stop && !state.planOnly && (state.active?.length || state.loop)
  const steering =
    revising &&
    followUp.test(text) &&
    !refusal.test(text) &&
    !local.test(text) &&
    !deliveryAction.test(text) &&
    !withheld.test(text) &&
    !/\b(?:instead|only|just|except|until|unless|if|but)\b/i.test(text)
  const previousModes = state.modes
  const requests = automatic ? [] : userRequests(prompt)
  const commands = settings.commands ? commandSkills(requests) : []
  state.turn = event.turn_id
  if (!sameTurn) state.turnStartedAt = freshTurn ? now() : undefined
  if (!automatic) {
    state.reviewContinuation = reviewReply(ctx, state, event)
    if (state.planning) {
      state.reviewQuestion = !state.reviewContinuation && (/[?？]/.test(prompt) || !refusal.test(prompt))
    }
  }
  if (!automatic) {
    if (state.interrupted || stop || readOnly.test(text)) clearPending(state)
    // A late worker may start after a new user prompt. Retain outstanding
    // calls until the matching starts/results arrive or the user stops.
    state.interrupted = stop
    if (state.interrupted) state.children = []
    const bound = binding(prompt, requests)
    state.modes =
      settings.keywords && !state.interrupted ? detect(prompt, requests, bound).filter(enabled) : []
    if (steering && !state.modes.length && settings.keywords) {
      state.modes = previousModes?.filter(enabled) ?? []
    } else state.bound = state.modes.length ? bound.filter((m) => state.modes.includes(m)) : []
    // A reply accepting the planning brief authorizes writing a plan only.
    // Do not trap a later independent request in the previous workflow.
    if (
      state.planOnly &&
      enabled(state.planOnly) &&
      settings.keywords &&
      !state.interrupted &&
      !state.modes.length &&
      /^\s*(?:(?:yes|ok(?:ay)?|approved?|continue|proceed|go ahead|change approach|write (?:the )?plan|skip review|revise (?:the )?plan)\b|<send_user_message_question_reply>)/i.test(
        prompt,
      ) &&
      !/\b(?:implement|execute|start work|build it|(?:cancel|stop) (?:the )?plan(?:ning)?)\b/i.test(text) &&
      !(commands.length && /\binstead\b/i.test(text))
    ) {
      state.modes = [state.planOnly]
    }
    state.planOnly = state.modes.find((mode) => ["ulw-plan", "hyperplan"].includes(mode))
    state.continued = false
    delete state.hostVeto
    state.commentReports = []
    state.postEdit = []
    state.nudged = []
    if (!steering) {
      state.active = []
      state.loop = null
    }
    if (!sameTurn) {
      delete state.notepad
      delete state.reminders
      delete state.feedbackStall
      delete state.hold
    }
    state.steered = Boolean(revising)
    if (!steering) {
      const requested = delivery(text, state.modes.includes("ulw-execute"))
      // Another action in this turn cannot renew a withdrawn delivery.
      if (state.delivery !== "keep local" || (freshTurn && requested !== undefined)) {
        state.delivery = requested
      }
      state.deliveryKeys = state.delivery === "keep local" && state.key ? [state.key] : []
    }
    delete state.compactSignature
    if (state.modes.includes("ulw-plan") || state.modes.includes("hyperplan")) state.planning = true
    if (state.modes.includes("ulw-execute")) state.executing = true
    if (state.interrupted) state.armed = false
  }
  const request = !automatic && !steering && state.modes?.length ? arming(requests, state) : undefined
  let full
  if (request?.effective && !prompt.includes("<ultrawork-mode>")) {
    full = request.stage !== "remention"
    state.armed = true
  }
  const learning = !automatic && beginMemory(state, event, settings, sameTurn)
  const retry = settings.commands && !automatic && feedbackRetry(prompt.trim(), state, settings)
  const fragments = [
    decision,
    reload,
    settings.presets && previousPreset !== presetCore(state.model) && calibration(state.model),
    ...(retry ? [retry] : settings.commands ? shortcuts(requests, settings) : []),
    ...commands.map((command) =>
      !enabled(command)
        ? `The requested ${command} skill is disabled in Oh My Codex settings.`
        : !state.modes?.includes(command) &&
          `The user selected ${command}. Read ${join(plugin, "skills", command, "SKILL.md")} in full if not already loaded. Follow it subject to host permissions.`,
    ),
    directions(state.modes, plugin, full, state.bound, enabled("browser")),
    guide && usage,
    feedback,
  ]
  if (!automatic) {
    fragments.push(learning, memoryReference(ctx, state, settings, event))
  }
  return fragments
}
