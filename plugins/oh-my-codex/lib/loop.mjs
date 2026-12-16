// OMO Native uses this same toolkit and the same reviewer surface. Adapt
// Codex's thread binding and JSON transport, not the native gate decisions.
import { readdirSync } from "node:fs"
import { ULW_LOOP_MANIFEST } from "./native/ulw-loop/sdk/manifest.mjs"
import { normalizeUlwLoopSessionId } from "./native/ulw-loop/paths.mjs"
import { check, json, locked, safePath, sessionFile, stat, string, write } from "./storage.mjs"

const operations = ULW_LOOP_MANIFEST.operations
export const loopOperations = operations.map((op) => op.name)

function scope(ctx) {
  const id = normalizeUlwLoopSessionId(ctx.session)
  check(id === ctx.session, "Loop requires a canonical thread id")
  return ".oh-my-codex/ulw-loop/" + id
}

function inspectState(ctx) {
  const dir = scope(ctx)
  const root = safePath(ctx.root, dir)
  if (!stat(root)) return
  // The SDK updates views and revisions under this directory. Reject indirect
  // state and hard-linked files even on read, since reconciliation can write.
  for (const name of ["", "revisions", "tmp"]) {
    const prefix = dir + (name ? "/" + name : "")
    const path = safePath(ctx.root, prefix)
    if (!stat(path)) continue
    for (const item of readdirSync(path, { withFileTypes: true })) {
      check(!item.isSymbolicLink(), "Refusing symlink in ULW loop state")
      if (!item.isFile()) continue
      const info = stat(safePath(ctx.root, prefix + "/" + item.name))
      check(
        info?.nlink === 1 && info.size <= 16 * 1024 * 1024,
        "Expected unlinked regular loop state under 16 MiB",
      )
    }
  }
}

function validateArgs(ctx, operation, args) {
  const spec = operations.find((op) => op.name === operation)
  check(spec, "Unknown loop operation")
  const template = operation === "checkpoint" && args.printTemplate === true
  check(
    ctx.permission !== "plan" || !spec.mutating || template,
    "Loop mutations are disabled in Codex Plan mode",
  )
  check(
    !ctx.planOnly || !spec.mutating || template,
    "Planning only. Do not execute a loop before the user requests implementation.",
  )
  for (const [field, type] of Object.entries(spec.args)) {
    if (!type.endsWith("?") && !type.includes("? (") && !template) {
      check(args[field] !== undefined, "Missing " + field)
    }
  }
  for (const [field, value] of Object.entries(args)) {
    const format = Object.hasOwn(spec.args, field) && spec.args[field]
    check(
      format && (!template || ["printTemplate", "goalId"].includes(field)),
      `Unexpected ${field} for ${operation}`,
    )
    if (format.startsWith('"')) {
      check(
        format
          .split('"')
          .filter((_, i) => i % 2)
          .includes(value),
        "Invalid " + field,
      )
    }
    if (typeof value === "string") {
      string(value, field, 262_144)
      if (field.endsWith("Json")) {
        let parsed
        try {
          parsed = JSON.parse(value)
        } catch {
          throw new Error(field + " must be inline JSON, not a path")
        }
        check(parsed !== null && typeof parsed === "object", field + " must encode an object or array")
      }
    }
  }
  for (const name of args.artifacts ?? []) {
    const info = stat(safePath(ctx.root, name))
    check(info?.isFile() && info.size > 0, "Evidence must name a nonempty workspace file")
  }
  if (args.qualityGateJson) {
    const parsed = JSON.parse(args.qualityGateJson)
    const gate = parsed.qualityGate ?? parsed
    for (const file of [
      gate.gateReview?.reportPath,
      ...(gate.manualQa?.artifactRefs ?? []).map((item) => item.path),
    ]) {
      if (file) safePath(ctx.root, file)
    }
  }
  return spec.mutating && !template
}

export function remainingLoop(ctx) {
  const plan = json(ctx.root, scope(ctx) + "/goals.json")
  if (!plan?.goals || plan.aggregateCompletion?.status === "complete") return
  return plan.goals.find((g) => !g.steeringStatus && ["pending", "in_progress"].includes(g.status))?.id
}

function bind(ctx) {
  if (!ctx.turn || !ctx.data) return
  const path = sessionFile(ctx.session)
  locked(ctx.data, path + ".lock", () => {
    const state = json(ctx.data, path)
    if (!state || state.cwd !== ctx.root || state.turn !== ctx.turn || state.interrupted) return
    state.loop = remainingLoop(ctx) ?? null
    write(ctx.data, path, state)
  })
}

export async function loop(ctx, { operation, ...args }) {
  const mutation = validateArgs(ctx, operation, args)
  // The Stop hook only needs the saved goal status, not the loop execution engine.
  const { createAgentToolkit } = await import("./native/ulw-loop/sdk/factory.mjs")
  const toolkit = createAgentToolkit({ cwd: ctx.root, sessionId: ctx.session, surface: "omo-senpi" })
  if (operation !== "help") {
    inspectState(ctx)
    if (mutation) {
      safePath(ctx.root, ".oh-my-codex/evidence/.gitignore")
      safePath(ctx.root, ".oh-my-codex/evidence/ulw/" + ctx.session)
    }
  }
  const response = await toolkit.dispatch({ operation, args })
  if (response.ok && mutation) bind(ctx)
  return response
}
