import { check, now, string } from "./storage.mjs"
import { checkCurrentAttempts, checkDecision, consumeClaims } from "./decisions.mjs"
import { availableRoutes } from "./worker-lifecycle.mjs"
import { brief } from "./roles.mjs"
import { prepareUpdate } from "./pool.mjs"
import { graphCheck, resultHash, checkDependencies } from "./handoffs.mjs"
import { ready, settle } from "./graph.mjs"
import { evidence, verify, verifyArtifacts, verifyOutputs } from "./evidence.mjs"
import { checkReview, failed, requiresCapture, verifyReviewer } from "./execution.mjs"
import { withRunWriter, commit, details, enforceExpiry, findNode, getRun, log } from "./run-store.mjs"

const advancing = new Set(["assign", "update", "evidence", "complete"])

function retryRequest(ctx, node, settings) {
  if (node.inspection) {
    verify(ctx.root, { ...node, criteria: ["inspected outputs"], proofs: [node.inspection] })
    if (node.inspection.recapture) {
      return {
        ...node,
        writes: [],
        prompt:
          "Verify only the existing files. Do not repeat the original work. Recheck outputs " +
          JSON.stringify(node.writes) +
          " and recapture per criterion " +
          JSON.stringify(node.inspection.recapture),
      }
    }
    delete node.inspection
  }
  if (!node.recovery) return node
  node.recovery = availableRoutes(node, node.recovery, settings)
  return { ...node, model: node.recovery[0] }
}

function claim(ctx, run, args, settings, authorize) {
  const count = args.limit ?? 1
  check(Number.isInteger(count) && count >= 1 && count <= 32, "Claim limit must be 1–32")
  if (args.capacity !== undefined) {
    check(run.pool, "Capacity requires a pool")
    const reduced = args.capacity < run.pool.capacity
    run.pool.capacity = args.capacity
    // A lower host limit survives a rejected claim. Never persist a rejected increase.
    if (reduced) {
      log(run, "capacity", { capacity: args.capacity })
      commit(ctx, run, false, authorize)
    }
  }
  const include = args.id === undefined ? undefined : (n) => n.id === args.id
  const candidates = ready(run, settings.concurrency, include).slice(0, count)
  check(
    candidates.length,
    "No requested node is ready. Check running workers, dependencies, write scopes and capacity.",
  )
  return candidates.map((node) => {
    checkDecision(ctx, run, node)
    checkDependencies(ctx.root, run, node)
    if (node.writes.length) {
      for (const prior of run.nodes) {
        if (prior.status === "completed" && prior.attempt) verifyOutputs(ctx.root, prior, node.writes)
      }
    }
    node.status = "running"
    node.attempt++
    node.claimedAt = now()
    if (run.plan) node.opened ??= now()
    const assignment = brief(retryRequest(ctx, node, settings), run, settings, ctx.model)
    node.category = assignment.category
    if (node.recovery) assignment.routing.alternatives = node.recovery.slice(1)
    node.dispatchName = assignment.spawn.task_name
    log(run, "claimed", {
      id: node.id,
      attempt: node.attempt,
      opened: node.opened,
      skillDigests: assignment.skillDigests,
      missingSkills: assignment.missingSkills,
      dispatch: assignment.spawn.task_name,
      dependencyHash: assignment.dependencyHash,
      model: assignment.model,
      effort: assignment.effort,
    })
    return assignment
  })
}

