import { readFileSync } from "node:fs"
import {
  resolveDeepCategoryPromptAppend,
  resolveUltrabrainCategoryPromptAppend,
  resolveUnspecifiedHighCategoryPromptAppend,
} from "./native/category/selectors.mjs"

const cache = new Map()
function load(relative) {
  if (!cache.has(relative)) {
    cache.set(relative, readFileSync(new URL("../" + relative, import.meta.url), "utf8").trim())
  }
  return cache.get(relative)
}

// The mapping follows Senpi's automatic resolver. Use the host defaults when
// the pinned release has no preset, rather than silently changing the model.
export function presetFor(model) {
  if (typeof model !== "string") return
  const slug = model.toLowerCase().replaceAll(/\s+/g, "-")
  const family = slug.match(/(?:^|[/@:._-])gpt[._-]?6(?:[._-]?(\d+))?[._-](astra|sol|luna)(?:$|[/@:._-])/)
  if (family) {
    if (family[1] === "3" && family[2] === "astra") return "gpt-6.3"
    if (family[1] === "2" && family[2] !== "luna") return "gpt-6.2"
    return "gpt-6-astra"
  }
  const version = slug.match(/gpt-5\.[2-6]/)?.[0]
  return version === "gpt-5.3" ? "gpt-5.3-codex" : version
}

// Senpi's presetCoreName: a base GPT-6 Astra id renders the GPT-6.2 core under
// the gpt-6-astra name. Other ids with that preset keep the gpt-6-astra core.
export function presetCore(model) {
  const name = presetFor(model)
  const base = /(?:^|[/@:._-])gpt[._-]?6[._-]astra(?:$|[/@:._-])/
  return name === "gpt-6-astra" && base.test(model.toLowerCase().replaceAll(/\s+/g, "-")) ? "gpt-6.2" : name
}

const sources = JSON.parse(load("prompts/source-fingerprints.json"))
const variants = new Map(
  Object.entries(sources.models).map(([id, entry]) => [entry.core ?? entry.preset, sources.workers[id]]),
)

export function calibration(model, kind = "lead") {
  const name = presetFor(model)
  if (!name) return ""
  const core = presetCore(model)
  const variant = variants.get(core)?.[kind]?.variant ?? "lead"
  const prefix = variant === "lead" ? "" : variant + "/"
  return [
    `<omo-native-preset name="${name}">`,
    load("prompts/presets/" + prefix + core + ".md"),
    kind === "lead"
      ? "Codex host mapping: follow current host policy, available tools and user permissions. Use update_plan for todo tracking if available. Use omo_workflow for OMO goals, and Codex agents for any permitted delegation. An explicit workflow supplies the corresponding task protocol. Do not treat these instructions as authorization for actions."
      : "Codex worker mapping: follow host policy, tools and user permissions. The lead owns the overall goal and work ledger. Work only on the assigned unit and return evidence to the lead.",
    "</omo-native-preset>",
  ].join("\n")
}

export function directive(remind) {
  return remind
    ? "<omo-ultrawork-reminder>Ultrawork mode is already armed for this session. Re-read the earlier directive and continue.</omo-ultrawork-reminder>"
    : load("skills/ultrawork/references/gpt.md")
}

export function rolePrompt(role) {
  return load("prompts/agents/" + role + ".md").replace("{{year}}", String(new Date().getFullYear()))
}

export function callerGuidance() {
  return load("prompts/caller.md")
}

export function categoryPrompt(category, model) {
  const name =
    category === "deep"
      ? resolveDeepCategoryPromptAppend(model)
      : category === "ultrabrain"
        ? resolveUltrabrainCategoryPromptAppend(model)
        : category === "unspecified-high"
          ? resolveUnspecifiedHighCategoryPromptAppend(model)
          : category
  return load("prompts/categories/" + name + ".md")
}
