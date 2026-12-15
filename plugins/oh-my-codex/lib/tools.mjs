import { config } from "./config.mjs"
import { bindRun } from "./hooks.mjs"
import { roleGuard } from "./guards.mjs"
import { loop, loopOperations } from "./loop.mjs"
import { memory } from "./memory.mjs"
import { language, languageTools } from "./mcp/lsp.mjs"
import { research } from "./research.mjs"
import { review } from "./review.mjs"
import { probes } from "./execution.mjs"
import { callerGuidance } from "./prompts.mjs"
import { categories, categoryAliases, roles, profile } from "./roles.mjs"
import { check } from "./storage.mjs"
import { status, task, workflow } from "./workflow.mjs"

const str = (description) => ({ type: "string", description })
const many = (description) => ({ type: "array", description, items: { type: "string" } })
const oneOf = (...values) => ({ type: "string", enum: values })
const bool = { type: "boolean" }
const number = (description) => ({ type: "integer", minimum: 1, description })
const key = str("Unique project run slug. Reuse for the same work only.")
const role = oneOf(...Object.keys(roles))
const category = oneOf(...Object.keys(categories), ...Object.keys(categoryAliases))
const object = (properties, required) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
})
const scenario = str("Concrete, repeatable real-surface scenario")
const expectedEvidence = str("Observable pass condition and evidence")
const userModel = oneOf("happy", "edge", "regression", "adversarial")
const title = str("Goal title"),
  objective = str("Full observable outcome")
const node = object(
  {
    id: str("Task slug"),
    prompt: str("Self-contained unit and deliverable"),
    role,
    category,
    dependsOn: many("Predecessor ids in graph mode"),
    writes: many("Disjoint relative file or directory paths. Empty means read-only."),
    criteria: many("Observable acceptance checks in order. Defaults to prompt."),
    skills: many("Skill names for the assignment"),
  },
  ["id", "prompt"],
)

function tool(name, description, properties, required, readOnlyHint = false) {
  return {
    name: "omo_" + name,
    description,
    inputSchema: object(properties, required),
    annotations: { readOnlyHint, openWorldHint: false },
  }
}

