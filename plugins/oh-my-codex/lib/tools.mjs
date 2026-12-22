import { setTimeout as delay } from "node:timers/promises"
import { config } from "./config.mjs"
import { configure, controls } from "./controls.mjs"
import { distribution, restartCheck } from "./distribution.mjs"
import { overview } from "./overview.mjs"
import { changes } from "./changes.mjs"
import { bindRun } from "./hooks.mjs"
import { roleGuard } from "./plan-observation.mjs"
import { loop } from "./loop.mjs"
import { memoryReads } from "./memory/schema.mjs"
import { memory } from "./memory.mjs"
import { recordFeedback } from "./feedback.mjs"
import { language } from "./mcp/lsp.mjs"
import { readSource } from "./mcp/read.mjs"
import { research } from "./research.mjs"
import { review } from "./review.mjs"
import { callerGuidance } from "./prompts.mjs"
import { categoryName, profile, routes, workerProfile } from "./roles.mjs"
import { launchArgs } from "./dispatch-name.mjs"
import { taskCategory } from "./graph.mjs"
import { checkCapacity } from "./task-limits.mjs"
import { assignmentSkills } from "./skills.mjs"
import { check, lockBusy, sessionFile } from "./storage.mjs"
import { lock, status } from "./run-store.mjs"
import { task } from "./tasks.mjs"
import { workflow } from "./workflow.mjs"
import { category, tools } from "./tool-catalog.mjs"

export { tools }

function validate(value, schema, field = "arguments") {
  if (schema === category && typeof value === "string") value = categoryName(value)
  if (schema.type === "object") {
    check(value && typeof value === "object" && !Array.isArray(value), `Expected object for ${field}`)
    for (const k of schema.required) check(Object.hasOwn(value, k), `Missing ${field}.${k}`)
    for (const [k, child] of Object.entries(value)) {
      check(Object.hasOwn(schema.properties, k), `Unknown field ${field}.${k}`)
      validate(child, schema.properties[k], field + "." + k)
    }
  } else if (schema.type === "array") {
    check(Array.isArray(value), `Expected array for ${field}`)
    if (schema.minItems) check(value.length >= schema.minItems, `Too few items for ${field}`)
    if (schema.maxItems) check(value.length <= schema.maxItems, `Too many items for ${field}`)
    for (const item of value) validate(item, schema.items, field + "[]")
  } else if (schema.type === "integer") {
    check(Number.isSafeInteger(value) && value >= schema.minimum, `Invalid number for ${field}`)
  } else {
    check(
      typeof value === schema.type && (!schema.enum || schema.enum.includes(value)),
      `Invalid ${field}. Expected ${schema.enum?.join(" or ") ?? schema.type}.`,
    )
  }
}

// Wait for another workspace writer without blocking the stdio loop, so ping
// and cancellation still work. The synchronous lock still guards the write.
export async function writerIdle(ctx, name, args, signal) {
  const writes =
    name === "omo_workflow" || name === "omo_task" || (name === "omo_research" && args?.action !== "audit")
  if (writes && ctx?.root) {
    const thread = ctx.hostBound && sessionFile(ctx.session) + ".lock"
    const until = performance.now() + 2000
    const wait = async () => {
      const remaining = until - performance.now()
      if (remaining > 0) await delay(Math.min(20, remaining), undefined, { signal })
      signal?.throwIfAborted()
      check(performance.now() < until, "Busy: retry after the active writer finishes.")
    }
    while ((thread && lockBusy(ctx.data, thread)) || lockBusy(ctx.root, lock)) await wait()
    // A host hook can take either lock after discovery. Share the original wait budget.
    ctx.waitForWriter = wait
  }
  signal?.throwIfAborted()
}

