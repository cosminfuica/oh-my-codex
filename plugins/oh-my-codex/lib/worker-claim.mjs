import { getRun } from "./run-store.mjs"
import { digest } from "./storage.mjs"

// The thread state is a private copy of authorization and skill metadata.
// A later takeover can change the run without touching this lead's state.
export function liveClaim(state, name) {
  const claim = state.claims?.findLast((c) => c.name === name)
  if (!claim?.active) return
  try {
    const run = getRun(state.cwd, claim.key)
    if (run?.session !== state.session || run.status !== "active") return
    const node = run.nodes.find((n) => n.id === claim.id)
    if (node?.status === "running" && node.attempt === claim.attempt && node.dispatchName === name) {
      return claim
    }
  } catch {
    // A missing or unreadable run must not grant access.
  }
}

export function revokeClaim(state, claim) {
  claim.active = false
  const job = state.dispatches?.findLast((j) => j.name === claim.name && j.claimed)
  if (!job) return
  job.revoked = true
  if (!job.confirmed) job.failure = "The assignment ended before delivery"
  if (state.verifierSpawns) state.verifierSpawns = state.verifierSpawns.filter((r) => r.toolId !== job.tool)
}

export function syncClaims(state, result) {
  for (const claim of state.claims ?? []) {
    if (claim.key !== result.key || !claim.active) continue
    claim.active =
      result.status === "active" &&
      result.running.some((n) => n.id === claim.id && n.attempt === claim.attempt)
    if (!claim.active) revokeClaim(state, claim)
  }
  for (const assignment of result.assignments ?? []) {
    const { id, attempt, spawn, skillDigests, missingSkills, writes, model, effort } = assignment
    const skills = [...skillDigests.map((item) => item.name), ...missingSkills]
    const claim = {
      key: result.key,
      id,
      attempt,
      name: spawn.task_name,
      dispatchHash: digest(assignment.dispatch),
      role: assignment.role,
      category: assignment.category,
      skills,
      active: true,
      writes,
      model,
      effort,
    }
    state.claims = [...(state.claims ?? []), claim].slice(-256)
  }
}

export function confirmMarker(state, start, input, response) {
  const claim = liveClaim(state, start.claim)
  if (!claim || (input?.model ?? state.model) !== claim.model || input?.reasoning_effort !== claim.effort) {
    // Keep the worker's permissions, but issue no assignment or verifier receipt.
    delete start.category
    state.verifierStarts = state.verifierStarts?.filter((s) => s.toolId !== start.toolId)
    return
  }
  // Only the alias can satisfy the assignment. The normal launch observer
  // binds the base role last for permission checks, without a task category.
  if (claim.role === start.role || response?.isError || response?.task_name) return
  const worker = response?.agent_id
  if (typeof worker !== "string" || !worker || worker.length > 128) return
  state.workerRoles = [
    ...(state.workerRoles ?? []),
    { worker, role: claim.role, category: claim.category, at: start.at },
  ].slice(-256)
}
