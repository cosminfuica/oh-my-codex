import { check, locked, now, string } from "./storage.mjs"
import { brief } from "./roles.mjs"
import { graphCheck } from "./handoffs.mjs"
import { ready, settle } from "./graph.mjs"
import { evidence, verify, verifyArtifacts, verifyOutputs } from "./evidence.mjs"
import { checkReview, failed, requiresCapture, verifyReviewer } from "./execution.mjs"
import { lock, commit, details, enforceExpiry, findNode, getRun, log } from "./run-store.mjs"

function claim(ctx, run, args, settings) {
  const count = args.limit ?? 1
  check(Number.isInteger(count) && count >= 1 && count <= 32, "Claim limit must be 1–32")
  const candidates = ready(run, settings.concurrency)
    .filter((n) => !args.id || n.id === args.id)
    .slice(0, count)
  check(
    candidates.length,
    "No requested node is ready. Check running workers, dependencies, write scopes and capacity.",
  )
  return candidates.map((node) => {
    if (run.mode === "ulw" && node.writes.length) {
      for (const prior of run.nodes) {
        if (prior.status === "completed") verifyOutputs(ctx.root, prior, node.writes)
      }
    }
    node.status = "running"
    node.attempt++
    node.claimedAt = now()
    if (run.plan) node.opened ??= now()
    const assignment = brief(node, run, settings, ctx.model)
    node.dispatchName = assignment.spawn.task_name
    log(run, "claimed", {
      id: node.id,
      attempt: node.attempt,
      opened: node.opened,
      skillDigests: assignment.skillDigests,
      missingSkills: assignment.missingSkills,
      dispatch: assignment.spawn.task_name,
      model: assignment.model,
      effort: assignment.effort,
    })
    return assignment
  })
}

function update(ctx, run, args) {
  const node = findNode(run, args.id)
  check(
    node.status === "running" && node.attempt === args.attempt,
    "Stale attempt. Use the current running task's attempt number.",
  )
  const { action, attempt, id } = args
  const record = { id, attempt }
  if (action === "assign") {
    const worker = string(args.worker, "Codex agent id or name", 128)
    if ((ctx.hostBound || ctx.turn) && /^\/root\/omo_\w+__/.test(worker)) {
      const receipt = ctx.dispatches?.findLast(
        (r) =>
          r.handle === worker &&
          r.confirmed &&
          !r.revoked &&
          r.name === node.dispatchName &&
          r.role === node.role &&
          r.category === node.category &&
          r.at >= node.claimedAt,
      )
      check(receipt, "Missing confirmed delivery for this task attempt. Check omo_status detail workers.")
      node.delivery = record.delivery = receipt.delivery
    } else if (ctx.hostBound) {
      check(
        ctx.workerRoles?.some(
          (r) =>
            r.worker === worker &&
            r.role === node.role &&
            r.category === node.category &&
            r.at >= node.claimedAt,
        ),
        "Missing observed worker launch for this role, category and attempt.",
      )
      check(
        !run.nodes.some((n) => n !== node && n.worker === worker),
        "This worker is already assigned to another task.",
      )
    }
    check(
      !node.worker || node.worker === worker,
      "This attempt already has an assigned worker. Retry after stopping the previous worker.",
    )
    node.worker = record.worker = worker
  } else if (action === "note") {
    record.text = string(args.evidence, "note")
  } else if (action === "evidence") {
    record.proof = evidence(ctx.root, node, args, requiresCapture(run, node))
  } else if (["complete", "fail", "block"].includes(action)) {
    const summary = string(args.evidence, "observed result or blocker")
    if (action === "complete") {
      check(!args.verdict || args.verdict === "confirmed", "A non-confirmed review cannot complete a task")
      check(!args.result || args.result === "pass", "Cannot complete a failed observation")
      if (node.criteria.length === 1 && !node.proofs.length) {
        record.proof = evidence(ctx.root, node, args, requiresCapture(run, node))
      }
      verify(ctx.root, node)
      if (run.mode === "ulw" && run.nodes.every((n) => n === node || n.status === "completed")) {
        for (const earlier of run.nodes) if (earlier !== node) verifyArtifacts(ctx.root, earlier)
        record.review = string(args.review, "final review of criteria, diff and diagnostics")
        if (run.goal.independentReview) {
          record.reviewer = string(args.reviewer, "independent gate reviewer id", 128)
          check(
            ![ctx.session, "self", "main-session", ...run.nodes.map((n) => n.worker)].includes(
              record.reviewer,
            ),
            "The gate reviewer must be independent of the lead and implementers",
          )
          check(args.verdict === "confirmed", "Independent gate reviewer must confirm completion")
          verifyReviewer(ctx, run, node, record)
        }
      }
      if (run.plan) checkReview(ctx, run, node, args, record)
      node.status = "completed"
    } else {
      node.status = action === "fail" ? failed(run, node, args, record, summary) : "blocked"
    }
    node.outcome = record.summary = summary
    record.status = node.status
  } else throw new Error("Unknown task action")
  log(run, action, record)
}

export function task(ctx, args, settings) {
  return locked(ctx.root, lock, () => {
    const run = getRun(ctx.root, args.key)
    check(
      run && run.session === ctx.session && run.status === "active",
      "No active run with this key owned by this thread",
    )
    enforceExpiry(ctx, run)
    const assignments = args.action === "claim" ? claim(ctx, run, args, settings) : undefined
    if (!assignments) update(ctx, run, args)
    settle(run)
    commit(ctx, run)
    // Codex owns background delivery. Supply Native's lead-only reminder
    // at binding, on visible agent waits, and on the terminal graph result.
    const verification =
      run.mode === "graph" && (args.action === "assign" || run.status === "completed")
        ? graphCheck(ctx.model, run.status === "active" ? "node" : "run")
        : undefined
    return { ...details(run, settings.concurrency), assignments, verification }
  })
}
