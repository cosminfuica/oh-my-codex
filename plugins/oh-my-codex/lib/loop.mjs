import { compatibleReport } from "./receipts.mjs"
import { fileStamp, snapshot } from "./evidence.mjs"
import { categoryName } from "./roles.mjs"
import { currentLead, verifyApproval, withCompletionLock } from "./execution.mjs"
import { linkSync, readdirSync } from "node:fs"
import { withCommitHooks } from "./native/ulw-loop/plan-commit.mjs"
import { reconcilePlan } from "./native/ulw-loop/plan-log.mjs"
import { isUlwLoopDone } from "./native/ulw-loop/goal-status.mjs"
import { ULW_LOOP_MANIFEST } from "./native/ulw-loop/sdk/manifest.mjs"
import { normalizeUlwLoopSessionId } from "./native/ulw-loop/paths.mjs"
import {
  check,
  digest,
  interrupted,
  json,
  locked,
  read,
  safePath,
  sessionFile,
  slug,
  stat,
  string,
  write,
} from "./storage.mjs"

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
      if (item.isDirectory()) continue
      check(item.isFile(), "Expected a regular loop state file")
      const info = stat(safePath(ctx.root, prefix + "/" + item.name))
      check(
        info?.nlink === 1 && info.size <= 16 * 1024 * 1024,
        "Expected unlinked regular loop state under 16 MiB",
      )
    }
  }
}

function cleanup(operation, args) {
  return (
    (operation === "checkpoint" && args.status !== "complete") ||
    operation === "record-review-blockers" ||
    (operation === "record-evidence" && args.status !== "pass")
  )
}

function validateArgs(ctx, operation, args) {
  const spec = operations.find((op) => op.name === operation)
  check(spec, "Unknown loop operation")
  const template = operation === "checkpoint" && args.printTemplate === true
  check(ctx.permission !== "read-only" || !spec.mutating || template, "Loop is read-only")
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
  if (spec.mutating && (ctx.hostVeto || ctx.interrupted)) {
    // Successful checkpoints recheck the live host under the completion lock.
    check(
      operation === "checkpoint" || cleanup(operation, args),
      "Host veto or interruption. Wait for a new user request before advancing the loop.",
    )
  }
  return spec.mutating && !template
}

export function loopCheckpoint(ctx) {
  if (normalizeUlwLoopSessionId(ctx.session) !== ctx.session) return
  const dir = safePath(ctx.root, scope(ctx))
  if (!stat(dir)) return
  inspectState(ctx)
  const plan = reconcilePlan(dir)
  if (!plan?.goals || isUlwLoopDone(plan)) return
  const goals = plan.goals.filter((g) => !g.steeringStatus)
  const next = goals.find((g) => g.status === "in_progress") ?? goals.find((g) => g.status === "pending")
  const waiting = plan.goals.filter((g) => g.requiredExternalDecision || g.status === "needs_user_decision")
  const id = next && slug(next.id, "goal")
  check(
    Number.isSafeInteger(plan.revision ?? 0) && (!next || Number.isSafeInteger(next.attempt)),
    "Invalid loop checkpoint",
  )
  const step = next ? `goal ${id} (${next.status}, attempt ${next.attempt})` : "no runnable goal"
  const summary =
    `Read omo_loop status, brief and ledger at revision ${plan.revision} for ${step}.` +
    (waiting.length
      ? " Pending decision on " +
        waiting
          .slice(0, 8)
          .map((g) => slug(g.id, "goal"))
          .join(", ")
      : "")
  return { id, summary, step }
}

function bind(ctx) {
  if (!ctx.turn || !ctx.data) return
  const path = sessionFile(ctx.session)
  locked(ctx.data, path + ".lock", () => {
    const state = json(ctx.data, path)
    if (
      !state ||
      state.cwd !== ctx.root ||
      state.turn !== ctx.turn ||
      state.inputId !== ctx.inputId ||
      interrupted(ctx.data, state)
    ) {
      return
    }
    state.loop = loopCheckpoint(ctx)?.id ?? null
    write(ctx.data, path, state)
  })
}

function revision(ctx, plan) {
  const { root, session } = ctx
  const writes = plan.goals.flatMap((g) => g.successCriteria.flatMap((c) => c.artifacts ?? []))
  return digest(
    JSON.stringify([
      root,
      session,
      fileStamp(root, scope(ctx) + "/revisions"),
      plan,
      snapshot(root, { writes: [...new Set(writes)] }, [], true),
    ]),
  )
}

