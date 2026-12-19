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
const polite =
  /^(?:(?:then|instead|also|but|however)\s+)?(?:(?:can|could|would|will) you\s+|i (?:want|need) you to\s+|i(?:['’]d| would) like you to\s+)?(?:please\s+)?(?:just\s+)?/i
const task =
  /^(?:check|inspect|analy[sz]e|audit|document|test|fix|debug|implement|build|review|verify|write|update|research|refactor|make|plan)\b/i
const mode = new RegExp("^" + invocation.source, "i")
export const skillCommand =
  /^(?:\/(?:skill:)?|\$oh-my-codex:)([a-z0-9][a-z0-9-]{0,79})(?=\s|[,+!?;]|\.(?:\s|$)|$)/

const negative = /\b(?:not|without|avoid|never|skip|don['’]t)\b/i
const assignment = /(?:,\s*|\b(?:and|then)\s+)(?:and\s+)?(?:then\s+)?(?:also\s+)?(?=\/|\$oh-my-codex:)/i
const question =
  /^(?:what|when|where|why|which|how|who|if|whether|is|are|can|could|would|should|will|does|did|do (?:I|we|you|they))\b/i
const topic =
  /\b(?:(?:how|whether|if|why|when)\s+(?:to|I|we|you|using|running)|(?:about|for|to|on|of)\s+using)\b[^,]*/gi

// Keep affirmative work for Native's plain-language plan recognizer.
function addTask(requests, rest) {
  const text = rest.replace(/^to\s+/i, "")
  if (task.test(text) || /^(?:before|create|draw|draft|first)\b|계획/i.test(text)) {
    requests.push(visiblePrompt([text]).replaceAll(invocation, "\0"))
  }
}

// Each selected skill can have its own task. Once the task names a skill
// as its object, a coordinated list of objects stays inside that task.
function selections(request) {
  const selected = []
  const verb = /^(?:use|run|load|invoke|start|execute|try|do)\s+(?:the\s+)?/i.exec(request)?.[0] ?? ""
  let rest = request.slice(verb.length)
  while (selected.length < 16) {
    const explicit = skillCommand.exec(rest)
    const marker = explicit ? explicit[0].slice(0, -explicit[1].length) : ""
    const bare = rest.slice(marker.length)
    const native = mode.exec(bare) ?? /^meth[\s-]+research\b/i.exec(bare)
    const token = native ? marker + native[0] : explicit?.[0]
    if (!token) {
      if (!selected.length) break
      const next = assignment.exec(rest)
      if (!next) break
      const before = rest.slice(0, next.index)
      const object = /(?:^|\s)(?:\/|\$oh-my-codex:)/i.test(before) || before.search(invocation) >= 0
      if ((negative.test(before) || object) && !/\bthen\b/i.test(next[0])) break
      addTask(selected, before)
      rest = rest.slice(next.index + next[0].length)
      continue
    }
    selected.push(explicit || selected.length ? token : verb + token)
    rest = rest
      .slice(token.length)
      .trimStart()
      .replace(/^[,+]\s*/, "")
      .replace(/^(?:and\s+)?(?:(?:then|with|as well as)\s+)?(?:also\s+)?/i, "")
  }
  addTask(selected, rest)
  return selected
}

export function userRequests(input) {
  // The host can render the local skill path as a file URL. Normalize it
  // before the quote scanner sees the URL slashes as a line comment.
  const source = input
    .slice(0, 100_000)
    .replaceAll(/(\[\$oh-my-codex:[a-z0-9-]+\]\()file:\/\/(?=\/[^\n)]*\/SKILL\.md\))/g, "$1")
  return stripQuotedSpans(source)
    .replaceAll(/<(ultrawork-mode|system-reminder|skill|omo-[\w-]+)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, "\0")
    .replaceAll(/\[(\$oh-my-codex:[a-z0-9-]+)\]\([^\n)]*\/SKILL\.md\)/g, "$1")
    .replaceAll(/\bulw_plan\b/gi, "ulw-plan")
    .split(/(?<=[.!?？;])\s+|\n+/)
    .flatMap((sentence) => {
      const text = sentence
        .trimStart()
        .replace(/^(?:without|after|for)\b[^,/\n]+,\s*/i, "")
        .replace(polite, "")
      // A question governs its coordinated verbs. A later sentence is independent.
      if (question.test(text)) return []
      return text
        .replaceAll(topic, "\0")
        .split(
          /\b(?:and(?: then| also)?|then|instead|but|however)\s+(?=(?:please\s+)?(?:use|run|invoke|load)\s)|,\s*(?=(?:but|just|please|use|run)\b)/i,
        )
    })
    .flatMap((part) => {
      const request = part.replace(polite, "")
      if (/\bas (?:(?:an?|its) )?(?:example|illustration|sample)\b/i.test(request)) return []
      if (task.test(request)) {
        const tool = /\b(?:using|with)\s+/i.exec(request)
        if (tool && !negative.test(request.slice(0, tool.index))) {
          const selected = selections(request.slice(tool.index + tool[0].length))
          if (selected.length) return selected
        }
      }
      return selections(request)
    })
}

function visiblePrompt(requests) {
  const text = requests
    .join("\n")
    .replaceAll(/\$?oh-my-codex:/gi, "")
    .replaceAll(/(?:^|\s)\/(?:skill:)?(?=(?:mass-ulw|ulw|ultrawork|mulw|hyperplan|init-deep)\b)/gi, " ")
  return maskNegatedInvocations(text)
}

export function arming(requests, state) {
  const text = visiblePrompt(requests)
  return classifyUltraworkInput(
    { text, source: "interactive", attribution: "user" },
    { wasArmed: state.armed, compactRearmPending: false },
  )
}

// Upstream distinguishes an explicit slash command / imperative from an
// incidental mention. Preserve the slash while computing that distinction.
export function binding(input, requests = userRequests(input)) {
  if (/[?？]/.test(stripQuotedRegions(input.slice(0, 100_000)))) return []
  const text = maskNegatedInvocations(requests.join("\n")).replaceAll(/\$oh-my-codex:/gi, "/")
  const modes = []
  if (mass.test(text)) modes.push("mass-ulw")
  if (research.test(text)) modes.push("ulw-research")
  return modes
}

export function detect(input, requests = userRequests(input), bound = binding(input, requests)) {
  const text = visiblePrompt(requests)
  const found = new Set(bound)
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
  if (/^\s*(?:please\s+)?\/goal\s+(?:pause|clear)[.!]?\s*$/i.test(text)) return true
  return /^\s*(?:please\s+)?(?:\/?stop[- ]continuation|stop|cancel|pause|abort|stop working)(?:\b|$)/i.test(
    text,
  )
}
