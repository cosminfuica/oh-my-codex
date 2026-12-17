import { scope } from "./identity.mjs"
import { rank } from "./rank.mjs"
import { notes, repository } from "./store.mjs"
import { getRun } from "../run-store.mjs"
import { childConflict, interrupted } from "../storage.mjs"
import { config } from "../config.mjs"
import { hostFailure } from "../worker-lifecycle.mjs"
import { childIdentity } from "../worker-identity.mjs"
import { liveClaim } from "../worker-claim.mjs"
import { startupJob } from "../desktop.mjs"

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

// A Git read can outlive a policy change or an Interrupt callback.
function deliver(matches, { ctx, state, target, worker }) {
  if (!matches.length) return []
  const live = readable(ctx, config(ctx.root, ctx.home, state.model), worker)
  if (
    !live ||
    live.project !== target.project ||
    live.stamp !== target.stamp ||
    interrupted(ctx.data, state)
  ) {
    return []
  }
  const rows = []
  for (const { key, kind, text } of matches) {
    if (rows.length === live.settings.memoryPolicy.maxItems) break
    const item = { key, kind, text }
    if (JSON.stringify([...rows, item]).length > 4800) break
    rows.push(item)
  }
  return rows
}

const pointer = ({ revision, offset }) => ({ revision, offset })

function withheld(state, event) {
  return (
    state.interrupted ||
    state.hostVeto ||
    state.memoryTurn?.disabled ||
    state.memoryTurn?.decision ||
    hostFailure(event)
  )
}

// Cat-file resolves immutable blobs, even after forget or a grant change.
// Compare each key with main again so an unrelated commit keeps live notes.
function current(repo, all, snapshot = repo?.snapshot()) {
  if (!all.length) return []
  if (!snapshot.valid()) snapshot = repo.snapshot()
  if (!snapshot.valid()) return []
  return all.filter((n) => snapshot.value.get(n.key) === n.revision)
}

export function recall(ctx, state, settings, event) {
  const turn = state.memoryTurn
  if (event.agent_id || event.source === "fork" || withheld(state, event)) return []
  const start = event.hook_event_name === "SessionStart"
  if (!start && !turn) return []
  const target = readable(ctx, settings)
  if (!target) return []
  const refs = start && event.source === "compact" && turn?.project === target.project ? turn.refs : []
  const repo = repository(target, "snapshot")
  const matches = rank(target, current(repo, notes(repo)), event.prompt ?? "", {
    pins: true,
    refs,
    limit: target.settings.memoryPolicy.maxItems,
  })
  if (!start && turn) {
    turn.project = target.project
    turn.refs = matches.map(pointer)
  }
  return deliver(matches, { ctx, state, target })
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
  if (!settings.memoryPolicy.workerRecall || !state.turn || withheld(state, event) || event.agent_id) {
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
      notes(repository(target, "snapshot")).filter((n) => audience(n, job)),
      query,
      {
        pins: true,
        limit: Math.min(2, target.settings.memoryPolicy.maxItems),
        refs: turn?.project === target.project ? turn.refs : [],
      },
    )
    if (matches.length) job.memory = { turn: state.turn, project: target.project, refs: matches.map(pointer) }
  } catch {
    // An unavailable or corrupt note must not prevent a safe worker launch.
  }
}

// Read only the assigned revisions before taking the parent lock. No role,
// child binding or receipt is published by this speculative read.
export function prepareWorker(ctx, state, event) {
  if (
    !event.agent_id ||
    !event.transcript_path ||
    state?.cwd !== ctx.root ||
    state.session !== ctx.session ||
    withheld(state, event) ||
    interrupted(ctx.data, state) ||
    childConflict(ctx, event.agent_id)
  ) {
    return
  }
  const identity = childIdentity(event, ctx.home)
  if (identity.kind !== "named" || state.dispatches?.some((j) => j.worker === event.agent_id)) return
  const job = startupJob(state, identity)
  if (
    !job?.memory ||
    job.memory.turn !== state.turn ||
    job.role === "plan-reviewer" ||
    job.review ||
    job.terminal ||
    job.stopped ||
    job.revoked ||
    job.failure ||
    job.requestedModel !== event.model ||
    state.earlyStops?.some((s) => s.worker === event.agent_id) ||
    (job.claimed && !liveClaim(ctx, state, job.name))
  ) {
    return
  }
  try {
    const target = readable(ctx, config(ctx.root, ctx.home, event.model), job)
    if (!target || target.project !== job.memory.project) return
    const repo = repository(target, "snapshot")
    if (!repo) return
    const entries = new Map(
      [...repo.entries].filter(([, revision]) => job.memory.refs.some((ref) => ref.revision === revision)),
    )
    const all = notes({ ...repo, entries })
    return { job, target, repo, all, snapshot: repo.snapshot() }
  } catch {
    // Optional memory must never prevent an otherwise valid worker launch.
  }
}

export function workerRecall(ctx, state, event, job, prepared) {
  if (!prepared || withheld(state, event)) return []
  if (
    !job.memory ||
    job.memory.turn !== state.turn ||
    job.tool !== prepared.job.tool ||
    job.name !== prepared.job.name ||
    job.digest !== prepared.job.digest ||
    JSON.stringify(job.memory) !== JSON.stringify(prepared.job.memory)
  ) {
    return []
  }
  const { refs } = job.memory
  delete job.memory
  try {
    const { target, all } = prepared
    const scoped = current(prepared.repo, all, prepared.snapshot).filter((n) => audience(n, job))
    const matches = rank(target, scoped, "", {
      refs,
      limit: Math.min(2, target.settings.memoryPolicy.maxItems),
    })
    return deliver(matches, { ctx, state, target, worker: job })
  } catch {
    return []
  }
}
