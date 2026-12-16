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

// Only take listed Codex ids and their effort grades from the local catalog.
// No plugin calls a provider, looks up auth, or accepts an endpoint in a route.
export function modelCatalog(dir) {
  let catalog
  return () => {
    if (catalog) return catalog
    const entries = new Map()
    try {
      const raw = read(dir, "models_cache.json", 8 * 1024 * 1024)
      if (raw) {
        const { models } = JSON.parse(raw)
        if (Array.isArray(models)) {
          for (const m of models) {
            if (m?.visibility !== "list" || !modelSlug.test(m.slug) || typeof m.slug !== "string") continue
            const levels = Array.isArray(m.supported_reasoning_levels)
              ? m.supported_reasoning_levels.map((x) => x?.effort)
              : []
            entries.set(
              m.slug,
              grades.filter((g) => levels.includes(g)),
            )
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
  const choices = Array.isArray(entry.models) && entry.models.length ? entry.models : [entry.model]
  const chain = []
  for (const item of choices) {
    const raw = typeof item === "string" ? item : item?.model
    if (raw === undefined) continue
    const model = typeof raw === "string" && raw.split("/").at(-1)?.toLowerCase()
    if (!model || !modelSlug.test(model) || raw.includes("://")) {
      warnings.push(label + " contains an invalid Codex model id. The entry was ignored.")
      continue
    }
    if (!chain.some((c) => c.model === model)) {
      chain.push({ model, effort: grade(preference(item), label, warnings) })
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

function chooseModel(target, settings, parent) {
  const { pinned, inherit, chain, role, category, warnings } = target
  if (pinned !== undefined) {
    checkModel(pinned)
    const listed = settings.catalog()
    check(
      !listed.size || listed.has(pinned) || pinned === parent,
      "Explicit model is unavailable in this Codex catalog",
    )
  }
  if (inherit) return parent
  if (pinned !== undefined) return pinned
  if (chain?.length) {
    const catalog = settings.catalog()
    const first = chain.find((c) => catalog.has(c.model) || c.model === parent)
    if (!first || first !== chain[0]) {
      warnings.push(
        first
          ? "Preferred worker model is unavailable. Using " + first.model + "."
          : "No configured model is available in the Codex catalog. Keeping the parent model.",
      )
    }
    return first?.model ?? parent
  }
  if (!settings.modelRouting) return parent
  const selected = byCategory(role, category, settings.catalog())
  if (!selected) warnings.push("No matching Codex model family is listed. Keeping the parent model.")
  return selected ?? parent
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
  const model = chooseModel(
    { role, category, pinned: request.model, inherit: request.inherit, chain, warnings },
    settings,
    parent,
  )
  const catalog = settings.catalog()
  const legacy = !catalog.size && !model
  const options = settings.efforts
  const own = routeGrade(agent, model, options.agents[role]) ?? (legacy ? options.agents[role] : undefined)
  const shared =
    routeGrade(lane, model, options.categories[category]) ??
    (legacy ? options.categories[category] : undefined)
  const configured = role === "executor" ? (shared ?? own) : (own ?? native ?? shared)
  const requested = request.reasoning_effort ?? configured ?? standard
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
  return { model, effort, ...(warnings.length ? { warnings } : null) }
}
