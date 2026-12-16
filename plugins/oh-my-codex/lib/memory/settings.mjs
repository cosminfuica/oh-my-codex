// An untrusted checkout may narrow a user's policy, never opt them into
// persistent learning, sharing across roots, or additional worker context.
const modes = ["manual", "review", "auto"]

export function defaultMemory(prior = {}) {
  return {
    learning: "manual",
    autoIdentity: "path",
    workerRecall: false,
    maxItems: Math.min(3, prior.maxItems ?? 3),
    reflection: prior.reflection ?? true,
    search: prior.search ?? true,
    excludedAgents: prior.excludedAgents ?? [],
  }
}

export function memorySettings(options, memory, personal, warnings) {
  if (memory === false || memory?.enabled === false) options.memory = false
  if (memory?.recall === false || memory?.recall?.enabled === false) options.recall = false
  if (!memory) return
  const policy = options.memoryPolicy
  if (memory.search?.enabled === false) policy.search = false
  if (memory.reflection?.enabled === false) policy.reflection = false
  for (const [role, config] of Object.entries(memory.agents ?? {})) {
    if (config?.enabled === false || config?.recall?.enabled === false) policy.excludedAgents.push(role)
  }
  if (memory.learning !== undefined) {
    const rank = modes.indexOf(memory.learning)
    if (rank < 0) warnings.push("Unknown memory.learning setting. Using manual notes.")
    if (personal || rank < modes.indexOf(policy.learning)) policy.learning = modes[rank] ?? "manual"
  }
  if (!policy.reflection) policy.learning = "manual"
  if (memory.reflection?.merge === "integration" && policy.learning === "auto") policy.learning = "review"
  if (memory.auto_identity !== undefined) {
    if (!["git", "path"].includes(memory.auto_identity)) {
      warnings.push("Unknown memory.auto_identity setting. Using separate workspace paths.")
    }
    if (personal || memory.auto_identity !== "git") {
      policy.autoIdentity = memory.auto_identity === "git" ? "git" : "path"
    }
  }
  if (memory.worker_recall !== undefined && (personal || memory.worker_recall !== true)) {
    policy.workerRecall = memory.worker_recall === true
  }
  const limit = memory.recall?.max_items
  if (Number.isInteger(limit) && limit >= 1 && limit <= 5 && (personal || limit < policy.maxItems)) {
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
      learning: modes[Math.min(modes.indexOf(shared.learning), modes.indexOf(local.learning))],
      workerRecall: shared.workerRecall && local.workerRecall,
      search: shared.search && local.search,
      excludedAgents: [...new Set([...shared.excludedAgents, ...local.excludedAgents])],
      maxItems: Math.min(local.maxItems, shared.maxItems),
    },
  }
}
