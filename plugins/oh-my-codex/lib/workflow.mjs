import { check, json, list, locked, now, slug, string, write } from "./storage.mjs"
import { buildNodes, reset, retry, settle } from "./graph.mjs"
import { loadPlan } from "./plans.mjs"
import { executionNodes, expired, expireCheckpoints } from "./execution.mjs"
import {
  commit,
  details,
  enforceExpiry,
  findNode,
  getRun,
  library,
  lock,
  log,
  planDir,
} from "./run-store.mjs"

function definition(nodes) {
  return nodes.map(
    ({ id, prompt, role, category, model, reasoning_effort, writes, criteria, dependsOn, skills }) => ({
      id,
      prompt,
      role,
      category,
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

function create(ctx, args, old, personas) {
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
  const tasks = buildNodes(nodes, mode, [], personas)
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

export function workflow(ctx, args, settings) {
  return locked(ctx.root, lock, () => {
    const key = slug(args.key)
    const run = getRun(ctx.root, key)
    const { action } = args
    if (["start", "execute", "run_saved"].includes(action)) {
      return details(create(ctx, args, run, settings.personas), settings.concurrency)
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
      run.status = "active"
      expireCheckpoints(run)
      if (run.session !== ctx.session) {
        fields.previous = run.session
        run.session = ctx.session
        for (const n of run.nodes) if (n.status === "running") reset(n)
      }
    } else if (action === "pause" || action === "cancel") {
      run.status = action === "pause" ? "paused" : "cancelled"
      if (args.reason) fields.reason = string(args.reason, "reason")
    } else {
      check(run.status !== "paused", "Resume this run first")
      if (action === "upgrade") {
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
      } else if (action === "add") {
        check(!run.plan, "Start a new run for changes to a saved Markdown plan")
        run.nodes = buildNodes(args.nodes, run.mode, run.nodes, settings.personas)
        fields.added = args.nodes.map((n) => n.id)
      } else if (action === "retry" || action === "amend") {
        const node = findNode(run, args.id)
        fields.id = node.id
        if (action === "amend") {
          check(node.status === "pending", "Amend a pending node, or retry it first")
          node.steering = fields.reason = string(args.reason, "new task instructions")
        } else {
          fields.reason = string(args.reason, "retry reason")
          enforceExpiry(ctx, run)
          if (run.plan && expired(node)) {
            throw new Error("Checkpoint expired. Report the gap and start fresh work only when requested.")
          }
          retry(run, node)
          node.steering = fields.reason
        }
      } else throw new Error("Unknown workflow action")
    }
    expireCheckpoints(run)
    settle(run)
    log(run, action, fields)
    commit(ctx, run)
    return details(run, settings.concurrency, ctx)
  })
}
