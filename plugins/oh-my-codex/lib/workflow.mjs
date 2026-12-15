import { check, json, list, locked, now, slug, string, write } from "./storage.mjs"
import { brief } from "./roles.mjs"
import { graphCheck } from "./handoffs.mjs"
import { buildNodes, ready, reset, retry, settle, validate } from "./graph.mjs"
import { loadPlan, planProjection } from "./plans.mjs"
import { evidence, verify } from "./evidence.mjs"
import {
  checkReview,
  executionNodes,
  expired,
  expireRunning,
  failed,
  mirrorLedger,
  requiresCapture,
  verifyReviewer,
} from "./execution.mjs"

const runs = ".oh-my-codex/runs"
const library = ".oh-my-codex/library"
const planDir = ".oh-my-codex/plans"
const runPath = (key) => `${runs}/${slug(key)}.json`
const lock = ".oh-my-codex/write.lock"

export function getRun(root, key) {
  const run = json(root, runPath(key))
  if (!run) return null
  check(run.version === 1 && run.key === key && Array.isArray(run.ledger), "Invalid run or key case mismatch")
  validate(run.nodes)
  return run
}

function details(run, concurrency) {
  const counts = {}
  for (const n of run.nodes) counts[n.status] = (counts[n.status] ?? 0) + 1
  const running = run.nodes
    .filter((n) => n.status === "running")
    .map((n) => ({
      id: n.id,
      worker: n.worker,
      attempt: n.attempt,
      criteria: n.criteria,
      expired: run.plan ? Boolean(expired(n)) : undefined,
      missing: n.criteria.flatMap((_, i) => (n.proofs[i]?.result === "pass" ? [] : [i + 1])),
    }))
  return {
    key: run.key,
    name: run.name,
    mode: run.mode,
    status: run.status,
    plan: run.plan,
    profile: run.profile,
    goal: run.goal,
    counts,
    ready: ready(run, concurrency).map((n) => n.id),
    running,
    gaps: run.nodes
      .filter((n) => ["failed", "blocked"].includes(n.status))
      .map((n) => ({ id: n.id, reason: n.outcome })),
    updatedAt: run.updatedAt,
  }
}

// Use absolute event positions. While the lead is reading older pages, new
// checkpoints may arrive, so an offset measured from the tail is unstable.
function ledgerPage(ledger, { before = ledger.length + 1, limit = 50 }) {
  check(before <= ledger.length + 1 && limit <= 50, "Invalid ledger cursor or page limit")
  const end = before - 1
  let start = end,
    bytes = 0
  while (start && end - start < limit) {
    bytes += Buffer.byteLength(JSON.stringify(ledger[start - 1]))
    if (start < end && bytes > 48_000) break
    start--
  }
  return {
    ledger: ledger.slice(start, end),
    ledgerPage: {
      first: start < end ? start + 1 : null,
      last: end || null,
      total: ledger.length,
      nextBefore: start > 0 ? start + 1 : null,
    },
  }
}

export function status(ctx, args, settings) {
  const { root, session } = ctx
  check(
    (args.before === undefined && args.limit === undefined) || (args.detail === "ledger" && args.key),
    "Pagination requires a run key and ledger detail",
  )
  if (args.key) {
    const run = getRun(root, args.key)
    check(run, "Unknown run")
    const result = { ...details(run, settings.concurrency), owned: run.session === session }
    if (args.id) {
      result.task = findNode(run, args.id)
      if (run.mode === "graph" && result.task.worker) result.verification = graphCheck(ctx.model, "node")
      result.history = run.ledger.filter((event) => event.id === args.id).slice(-20)
    }
    if (args.detail === "ledger") Object.assign(result, ledgerPage(run.ledger, args))
    if (args.detail === "nodes") result.nodes = run.nodes
    return result
  }
  const workflows = []
  const warnings = [...settings.warnings]
  for (const key of list(root, runs, ".json")) {
    try {
      const run = getRun(root, key)
      workflows.push({
        key,
        mode: run.mode,
        status: run.status,
        owned: run.session === session,
        updatedAt: run.updatedAt,
        plan: run.plan,
      })
    } catch (error) {
      warnings.push(`${key}: ${error.message}`)
    }
  }
  return {
    workspace: root,
    thread: session,
    plans: list(root, planDir, ".md"),
    saved: list(root, library, ".json"),
    runs: workflows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    warnings,
  }
}

