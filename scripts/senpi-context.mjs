import { createHash } from "node:crypto"

// Actual model-visible tools observed in OMO Native 5.1.132, --no-session,
// JSON print mode. Senpi renders different instructions when these change.
export const selectedTools = [
  "apply_patch",
  "bash_output",
  "create_goal",
  "eval",
  "kill_bash",
  "read",
  "request_user_input",
  "task",
  "task_output",
  "task_send",
  "todo",
  "tool_search",
  "update_goal",
  "web_search",
  "webfetch",
]
const childTools = [
  "find",
  "ls",
  "lsp_diagnostics",
  "lsp_find_references",
  "lsp_goto_definition",
  "lsp_symbols",
  "read",
]
export const workerTools = {
  advisory: [...childTools, "bash", "grep"],
  reviewer: [...childTools, "eval", "write"],
}

export const fingerprint = (text) => createHash("sha256").update(text.trim()).digest("hex")

// Independently pin every alternate template and the GPT-5 transition.
export const classicWorkers = [
  ["gpt-5.4", "deep", "deep-classic"],
  ["gpt-5.4", "ultrabrain", "ultrabrain-classic"],
  ["gpt-5.4", "unspecified-high", "unspecified-high-classic"],
  ["gpt-5.5", "deep", "deep"],
]

