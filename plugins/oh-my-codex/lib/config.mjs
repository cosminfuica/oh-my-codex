import { readdirSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, isAbsolute, join, normalize } from "node:path"
import { check, digest, read } from "./storage.mjs"
import { categories, categoryName, roleName, roles } from "./roles.mjs"
import { skillAlias } from "./skills.mjs"
import { checkModel, grades, modelCatalog, preference, readRoute } from "./routing.mjs"
import { profileLayer, validProfile } from "./model-profiles.mjs"
import { finishLimits, taskLayer } from "./task-limits.mjs"
import { defaultMemory, memorySettings, withholdMemory } from "./memory/settings.mjs"

const keepStrings = (token) => (token[0] === '"' ? token : " ")

// Tokenize strings first, so URLs and commas inside strings survive JSONC.
export function parseConfig(text) {
  const strings = /"(?:\\.|[^"\\])*"/g
  return JSON.parse(
    text
      .replaceAll(new RegExp(strings.source + String.raw`|//[^\r\n]*|/\*[\s\S]*?\*/`, "g"), keepStrings)
      .replaceAll(new RegExp(strings.source + String.raw`|,(?=\s*[}\]])`, "g"), keepStrings),
  )
}

// Import known reasoning grades without forwarding provider ids or credentials.
function effort(entry, selected) {
  const choices = Array.isArray(entry?.models) ? entry.models : []
  const candidates = choices.filter(
    (item) => typeof item?.model === "string" && /(?:^|\/)gpt-/i.test(item.model),
  )
  const id = typeof selected === "string" && selected.split("/").at(-1).toLowerCase()
  const gpt =
    candidates.find((item) => id && item.model.split("/").at(-1).toLowerCase() === id) ?? candidates[0]
  const value = preference(gpt) ?? preference(entry)
  if (grades.includes(value)) return value
}

// Within one layer the canonical name wins. Otherwise the first retired
// spelling in document order wins, as in Native's config migration.
function categoryEntries(entries = {}) {
  const out = { ...entries }
  for (const key of Object.keys(out)) {
    const name = categoryName(key)
    if (name === key) continue
    if (!Object.hasOwn(out, name)) out[name] = out[key]
  }
  return out
}

// Trust only explicit user-level inline overrides. A repository cannot replace
// the reviewer or get a file:// reference copied into a worker prompt.
function persona(entry, kind, current) {
  const result = { ...current }
  for (const field of kind === "agents" ? ["prompt", "prompt_append"] : ["prompt_append"]) {
    const text = entry?.[field]
    if (typeof text === "string" && text.trim() && text.length <= 32_768 && !/^\s*file:\/\//i.test(text)) {
      result[field] = text
    }
  }
  if (typeof entry?.disable === "boolean") result.disable = entry.disable
  return Object.keys(result).length ? result : undefined
}

// Extra specialists are local personal aliases. The base role owns tool
// permissions. An alias cannot create a review credential or bypass a plan gate.
function personalAgents(entries, agents, warnings) {
  for (const [name, entry] of Object.entries(entries ?? {})) {
    if (name === "librarian" && entry?.disable === true) agents[name] = { disable: true }
    if (!entry?.extends || Object.hasOwn(roles, roleName(name))) continue
    const valid =
      name.length <= 32 &&
      /^[a-z]+(?:-[a-z]+)*$/.test(name) &&
      !name.startsWith("omo-") &&
      !Object.hasOwn(Object.prototype, name)
    if (!valid || !["explore", "executor"].includes(roleName(entry.extends))) {
      warnings.push("Ignoring a custom role. Use a short lowercase name and extend explore or executor.")
      continue
    }
    agents[name] = { ...agents[name], extends: roleName(entry.extends) }
  }
}