export function invoke(ctx, name, args, signal) {
  const spec = tools.find((t) => t.name === name)
  check(spec, "Unknown OMO tool")
  validate(args, spec.inputSchema)
  if (ctx?.cliBinding) {
    const receipt =
      (name === "omo_task" && (args.action === "assign" || args.reviewer !== undefined)) ||
      (name === "omo_loop" && args.qualityGateJson !== undefined)
    check(!receipt, "Use the bound Codex tools for host assignments and independent reviews")
  }
  if (name === "omo_status" && args.detail === "runtime") {
    check(Object.keys(args).length === 1, "Runtime identity takes no other arguments")
    const disk = distribution(ctx?.startup)
    const startup = ctx?.startup && { version: ctx.startup.version, digest: ctx.startup.digest }
    return {
      ...disk,
      localTools: tools.length,
      startup,
      stale: startup ? startup.digest !== disk.digest : null,
    }
  }
  if (name === "omo_status" && args.detail === "restart") {
    check(Object.keys(args).length === 1, "Restart check takes no other arguments")
    return restartCheck(ctx)
  }
  if (name.startsWith("lsp_")) return language(ctx, name, args, signal)
  if (name === "omo_role") {
    const publicOnly = !ctx || ctx.child
    const denial = roleGuard(ctx?.root, publicOnly ? {} : ctx, args.role)
    check(!denial, denial)
    if (publicOnly) {
      check(
        Object.keys(args).every((key) => key === "role" || key === "category"),
        "Use a bound lead for routing or spawn settings",
      )
      return profile(args.role, args.category)
    }
  }
  const settings = config(ctx?.root, ctx?.home, ctx?.model)
  if (name === "omo_read") return readSource(ctx, args, settings)
  if (name === "omo_status" && ["baseline", "changes"].includes(args.detail)) {
    const fields =
      args.detail === "baseline" ? ["detail", "paths"] : ["detail", "baseline", "cursor", "limit", "revision"]
    check(
      Object.keys(args).every((key) => fields.includes(key)),
      "Unexpected change inventory field",
    )
    return changes(ctx, args, settings)
  }
  if (ctx?.child) {
    const read = name === "omo_status" || (name === "omo_loop" && args.operation === "help")
    check(read, "Workers may inspect the workspace. Leave workflow changes and private notes to the lead.")
  }
  if (name === "omo_status" && ["controls", "overview", "routes"].includes(args.detail)) {
    check(!ctx.child, "Only the lead may inspect controls and activity. Workers cannot access this view.")
    if (args.detail === "overview") return overview(ctx, args, settings)
    check(Object.keys(args).length === 1, "Unexpected controls field")
    return args.detail === "routes" ? routes(settings, ctx.model) : controls(settings)
  }
  if (name === "omo_status" && ["feedback", "handoff"].includes(args.detail)) {
    check(settings[args.detail], "This report is disabled")
  }
  if (name === "omo_workflow" && args.action !== "configure") {
    check(args.key !== undefined, "Missing arguments.key")
    check(!args.configuration, "Use configure for project settings")
    if (args.action === "retention") check(settings.retention, "Evidence retention disabled")
    if (args.action === "request_decision") check(settings.decisions, "New decision requests disabled")
  }
  if (!settings.tasks) {
    if (name === "omo_role") check(!args.task_name, "Worker dispatch disabled")
    if (name === "omo_task") check(["note", "block", "fail"].includes(args.action), "Task changes disabled")
    if (name === "omo_workflow") {
      check(
        ["configure", "pause", "cancel", "cancel_task", "retire", "retention", "delivery"].includes(
          args.action,
        ),
        "Task dispatch disabled",
      )
    }
  }
  if (name === "omo_loop" && settings.disabledSkills.includes("ulw-loop")) {
    check(["help", "status", "cancel"].includes(args.operation), "Goal loop disabled")
  }
  if (name === "omo_loop") return loop(ctx, args, signal)
  if (name === "omo_role") {
    check(args.role !== "plan-reviewer" || !args.task_name, "Use omo_plan launch for the one-shot reviewer.")
    const p = workerProfile(
      { ...args, category: taskCategory({ ...args, prompt: args.task }) },
      settings,
      ctx?.model,
    )
    const result = { ...p, guidance: callerGuidance() }
    if (args.skills?.length) {
      check(args.task_name && args.task, "Supply a task_name and task to include skills.")
    }
    if (args.task_name) {
      checkCapacity(settings.taskLimits, ctx, p.model ?? ctx.model)
      const message = args.skills?.length
        ? assignmentSkills("[skills:" + args.skills.join(",") + "] " + args.task, settings)
        : args.task
      result.spawn = launchArgs(p, args.task_name, message)
    }
    return result
  }
  const execution = name === "omo_workflow" || name === "omo_task"
  const mutating =
    execution ||
    name === "omo_feedback" ||
    (name === "omo_plan" && args.action !== "inspect") ||
    (name === "omo_memory" && !memoryReads.has(args.action)) ||
    (name === "omo_research" && args.action !== "audit")
  check(!mutating || ctx.permission !== "plan", "OMO mutations are disabled in Codex Plan mode")
  if (mutating && ctx.permission === "read-only") {
    check(
      name === "omo_workflow" && args.action === "configure" && !args.configuration?.apply,
      "OMO mutations are disabled in a read-only workspace",
    )
  }
  check(
    !execution || !ctx.planOnly,
    "Planning only. Wait for the user to request implementation before executing tasks.",
  )
  if (name === "omo_workflow" && args.action === "configure") return configure(ctx, args, settings)
  switch (name) {
    case "omo_feedback":
      return recordFeedback(ctx, args)
    case "omo_plan":
      return review(ctx, args, settings)
    case "omo_status":
      return status(ctx, args, settings, signal)
    case "omo_memory":
      return memory(ctx, args, settings)
    case "omo_research":
      return research(ctx, args)
    default: {
      const onSaved = (result) => {
        if (!result.key || args.action === "retention") return
        try {
          bindRun(ctx, result, settings, name === "omo_task" ? args : undefined)
        } catch {
          result.warning = "Saved work but could not register automatic continuation."
        }
      }
      return (name === "omo_task" ? task : workflow)({ ...ctx, onSaved }, args, settings)
    }
  }
}
