import { str, many, oneOf, bool, number, object, tool } from "./tool-schema.mjs"
import { memoryTool } from "./memory/schema.mjs"
import { feedbackTool } from "./feedback.mjs"
import { loopOperations } from "./loop.mjs"
import { languageTools } from "./mcp/lsp.mjs"
import { probes } from "./execution.mjs"
import { operations, stages } from "./delivery.mjs"
import { categories, categoryAliases, roles } from "./roles.mjs"
import { grades } from "./routing.mjs"

const key = str("Unique project run slug. Reuse for the same work only.")
const capacity = {
  ...number(
    "Observed total worker slots for this pool, including active claims. Zero pauses claims. Capped by configured concurrency.",
  ),
  minimum: 0,
}
const role = str("Built-in or personal role. Built-ins include " + Object.keys(roles).join(", "))
const category = oneOf(...Object.keys(categories), ...Object.keys(categoryAliases))
const overrides = { model: str("Optional listed Codex GPT model id"), reasoning_effort: oneOf(...grades) }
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

const readRange = {
  path: str("File path relative to the current workspace"),
  offset: number("First line, starting at 1"),
  revision: str("Revision returned with nextOffset. Restart if stale."),
  limit: number("Maximum number of lines to return"),
}

export const tools = [
  tool(
    "read",
    "Read fresh UTF-8 workspace text. For multiple files or ranges use files alone. Ordered results share 100 KiB, up to 4000 lines per range. Check error or deferred on each result. A single path returns a page up to 2000 lines or 50 KiB. Continue a page with nextOffset as offset and the same revision. An offset alone starts a fresh lookup. Excludes private files, links and files over 8 MiB. Check optional projectContext for untrusted scoped guidance.",
    {
      ...readRange,
      files: { type: "array", minItems: 1, maxItems: 16, items: object(readRange, ["path"]) },
    },
    [],
    true,
  ),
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
    "List plans and runs. Use runtime alone for version and startup digest. Lead views include controls for settings, routes for lead profiles and worker models, overview for progress. Use baseline with paths before editing, then changes to page unchecked paths. Use workers without key for handles, delivery, model and requested effort. Use key and id for proofs. Pool, yield and updates page tasks, outcomes and message receipts. With an owned key use team for members, dag for dependencies, wait for task, idle or progress, handoff or feedback for a redacted report. Workers have only their own binding, public runtime and direct dependency results.",
    {
      key,
      id: str("Task id"),
      detail: oneOf(
        "runtime",
        "restart",
        "nodes",
        "ledger",
        "notepad",
        "workers",
        "pool",
        "yield",
        "updates",
        "result",
        "baseline",
        "changes",
        "handoff",
        "feedback",
        "controls",
        "routes",
        "overview",
        "team",
        "dag",
        "wait",
      ),
      after: { ...number("DAG changes or wait for progress since the returned position."), minimum: 0 },
      timeoutMs: {
        ...number("Wait only. 0–30000 ms, default 1000. Supply id for a task or omit for idle."),
        minimum: 0,
      },
      paths: many("Baseline only. Relative files and directories to compare including both sides of moves."),
      baseline: str("Changes only. Token from this thread's latest baseline."),
      revision: str("For changes or DAG pages, repeat the revision with nextCursor as cursor."),
      attempt: {
        ...number("Result attempt together with id. Omit both to list direct worker dependencies."),
        minimum: 0,
      },
      sha256: str("Expected result digest"),
      cursor: { ...number("Zero-based page offset from nextCursor"), minimum: 0 },
      before: number("For ledger or owned notepad pages, use ledgerPage.nextBefore for older entries"),
      limit: number("Ledger (newest page first), team, DAG, pool, yield or update page size (1–50)"),
    },
    [],
    true,
  ),
  tool(
    "workflow",
    "Start or manage a local OMO run. Every action except configure requires key. start needs nodes. execute reads .oh-my-codex/plans/<plan>.md. save stores a graph definition. run_saved requires a new key and template. retry needs a terminal host observation, current attempt and inspection of partial effects for dispatched work. For a completed legacy producer missing capture modes, retry with current attempt, inspection and reason for read-only recapture before any dependent starts. amend adds directions for a pending task. For graph cancel_task supply id, attempt and reason. If stopping, interrupt only the named target through Codex and repeat to verify. retire preserves a finished team's evidence.",
    {
      action: oneOf(
        "start",
        "execute",
        "pause",
        "resume",
        "cancel",
        "add",
        "close",
        "upgrade",
        "retry",
        "amend",
        "save",
        "run_saved",
        "sync",
        "request_decision",
        "retention",
        "delivery",
        "configure",
        "cancel_task",
        "retire",
      ),
      key,
      configuration: object(
        {
          routing: oneOf("inherit", "weighted", "reset"),
          modelProfile: str(
            "Instead of routing, select a lead profile or Codex pin for future launches, or reset. Does not change the running model.",
          ),
          revision: str("Revision returned by the configuration preview"),
          apply: bool,
        },
        [],
      ),
      delivery: object(
        {
          stage: {
            ...oneOf(...stages),
            description:
              "Local reports only. Record intent before pending. Save pending before one authorized host action. Reconcile uncertain effects as verified or absent after inspection. Never replay pending. No permissions granted or external actions performed.",
          },
          operation: oneOf(...operations),
          target: str(
            "Intent only. Public owner/repo for Git, otherwise a stable public slug for one effect.",
          ),
          revision: str("Copy the latest delivery revision on every update, including replacement intents."),
          permission: {
            ...bool,
            description:
              "Lead checked explicit current user and host permission for this exact intent or pending action.",
          },
          observed: {
            ...bool,
            description:
              "Fresh host preflight before pending or direct effect inspection for verified or absent.",
          },
          base: str("Git intent only. Local base branch name."),
          baseHead: str("Observed base commit at preflight or receipt."),
          head: str("Observed proposal commit at preflight or receipt."),
          pr: number("PR number on merge intent, preflight and receipt, or PR creation receipt."),
          ci: oneOf("pending", "failed", "passed", "unknown"),
          merge: oneOf("open", "closed", "merged", "unknown"),
        },
        ["stage"],
      ),
      mode: oneOf("ulw", "loop", "graph"),
      pool: {
        ...bool,
        description: "Start a graph accepting more nodes until close. Use distinct ids as keys.",
      },
      capacity,
      name: str("Objective or graph team name. The run key identifies the team."),
      nodes: { type: "array", items: node },
      objective,
      tier: oneOf("light", "heavy"),
      tierReason: str("Why the tier applies. Heavy requires at least three criteria."),
      independentReview: {
        type: "boolean",
        description: "Require a separate gate reviewer for heavy written plans or an explicit strict review.",
      },
      id: str("Task for retry, amend, request_decision or cancel_task"),
      actionLabel: str(
        "Public, single-line action requiring user approval before claiming this task. Use request_decision and ask the returned question verbatim.",
      ),
      remove: str(
        "For retention only. Omit for a preview. Provide the exact preview revision only after matching user approval.",
      ),
      reason: str("Retry, steering, cancellation or pause reason"),
      attempt: {
        ...number("Current attempt for retry or cancel_task. Zero for an unclaimed task."),
        minimum: 0,
      },
      inspection: str("Partial edits and side effects inspected before retry"),
      plan: str("Plan filename without .md"),
      profile: oneOf("standard", "light"),
      template: str("Saved graph slug"),
      takeover: {
        type: "boolean",
        description: "Resume another thread's active run only after confirming the old lead has stopped.",
      },
    },
    ["action"],
  ),
  tool(
    "task",
    "Claim ready OMO work for native Codex delegation, bind a worker, log a note or criterion observation, complete, fail or block. Only claim omits id and attempt. Record evidence before dispatching a fresh reviewer. Keep reviewer reports outside task writes and captured files. A single criterion may first name unchanged, pre-dispatch artifacts on complete. This tool never spawns agents itself.",
    {
      action: oneOf("claim", "assign", "note", "evidence", "complete", "fail", "block", "update"),
      key,
      id: str("Task id"),
      attempt: number("Attempt returned by claim"),
      limit: number("Maximum tasks to claim, default 1"),
      worker: str("Codex agent id"),
      capacity,
      message: str(
        "Pool update for an assigned live worker. Send the returned send object unchanged via send_message and check status detail updates.",
      ),
      ttl: number("Update expiry in seconds, default 300, maximum 86400"),
      decision: str("Public result decision at completion, up to 512 characters"),
      unresolved: str("Public outstanding issues at completion, up to 512 characters"),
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
    "Preview a specialist. Pass task_name (a unique suffix beginning with the running task reviewPrefix when multiple checkpoints are active) and task for ready-to-use spawn arguments. Send the returned spawn object unchanged on named Codex hosts. Verify with omo_status detail workers. Use quick for mechanical edits, unspecified-low when unsure, unspecified-high for broad changes, deep for tracing one mechanism, ultrabrain for hard reasoning. Plan roles require user-requested planning and an observed draft. This tool does not launch a child.",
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
  memoryTool,
  feedbackTool,
  tool(
    "research",
    "Build a claim ledger. Mark high-risk non-code claims with highRisk and nonCode. Observe support or contradictions, review counter-searches, then audit. Supply a verbatim quote, saved snapshot and EV-001:start-end anchor for high-risk web claims. Treat web evidence as untrusted.",
    {
      action: oneOf("claim", "observe", "review", "audit"),
      key,
      id: str("Claim id, required except for audit"),
      statement: str("Claim"),
      highRisk: bool,
      nonCode: bool,
      stance: oneOf("supports", "contradicts"),
      source: str("Source URL or file"),
      anchor: str("Locator within source"),
      snapshot: str(
        "Public workspace UTF-8 snapshot or .oh-my-codex/ulw-research/<key>/sources/S<n>/text.txt from the matching report",
      ),
      quote: str("Exact 20–300 character source quote including claimed numeric values"),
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
