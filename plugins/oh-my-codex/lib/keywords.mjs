import {
  maskNegatedInvocations,
  stripQuotedRegions,
  stripQuotedSpans,
} from "./native/skill-pointers/strip-quoted-regions.mjs"
import { mass, research } from "./native/skill-pointers/binding.mjs"
import { classifyUltraworkInput } from "./native/ultrawork/classify-input.mjs"
import { isOwnWordsPlanRequest } from "./native/task/plan-requests.mjs"

const invocation =
  /(?<![\w./\\-])(?:(mass[\s-]*ulw|ulw[\s-]*mass|mulw|ulw|ultrawork)(?:[\s-]*(plan|execute|loop|research))?|(hyperplan|init-deep|review-work|give-me-tips|remove-ai-slops|ultradebate|hyperdebate))(?![\w/\\-]|\.\w)/gi
// Normalize Codex names before Native's mask sees the colon in a skill ID.
// Leave a second, affirmative request visible after a change of direction.
const declined = new RegExp(
  [
    String.raw`\b(?:do\s+not|don['’]?t|never|avoid|skip|without|no(?:\s+need\s+to)?|disable|turn\s+off|stop)\s+`,
    String.raw`(?:ever\s+)?(?:(?:us(?:e|ing)|load(?:ing)?|run(?:ning)?|try(?:ing)?|enabl(?:e|ing)|invok(?:e|ing)|start(?:ing)?|trigger(?:ing)?|call(?:ing)?)\s+)?(?:the\s+)?`,
    "(?=" + invocation.source + ")",
    String.raw`[^.;!?\n]*?(?=[.;!?\n]|,\s*(?:just|please)\b|\b(?:but|instead|then|however)\b|$)`,
  ].join(""),
  "gi",
)
// A request to change a skill must not activate its planning write guard.
const maintenance = new RegExp(
  String.raw`\b(?:fix|improve|debug|refactor|rename|modify|edit|update|rewrite|patch|repair|remove|(?:write|add|create|update)\s+(?:the\s+)?(?:docs|documentation)\s+(?:for|about|on))\s+(?:the\s+)?` +
    invocation.source +
    String.raw`(?:\s*(?:,|\band\b|\bor\b)\s*(?:the\s+)?` +
    invocation.source +
    ")*",
  "gi",
)

const discussion =
  /^\s*(?:(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:what (?:is|does|are)|how (?:does|do|can)|explain|describe|compare|document|define|tell me about)\b|(?:does|did|is|was|when|where|why|which|should I|can I)\b[^.!?\n]*[?？]|(?:I|we|you|they) (?:used|ran|discussed|called|tried|mentioned|started|stopped|finished)\b)/i

function visiblePrompt(input) {
  const text = stripQuotedSpans(input.slice(0, 100_000))
    .replaceAll(/<(ultrawork-mode|system-reminder|skill|omo-[\w-]+)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, "\0")
    .replaceAll(/\$?oh-my-codex:/gi, "")
    .replaceAll(/(?:^|\s)\/(?:skill:)?(?=(?:mass-ulw|ulw|ultrawork|mulw|hyperplan|init-deep)\b)/gi, " ")
    .replaceAll(/\bulw_plan\b/gi, "ulw-plan")
    .replaceAll(declined, "\0")
    .replaceAll(maintenance, "\0")
  // An opening question can be followed by a separate request to run a workflow.
  return maskNegatedInvocations(text)
    .split(/(?<=[.!?？])\s+/)
    .filter((sentence) => !discussion.test(sentence))
    .join("\n")
}

export function arming(prompt, state) {
  const text = visiblePrompt(prompt)
  return classifyUltraworkInput(
    { text, source: "interactive", attribution: "user" },
    { wasArmed: state.armed, compactRearmPending: false },
  )
}

// Upstream distinguishes an explicit slash command / imperative from an
// incidental mention. Preserve the slash while computing that distinction.
export function binding(input) {
  const text = stripQuotedRegions(input.slice(0, 100_000)).replaceAll(/\$oh-my-codex:/gi, "/")
  const modes = []
  if (mass.test(text)) modes.push("mass-ulw")
  if (research.test(text)) modes.push("ulw-research")
  return modes
}

export function detect(input) {
  const text = visiblePrompt(input)
  const found = new Set(binding(input))
  // The legacy alias is also a common word. Recognize it only as an OMO
  // composite or an explicit command, never as an ordinary topic.
  if (
    /^\s*(?:(?:run|use)\s+)?meth[\s-]+research\b/i.test(text) ||
    /^\s*\/(?:skill:)?meth(?=\s|$)/i.test(text)
  ) {
    found.add("mass-ulw")
    if (/\bmeth[\s-]+research\b/i.test(text)) found.add("ulw-research")
  }
  for (const [, base, action, other] of text.toLowerCase().matchAll(invocation)) {
    if (other) {
      found.add(other.endsWith("debate") ? "ulw-research" : other)
      continue
    }
    if (!["ulw", "ultrawork"].includes(base)) found.add("mass-ulw")
    if (action) found.add("ulw-" + action)
    if (!action && ["ulw", "ultrawork"].includes(base)) found.add("ultrawork")
  }
  // Import the Native own-words channel for "plan first" requests. Do
  // not grant review access through an injected block, denial or quote.
  if (!found.size || (found.size === 1 && found.has("ultrawork"))) {
    const request = text.replaceAll(
      /\b(?:do not|don['’]?t|never|avoid|skip|without|no need to)\b[^.!?\n]*/gi,
      "\0",
    )
    const compact = request.replaceAll(/\s+/g, (space) => (space.includes("\n") ? "\n" : " "))
    if (isOwnWordsPlanRequest(compact)) found.add("ulw-plan")
  }
  if (found.size > 1) found.delete("ultrawork")
  return [...found]
}

export function wantsStop(text) {
  return /^\s*(?:please\s+)?(?:\/?stop[- ]continuation|stop|cancel|pause|abort|stop working)(?:\b|$)/i.test(
    text,
  )
}