// Compare only the model-specific part. The live client inserts its tool
// guidelines mid-document for older presets. Do not lose later sections.
export function coreOf(text) {
  return text
    .split(/<workstation>|## File operations|The following skills provide/)[0]
    .replace(/## Tool Guidelines[\s\S]*?(?=## Hard Limits|$)/, "")
    .trim()
    .replaceAll(/\n{3,}/g, "\n\n")
}

export function taskManagementOf(text) {
  return text.match(/<Task_Management>[\s\S]*?<\/Task_Management>/)?.[0] ?? ""
}

export function codexCore(core, taskManagement = "") {
  return [core, taskManagement]
    .filter(Boolean)
    .join("\n\n")
    .replace(/^(This is|You are) OmO,/, "$1 Codex,")
    .replaceAll("the todo tool", "the `update_plan` tool")
    .replaceAll("`todo`", "`update_plan`")
    .replace(
      "End the turn earlier only to wait for a pending result that will wake you, or in the cases",
      "Use the host’s wait tools to collect pending results before finishing. End the turn earlier only in the cases",
    )
    .replace(
      /Start a long run \(a build, a test suite, a deploy\).+/,
      "Start a long run (a build, a test suite, an authorized deploy) in the background when supported. Keep the handle and work on what does not need it. When every remaining step requires a pending result, wait using the host's session or agent tools and collect the result before finishing.",
    )
    .replace(
      /## Asynchronous Work[\s\S]+?(?=## Scope and Recovery)/,
      [
        "## Asynchronous Work",
        "",
        "Start independent long tasks in the background when supported. Keep the handle and work on everything that does not need the result. Block only on a result needed for the next step or on an action you must watch. Use the host’s wait or session tools to collect the result before finishing. Steer, read or stop a running session or child through its handle instead of launching a duplicate. Avoid repeated polling.",
        "",
        "",
      ].join("\n"),
    )
    .replace(
      /Authorization lasts the session; .+?Memory holds what this user told earlier sessions:/,
      "Honor existing permissions for the session. Ask through the available question interface only for an answer that changes the outcome. Continue independent work. Wait for required decisions or permissions before dependent actions. When authorized memory is available,",
    )
    .replace("in one `eval` js cell", "together using the available Codex tools")
    .replace(
      "Default to js on Bun; reach for Bun builtins before adding a dependency. Skip the cell",
      "Use the project runtime and existing dependencies. Skip batching",
    )
    .replaceAll(
      "When `eval` is available, its Tool Guidelines are binding for multi-call work:",
      "When batching is supported, follow the host's tool guidelines:",
    )
    .replaceAll("go into one cell together", "run together where permitted")
    .replaceAll(
      "through request_user_input when it is available",
      "through the host question interface when available",
    )
}

// Conversion rules used both for the static source templates and independently
// captured model requests. Only the maintainer tools need these transformations.
export function codexAgent(persona) {
  return persona
    .replaceAll(".omo", ".oh-my-codex")
    .replace(
      /### 1\. Intent Analysis[\s\S]*?<\/analysis>/,
      "### 1. Intent (Required)\nBefore searching, identify the literal request, the actual need and the observable result that lets the caller proceed. State the task briefly.",
    )
    .replace(/^For X\/Twitter[^\n]+\n\n/m, "")
    .replace("${new Date().getFullYear()}", "{{year}}")
    .replace(
      /- bash is not a general shell[^\n]*[\s\S]+?(?=## )/,
      "- Use the host’s read-only web and GitHub search capabilities for remote research. Restrict command-line retrieval to read-only gh queries and HTTPS GET. No cloning, uploads or filesystem writes. State any retrieval limit.\n\n",
    )
    .replace(
      /use the structured read-only bash broker[^\n]+/,
      "use approved read-only GitHub or HTTPS retrieval requests.",
    )
    .replaceAll("Structured read-only `bash`", "Read-only shell queries")
    .replace(/^When the session routes bash through eval[^\n]+\n\n/m, "")
    .replace(
      /Write your report artifact to ([^,]+), where you read .*?\. (Include |The report must)/,
      "Write your report artifact to $1 in the assigned evidence directory. If no path is assigned or writes are unavailable, return the report inline for the lead to save. $2",
    )
    .replace(
      /Write artifacts under the current attempt directory: .*? Write the QA matrix/,
      "Write artifacts in the assigned evidence directory. Write the QA matrix",
    )
}

export function codexCategory(raw) {
  return raw
    .replaceAll(".omo", ".oh-my-codex")
    .replace(
      "Fan out explore and librarian subagents in parallel when that surface is wider than one read wave covers.",
      "When the surface is wider than one read wave covers, request independent exploration and library research from the lead.",
    )
}

export function codexDirective(raw) {
  return raw
    .replaceAll(".omo", ".oh-my-codex")
    .replace(
      /The user typed ulw .+/,
      "Ultrawork calls for thorough context gathering before planning, reading each relevant skill, fine-grained task tracking, and independently verifiable increments. It adds a registered goal, a durable notepad, real-surface evidence, cleanup and a review gate. Keep Codex's permissions, host instructions, user scope and approval requirements throughout.",
    )
    .replaceAll("`todo`", "`update_plan`")
    .replace(
      /Run `NOTE=.+?and state the path\./,
      "Use the run ledger (append entries with `omo_task` action `note`, read with `omo_status` detail `ledger`) or create a private temporary Markdown file and state the path.",
    )
    .replace(
      "Consult memory before asking the user. Save durable",
      "Consult authorized project memory before asking the user. If memory is enabled and authorized, save non-sensitive durable",
    )
    .replace(
      "register the goal with `create_goal`, passing only `objective`.",
      "register the goal in `omo_workflow` action `start`, mode `ulw`. Use the contract in the ultrawork skill’s `references/runs.md`. Set `objective`, `tier`, `tierReason`, and the task criteria.",
    )
    .replace("an eval cell", "an available execution tool")
    .replace(
      /- Browser: drive the real page .+? Keep the action log/,
      "- Browser: drive the real page with the available Codex browser surface, using the user’s authorized signed-in tab for pages that need it. Keep the action log",
    )
    .replace(
      "run the browser skill's onboarding and relay its one human step",
      "identify the missing browser attachment and follow the host's supported connection flow",
    )
    .replace("When the attached engine is missing", "When browser access is missing")
    .replace(
      'start a reviewer through `task` with `subagent_type: "omo-native-gate-reviewer"` and a self-contained assignment:',
      'claim the final unit before dispatch. When permitted, request `omo_role` with role `gate-reviewer`, a unique task_name suffix and the task. On named Codex hosts use its returned `spawn` with `fork_turns: "none"`, then check `omo_status` detail `workers` for the confirmed delivery. On UUID hosts use `fork_context: false` with the prefix `[omo:gate-reviewer]`. Give it a self-contained assignment covering',
    )
    .replace(
      "Any other child's brief opens with `TASK:`",
      "For other named children use the `spawn` object from an assignment or `omo_role`. A message marker alone can be unreadable on desktop. On UUID hosts start with the appropriate `[omo:role]` marker. The brief opens with `TASK:`",
    )
    .replace(
      "Check each concern yourself.",
      "If independent review is unavailable, state that gate as unmet. Check each concern yourself.",
    )
    .replace("through the question tool", "through the available question interface")
    .replace(
      /Typing ulw is the user's explicit, standing request for commits: one/,
      "Only commit when the user has authorized it. When authorized, make one",
    )
    .replace(
      "When the user has forbidden commits in this session, stage the change and draft the message.",
      "Without authorization leave the changes unstaged and report their verification.",
    )
    .replace(
      "or filed as an issue with its reproduction",
      "or, if authorized, filed as an issue with its reproduction",
    )
}
