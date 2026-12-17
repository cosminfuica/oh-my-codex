import { unlinkSync } from "node:fs"
import { config } from "./config.mjs"
import { recordFeedback } from "./feedback.mjs"
import { canEdit } from "./mcp/workspace.mjs"
import { shellSegments } from "./native/claim-receipt/shell-words.mjs"
import { completedResult } from "./receipts.mjs"
import { digest, locked, read, safePath, sessionFile, stat, write } from "./storage.mjs"

// Failed tools must leave the session and its verification receipts untouched.
const retryFile = (ctx) => sessionFile(ctx.session) + ".feedback"
const turnKey = (ctx, turn) => digest(JSON.stringify([ctx.root, turn]))

function previous(ctx, turn) {
  const raw = read(ctx.data, retryFile(ctx), 1024)
  if (!raw) return
  const entry = JSON.parse(raw)
  if (entry?.turn === turnKey(ctx, turn) && Number.isSafeInteger(entry.count)) return entry
}

export function clearRetry(ctx) {
  try {
    const file = safePath(ctx.data, retryFile(ctx))
    if (stat(file)?.isFile()) unlinkSync(file)
  } catch {
    // The turn key prevents a stranded counter from following a later prompt.
    return
  }
}

function signal(ctx, state, observation) {
  try {
    const { permission, model, interrupted, hostVeto, planOnly, ended, feedbackDisabled } = state
    recordFeedback(
      { ...ctx, permission, model, interrupted, hostVeto, planOnly, ended, feedbackDisabled },
      {
        confidence: "low",
        impact: "delay",
        workaround: "none",
        ...observation,
      },
      "runtime",
    )
  } catch {
    // Diagnostic storage must never change hook decisions or turn success into a tool error.
    return
  }
}

function pathKey(turn, path) {
  return typeof path === "string" && digest(JSON.stringify([turn, path.replace(/^\.\//, "")]))
}

function failure(ctx, { name, arguments: args }, message, index) {
  const prior = previous(ctx, ctx.turn)
  const stale = /^Stale .*revision/i.test(message)
  const key = digest(JSON.stringify([name, stale ? "stale" : [args, message]]))
  const count = prior?.key === key ? prior.count + 1 : 1
  const path = name === "omo_read" && (args?.path ?? args?.files?.[index]?.path)
  write(ctx.data, retryFile(ctx), { turn: turnKey(ctx, ctx.turn), key, count, path: pathKey(ctx.turn, path) })
  if (count === 3) {
    return {
      actual: stale ? "stale-retry" : "repeated-error",
      expected: stale ? "fresh-data" : "success",
      steps: [name === "omo_read" ? "read" : "call-tool", "retry", "retry"],
    }
  }
}

export function observeTool(ctx, params, outcome) {
  if (
    !ctx?.hostBound ||
    ctx.child ||
    !ctx.turn ||
    ctx.planOnly ||
    ctx.interrupted ||
    ctx.hostVeto ||
    ["read-only", "plan"].includes(ctx.permission) ||
    params.name === "omo_feedback"
  ) {
    return
  }
  const rows = params.name === "omo_read" && outcome.result?.results
  const index = Array.isArray(rows) ? rows.findIndex((r) => r.error) : 0
  const message = outcome.error ?? rows?.[index]?.error
  const slow = outcome.ms >= 5000 && !(params.name === "omo_status" && params.arguments?.detail === "wait")
  try {
    const file = sessionFile(ctx.session)
    if (!message && !slow && !stat(safePath(ctx.data, retryFile(ctx)))) return
    locked(
      ctx.data,
      file + ".lock",
      () => {
        const state = canEdit(ctx)
        const settings = config(ctx.root, ctx.home, ctx.model)
        if (!settings.feedback || settings.invalid || state.ended || state.feedbackDisabled) return
        const component = params.name.startsWith("lsp_") ? "lsp" : params.name
        if (
          message &&
          !/private workspace|disabled|denied|permission|read-only|interrupted|vetoed/i.test(message)
        ) {
          const problem = failure(ctx, params, message, index)
          if (problem) signal(ctx, state, { component, ...problem })
        } else clearRetry(ctx)
        if (slow) {
          signal(ctx, state, { component, actual: "slow", expected: "prompt-response", steps: ["call-tool"] })
        }
      },
      performance.now() + 20,
    )
  } catch {
    // A competing hook or stale binding is not evidence of an incident.
    return
  }
}

export function observeShell(ctx, state, event, settings) {
  if (
    !settings.feedback ||
    settings.invalid ||
    event.agent_id ||
    event.tool_name !== "Bash" ||
    !state.turn ||
    event.turn_id !== state.turn ||
    state.feedbackDisabled
  ) {
    return
  }
  let prior
  try {
    prior = previous(ctx, state.turn)
  } catch {
    return
  }
  if (!prior?.path) return
  const command = event.tool_input?.command
  if (typeof command !== "string" || command.length > 4096 || completedResult(event.tool_response).failed) {
    return
  }
  const matched = shellSegments(command).some(
    ([exe, ...args]) =>
      /^(?:.*\/)?(?:cat|head|tail|sed|less|more|bat)$/.test(exe) &&
      args.some((arg) => pathKey(state.turn, arg) === prior.path),
  )
  if (!matched) return
  clearRetry(ctx)
  state.feedbackFallbacks = (state.feedbackFallbacks ?? 0) + 1
  if (state.feedbackFallbacks === 2) {
    signal(ctx, state, {
      component: "omo_read",
      expected: "success",
      actual: "shell-fallback",
      workaround: "shell",
      steps: ["read", "shell", "read", "shell"],
    })
  }
}

export function stalled(ctx, state, signature) {
  const prior = state.feedbackStall
  const count = prior?.signature === signature ? prior.count + 1 : 1
  state.feedbackStall = { signature, count }
  if (count === 2) {
    signal(ctx, state, {
      component: "continuation",
      expected: "progress",
      actual: "no-progress",
      steps: ["stop", "resume", "stop", "stop"],
    })
  }
}

export function missingResult(ctx, state) {
  signal(ctx, state, {
    component: "workers",
    expected: "result",
    actual: "missing-result",
    steps: ["dispatch", "wait", "stop"],
  })
}
