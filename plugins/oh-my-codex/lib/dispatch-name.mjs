import { check, digest } from "./storage.mjs"

const label = (name) => name.replaceAll("-", "_")

export function desktopName(p, suffix) {
  check(
    typeof suffix === "string" && /^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(suffix),
    "Choose a unique lowercase task suffix",
  )
  const name = "omo_" + label(p.role) + "__" + label(p.category) + "__" + suffix
  check(name.length <= 120, "Use a shorter OMO task suffix")
  return name
}

export function taskSuffix(run, node) {
  const key = digest(JSON.stringify([run.key, run.createdAt, node.id, node.attempt])).slice(0, 12)
  const slug = node.id
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "_")
    .slice(0, 40)
    .replaceAll(/^_+|_+$/g, "")
  return "g_" + key + "_" + slug
}

export function launchArgs(p, suffix, message) {
  return {
    task_name: desktopName(p, suffix),
    fork_turns: "none",
    ...(p.model ? { model: p.model } : null),
    reasoning_effort: p.effort,
    ...(message ? { message } : null),
  }
}

// Current codex-rs builds concatenate the namespace without a separator.
export const spawn = /^(?:(?:(?:collaboration|multi_agent_v1)(?:[.:/]|__)?)?spawn_agent|Agent)$/
// Codex exposes two agent protocols depending on the selected model. The
// UUID-based one has no task_name, but the call id survives both tool hooks.
export function dispatchKey(event) {
  const task = event.tool_input?.task_name
  if (typeof task === "string" && task) return task
  if (event.tool_use_id) return "call_" + digest(String(event.tool_use_id)).slice(0, 24)
}