// Codex can filter CODEX_HOME from a stdio subprocess. Accept a non-default
// profile only when both host-supplied locations match the same Codex plugin
// store, including the per-marketplace instance digest. Never infer it from
// the working directory or a tool argument.
function installedProfile({ PLUGIN_DATA: data, PLUGIN_ROOT: root }) {
  if (!data || !root || !isAbsolute(data) || !isAbsolute(root)) return
  const packageDir = dirname(root)
  const marketplace = basename(dirname(packageDir))
  const profile = dirname(dirname(dirname(dirname(data))))
  const name = "oh-my-codex"
  if (packageDir !== join(profile, "plugins", "cache", marketplace, name)) return
  const instance = digest(marketplace + "\0" + name)
  if (normalize(data) === join(profile, "plugins", "data", "agent-plugins", instance)) return profile
}

export function profileRoot(home) {
  if (home) return join(home, ".codex")
  const override = process.env.CODEX_HOME
  if (override && isAbsolute(override)) return override
  return installedProfile(process.env) ?? join(homedir(), ".codex")
}

export function settingsText(dir, base) {
  return read(dir, base + "/settings.jsonc", 131_072) ?? read(dir, base + "/settings.json", 131_072)
}

// Only the personal file selects a profile. Its name also selects the matching project overlay.
export function settingsLayers(settings, profile = settings?.oh_my_codex?.profile) {
  const layers = [settings, settings?.["[native]"], settings?.["[codex]"]]
  if (profile !== undefined && profile !== null) {
    check(typeof profile === "string" && /^[\w.-]{1,80}$/.test(profile), "Invalid profile name")
    if (Object.hasOwn(settings?.profiles ?? {}, profile)) {
      const selected = settings.profiles[profile]
      layers.push(selected, selected?.["[native]"], selected?.["[codex]"])
    }
  }
  return layers
}

export const routingFile = ".oh-my-codex/routing.json"
export const switches = [
  "presets",
  "keywords",
  "rules",
  "checks",
  "continuation",
  "advisor",
  "diagnostics",
  "lsp",
  "ast",
  "remote",
  "skills",
  "commands",
  "tasks",
  "feedback",
  "progress",
  "fallback",
  "retention",
  "reminders",
  "profiles",
  "handoff",
  "attribution",
  "decisions",
  "comments",
]

// Keep the interactive selection separate from hand-edited JSONC, model pins and limits.
function projectRouting(root) {
  const raw = read(root, routingFile, 1024)
  if (raw === null) return {}
  const value = JSON.parse(raw)
  check(
    value?.version === 1 &&
      Object.keys(value).every((key) => ["version", "routing", "modelProfile"].includes(key)) &&
      (value.modelProfile === undefined || validProfile(value.modelProfile)) &&
      ["inherit", "weighted", "reset"].includes(value.routing),
    "Invalid project routing",
  )
  return { selection: value.routing, modelProfile: value.modelProfile, stamp: digest(raw) }
}

