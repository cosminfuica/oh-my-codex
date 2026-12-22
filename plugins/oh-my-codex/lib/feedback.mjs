import { readFileSync, realpathSync } from "node:fs"
import { isAbsolute, relative, sep } from "node:path"
import { check, digest, locked, now, read, safePath, sessionFile, stat, write } from "./storage.mjs"
import { oneOf, tool } from "./tool-schema.mjs"
import { canEdit } from "./mcp/workspace.mjs"
import { config } from "./config.mjs"

const version = JSON.parse(readFileSync(new URL("../plugin.json", import.meta.url))).version
export const feedbackGuidance =
  "If Oh My Codex itself misbehaves, wastes work or requires a workaround, call omo_feedback once per distinct symptom when writes are allowed. Include only category choices and ordered steps. Exclude ordinary project failures and expected restrictions. Continue the user's task. Alert them immediately for critical impact. Recording alone never authorizes investigation or publication."
export const workerFeedback =
  "Mention suspected Oh My Codex problems and workarounds to the lead without project details. Leave omo_feedback to the lead."
const steps = [
  "start",
  "prompt",
  "resume",
  "compact",
  "interrupt",
  "read",
  "batch",
  "page",
  "edit",
  "save",
  "plan",
  "claim",
  "dispatch",
  "wait",
  "stop",
  "retry",
  "check",
  "complete",
  "handoff",
  "recall",
  "configure",
  "call-tool",
  "shell",
  "cancel",
  "review",
  "switch-project",
]
const fields = {
  component: oneOf(
    "omo_read",
    "omo_workflow",
    "omo_task",
    "omo_status",
    "omo_role",
    "omo_plan",
    "omo_loop",
    "omo_memory",
    "omo_research",
    "lsp",
    "hooks",
    "instructions",
    "workers",
    "continuation",
    "skills",
    "configuration",
    "installation",
    "feedback",
  ),
  expected: oneOf(
    "success",
    "fresh-data",
    "progress",
    "result",
    "correct-scope",
    "stop",
    "prompt-response",
    "consistent-guidance",
    "permission-check",
    "supported-operation",
    "verification",
  ),
  actual: oneOf(
    "error",
    "repeated-error",
    "stale-retry",
    "missing-result",
    "no-progress",
    "slow",
    "shell-fallback",
    "incorrect-result",
    "false-success",
    "unexpected-denial",
    "wrong-scope",
    "conflict",
    "missing-feature",
    "excessive-calls",
    "unexpected-action",
    "data-loss",
  ),
  impact: oneOf("friction", "delay", "blocked", "critical"),
  workaround: oneOf("none", "retry", "restart", "shell", "manual", "alternate-tool", "skip"),
  confidence: oneOf("low", "medium", "high"),
  steps: { type: "array", items: oneOf(...steps), minItems: 1, maxItems: 8 },
}

export const feedbackTool = tool(
  "feedback",
  "Record one suspected Oh My Codex problem or workaround locally, without a run. Lead only. Use ordered reproduction steps and fixed categories only. No project content, messages or paths. No publishing or delegation.",
  fields,
  Object.keys(fields),
)

const file = "feedback/inbox.json"
const limit = 512
const modelName = /^gpt-\d{1,2}(?:\.\d{1,2})?(?:-(?:astra|sol|luna|terra|codex|mini|nano|pro|high|max)){0,3}$/
const key = ({ version, component, expected, actual, steps }) =>
  digest(JSON.stringify([version, component, expected, actual, steps])).slice(0, 24)

function validFields(row) {
  return Object.entries(fields).every(([name, field]) =>
    field.enum
      ? field.enum.includes(row[name])
      : Array.isArray(row.steps) &&
        row.steps.length >= field.minItems &&
        row.steps.length <= field.maxItems &&
        row.steps.every((step) => field.items.enum.includes(step)),
  )
}

function valid(row) {
  return (
    row &&
    Object.keys(row).length === Object.keys(fields).length + 7 &&
    validFields(row) &&
    typeof row.version === "string" &&
    /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(row.version) &&
    row.id === key(row) &&
    typeof row.model === "string" &&
    row.model.length <= 48 &&
    (row.model === "other" || modelName.test(row.model)) &&
    ["agent", "runtime", "both"].includes(row.source) &&
    Number.isSafeInteger(row.count) &&
    row.count > 0 &&
    [row.first, row.last].every(
      (date) =>
        typeof date === "string" &&
        Number.isFinite(Date.parse(date)) &&
        new Date(date).toISOString() === date,
    )
  )
}

