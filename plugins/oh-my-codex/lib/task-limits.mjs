import { check } from "./storage.mjs"
import { checkModel } from "./routing.mjs"

function record(value) {
  check(value && typeof value === "object" && !Array.isArray(value), "Expected task settings object")
}

function number(value, min = 1, max = Number.MAX_SAFE_INTEGER) {
  check(Number.isSafeInteger(value) && value >= min && value <= max, "Invalid task limit")
  return value
}

function narrow(before, value) {
  // Zero is an explicit unlimited override within one layer, never a way to widen a tighter cap.
  return before && value ? Math.min(before, value) : before || value
}

// Only the model is visible to the hook. Treat Codex labels as one shared lane.
const aliases = ["codex", "openai", "chatgpt-subscription"]
function workerLimits(limits, task) {
  if (task.max_depth !== undefined && number(task.max_depth, 0) === 0) {
    limits.hold = "task.max_depth disables OMO worker dispatch."
  }
  if (task.allowedProviders !== undefined) {
    limits.hold =
      "Codex hooks cannot verify task.allowedProviders. Check host provider policy before dispatch."
  }
  if (task.isolation !== undefined) {
    record(task.isolation)
    if (task.isolation.enabled === true) {
      limits.hold =
        "task.isolation needs a separate checkout per assignment. Use a Codex worktree for an independent lead."
    } else {
      check(
        task.isolation.enabled === undefined || task.isolation.enabled === false,
        "Invalid task isolation",
      )
    }
  }
  if (task.global_concurrency !== undefined && number(task.global_concurrency, 0)) {
    limits.global = narrow(limits.global, task.global_concurrency)
  }
  const { default_concurrency, provider_concurrency, model_concurrency } = task
  const lane = { models: Object.create(null) }
  if (default_concurrency !== undefined) lane.default = number(default_concurrency, 0)
  if (provider_concurrency !== undefined) {
    record(provider_concurrency)
    for (const id of aliases) {
      if (Object.hasOwn(provider_concurrency, id)) {
        lane.provider = narrow(lane.provider, number(provider_concurrency[id], 0))
      }
    }
  }
  if (model_concurrency !== undefined) {
    record(model_concurrency)
    for (const [label, value] of Object.entries(model_concurrency)) {
      const parts = label.split("/")
      if (parts.length > 1 && (parts.length !== 2 || !aliases.includes(parts[0]))) continue
      const model = checkModel(parts.at(-1))
      lane.models[model] = narrow(lane.models[model], number(value, 0))
    }
  }
  if (lane.default || lane.provider || Object.values(lane.models).some(Boolean)) {
    ;(limits.lanes ??= []).push(lane)
  }
}

export function checkCapacity(limits, state, model, self) {
  check(!limits.hold, limits.hold)
  if (!limits.global && !limits.lanes) return
  const jobs = (state.dispatches ?? []).filter((job) => job !== self && !job.terminal)
  const wait = " reached its limit. Wait for a terminal host observation before dispatch."
  if (limits.global) check(jobs.length < limits.global, "Global concurrency" + wait)
  for (const lane of limits.lanes ?? []) {
    check(model, "Task concurrency needs a known model")
    const shared = lane.models[model] === undefined && lane.provider !== undefined
    const cap = lane.models[model] ?? lane.provider ?? lane.default
    if (!cap) continue
    const occupied = jobs.filter((job) => {
      const id = job.requestedModel ?? job.model
      return !id || (shared ? lane.models[id] === undefined : id === model)
    })
    check(occupied.length < cap, (shared ? "Provider concurrency" : "Model concurrency") + wait)
  }
}

export function taskLayer(limits, task) {
  record(task)
  workerLimits(limits, task)
  if (task.dag !== undefined) {
    record(task.dag)
    const dag = (limits.dag ??= {})
    for (const key of [
      "max_nodes_per_run",
      "max_prompt_bytes",
      "max_runs_per_session",
      "history_max_limit",
    ]) {
      if (task.dag[key] !== undefined) dag[key] = narrow(dag[key], number(task.dag[key]))
    }
    if (task.dag.history_default_limit !== undefined) {
      dag.history_default_limit = number(task.dag.history_default_limit)
    }
  }
  if (task.team !== undefined) {
    record(task.team)
    for (const key of ["max_members", "max_parallel_members"]) {
      if (task.team[key] !== undefined) {
        limits.parallel = narrow(limits.parallel, number(task.team[key], 1, 8))
      }
    }
  }
  if (task.wait !== undefined) {
    record(task.wait)
    const wait = (limits.wait ??= { min: 1, max: 30_000, default: 1000 })
    const { min_ms, default_ms, max_ms } = task.wait
    if (min_ms !== undefined) wait.min = Math.max(wait.min, Math.min(number(min_ms), 30_000))
    if (max_ms !== undefined) wait.max = Math.min(wait.max, number(max_ms))
    if (default_ms !== undefined) wait.default = number(default_ms)
    check(wait.min <= wait.max, "Inconsistent task wait bounds")
  }
}

export function finishLimits(options) {
  const { parallel, dag, wait } = options.taskLimits
  if (parallel) options.concurrency = Math.min(options.concurrency, parallel)
  if (wait) wait.default = Math.max(wait.min, Math.min(wait.default, wait.max))
  if (dag) {
    dag.max_nodes_per_run = Math.min(1000, dag.max_nodes_per_run ?? 64)
    dag.max_runs_per_session ??= 16
    dag.max_prompt_bytes ??= 262_144
    dag.history_max_limit = Math.min(50, dag.history_max_limit ?? 50)
    dag.history_default_limit = Math.min(dag.history_max_limit, dag.history_default_limit ?? 50)
  }
}