export const tools = [
  tool(
    "plan",
    "Persist an explicitly requested ulw-plan review. Inspect first. For init supply live revision and previous round if present. For launch, receipt, interrupt and complete supply revision and round. Bind launch and fresh Codex worker id to receipt and complete. Interrupt only a launch with no receipt.",
    {
      action: oneOf("inspect", "init", "launch", "receipt", "complete", "interrupt"),
      plan: str("Plan slug under .oh-my-codex/plans without the .md suffix"),
      revision: str("Live SHA-256 from inspect"),
      round: str("Current round id"),
      launch: str("Launch id"),
      worker: str("Independent reviewer session id"),
      verdict: oneOf("approved", "changes_requested", "inconclusive"),
      result: str("Review observations and blockers"),
      continueAfterApproval: {
        type: "boolean",
        description: "After five rounds only, when the user explicitly requests another round",
      },
    },
    ["action", "plan"],
  ),
  tool(
    "loop",
    "Native ULW Loop toolkit for the current thread. Start with help or status. Supply operation and its fields together. Use checkpoint with printTemplate:true for the final native QA and gate review schema. JSON arguments are inline strings.",
    {
      operation: oneOf(...loopOperations),
      brief: str("Original user request with one goal per bullet"),
      codexGoalMode: oneOf("aggregate", "per_story"),
      force: bool,
      validationBatchesJson: str("Inline batches"),
      retryFailed: bool,
      goalId: str("Active goal id"),
      status: oneOf("complete", "failed", "blocked", "pass", "fail"),
      evidence: str("Observed result"),
      codexGoalJson: str("Actual host driver snapshot if available"),
      qualityGateJson: str("Completed gate as inline JSON"),
      printTemplate: bool,
      kind: str("Steering mutation from help"),
      source: oneOf("finding", "user_prompt_submit", "cli"),
      rationale: str("Why the goal changed"),
      criterionId: str("Criterion id"),
      scenario,
      expectedEvidence,
      userModel,
      title,
      objective,
      childGoals: { type: "array", items: object({ title, objective }, ["title", "objective"]) },
      revisedTitle: title,
      revisedObjective: objective,
      pendingOrder: many("Pending goal ids"),
      blockedReason: str("Concrete blocker"),
      idempotencyKey: str("Stable id for this mutation"),
      notes: str("Supplementary notes"),
      artifacts: many("Nonempty workspace files"),
      successCriteria: {
        type: "array",
        items: object({ scenario, expectedEvidence, userModel, essential: bool }, [
          "scenario",
          "expectedEvidence",
        ]),
      },
    },
    ["operation"],
  ),
  tool(
    "status",
    "List OMO plans, saved graphs and runs. Pass a key for ready and running tasks, or key and id for proofs and attempt history.",
    {
      key,
      id: str("Task id"),
      detail: oneOf("nodes", "ledger"),
      before: number("For ledger pages, copy ledgerPage.nextBefore to retrieve older entries"),
      limit: number("Return up to this many ledger events, newest page first (1–50)"),
    },
    [],
    true,
  ),
  tool(
    "workflow",
    "Start or manage a local OMO run. start needs nodes. execute reads .oh-my-codex/plans/<plan>.md. save stores a graph definition. run_saved requires a new key and template. retry requeues failed, blocked or interrupted work. amend adds directions for a pending task.",
    {
      action: oneOf(
        "start",
        "execute",
        "pause",
        "resume",
        "cancel",
        "add",
        "upgrade",
        "retry",
        "amend",
        "save",
        "run_saved",
        "sync",
      ),
      key,
      mode: oneOf("ulw", "loop", "graph"),
      name: str("Objective"),
      nodes: { type: "array", items: node },
      objective,
      tier: oneOf("light", "heavy"),
      tierReason: str("Why the tier applies. Heavy requires at least three criteria."),
      independentReview: {
        type: "boolean",
        description: "Require a separate gate reviewer for heavy written plans or an explicit strict review.",
      },
      id: str("Task for retry or amend"),
      reason: str("Retry, steering or pause reason"),
      plan: str("Plan filename without .md"),
      profile: oneOf("standard", "light"),
      template: str("Saved graph slug"),
      takeover: {
        type: "boolean",
        description: "Resume another thread's active run only after confirming the old lead has stopped.",
      },
    },
    ["action", "key"],
  ),
  tool(
    "task",
    "Claim ready OMO work for native Codex delegation, bind a worker, log a note or criterion observation, complete, fail or block. Only claim omits id and attempt. This tool never spawns agents itself.",
    {
      action: oneOf("claim", "assign", "note", "evidence", "complete", "fail", "block"),
      key,
      id: str("Task id"),
      attempt: number("Attempt returned by claim"),
      limit: number("Maximum tasks to claim, default 1"),
      worker: str("Codex agent id"),
      criterion: number("Criterion index starting at 1"),
      result: oneOf("pass", "fail", "blocked"),
      evidence: str("Exact observation, test outcome, note or blocker"),
      artifacts: many("Existing workspace-relative evidence files"),
      invocation: str("Literal real-surface command, action or payload"),
      surface: str("CLI, data, HTTP, browser, TUI or GUI"),
      cleanup: str("QA cleanup with read-back or why no resources were started"),
      reviewer: str("Independent gate reviewer id"),
      commands: many("Automated verification commands and results for a standard plan checkpoint"),
      adversarial: object(
        Object.fromEntries(probes.map((name) => [name, str("Observation or why this class does not apply")])),
        probes,
      ),
      failureClass: oneOf("product", "harness"),
      verdict: oneOf("confirmed", "false-positive", "needs-fix", "needs-human-review"),
      review: str("Independent verification result for plan completion"),
    },
    ["action", "key"],
  ),
  tool(
    "role",
    "Get an OMO role brief for Codex delegation. The model inherits from Codex. Use plan roles only for explicitly requested planning with a draft. Use [omo:role] or [omo:executor:category] at the start of the actual worker message to load its instructions through the hook. This tool only previews them.\n\n" +
      callerGuidance(),
    { role, category },
    ["role"],
    true,
  ),
  tool(
    "memory",
    "Search or manage project-scoped Markdown notes in private plugin data. Save only durable, non-sensitive facts. Forget removes a current note but preserves Git history.",
    {
      action: oneOf("list", "read", "remember", "forget", "history", "search"),
      key: str("Note slug"),
      text: str("Fact and verification context"),
      query: str("Search terms"),
    },
    ["action"],
  ),
  tool(
    "research",
    "Build an OMO claim ledger. Record claim, observe support and contradictions, review counter-search results, then audit citation coverage. Sources are supplied by the researcher.",
    {
      action: oneOf("claim", "observe", "review", "audit"),
      key,
      id: str("Claim id, required except for audit"),
      statement: str("Claim"),
      highRisk: bool,
      stance: oneOf("supports", "contradicts"),
      source: str("Source URL or file"),
      anchor: str("Locator within source"),
      group: str("Original, independent source group"),
      primary: bool,
      evidence: str("Observation"),
      counterSearch: str("Counter-search and result"),
      exception: str("Single-source justification"),
      resolution: str("Reasoned disposition of counterevidence"),
      withdrawn: bool,
      detail: bool,
    },
    ["action", "key"],
  ),
  ...languageTools,
]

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

export function invoke(ctx, name, args, signal) {
  const spec = tools.find((t) => t.name === name)
  check(spec, "Unknown OMO tool")
  validate(args, spec.inputSchema)
  if (name.startsWith("lsp_")) return language(ctx, name, args, signal)
  const settings = config(ctx?.root, ctx?.home, ctx?.model)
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
    return profile(args.role, args.category, settings.efforts, ctx?.model, settings.personas)
  }
  const execution = name === "omo_workflow" || name === "omo_task"
  const mutating =
    execution ||
    (name === "omo_plan" && args.action !== "inspect") ||
    (name === "omo_memory" && ["remember", "forget"].includes(args.action)) ||
    (name === "omo_research" && args.action !== "audit")
  check(!mutating || ctx.permission !== "plan", "OMO mutations are disabled in Codex Plan mode")
  check(
    !execution || !ctx.planOnly,
    "Planning only. Wait for the user to request implementation before executing tasks.",
  )
  switch (name) {
    case "omo_plan":
      return review(ctx, args)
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
          bindRun(ctx, result)
        } catch {
          result.warning = "Saved work but could not register automatic continuation."
        }
      }
      return result
    }
  }
}
