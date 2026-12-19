import { check, read } from "./storage.mjs"

export const grades = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]
const modelSlug = /^gpt-[0-9][a-z0-9.-]{0,62}$/

export function checkModel(value) {
  check(
    typeof value === "string" && modelSlug.test(value),
    "Unknown field value for model. Supply a bare Codex GPT model id.",
  )
  return value
}

// Only * is special. Match literal segments without compiling a project-supplied regex.
function matches(pattern, value) {
  const parts = pattern.split("*")
  if (parts.length === 1) return pattern === value
  if (!value.startsWith(parts[0]) || !value.endsWith(parts.at(-1))) return false
  let offset = parts[0].length
  for (const part of parts.slice(1, -1)) {
    const at = value.indexOf(part, offset)
    if (at < 0) return false
    offset = at + part.length
  }
  return offset <= value.length - parts.at(-1).length
}

function excluded(id, patterns) {
  for (const pattern of patterns) {
    if (!pattern.includes("/")) {
      if (matches(pattern, id)) return true
    } else if (["openai", "chatgpt-subscription", "codex"].some((p) => matches(pattern, p + "/" + id))) {
      return true
    }
  }
  return false
}

// Only take listed Codex ids and their effort grades from the local catalog.
// No plugin calls a provider, looks up auth, or accepts an endpoint in a route.
export function modelCatalog(dir, { allowedModels, restricted }, exclusions) {
  let catalog
  return () => {
    if (catalog) return catalog
    const entries = new Map()
    try {
      const raw = read(dir, "models_cache.json", 8 * 1024 * 1024)
      if (raw) {
        const { models, fetched_at } = JSON.parse(raw)
        if (restricted) {
          const age = Date.now() - Date.parse(fetched_at)
          check(typeof fetched_at === "string" && age >= 0 && age <= 300_000, "Stale catalog")
        }
        if (Array.isArray(models)) {
          const seen = new Set()
          for (const m of models) {
            if (typeof m?.slug !== "string" || !modelSlug.test(m.slug)) continue
            if (restricted) {
              if ((allowedModels && !allowedModels.includes(m.slug)) || excluded(m.slug, exclusions)) continue
              check(!seen.has(m.slug), "Ambiguous catalog")
              seen.add(m.slug)
            }
            if (m.visibility !== "list") continue
            const levels = Array.isArray(m.supported_reasoning_levels)
              ? m.supported_reasoning_levels.map((x) => x?.effort)
              : []
            const supported = grades.filter((g) => levels.includes(g))
            if (!restricted || supported.length) entries.set(m.slug, supported)
          }
        }
      }
    } catch {
      // A malformed or unavailable host cache cannot authorize a model change.
      entries.clear()
    }
    catalog = entries
    return catalog
  }
}

function grade(raw, label, warnings) {
  if (raw === undefined) return
  if (grades.includes(raw)) return raw
  warnings.push(label + " has an unsupported reasoning effort. Use " + grades.join(", ") + ".")
}
export const preference = (entry) =>
  entry?.reasoning ??
  entry?.reasoning_effort ??
  entry?.reasoningEffort ??
  entry?.model_reasoning_effort ??
  entry?.variant

export function readRoute(entry, label, warnings) {
  if (!entry || typeof entry !== "object") return
  const effort = grade(preference(entry), label, warnings)
  const primary = Array.isArray(entry.models) && entry.models.length ? entry.models : [entry.model]
  const choices = primary.concat(entry.fallback_models ?? [])
  const chain = []
  for (const item of choices) {
    const raw = typeof item === "string" ? item : item?.model
    if (raw === undefined) continue
    const id = typeof raw === "string" && raw.length <= 256 && raw.trim().split("/").at(-1).toLowerCase()
    const suffix = id && /(?:\s*:\s*|\s+)([a-z]+)$|\s*\(([a-z]+)\)$/.exec(id)
    const model = suffix ? id.slice(0, suffix.index) : id
    const level = suffix && (suffix[1] ?? suffix[2])
    if (!model || !modelSlug.test(model) || raw.includes("://") || (level && !grades.includes(level))) {
      warnings.push(label + " contains an invalid Codex model id. The entry was ignored.")
      continue
    }
    if (!chain.some((c) => c.model === model)) {
      const explicit = preference(item) ?? (item === entry.model ? effort : undefined)
      chain.push({ model, effort: grade(explicit ?? level ?? undefined, label, warnings) })
    }
  }
  if (effort || chain.length) return { chain, effort }
}