function log(run, event, fields = {}) {
  run.updatedAt = now()
  run.ledger.push({ event, at: run.updatedAt, session: run.session, ...fields })
}

function commit(ctx, run, recovery = false) {
  const render = planProjection(ctx.root, run, recovery)
  const mirrored = run.mirrored ?? 0
  if (run.plan) run.mirrored = run.ledger.length
  write(ctx.root, runPath(run.key), run)
  try {
    render()
    if (run.plan) mirrorLedger(ctx.root, { ...run, mirrored }, recovery)
  } catch (error) {
    throw new Error(
      `Saved run ${run.key}. Plan mirror failed (${error.message}). Check state and use workflow sync to repair.`,
      { cause: error },
    )
  }
}

function definition(nodes) {
  return nodes.map(({ id, prompt, role, category, writes, criteria, dependsOn, skills }) => ({
    id,
    prompt,
    role,
    category,
    writes,
    criteria,
    dependsOn,
    skills,
  }))
}

function objective(args, tasks) {
  const tier = args.tier
  check(tier === "light" || tier === "heavy", "Choose an Ultrawork tier: light or heavy")
  const required = tier === "heavy" ? 3 : 1
  const criteria = new Set(tasks.flatMap((n) => n.criteria))
  check(criteria.size >= required, `${tier} needs at least ${required} distinct success criteria`)
  return {
    tier,
    tierReason: string(args.tierReason, "tier reason"),
    objective: string(args.objective, "full objective", 32_768),
    independentReview: Boolean(args.independentReview),
  }
}

function create(ctx, args, old) {
  const { key } = args
  let { name, nodes, mode = "graph", plan } = args
  let planHash, planRevision, profile
  check(!args.profile || args.action === "execute", "Profiles apply to plan execution only")
  if (args.action === "execute") {
    const choices = list(ctx.root, planDir, ".md")
    if (!plan && choices.length === 1) plan = choices[0]
    check(plan, `Select a plan by name. Available: ${choices.join(", ") || "none"}`)
    if (!choices.includes(plan)) {
      const partial = choices.filter((name) => name.includes(slug(plan, "plan name")))
      check(partial.length === 1, `Select a plan by name. Available: ${choices.join(", ") || "none"}`)
      plan = partial[0]
    }
    const source = loadPlan(ctx.root, plan)
    mode = "execute"
    profile = args.profile ?? old?.profile ?? "standard"
    nodes = executionNodes(source.nodes, profile)
    planHash = source.hash
    planRevision = source.revision
    name ??= plan
  } else if (args.action === "run_saved") {
    const saved = json(ctx.root, `${library}/${slug(args.template, "template")}.json`)
    check(saved, "Unknown saved workflow")
    name ??= saved.name
    nodes = saved.nodes
    mode = "graph"
  } else {
    check(["loop", "graph", "ulw"].includes(mode) && !plan, "Use execute for a Markdown plan")
  }
  const tasks = buildNodes(nodes, mode)
  const goal = mode === "ulw" ? objective(args, tasks) : undefined
  name = string(name ?? key, "name", 256)
  if (old) {
    check(
      old.session === ctx.session &&
        old.mode === mode &&
        old.profile === profile &&
        old.name === name &&
        old.planHash === planHash &&
        old.plan === plan &&
        JSON.stringify(old.goal) === JSON.stringify(goal) &&
        JSON.stringify(definition(old.nodes)) === JSON.stringify(definition(tasks)),
      "Run key already in use for different work. Pick another key or resume the existing run.",
    )
    return old
  }
  const run = {
    version: 1,
    key,
    mode,
    name,
    goal,
    session: ctx.session,
    plan,
    profile,
    planHash,
    planRevision,
    createdAt: now(),
    status: "active",
    nodes: tasks,
    ledger: [],
  }
  log(run, "started")
  settle(run)
  commit(ctx, run)
  return run
}

