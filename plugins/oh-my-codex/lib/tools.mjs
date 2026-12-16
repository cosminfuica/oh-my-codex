import { existsSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { config } from "./config.mjs"
import { bindRun } from "./hooks.mjs"
import { roleGuard } from "./plan-observation.mjs"
import { loop } from "./loop.mjs"
import { memoryReads } from "./memory/schema.mjs"
import { memory } from "./memory.mjs"
import { language } from "./mcp/lsp.mjs"
import { readSource } from "./mcp/read.mjs"
import { research } from "./research.mjs"
import { review } from "./review.mjs"
import { callerGuidance } from "./prompts.mjs"
import { workerProfile } from "./roles.mjs"
import { launchArgs } from "./dispatch-name.mjs"
import { taskCategory } from "./graph.mjs"
import { assignmentSkills } from "./skills.mjs"
import { check } from "./storage.mjs"
import { lock, status } from "./run-store.mjs"
import { task } from "./tasks.mjs"
import { workflow } from "./workflow.mjs"
import { tools } from "./tool-catalog.mjs"

export { tools }

function validate(value, schema, field = "arguments") {
  if (schema.type === "object") {
    check(value && typeof value === "object" && !Array.isArray(value), `Expected object for ${field}`)
    for (const k of schema.required) check(Object.hasOwn(value, k), `Missing ${field}.${k}`)
    for (const [k, child] of Object.entries(value)) {
      check(Object.hasOwn(schema.properties, k), `Unknown field ${field}.${k}`)
      validate(child, schema.properties[k], field + "." + k)
    }
  } else if (schema.type === "array") {
    check(Array.isArray(value), `Expected array for ${field}`)
    for (const item of value) validate(item, schema.items, field + "[]")
  } else if (schema.type === "integer") {
    check(Number.isSafeInteger(value) && value >= schema.minimum, `Invalid number for ${field}`)
  } else {
    check(typeof value === schema.type && (!schema.enum || schema.enum.includes(value)), `Invalid ${field}`)
  }
}

// Wait for another workspace writer without blocking the stdio loop, so ping
// and cancellation still work. The synchronous lock still guards the write.
export async function writerIdle(ctx, name, args, signal) {
  const writes =
    name === "omo_workflow" || name === "omo_task" || (name === "omo_research" && args?.action !== "audit")
  if (writes && ctx?.root) {
    const path = join(ctx.root, lock)
    const until = Date.now() + 2000
    while (existsSync(path) && Date.now() < until) await delay(20, undefined, { signal })
  }
  signal?.throwIfAborted()
}

export function invoke(ctx, name, args, signal) {
  const spec = tools.find((t) => t.name === name)
  check(spec, "Unknown OMO tool")
  validate(args, spec.inputSchema)
  if (name.startsWith("lsp_")) return language(ctx, name, args, signal)
  const settings = config(ctx?.root, ctx?.home, ctx?.model)
  if (name === "omo_read") return readSource(ctx, args, settings)
  if (ctx?.child) {
    const read =
      name === "omo_status" ||
      name === "omo_role" ||
      (name === "omo_plan" && args.action === "inspect") ||
      (name === "omo_loop" && args.operation === "help") ||
      (name === "omo_research" && args.action === "audit")
    check(read, "Workers may inspect the workspace. Leave workflow changes and private notes to the lead.")
  }
  if (name === "omo_loop") return loop(ctx, args)
  if (name === "omo_role") {
    const denial = roleGuard(ctx?.root, ctx ?? {}, args.role)
    check(!denial, denial)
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
      const message = args.skills?.length
        ? assignmentSkills("[skills:" + args.skills.join(",") + "] " + args.task, settings.disabledSkills)
        : args.task
      result.spawn = launchArgs(p, args.task_name, message)
    }
    return result
  }
  const execution = name === "omo_workflow" || name === "omo_task"
  const mutating =
    execution ||
    (name === "omo_plan" && args.action !== "inspect") ||
    (name === "omo_memory" && !memoryReads.has(args.action)) ||
    (name === "omo_research" && args.action !== "audit")
  check(!mutating || ctx.permission !== "plan", "OMO mutations are disabled in Codex Plan mode")
  check(
    !execution || !ctx.planOnly,
    "Planning only. Wait for the user to request implementation before executing tasks.",
  )
  switch (name) {
    case "omo_plan":
      return review(ctx, args, settings)
    case "omo_status":
      return status(ctx, args, settings)
    case "omo_memory":
      return memory(ctx, args, settings)
    case "omo_research":
      return research(ctx, args)
    default: {
      const result = (name === "omo_task" ? task : workflow)(ctx, args, settings)
      if (result.key) {
        try {
          bindRun(ctx, result, settings, name === "omo_task" ? args : undefined)
        } catch {
          result.warning = "Saved work but could not register automatic continuation."
        }
      }
      return result
    }
  }
}