// Prefer the most recent listed member of a family, following host order.
// This is opt-in. User-defined choices always take priority over these hints.
function byCategory(role, category, catalog) {
  let family = "astra"
  if (role === "explore" || role === "librarian" || category === "quick") family = "luna"
  else if (["unspecified-low", "writing", "git"].includes(category)) family = "sol"
  return [...catalog.keys()].find((id) => id.endsWith("-" + family))
}

function supported(model, levels) {
  if (levels?.length) return levels
  if (/(?:^|\/)gpt-(?:6(?:[.-]|$)|5\.6-luna\b)/i.test(model ?? "")) return grades.slice(0, 5)
  return grades.slice(0, 4)
}

function routeGrade(item, model, otherwise) {
  if (!item) return otherwise
  const match = item.chain.find((c) => c.model === model)
  return match?.effort ?? item.effort ?? (!item.chain.length ? otherwise : undefined)
}

export function resolveRouting(request, settings, defaults) {
  const { role, category, parent, native, standard } = defaults
  const warnings = [...settings.warnings]
  const agent = settings.routes.agents[role]
  const lane = settings.routes.categories[category]
  const ordered = role === "executor" ? [lane, agent] : [agent, lane]
  const chain = ordered.find((item) => item?.chain.length)?.chain
  const catalog = settings.catalog()
  const { restricted } = settings
  if (restricted) {
    check(
      settings.allowedModels?.length !== 0,
      "Empty or invalid allowed_models restriction. Check settings.",
    )
    check(catalog.size, "No allowed worker model with supported effort in a fresh Codex catalog.")
  }
  const pinned = request.model
  if (pinned !== undefined) {
    checkModel(pinned)
    check(
      catalog.has(pinned) || (!restricted && (!catalog.size || pinned === parent)),
      "Explicit model is unavailable in this Codex catalog",
    )
  }
  const fixed = pinned !== undefined || request.inherit
  const weighted = !fixed && !chain && settings.modelRouting
  let preferred = pinned ?? chain?.[0].model ?? parent
  if (request.inherit) preferred = parent
  if (weighted) {
    const family = byCategory(role, category, catalog)
    if (!family) warnings.push("No matching Codex model family is listed.")
    preferred = family ?? parent
  }
  const choices = fixed
    ? [preferred]
    : [...(chain?.map((c) => c.model) ?? [preferred]), parent, ...(settings.allowedModels ?? [])]
  const compatible = (id) =>
    catalog.get(id)?.length &&
    (request.reasoning_effort === undefined || catalog.get(id).includes(request.reasoning_effort))
  const candidates = [...new Set(choices)].filter((id) =>
    restricted ? compatible(id) : catalog.has(id) || id === parent || id === pinned,
  )
  check(candidates.length, "The model or explicit reasoning effort is not supported by any allowed route.")
  const [model, ...alternatives] = candidates
  if (preferred !== model) {
    warnings.push(
      "Preferred model or effort is unavailable. " +
        (model === parent ? "Keeping the parent model." : "Using " + model + "."),
    )
  }

  function requestedGrade(id) {
    const legacy = !catalog.size && !id
    const options = settings.efforts
    const own = routeGrade(agent, id, options.agents[role]) ?? (legacy ? options.agents[role] : undefined)
    const shared =
      routeGrade(lane, id, options.categories[category]) ??
      (legacy ? options.categories[category] : undefined)
    const configured = role === "executor" ? (shared ?? own) : (own ?? native ?? shared)
    return request.reasoning_effort ?? configured ?? standard
  }
  const requested = requestedGrade(model)
  const allowed = supported(model, catalog.get(model))
  if (request.reasoning_effort !== undefined) {
    check(
      allowed.includes(requested),
      "Explicit reasoning effort is not supported by the selected Codex model",
    )
  }
  const effort = allowed.findLast((level) => grades.indexOf(level) <= grades.indexOf(requested)) ?? allowed[0]
  if (effort !== requested) {
    warnings.push("Requested " + requested + " is unavailable for this worker. Using " + effort + ".")
  }
  const routing = {
    requested: { model: preferred ?? null, effort: requestedGrade(preferred) },
    selected: { model: model ?? null, effort },
    restricted,
    alternatives: alternatives.filter(compatible),
  }
  return { model, effort, routing, ...(warnings.length ? { warnings } : null) }
}
