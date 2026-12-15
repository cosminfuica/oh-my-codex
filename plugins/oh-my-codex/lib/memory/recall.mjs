import { scope } from "./identity.mjs"
import { rank } from "./rank.mjs"
import { notes, repository } from "./store.mjs"
import { getRun } from "../run-store.mjs"

function readable(ctx, settings, worker) {
  if (!settings.memory || !settings.recall) return
  const target = scope(ctx, settings)
  const effective = target.settings
  if (!effective.memory || !effective.recall) return
  const { excludedAgents, workerRecall } = effective.memoryPolicy
  if (
    worker &&
    (!workerRecall || [worker.role, worker.template].some((name) => excludedAgents.includes(name)))
  ) {
    return
  }
  return target
}

function format(matches) {
  const rows = []
  for (const { key, kind, text } of matches) {
    const item = { key, kind, text }
    if (JSON.stringify([...rows, item]).length > 4800) break
    rows.push(item)
  }
  return rows
}

const pointer = ({ revision, offset }) => ({ revision, offset })

export function recall(ctx, state, settings, event) {
  const turn = state.memoryTurn
  if (event.agent_id || state.interrupted || turn?.disabled || turn?.decision) return []
  const target = readable(ctx, settings)
  if (!target) return []
  const start = event.hook_event_name === "SessionStart"
  const refs = start && event.source === "compact" && turn?.project === target.project ? turn.refs : []
  const matches = rank(target, notes(repository(target)), event.prompt ?? "", {
    pins: true,
    refs,
    limit: target.settings.memoryPolicy.maxItems,
  })
  if (!start && turn) {
    turn.project = target.project
    turn.refs = matches.map(pointer)
  }
  return format(matches)
}

function audience(note, job) {
  return (
    note.workers.includes("*") ||
    note.workers.includes(job.role) ||
    note.workers.includes("category:" + job.category)
  )
}

// Only pass through opaque revision ids between launch and startup. Assignment
// bytes, role prompt digests and the host's public delivery receipt stay intact.
export function matchWorker(ctx, state, event, settings) {
  if (
    !settings.memoryPolicy.workerRecall ||
    state.interrupted ||
    state.memoryTurn?.disabled ||
    event.agent_id
  ) {
    return
  }
  const job = state.dispatches?.findLast((j) => j.tool === event.tool_use_id && !j.worker && !j.failure)
  if (!job || job.role === "plan-reviewer" || job.review) return
  try {
    const target = readable(ctx, settings, job)
    if (!target) return
    const turn = state.memoryTurn
    const claim = state.claims?.findLast((c) => c.name === job.name && c.active)
    const assignment = claim && getRun(ctx.root, claim.key)?.nodes.find((n) => n.id === claim.id)?.prompt
    const query = job.name.split("__").at(-1) + " " + (assignment ?? event.tool_input?.message ?? "")
    const matches = rank(
      target,
      notes(repository(target)).filter((n) => audience(n, job)),
      query,
      {
        pins: true,
        limit: Math.min(2, target.settings.memoryPolicy.maxItems),
        refs: turn?.project === target.project ? turn.refs : [],
      },
    )
    if (matches.length) job.memory = { project: target.project, refs: matches.map(pointer) }
  } catch {
    // An unavailable or corrupt note must not prevent a safe worker launch.
  }
}

export function workerRecall(ctx, state, event, settings) {
  if (!event.agent_id || state.interrupted || state.memoryTurn?.disabled) return []
  const job = state.dispatches?.findLast((j) => j.worker === event.agent_id)
  if (
    !job?.memory ||
    job.role === "plan-reviewer" ||
    job.review ||
    !job.delivery ||
    job.stopped ||
    job.revoked ||
    job.failure
  ) {
    return []
  }
  const { project, refs } = job.memory
  delete job.memory
  try {
    const target = readable(ctx, settings, job)
    if (!target || project !== target.project) return []
    const scoped = notes(repository(target)).filter((n) => audience(n, job))
    return format(
      rank(target, scoped, "", { refs, limit: Math.min(2, target.settings.memoryPolicy.maxItems) }),
    )
  } catch {
    return []
  }
}
