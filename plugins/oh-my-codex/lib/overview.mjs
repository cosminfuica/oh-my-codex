import { check, json, list, sessionFile, slug } from "./storage.mjs"
import { status } from "./run-store.mjs"
import { completedResult } from "./receipts.mjs"

const tokens = [
  "input_tokens",
  "cached_input_tokens",
  "output_tokens",
  "reasoning_output_tokens",
  "total_tokens",
]
const increase = (counts, key, amount = 1) => {
  if (Number.isSafeInteger(amount) && amount >= 0) {
    counts[key] = Math.min(Number.MAX_SAFE_INTEGER, (counts[key] ?? 0) + amount)
  }
}

// Count completed host events, never tool names, parameters, replies, usage text or errors.
export function recordActivity(state, settings, event) {
  if (!settings.activity) {
    delete state.activity
    return
  }
  if (event.agent_id && !["SubagentStart", "SubagentStop"].includes(event.hook_event_name)) return
  const type = event.hook_event_name
  if (event.turn_id && state.turn !== event.turn_id && type !== "SessionStart") return
  const tally = (state.activity ??= { events: {}, models: {}, tokens: {}, failedTools: 0 })
  increase(tally.events, type)
  if (type === "PostToolUse" && completedResult(event.tool_response).failed) increase(tally, "failedTools")
  if (type === "PostModelRequest" && ["completed", "failed", "cancelled"].includes(event.status)) {
    increase(tally.models, event.status)
    if (event.token_usage) {
      increase(tally, "usageReports")
      for (const field of tokens) {
        const n = event.token_usage[field]
        if (n !== undefined) increase(tally.tokens, field, n)
      }
    }
  }
}

function item(ctx, key, settings) {
  const run = status(ctx, { key }, settings)
  if (!run.owned) return
  const { counts, progress, delivery } = run
  const next = delivery?.unresolved ? { hold: "reconcile delivery" } : progress.next
  return {
    key: slug(key),
    status: slug(run.status),
    completed: counts.completed ?? 0,
    total: Object.values(counts).reduce((s, n) => s + n, 0),
    ready: run.ready.length,
    running: counts.running ?? 0,
    active: progress.active.map((id) => slug(id)),
    blocked: (counts.blocked ?? 0) + (counts.failed ?? 0),
    pendingStops: run.workersToStop?.length ?? 0,
    next: next.id ? { id: slug(next.id), action: next.action } : { hold: next.hold },
  }
}

export function overview(ctx, args, settings) {
  check(
    Object.keys(args).every((k) => ["detail", "key", "cursor", "limit"].includes(k)),
    "Unexpected overview field",
  )
  const { key, cursor = 0, limit = 20 } = args
  check(!key || (!cursor && !args.limit), "Request one key or a page of runs")
  check(limit <= 50, "Overview limit is 1–50")
  const keys = key ? [key] : list(ctx.root, ".oh-my-codex/runs", ".json")
  const runs = []
  let unreadable = 0
  for (const name of keys.slice(cursor, cursor + limit)) {
    try {
      const row = item(ctx, name, settings)
      if (row) runs.push(row)
    } catch {
      unreadable++
    }
  }
  check(!key || runs.length === 1, "Expected an available owned run")
  const state = settings.activity && ctx.data && json(ctx.data, sessionFile(ctx.session))
  return {
    runs,
    unreadable,
    nextCursor: cursor + limit < keys.length ? cursor + limit : undefined,
    activity: state?.cwd === ctx.root && state.session === ctx.session ? state.activity : undefined,
  }
}

export function line(row) {
  const step = row.next.id ? row.next.action + " " + row.next.id : row.next.hold
  return [
    row.key,
    row.status,
    row.completed + "/" + row.total + " complete",
    row.ready + " ready",
    row.running + " running",
    row.blocked + " blocked",
    row.pendingStops ? row.pendingStops + " stops to verify" : null,
    step,
  ]
    .filter(Boolean)
    .join(" · ")
}

export function progressHint(ctx, state, event, settings) {
  if (
    !settings.progress ||
    event.agent_id ||
    state.interrupted ||
    state.hostVeto ||
    !state.key ||
    completedResult(event.tool_response).failed ||
    !/(?:^|__)omo_(?:workflow|task)$/.test(event.tool_name)
  ) {
    return
  }
  try {
    const row = item(
      { ...ctx, session: state.session, permission: state.permission, planOnly: state.planOnly },
      state.key,
      settings,
    )
    if (!row) return
    const text = line(row)
    if (text === state.progressLine) return
    state.progressLine = text
    return "OMO progress (local observation only) · " + text
  } catch {
    // A malformed run cannot veto or authorize a host action.
  }
}

export function fallbackHint(state, event, settings) {
  if (
    !settings.tasks ||
    !settings.fallback ||
    event.agent_id ||
    state.interrupted ||
    state.hostVeto ||
    state.planOnly ||
    state.permission === "plan" ||
    !event.tool_use_id
  ) {
    return
  }
  const job = state.dispatches?.findLast((j) => j.tool === event.tool_use_id)
  if (
    !job?.terminal ||
    !job.technical ||
    job.status !== "failed" ||
    job.revoked ||
    job.interrupted ||
    (job.failure && (job.worker || job.handle)) ||
    job.fallbackShown
  ) {
    return
  }
  job.fallbackShown = true
  const canAdvise = !settings.personas.agents.architect?.disable && !settings.restricted
  return [
    "OMO observed a technical launch failure. Check the original attempt, host stop and any partial work.",
    job.claimed && job.routing?.alternatives?.length
      ? "If still authorized, use omo_workflow retry with inspection on the current attempt. Keep the role and scope."
      : "No automatic replacement. Preserve the current model restrictions.",
    canAdvise &&
      job.role !== "architect" &&
      "For a design blocker, consider a separate read-only architect review only if delegation is allowed.",
  ]
    .filter(Boolean)
    .join(" ")
}
