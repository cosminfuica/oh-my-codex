import { randomUUID } from "node:crypto"
import { closeSync, fstatSync, openSync, unlinkSync, writeFileSync } from "node:fs"
import { grades, preference, readRoute } from "./routing.mjs"
import { check, read, safePath, stat } from "./storage.mjs"

// Native's Daily profiles have no GPT entries. Use Codex's everyday coding family.
const builtins = ["daily-normal", "daily-heavy", "geeky-normal", "geeky-heavy"]
const name = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/
const provider = /^(?:openai|chatgpt-subscription|codex)\/gpt-[0-9][a-z0-9.-]{0,62}(?::[a-z]+)?$/
export const validProfile = (id) =>
  typeof id === "string" && id !== "reset" && (name.test(id) || provider.test(id))

function literal(item) {
  const raw = typeof item === "string" ? item : item?.model
  const effort = preference(item)
  if (typeof raw !== "string" || (effort !== undefined && !grades.includes(effort))) return
  if (raw.includes("/") && !/^(?:openai|chatgpt-subscription|codex)\/[^/]+$/.test(raw.trim())) return
  return readRoute({ model: item }, "model profile", [])?.chain[0]
}

// Only retain normalized Codex selectors. Labels, prompts and provider data stay out of reports.
export function profileLayer(options, layer) {
  if (layer.model_profile !== undefined) {
    check(validProfile(layer.model_profile), "Invalid model_profile selector")
    options.modelProfile = layer.model_profile
  }
  const definitions = layer.model_profiles
  if (definitions === undefined) return
  check(
    definitions && typeof definitions === "object" && !Array.isArray(definitions),
    "Invalid model_profiles",
  )
  for (const [id, value] of Object.entries(definitions)) {
    check(name.test(id) && id !== "reset", "Invalid model profile name")
    const models = value?.models ?? []
    check(Array.isArray(models) && models.length <= 128, "Invalid model profile list")
    options.leadProfiles[id] = models.map(literal).filter(Boolean)
  }
  check(Object.keys(options.leadProfiles).length <= 128, "Too many model profiles")
}

function builtinChain(id, catalog) {
  const effort = id.endsWith("-heavy") ? "high" : "medium"
  const latest = (family, floor) =>
    [...catalog.keys()]
      .filter(
        (model) => /^gpt-\d+(?:\.\d+)?-(?:astra|sol|sol-fast)$/.test(model) && model.endsWith("-" + family),
      )
      .concat(floor)
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0]
  const astra = [latest("astra", "gpt-6.3-astra"), "gpt-6.2-astra"]
  const sol = [latest("sol", "gpt-6.2-sol"), "gpt-6.1-sol", "gpt-5.6-sol"]
  const models = id.startsWith("daily-")
    ? sol
    : id === "geeky-heavy"
      ? astra
      : [...astra, latest("sol-fast", "gpt-6.2-sol-fast"), sol[0], "gpt-6.1-sol-fast", ...sol.slice(1)]
  return models.map((model) => ({ model, effort }))
}

export function leadTarget(settings, id = settings.projectModelProfile ?? settings.modelProfile) {
  if (!settings.profiles) return { kind: "disabled" }
  const custom = Object.hasOwn(settings.leadProfiles, id)
  if (id === undefined || (id === "recommended" && !custom)) {
    const choices = builtins.map((key) => leadTarget(settings, key))
    return choices.find((target) => target.kind === "resolved") ?? choices[0]
  }
  if (!validProfile(id)) return { kind: "unknown" }
  const catalog = settings.catalog()
  const source = custom ? "user" : id.includes("/") ? "pin" : "builtin"
  if (source === "builtin" && !builtins.includes(id)) return { id, kind: "unknown" }
  const chain = custom
    ? settings.leadProfiles[id]
    : source === "pin"
      ? [literal(id)].filter(Boolean)
      : builtinChain(id, catalog)
  for (const { model, effort } of chain) {
    const levels = catalog.get(model)
    if (!levels || (effort && !levels.includes(effort))) continue
    return {
      id,
      source,
      kind: "resolved",
      model,
      effort,
      command: "/model " + model + (effort ? " --reasoning=" + effort : ""),
    }
  }
  return { id, source, kind: custom && !chain.length ? "empty" : "unavailable" }
}

// Only the explicit terminal launcher uses this. Codex loads a named overlay from CODEX_HOME.
export function withLaunchProfile(home, target, launch) {
  check(target.kind === "resolved", "Lead profile " + target.kind + ". Check doctor --models.")
  const args = ["--model", target.model]
  if (!target.effort) return launch(args)
  check(grades.includes(target.effort), "Unknown reasoning effort")
  const name = "omc-launch-" + randomUUID()
  const file = name + ".config.toml"
  const path = safePath(home, file)
  const content = 'model_reasoning_effort = "' + target.effort + '"\n'
  const fd = openSync(path, "wx", 0o600)
  try {
    writeFileSync(fd, content)
    return launch([...args, "--no-daemon", "--profile", name])
  } finally {
    const owned = fstatSync(fd)
    closeSync(fd)
    const current = stat(path)
    if (
      current?.isFile() &&
      current.nlink === 1 &&
      current.dev === owned.dev &&
      current.ino === owned.ino &&
      current.size === content.length &&
      read(home, file, content.length) === content
    ) {
      unlinkSync(path)
    }
  }
}

export function leadProfiles(settings) {
  return {
    project: settings.projectModelProfile ?? null,
    configured: settings.modelProfile ?? null,
    selected: leadTarget(settings),
    names: settings.profiles ? [...new Set([...builtins, ...Object.keys(settings.leadProfiles)])] : [],
  }
}
