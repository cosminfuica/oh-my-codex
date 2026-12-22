import { check, json, list, now, slug, string, write } from "./storage.mjs"
import { retention } from "./retention.mjs"
import { cancelTask, recordCancellation, retire } from "./team.mjs"
import { checkCurrentAttempts, checkWorkerResult, recordTransfer, requestDecision } from "./decisions.mjs"
import { checkDelivery, checkDeliverySession, deliveryView, recordDelivery } from "./delivery.mjs"
import { snapshot } from "./evidence.mjs"
import { availableRoutes } from "./worker-lifecycle.mjs"
import { buildNodes, overlaps, reset, retry, settle } from "./graph.mjs"
import { categoryName } from "./roles.mjs"
import { loadPlan } from "./plans.mjs"
import { executionNodes, expired, expireCheckpoints } from "./execution.mjs"
import {
  commit,
  details,
  enforceExpiry,
  findNode,
  getRun,
  library,
  withRunWriter,
  log,
  planDir,
} from "./run-store.mjs"

function definition(nodes) {
  return nodes.map(
    ({ id, prompt, role, category, model, reasoning_effort, writes, criteria, dependsOn, skills }) => ({
      id,
      prompt,
      role,
      category: categoryName(category),
      model,
      reasoning_effort,
      writes,
      criteria,
      dependsOn,
      skills,
    }),
  )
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

// The workspace writer lock covers both counting active graphs and committing the new one.
function checkGraph(ctx, run, { dag }) {
  if (!dag || run.mode !== "graph") return
  check(run.nodes.length <= dag.max_nodes_per_run, "Graph exceeds task.dag.max_nodes_per_run")
  for (const node of run.nodes) {
    check(Buffer.byteLength(node.prompt) <= dag.max_prompt_bytes, "Task exceeds task.dag.max_prompt_bytes")
  }
  if (run.status !== "active") return
  let active = 0
  for (const key of list(ctx.root, ".oh-my-codex/runs", ".json")) {
    if (key === run.key) continue
    const other = getRun(ctx.root, key)
    if (
      other?.session === ctx.session &&
      other.mode === "graph" &&
      ["active", "paused"].includes(other.status)
    ) {
      check(
        ++active < dag.max_runs_per_session,
        "Reached task.dag.max_runs_per_session. Finish or cancel an existing run.",
      )
    }
  }
}

function create(ctx, args, old, settings, authorize) {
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
  check(!args.pool || mode === "graph", "Pools require graph mode")
  check(args.capacity === undefined || args.pool, "Capacity requires a pool")
  const tasks = buildNodes(nodes, mode, [], settings.personas)
  const goal = mode === "ulw" ? objective(args, tasks) : undefined
  name = string(name ?? key, "name", 256)
  if (old) {
    check(
      old.session === ctx.session &&
        old.mode === mode &&
        Boolean(old.pool) === Boolean(args.pool) &&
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
    pool: args.pool ? { closed: false, capacity: args.capacity ?? 32 } : undefined,
    ledger: [],
  }
  log(run, "started")
  settle(run)
  checkGraph(ctx, run, settings.taskLimits)
  commit(ctx, run, false, authorize)
  return run
}

// An older capture has no executable mode. Preserve the original events and
// reopen only an isolated producer for a fresh read-only verification.
function legacyCaptures(run, node) {
  const events = run.ledger.filter((e) => e.id === node.id && e.attempt === node.attempt)
  const completion = events.at(-1)
  const captures = node.proofs.flatMap((p) => p?.artifacts ?? [])
  const paths = [...node.writes, ...captures.map((a) => a.name)]
  const isolated = !run.nodes.some(
    (n) => n !== node && n.attempt && n.writes.some((p) => paths.some((q) => overlaps(p, q))),
  )
  check(
    node.attempt > 0 &&
      !run.pool &&
      !node.worker &&
      !node.launch &&
      !node.handoffs &&
      !node.gate &&
      isolated &&
      node.resultHash === undefined &&
      completion?.resultHash === undefined &&
      events[0]?.event === "claimed" &&
      node.dispatchName &&
      events[0].dispatch === node.dispatchName &&
      events[0].session === completion.session &&
      events.slice(1, -1).every((e) => ["evidence", "note"].includes(e.event)) &&
      !events[0].dependencyHash &&
      completion?.event === "complete" &&
      completion.status === "completed" &&
      completion.summary === node.outcome &&
      node.proofs.length === node.criteria.length &&
      node.proofs.every(
        (proof, i) =>
          proof?.index === i + 1 &&
          proof.result === "pass" &&
          JSON.stringify(events.findLast((e) => e.proof?.index === i + 1)?.proof) === JSON.stringify(proof),
      ) &&
      captures.length &&
      captures.every((a) => !Object.hasOwn(a, "execute")),
    "Only isolated legacy completions can be rechecked. Inspect dependent work and use a fresh run.",
  )
  return captures
}

function inspectRetry(ctx, run, node, args, settings) {
  const legacy = node.status === "completed" && legacyCaptures(run, node)
  check(!node.inspection?.recapture, "Legacy inspection already recorded. Claim it or use a fresh run.")
  const launch = node.launch
  if (launch) {
    check(launch.terminal, "Wait for the host worker to stop before retrying")
    check(
      !launch.interrupted && !["denied", "interrupted"].includes(launch.status),
      "Cannot retry a denial or interrupt",
    )
    check(
      (launch.status === "stopped" && launch.confirmed) || launch.technical,
      "Unverified failure. Do not retry",
    )
  }
  if (!legacy && (launch || node.status !== "pending")) checkWorkerResult(ctx, run, node, "retry")
  if (!legacy && !launch && !node.inspection) return
  check(args.attempt === node.attempt, "Inspect the current attempt before retry")
  const inspection = string(args.inspection, "Inspect partial effects and supply inspection")
  if (launch?.technical) node.recovery = availableRoutes(node, launch.alternatives, settings)
  const files = legacy ? legacy.map((a) => a.name) : []
  const proof = { index: 1, result: "pass", text: inspection, at: now(), ...snapshot(ctx.root, node, files) }
  if (legacy) {
    check(
      node.proofs.every((p) => JSON.stringify(p.outputs) === JSON.stringify(proof.outputs)) &&
        legacy.every((a, i) => a.sha256 === proof.artifacts[i].sha256),
      "Legacy outputs or captures changed. Inspect the changes and use a fresh run.",
    )
    proof.recapture = node.proofs.map((p) => p.artifacts.map((a) => a.name))
  }
  node.inspection = proof
  return proof
}

export function workflow(request, args, settings) {
  const operation = args.action === "cancel_task" ? "cancel" : args.action
  return withRunWriter(request, operation, (ctx, authorize) => {
    const key = slug(args.key)
    if (args.action === "retention") return retention(ctx, args, settings, request.home, authorize)
    const run = getRun(ctx.root, key)
    const { action } = args
    check(!run?.retiredAt || action === "save", "Team retired. Use a new run key.")
    if (run && !["pause", "cancel", "save"].includes(action)) checkCurrentAttempts(ctx, run)
    check(action === "delivery" || !args.delivery, "Use the delivery action")
    if (action === "delivery") {
      check(run, "Unknown run")
      check(Object.keys(args).length === 3, "Use only action, key and delivery")
      const turnStartedAt = checkDeliverySession(ctx, args.delivery?.stage)
      const delivery = recordDelivery(ctx, run, args.delivery)
      if (delivery.stage === "intent" || delivery.stage === "pending") {
        for (const other of list(ctx.root, ".oh-my-codex/runs", ".json")) {
          checkDelivery(other === key ? run : getRun(ctx.root, other), delivery, turnStartedAt)
        }
      }
      run.delivery = delivery
      log(run, "delivery", { delivery })
      commit(ctx, run, false, () => checkDeliverySession(ctx, delivery.stage))
      return { ...details(run, settings.concurrency, ctx), delivery: deliveryView(ctx, run) }
    }
    if (["start", "execute", "run_saved"].includes(action)) {
      return details(create(ctx, args, run, settings, authorize), settings.concurrency)
    }
    check(run, "Unknown run")
    if (action === "retire") return retire(ctx, run, settings.concurrency, authorize)
    if (action === "sync") {
      check(run.plan && run.session === ctx.session, "Sync requires an owned plan run")
      commit(ctx, run, true, authorize)
      return details(run, settings.concurrency)
    }
    if (action === "save") {
      const file = `${library}/${slug(args.template ?? key, "template")}.json`
      check(!json(ctx.root, file), "Saved template already exists")
      authorize()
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
    let decision
    if (action === "cancel_task") return cancelTask(ctx, run, args, settings.concurrency, authorize)
    if (action === "resume") {
      if (args.capacity !== undefined) {
        check(run.pool, "Capacity requires a pool")
        run.pool.capacity = fields.capacity = args.capacity
      }
      run.status = "active"
      expireCheckpoints(run)
      if (run.session !== ctx.session) {
        fields.previous = run.session
        run.session = ctx.session
        for (const n of run.nodes) {
          if (n.launch) n.launch.revoked = true
          else if (n.status === "running") reset(n)
        }
      }
    } else if (action === "pause" || action === "cancel") {
      run.status = action === "pause" ? "paused" : "cancelled"
      for (const node of run.nodes) if (node.launch) node.launch.revoked = true
      if (run.pool && action === "cancel") {
        run.pool.closed = true
        for (const node of run.nodes) {
          if (!["pending", "running"].includes(node.status)) continue
          // A whole-run cancellation revokes work immediately. The host
          // terminal observation will yield any outstanding assignment.
          if ((node.launch || node.worker) && !node.launch?.terminal) continue
          recordCancellation(run, node)
          if (node.status === "pending") node.status = "cancelled"
        }
      }
      if (args.reason) fields.reason = string(args.reason, "reason")
    } else {
      check(run.status !== "paused", "Resume this run first")
      if (action === "request_decision") {
        decision = requestDecision(ctx, run, args)
        fields.id = args.id
        fields.revision = decision.revision
      } else if (action === "upgrade") {
        check(run.mode === "ulw" && run.goal.tier === "light", "Only light Ultrawork can upgrade to heavy")
        if (args.nodes?.length) run.nodes = buildNodes(args.nodes, run.mode, run.nodes, settings.personas)
        run.goal = fields.goal = objective(
          {
            ...args,
            tier: "heavy",
            objective: args.objective ?? run.goal.objective,
            independentReview: run.goal.independentReview || args.independentReview,
          },
          run.nodes,
        )
      } else if (action === "close") {
        check(run.pool, "Close requires a pool")
        run.pool.closed = true
      } else if (action === "add") {
        check(!run.pool?.closed, "Pool input is closed")
        check(!run.plan, "Start a new run for changes to a saved Markdown plan")
        run.nodes = buildNodes(args.nodes, run.mode, run.nodes, settings.personas)
        fields.added = args.nodes.map((n) => n.id)
      } else if (action === "retry" || action === "amend") {
        const node = findNode(run, args.id)
        check(!node.cancelling, "Finish task cancellation first")
        fields.id = node.id
        if (action === "amend") {
          check(node.status === "pending", "Amend a pending node, or retry it first")
          if (node.gate) node.gate.status = "stale"
          node.steering = fields.reason = string(args.reason, "new task instructions")
        } else {
          fields.reason = string(args.reason, "retry reason")
          enforceExpiry(ctx, run)
          if (run.plan && expired(node)) {
            throw new Error("Checkpoint expired. Report the gap and start fresh work only when requested.")
          }
          fields.inspection = inspectRetry(ctx, run, node, args, settings)
          if (node.status !== "pending" || !fields.inspection) retry(run, node)
          if (!node.recovery) node.steering = fields.reason
        }
      } else throw new Error("Unknown workflow action")
    }
    expireCheckpoints(run)
    settle(run)
    if (["resume", "add", "retry"].includes(action)) checkGraph(ctx, run, settings.taskLimits)
    log(run, action, fields)
    commit(ctx, run, false, () => {
      authorize()
      if (fields.previous) recordTransfer(ctx, run)
    })
    return { ...details(run, settings.concurrency, ctx), decision }
  })
}