export function config(root, home, model) {
  const options = {
    ...Object.fromEntries(switches.map((key) => [key, true])),
    modelRouting: false,
    leadProfiles: Object.create(null),
    memory: true,
    memoryPolicy: defaultMemory(),
    recall: true,
    concurrency: 4,
    retentionDays: 30,
    taskLimits: {},
    activity: false,
    claimReceiptNudge: false,
    githubReminder: true,
    disabledSkills: [],
    format: { languages: {} },
  }
  const efforts = { agents: {}, categories: {} }
  const routes = { agents: {}, categories: {} }
  const personas = { agents: {}, categories: {} }
  const warnings = []
  const excludedModels = new Set()
  let profileFound = false
  let activityAllowed = true
  const layersSeen = []
  for (const [dir, base, personal] of [
    [profileRoot(home), "oh-my-codex", true],
    [root, ".oh-my-codex", false],
  ]) {
    if (!dir) continue
    try {
      const text = settingsText(dir, base)
      layersSeen.push(text === null ? null : digest(text))
      if (text === null) continue
      const settings = parseConfig(text)
      const layers = settingsLayers(settings, personal ? undefined : (options.profile ?? null))
      if (personal && settings.oh_my_codex?.profile) options.profile = settings.oh_my_codex.profile
      if (layers.length > 3) profileFound = true
      const bundled = layers.some((layer) => layer?.oh_my_codex?.custom_prompts === false)
      for (const layer of layers) {
        if (layer === undefined) continue
        for (const section of [layer, layer?.oh_my_codex]) {
          check(
            section === undefined || (section && typeof section === "object" && !Array.isArray(section)),
            "Invalid settings section",
          )
        }
        const attribution = layer.oh_my_codex?.attribution
        check(attribution === undefined || typeof attribution === "boolean", "Expected boolean attribution")
        const feedback = layer.oh_my_codex?.feedback
        check(feedback === undefined || typeof feedback === "boolean", "Expected boolean feedback")
        const allowed = layer.oh_my_codex?.allowed_models
        if (allowed !== undefined) {
          check(Array.isArray(allowed) && allowed.length, "Expected nonempty allowed_models")
          const ids = new Set(allowed.map(checkModel))
          options.allowedModels = options.allowedModels?.filter((id) => ids.has(id)) ?? [...ids]
        }
        if (layer.exclude_models !== undefined) {
          check(Array.isArray(layer.exclude_models), "Expected exclude_models list")
          for (const raw of layer.exclude_models) {
            check(typeof raw === "string" && raw.length <= 256, "Invalid exclude_models entry")
            if (raw.trim()) excludedModels.add(raw.trim().toLowerCase())
          }
        }
        if (typeof layer.oh_my_codex?.model_routing === "boolean") {
          options.modelRouting = layer.oh_my_codex.model_routing
        }
        profileLayer(options, layer)
        if (layer.task !== undefined) taskLayer(options.taskLimits, layer.task)
        if (layer.evidence !== undefined) {
          const policy = layer.evidence
          const days = policy?.retention_days
          if (
            !policy ||
            typeof policy !== "object" ||
            Array.isArray(policy) ||
            (days !== undefined && (!Number.isSafeInteger(days) || days < 0))
          ) {
            options.retention = false
            warnings.push("Invalid evidence.retention_days. Evidence retention disabled.")
          } else if (days === 0) options.retention = false
          else if (days !== undefined) {
            options.retentionDays = personal ? days : Math.max(days, options.retentionDays)
          }
        }
        if (personal) personalAgents(layer.agents, personas.agents, warnings)
        for (const [kind, known] of [
          ["agents", { ...roles, ...personas.agents }],
          ["categories", categories],
        ]) {
          const entries = kind === "categories" ? categoryEntries(layer.categories) : layer.agents
          for (const name of Object.keys(known)) {
            if (name === "librarian") continue
            const entry = entries?.[name] ?? (kind === "agents" ? entries?.["omo-native-" + name] : undefined)
            const grade = effort(entry, model)
            if (grade) efforts[kind][name] = grade
            const route = readRoute(entry, kind + "." + name, warnings)
            if (route) {
              const prior = routes[kind][name]
              routes[kind][name] = {
                // A higher layer setting just a grade overrides grades on the
                // inherited list, without losing the list's model ordering.
                chain: route.chain.length
                  ? route.chain
                  : (prior?.chain.map(({ model }) => ({ model })) ?? []),
                effort: route.effort ?? prior?.effort,
              }
            }
            if (personal && entry) {
              const override = persona(
                bundled ? { disable: entry.disable } : entry,
                kind,
                personas[kind][name],
              )
              if (override) personas[kind][name] = override
            }
          }
        }
        const checker = layer.oh_my_codex?.comment_checker_path
        if (personal && typeof checker === "string" && isAbsolute(checker)) options.commentChecker = checker
        if (layer.github_cli_reminder?.enabled === false) options.githubReminder = false
        if (layer.enabled_skills !== undefined) {
          const names = layer.enabled_skills
          if (!Array.isArray(names) || !names.every((name) => typeof name === "string")) {
            options.enabledSkills = []
            throw new Error("Expected enabled_skills list of names")
          }
          const enabled = new Set(names.map((name) => skillAlias(name.trim())))
          options.enabledSkills = options.enabledSkills?.filter((name) => enabled.has(name)) ?? [...enabled]
        }
        if (Array.isArray(layer.disabled_skills)) {
          options.disabledSkills = [
            ...new Set([
              ...options.disabledSkills,
              ...layer.disabled_skills
                .map((s) => (typeof s === "string" ? s.trim() : ""))
                .filter((s) => typeof s === "string" && /^[a-z0-9-]{1,80}$/.test(s))
                .map(skillAlias),
            ]),
          ]
        }
        if (personal && typeof layer.oh_my_codex?.claim_receipt_nudge === "boolean") {
          options.claimReceiptNudge = layer.oh_my_codex.claim_receipt_nudge
        }
        const detector = layer.keyword_detector
        if (
          detector?.disabled_keywords?.includes("ultrawork") ||
          (Array.isArray(detector?.enabled_expansions) && !detector.enabled_expansions.includes("ultrawork"))
        ) {
          options.keywords = false
        }
        // A checkout cannot turn an opted-out feature back on.
        memorySettings(options, layer, personal, warnings)
        if (layer.oh_my_codex?.activity === false) activityAllowed = false
        if (personal && layer.oh_my_codex?.activity === true) options.activity = true
        for (const key of switches) {
          if (layer.oh_my_codex?.[key] === false) options[key] = false
        }
        const format = layer.formatOnMutation
        if (format && typeof format === "object") {
          if (options.format.mode !== "off" && ["off", "best-effort", "required"].includes(format.mode)) {
            options.format.mode = format.mode
          }
          for (const [lang, enabled] of Object.entries(format.languages ?? {})) {
            if (/^[a-z][a-z0-9-]{0,40}$/i.test(lang) && enabled === false) {
              options.format.languages[lang] = false
            }
          }
          for (const [field, upper] of [
            ["maxFileBytes", 16_777_216],
            ["timeoutMs", 30_000],
          ]) {
            if (Number.isSafeInteger(format[field]) && format[field] > 0) {
              options.format[field] = Math.min(upper, format[field])
            }
          }
        }
        const cap = layer.oh_my_codex?.concurrency
        if (Number.isInteger(cap) && cap >= 1 && cap <= 32) options.concurrency = cap
      }
    } catch (error) {
      // An unreadable layer could contain a restriction. Never recover by widening it.
      options.allowedModels = []
      options.invalid = true
      options.feedback = false
      activityAllowed = false
      options.lsp = options.ast = options.remote = false
      delete options.commentChecker
      warnings.push(
        `Check ${dir}/${base}/settings.json[c]: ${error instanceof SyntaxError ? "invalid JSONC" : error.message}`,
      )
      withholdMemory(options, personal)
      options.continuation = false
    }
  }
  if (options.profile && !profileFound) warnings.push("Selected profile was not found. Check profiles.")
  options.activity &&= activityAllowed
  options.inheritedRouting = options.modelRouting
  let stamp
  if (root) {
    try {
      const selected = projectRouting(root)
      stamp = selected.stamp
      options.projectModelProfile = selected.modelProfile
      if (selected.selection && selected.selection !== "reset") {
        options.projectRouting = selected.selection
        options.modelRouting = selected.selection === "weighted"
      }
    } catch {
      options.invalid = true
      options.allowedModels = []
      warnings.push("Invalid project routing. Repair " + routingFile + " before dispatch.")
    }
  }
  if (!options.profiles) options.modelRouting = false
  finishLimits(options)
  if (options.invalid || (options.profile && !profileFound)) options.retention = false
  if (!options.skills || options.enabledSkills) {
    const names = readdirSync(new URL("../skills/", import.meta.url), { withFileTypes: true })
      .filter((e) => e.isDirectory() && (!options.skills || !options.enabledSkills.includes(e.name)))
      .map((e) => e.name)
    options.disabledSkills = [...new Set([...options.disabledSkills, ...names])]
  }
  if (!options.comments) delete options.commentChecker
  if (options.disabledSkills.includes("memory")) options.memory = false
  options.restricted = options.allowedModels !== undefined || excludedModels.size > 0
  const revision = digest(JSON.stringify([layersSeen, stamp]))
  return {
    ...options,
    revision,
    efforts,
    routes,
    catalog: modelCatalog(profileRoot(home), options, excludedModels),
    personas,
    warnings,
  }
}
