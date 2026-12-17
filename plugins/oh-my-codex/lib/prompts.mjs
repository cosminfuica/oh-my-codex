import { fileURLToPath } from "node:url"
import { check, read } from "./storage.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const cache = new Map()
function load(relative) {
  if (!cache.has(relative)) {
    const body = read(root, relative, 131_072)?.trim()
    check(body, "Missing or empty Codex prompt: " + relative)
    cache.set(relative, body)
  }
  return cache.get(relative)
}

// Unlisted models keep the host defaults.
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

// A base GPT-6 Astra id renders the GPT-6.2 core under
// the gpt-6-astra name. Other ids with that preset keep the gpt-6-astra core.
export function presetCore(model) {
  const name = presetFor(model)
  const base = /(?:^|[/@:._-])gpt[._-]?6[._-]astra(?:$|[/@:._-])/
  return name === "gpt-6-astra" && base.test(model.toLowerCase().replaceAll(/\s+/g, "-")) ? "gpt-6.2" : name
}

// Dedicated worker cores exist for both GPT-6 lanes and early GPT-5 advisory jobs.
function variantDirectory(core, kind) {
  if (kind === "lead" || kind === "category") return ""
  check(kind === "advisory" || kind === "reviewer", "Unknown Codex prompt variant")
  if (core.startsWith("gpt-6") || (kind === "advisory" && /^gpt-5\.[234]/.test(core))) return kind + "/"
  return ""
}

export function calibration(model, kind = "lead") {
  const name = presetFor(model)
  if (!name) return ""
  const core = presetCore(model)
  const prefix = variantDirectory(core, kind)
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
  const id = model?.split("/").at(-1)?.toLowerCase() ?? ""
  const classic =
    !id.includes("gpt-6") &&
    (category === "deep"
      ? !/gpt-5[.-][56]/.test(id)
      : category === "ultrabrain" || category === "unspecified-high")
  return load("prompts/categories/" + category + (classic ? "-classic" : "") + ".md")
}