function update(ctx, run, args) {
  const node = findNode(run, args.id)
  check(!node.cancelling, "Finish task cancellation first")
  check(
    node.status === "running" && node.attempt === args.attempt,
    "Stale attempt. Use the current running task's attempt number.",
  )
  const { action, attempt, id } = args
  const recheck = advancing.has(action) ? checkDecision(ctx, run, node) : undefined
  const record = { id, attempt }
  let consume
  if (action === "assign") {
    checkDependencies(ctx.root, run, node)
    const worker = string(args.worker, "Codex agent id or name", 128)
    if (run.pool) {
      check(!ctx.hostBound || node.launch, "Use a fresh confirmed pool launch")
      check(
        !run.ledger.some(
          (e) => e.event === "assign" && e.worker === worker && (e.id !== id || e.attempt !== attempt),
        ),
        "Use a fresh pool worker",
      )
    }
    if (node.launch) {
      check(
        ctx.hostBound &&
          node.launch.confirmed &&
          !node.launch.revoked &&
          node.launch.handle === worker &&
          ["stopped", "running"].includes(node.launch.status),
        "Missing observed delivery for this attempt",
      )
    }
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
      const bound = ctx.dispatches?.findLast((job) => job.claimed && job.handle === worker)
      check(
        !bound || (bound.name === node.dispatchName && !bound.revoked && !bound.failure),
        "Missing current observed assignment",
      )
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
  } else if (action === "update") {
    return { ...prepareUpdate(ctx, run, node, args), recheck }
  } else if (action === "note") {
    record.text = string(args.evidence, "note")
  } else if (action === "evidence") {
    record.proof = evidence(ctx.root, node, args, requiresCapture(run, node))
  } else if (["complete", "fail", "block"].includes(action)) {
    const summary = string(args.evidence, "observed result or blocker")
    if (node.launch) {
      check(node.launch.terminal, "Wait for a terminal host observation before resolving a running worker")
      if (action === "complete") {
        check(
          ctx.hostBound &&
            !ctx.interrupted &&
            !node.launch.revoked &&
            node.launch.status === "stopped" &&
            node.launch.confirmed &&
            node.worker === node.launch.handle,
          "Missing active assignment or stopped delivery. Check worker status.",
        )
      }
    }
    if (action === "complete") {
      check(!args.verdict || args.verdict === "confirmed", "A non-confirmed review cannot complete a task")
      check(!args.result || args.result === "pass", "Cannot complete a failed observation")
      if (node.criteria.length === 1 && !node.proofs.length) {
        record.proof = evidence(ctx.root, node, args, requiresCapture(run, node))
      }
      checkDependencies(ctx.root, run, node)
      verify(ctx.root, node)
      if (node.inspection?.recapture) {
        const captured = node.proofs.map((p) => p.artifacts.map((a) => a.name))
        check(
          JSON.stringify(captured) === JSON.stringify(node.inspection.recapture),
          "Recapture the inspected evidence files for every legacy criterion",
        )
        verify(ctx.root, { ...node, criteria: ["inspected outputs"], proofs: [node.inspection] })
      }
      const finalUlw = run.mode === "ulw" && run.nodes.every((n) => n === node || n.status === "completed")
      if (
        finalUlw ||
        (run.plan && (node.final || run.nodes.every((n) => n === node || n.status === "completed")))
      ) {
        for (const earlier of run.nodes) {
          if (earlier !== node && earlier.status === "completed" && earlier.attempt) {
            verifyArtifacts(ctx.root, earlier)
          }
        }
      }
      if (finalUlw) {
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
          consume = verifyReviewer(ctx, run, node, record)
        }
      }
      if (run.plan) consume = checkReview(ctx, run, node, args, record)
      delete node.inspection
      node.status = "completed"
    } else {
      node.status = action === "fail" ? failed(run, node, args, record, summary) : "blocked"
    }
    node.outcome = record.summary = summary
    if (action === "complete") {
      if (args.decision !== undefined) {
        node.decision = record.decision = string(args.decision, "decision", 512)
      }
      if (args.unresolved !== undefined) {
        node.unresolved = record.unresolved = string(args.unresolved, "unresolved", 512)
      }
      node.resultHash = record.resultHash = resultHash(run.key, node)
    }
    record.status = node.status
  } else throw new Error("Unknown task action")
  log(run, action, record)
  return { consume, recheck }
}

export function task(request, args, settings) {
  return withRunWriter(request, args.action, (ctx, authorize) => {
    const run = getRun(ctx.root, args.key)
    check(
      run && run.session === ctx.session && run.status === "active",
      "No active run with this key owned by this thread",
    )
    if (args.action === "claim" || advancing.has(args.action)) checkCurrentAttempts(ctx, run)
    enforceExpiry(ctx, run)
    const assignments = args.action === "claim" ? claim(ctx, run, args, settings, authorize) : undefined
    const { consume, recheck, ...receipt } = assignments ? {} : update(ctx, run, args)
    settle(run)
    commit(ctx, run, false, () => {
      authorize()
      recheck?.()
      consumeClaims(ctx, run, assignments)
      consume?.()
    })
    // Codex owns background delivery. Supply Native's lead-only reminder
    // at binding, on visible agent waits, and on the terminal graph result.
    const verification =
      run.mode === "graph" && (args.action === "assign" || run.status === "completed")
        ? graphCheck(ctx.model, run.status === "active" ? "node" : "run")
        : undefined
    return { ...details(run, settings.concurrency), assignments, verification, ...receipt }
  })
}
