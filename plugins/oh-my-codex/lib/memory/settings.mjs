// An untrusted checkout may narrow a user's policy, never opt them into
// persistent learning, sharing across roots, or additional worker context.
const modes = ["manual", "review", "auto"]

export function defaultMemory(prior = {}) {
  return {
    valid: true,
    learning: "manual",
    autoIdentity: "path",
    workerRecall: false,
    maxItems: Math.min(3, prior.maxItems ?? 3),
    reflection: prior.reflection ?? true,
    search: prior.search ?? true,
    excludedAgents: prior.excludedAgents ?? [],
  }
}

// A damaged workspace still permits manual inspection under a valid profile.
export function withholdMemory(options, personal) {
  if (personal) options.memory = false
  options.recall = false
  options.memoryPolicy = { ...defaultMemory(options.memoryPolicy), search: false, valid: false }
}

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
const flag = (value) => value === undefined || typeof value === "boolean"
const toggle = (value) => flag(value) || (record(value) && flag(value.enabled))
const off = (value) => value === false || value?.enabled === false

function validLayer({ memory, oh_my_codex, disabled_skills }) {
  if (disabled_skills !== undefined && !Array.isArray(disabled_skills)) return false
  if (!flag(oh_my_codex?.recall) || !toggle(memory) || !flag(memory?.worker_recall)) return false
  if (memory?.learning !== undefined && !modes.includes(memory.learning)) return false
  if (memory?.auto_identity !== undefined && !["git", "path"].includes(memory.auto_identity)) return false
  if (![memory?.recall, memory?.search, memory?.reflection].every(toggle)) return false
  const limit = memory?.recall?.max_items
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= 5)) return false
  const agents = memory?.agents
  return (
    agents === undefined ||
    (record(agents) && Object.values(agents).every((agent) => toggle(agent) && toggle(agent?.recall)))
  )
}

export function memorySettings(options, layer, personal, warnings) {
  const { memory } = layer
  if (off(memory)) options.memory = false
  if (off(memory?.recall) || layer.oh_my_codex?.recall === false) options.recall = false
  if (!validLayer(layer)) {
    warnings.push("Check memory settings. Project memory policy could not be verified.")
    return withholdMemory(options, personal)
  }
  if (!memory) return
  const policy = options.memoryPolicy
  if (off(memory.search)) policy.search = false
  if (off(memory.reflection)) policy.reflection = false
  for (const [role, config] of Object.entries(memory.agents ?? {})) {
    if (off(config) || off(config?.recall)) policy.excludedAgents.push(role)
  }
  if (memory.learning !== undefined) {
    const rank = modes.indexOf(memory.learning)
    if (personal || rank < modes.indexOf(policy.learning)) policy.learning = memory.learning
  }
  if (!policy.reflection) policy.learning = "manual"
  if (memory.reflection?.merge === "integration" && policy.learning === "auto") policy.learning = "review"
  if (memory.auto_identity !== undefined && (personal || memory.auto_identity === "path")) {
    policy.autoIdentity = memory.auto_identity
  }
  if (memory.worker_recall !== undefined && (personal || memory.worker_recall !== true)) {
    policy.workerRecall = memory.worker_recall === true
  }
  const limit = memory.recall?.max_items
  if (limit !== undefined && (personal || limit < policy.maxItems)) {
    policy.maxItems = limit
  }
}

export function restrictMemory(settings, main) {
  const local = settings.memoryPolicy
  const shared = main.memoryPolicy
  return {
    ...settings,
    memory: settings.memory && main.memory,
    recall: settings.recall && main.recall,
    memoryPolicy: {
      ...local,
      valid: local.valid && shared.valid,
      learning: modes[Math.min(modes.indexOf(shared.learning), modes.indexOf(local.learning))],
      workerRecall: shared.workerRecall && local.workerRecall,
      search: shared.search && local.search,
      excludedAgents: [...new Set([...shared.excludedAgents, ...local.excludedAgents])],
      maxItems: Math.min(local.maxItems, shared.maxItems),
    },
  }
}