export function loopReviewRevision(state) {
  const ctx = { root: state.cwd, session: state.session }
  inspectState(ctx)
  const plan = reconcilePlan(safePath(ctx.root, scope(ctx)))
  if (plan?.activeGoalId && (!state.loop || plan.activeGoalId === state.loop)) return revision(ctx, plan)
}

function proofHooks(ctx, args) {
  const captureEvidence = (criterion, goal) => ({
    attempt: goal.attempt,
    ...snapshot(ctx.root, { writes: [] }, criterion.artifacts),
  })
  function verifyCheckpoint(plan, goal, gate) {
    const reported = !ctx.hostBound && !ctx.turn && !ctx.cliBinding
    for (const item of gate ? plan.goals : [goal]) {
      for (const criterion of item.successCriteria) {
        if (criterion.status !== "pass") continue
        if (!criterion.proof && reported) continue
        check(
          JSON.stringify(criterion.proof) === JSON.stringify(captureEvidence(criterion, item)),
          "Stale loop evidence. Record the criterion again.",
        )
      }
    }
    if (!gate) return
    const files = [gate.gateReview.reportPath, ...gate.manualQa.artifactRefs.map((a) => a.path)]
    const proof = snapshot(ctx.root, { writes: [] }, files)
    check(compatibleReport(read(ctx.root, gate.gateReview.reportPath)), "Conflicting gate review report")
    if (reported) return { ...proof, reviewerSource: "reported" }
    check(plan.activeGoalId === goal.id && goal.status === "in_progress", "Review the active goal attempt")
    const input = JSON.parse(args.qualityGateJson)
    const reviewer = string(
      (input.qualityGate ?? input).gateReview.reviewer,
      "gateReview.reviewer from a fresh gate-reviewer",
      128,
    )
    const record = { reviewer, ...proof }
    const { observation: job, consume } = verifyApproval(ctx, record, revision(ctx, plan), true)
    const category = gate.gateReview.by.slice("category:".length)
    check(categoryName(category) === job.category, "Review category differs from observed dispatch.")
    for (const file of files) {
      check(
        stat(safePath(ctx.root, file)).ctimeMs <= job.approvedAt,
        "Stale loop review file. Dispatch a fresh reviewer.",
      )
    }
    consume()
    return record
  }
  return {
    captureEvidence: (criterion, goal) =>
      criterion.status === "pass"
        ? withCompletionLock(ctx.cliBinding ?? ctx, () => captureEvidence(criterion, goal))
        : captureEvidence(criterion, goal),
    verifyCheckpoint: (...params) =>
      withCompletionLock(ctx.cliBinding ?? ctx, () => verifyCheckpoint(...params)),
  }
}

export async function loop(ctx, { operation, ...args }, signal) {
  const mutation = validateArgs(ctx, operation, args)
  // The Stop hook only needs the saved goal status, not the loop execution engine.
  const { createAgentToolkit } = await import("./native/ulw-loop/sdk/factory.mjs")
  const toolkit = createAgentToolkit(
    { cwd: ctx.root, sessionId: ctx.session, surface: "codex" },
    { hooks: proofHooks(ctx, args) },
  )
  if (operation !== "help") {
    inspectState(ctx)
    if (mutation) {
      safePath(ctx.root, ".oh-my-codex/evidence/.gitignore")
      safePath(ctx.root, ".oh-my-codex/evidence/ulw/" + ctx.session)
    }
  }
  const dispatch = () => toolkit.dispatch({ operation, args })
  const binding = ctx.cliBinding ?? ctx
  const allowCleanup = cleanup(operation, args)
  const beforeCommit = () => {
    signal?.throwIfAborted()
    currentLead(binding, allowCleanup)
  }
  const publish = (temp, target) =>
    withCompletionLock(
      binding,
      () => {
        signal?.throwIfAborted()
        linkSync(temp, target)
      },
      allowCleanup,
    )
  const response = await (mutation ? withCommitHooks({ beforeCommit, link: publish }, dispatch) : dispatch())
  if (response.ok && args.printTemplate && (ctx.hostBound || ctx.turn)) {
    response.result.guidance +=
      " Before final completion dispatch a fresh OMO gate-reviewer (task_name suffix starting with verify_loop_) after recording evidence. Supply its exact handle in gateReview.reviewer."
  }
  if (response.ok && mutation && !signal?.aborted) bind(ctx)
  return response
}