function findNode(run, id) {
  const node = run.nodes.find((n) => n.id === id)
  check(node, `Unknown task: ${id}`)
  return node
}

export function workflow(ctx, args, settings) {
  return locked(ctx.root, lock, () => {
    const key = slug(args.key)
    const run = getRun(ctx.root, key)
    const { action } = args
    if (["start", "execute", "run_saved"].includes(action)) {
      return details(create(ctx, args, run), settings.concurrency)
    }
    check(run, "Unknown run")
    if (action === "sync") {
      check(run.plan && run.session === ctx.session, "Sync requires an owned plan run")
      commit(ctx, run, true)
      return details(run, settings.concurrency)
    }
    if (action === "save") {
      const file = `${library}/${slug(args.template ?? key, "template")}.json`
      check(!json(ctx.root, file), "Saved template already exists")
      write(ctx.root, file, { name: run.name, nodes: definition(run.nodes) })
      return { file }
    }
    check(!["completed", "cancelled"].includes(run.status), "Run has ended. Use a new key.")
    check(
      run.session === ctx.session ||
        (action === "resume" &&
          (run.status === "paused" || run.status === "blocked" || args.takeover === true)),
      "Run belongs to another thread. Pause it there before resuming here.",
    )
    const fields = {}
    if (action === "resume") {
      if (run.session !== ctx.session) {
        fields.previous = run.session
        run.session = ctx.session
        for (const n of run.nodes) if (n.status === "running") reset(n)
      }
      run.status = "active"
    } else if (action === "pause" || action === "cancel") {
      run.status = action === "pause" ? "paused" : "cancelled"
      if (args.reason) fields.reason = string(args.reason, "reason")
    } else {
      check(run.status !== "paused", "Resume this run first")
      if (action === "upgrade") {
        check(run.mode === "ulw" && run.goal.tier === "light", "Only light Ultrawork can upgrade to heavy")
        if (args.nodes?.length) run.nodes = buildNodes(args.nodes, run.mode, run.nodes)
        run.goal = fields.goal = objective(
          {
            ...args,
            tier: "heavy",
            objective: args.objective ?? run.goal.objective,
            independentReview: run.goal.independentReview || args.independentReview,
          },
          run.nodes,
        )
      } else if (action === "add") {
        check(!run.plan, "Start a new run for changes to a saved Markdown plan")
        run.nodes = buildNodes(args.nodes, run.mode, run.nodes)
        fields.added = args.nodes.map((n) => n.id)
      } else if (action === "retry" || action === "amend") {
        const node = findNode(run, args.id)
        fields.id = node.id
        if (action === "amend") {
          check(node.status === "pending", "Amend a pending node, or retry it first")
          node.steering = fields.reason = string(args.reason, "new task instructions")
        } else {
          fields.reason = string(args.reason, "retry reason")
          if (run.plan && node.status === "blocked" && expired(node)) {
            throw new Error("Checkpoint expired. Report the gap and start fresh work only when requested.")
          }
          retry(run, node)
          node.steering = fields.reason
        }
      } else throw new Error("Unknown workflow action")
    }
    expireRunning(run)
    settle(run)
    log(run, action, fields)
    commit(ctx, run)
    return details(run, settings.concurrency)
  })
}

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
    node.status = "running"
    node.attempt++
    node.claimedAt = now()
    if (run.plan) node.opened ??= now()
    const assignment = brief(
      node,
      run,
      settings.efforts,
      ctx.model,
      settings.personas,
      settings.disabledSkills,
    )
    log(run, "claimed", {
      id: node.id,
      attempt: node.attempt,
      opened: node.opened,
      skillDigests: assignment.skillDigests,
      missingSkills: assignment.missingSkills,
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
    const before = run.ledger.length
    expireRunning(run)
    if (before !== run.ledger.length) {
      settle(run)
      commit(ctx, run)
      throw new Error(
        "Four-hour checkpoint limit reached. Inspect gaps and stop the expired workers before continuing.",
      )
    }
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