// Revalidate persisted data before either merging it or handing it to a different project.
export function inbox(data) {
  const info = stat(safePath(data, file))
  check(!info || (info.nlink === 1 && !(info.mode & 0o077)), "Feedback inbox must be private and unlinked")
  const raw = read(data, file, 1024 * 1024)
  if (raw === null) return []
  let rows
  try {
    rows = JSON.parse(raw)
  } catch {
    throw new Error("Unreadable feedback inbox")
  }
  check(
    Array.isArray(rows) &&
      rows.length <= limit &&
      rows.every(valid) &&
      new Set(rows.map((r) => r.id)).size === rows.length,
    "Invalid feedback inbox",
  )
  return rows
}

function authorize(ctx) {
  const settings = config(ctx.root, ctx.home, ctx.model)
  check(settings.feedback && !settings.invalid, "Feedback disabled or invalid settings")
  const live = ctx.hostBound ? canEdit(ctx) : ctx
  check(
    !live.ended &&
      !live.feedbackDisabled &&
      !live.interrupted &&
      !live.hostVeto &&
      !live.planOnly &&
      !live.child &&
      !["plan", "read-only"].includes(live.permission),
    "Feedback unavailable in this session",
  )
  return live
}

export function recordFeedback(ctx, observation, source = "agent") {
  check(ctx.data && isAbsolute(ctx.data) && stat(ctx.data)?.isDirectory(), "Missing private plugin data")
  const path = relative(ctx.root, realpathSync(ctx.data))
  check(
    isAbsolute(path) || path === ".." || path.startsWith(".." + sep),
    "Use plugin data outside the workspace",
  )
  if (!ctx.hostBound || source !== "agent") {
    authorize(ctx)
    return merge(ctx, observation, source)
  }
  const thread = sessionFile(ctx.session)
  return locked(ctx.data, thread + ".lock", () => {
    const state = authorize(ctx)
    const receipt = merge(ctx, observation, source)
    // The global inbox merges projects. A retry can only reuse this lead's own fixed fields.
    try {
      const drafts = (state.feedbackDrafts ?? []).filter((entry) => entry.id !== receipt.id)
      state.feedbackDrafts = [...drafts, { id: receipt.id, version, observation }].slice(-16)
      write(ctx.data, thread, state)
    } catch {
      return { ...receipt, retryAvailable: false }
    }
    return receipt
  })
}

export function feedbackRetry(prompt, state, settings) {
  if (!/^\/(?:bug|feedback)\s+retry(?:\s|$)/.test(prompt)) return
  if (!settings.feedback || settings.invalid || state.feedbackDisabled) return "Plugin feedback is disabled."
  const id = /^\/(?:bug|feedback)\s+retry\s+([a-f0-9]{24})$/.exec(prompt)?.[1]
  if (!id) return "Use /bug retry followed by the local receipt ID alone. Do not send or record a new report."
  const draft = Array.isArray(state.feedbackDrafts) && state.feedbackDrafts.find((entry) => entry?.id === id)
  const report = draft?.observation
  if (
    !report ||
    draft.version !== version ||
    Object.keys(report).length !== Object.keys(fields).length ||
    !validFields(report) ||
    key({ ...report, version }) !== id
  ) {
    return "No saved report for this thread and version. Do not search other projects or repeat delivery."
  }
  return `Saved local report ${id} for Oh My Codex ${version}. Check the destination and previous receipt before any resend. Require explicit permission. Never repeat an unresolved delivery or count this as a new observation.\n${JSON.stringify(report)}`
}

function merge(ctx, observation, source) {
  return locked(
    ctx.data,
    file + ".lock",
    () => {
      const live = authorize(ctx)
      const rows = inbox(ctx.data)
      const id = key({ ...observation, version })
      const prior = rows.find((r) => r.id === id)
      const last = now()
      const model = typeof live.model === "string" && modelName.test(live.model) ? live.model : "other"
      const row = {
        ...observation,
        id,
        version,
        model,
        source,
        first: prior?.first ?? last,
        last,
        count: (prior?.count ?? 0) + 1,
      }
      if (prior) {
        if (prior.source !== source) row.source = "both"
        for (const field of ["impact", "confidence"]) {
          const order = fields[field].enum
          if (order.indexOf(prior[field]) > order.indexOf(row[field])) row[field] = prior[field]
        }
        if (row.workaround === "none") row.workaround = prior.workaround
      }
      check(valid(row), "Invalid feedback observation")
      check(prior || rows.length < limit, "Feedback inbox full. Archive reviewed reports first.")
      write(ctx.data, file, [...rows.filter((r) => r !== prior), row])
      // Do not reveal whether another project has seen the same symptom.
      return { recorded: true, localOnly: true, id }
    },
    performance.now() + (source === "agent" ? 250 : 20),
  )
}
