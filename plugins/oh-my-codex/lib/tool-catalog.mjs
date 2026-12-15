import { loopOperations } from "./loop.mjs"
import { languageTools } from "./mcp/lsp.mjs"
import { probes } from "./execution.mjs"
import { categories, categoryAliases, roles } from "./roles.mjs"
import { grades } from "./routing.mjs"

const str = (description) => ({ type: "string", description })
const many = (description) => ({ type: "array", description, items: { type: "string" } })
const oneOf = (...values) => ({ type: "string", enum: values })
const bool = { type: "boolean" }
const number = (description) => ({ type: "integer", minimum: 1, description })
const key = str("Unique project run slug. Reuse for the same work only.")
const role = str("Built-in or personal role. Built-ins include " + Object.keys(roles).join(", "))
const category = oneOf(...Object.keys(categories), ...Object.keys(categoryAliases))
const overrides = { model: str("Optional listed Codex GPT model id"), reasoning_effort: oneOf(...grades) }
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
    ...overrides,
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
    "List OMO plans, graphs and runs. Use detail workers without key for this thread's launch handles, prompt delivery receipts, models and requested efforts. Use key and id for task proofs.",
    {
      key,
      id: str("Task id"),
      detail: oneOf("nodes", "ledger", "workers"),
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
    "Preview a specialist. Pass task_name (a unique suffix) and task for ready-to-use spawn arguments. Send the returned spawn object unchanged on named Codex hosts. Verify with omo_status detail workers. Use quick for mechanical edits, unspecified-low when unsure, unspecified-high for broad changes, deep for tracing one mechanism, ultrabrain for hard reasoning. Plan roles require user-requested planning and an observed draft. This tool does not launch a child.",
    {
      role,
      category,
      ...overrides,
      task_name: str("Unique lowercase suffix for a fresh named worker"),
      task: str("One self-contained assignment"),
      skills: many("Optional bundled skills to include in spawn.message"),
    },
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
