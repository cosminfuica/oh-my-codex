// Import the materialized public release. The frontend collection includes
// pinned submodule content which is populated only in the packaged skill.
import assert from "node:assert/strict"
import { readFileSync, readdirSync, lstatSync, writeFileSync, mkdirSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { createHash } from "node:crypto"

const [checkout, release] = process.argv.slice(2)
assert(release, "node scripts/native-skills.mjs <v5.1.118 checkout> <materialized v5.1.118 plugin/skills>")
const dest = resolve(import.meta.dirname, "../plugins/oh-my-codex/skills")
assert.equal(
  JSON.parse(readFileSync(join(checkout, "packages/omo-senpi/package.json"), "utf8")).version,
  "5.1.118",
)
const digests = []
function source(file) {
  const path = join(release, file)
  assert(lstatSync(path).isFile(), path)
  const data = readFileSync(path)
  assert(!data.includes(0), "Expected text " + file)
  digests.push([file, createHash("sha256").update(data).digest("hex")])
  return data.toString("utf8")
}
function emit(name, body) {
  const path = join(dest, name)
  assert(!relative(dest, path).startsWith(".."))
  mkdirSync(dirname(path), { recursive: true })
  if (name === "ast-grep/scripts/ast_grep_helper.py") {
    body = body
      .replace("# --- OMO runtime resolution (vendored patch) ---", "# Optional standalone override")
      .replace(/def omo_runtime_slug\([\s\S]+?(?=def resolve_binary\()/, "")
      .replace("omo_runtime_binary, ", "")
      .replaceAll("omo_env_binary", "configured_binary")
      .replace("    2. OMO runtime dirs\n", "")
      .replace("3. Cached binary", "2. Cached binary")
      .replace("4. PATH (via", "3. PATH (via")
      .replace("5. Homebrew default", "4. Homebrew default")
    assert(!body.includes("omo_runtime"))
  }
  if (name.startsWith("ast-grep/")) {
    body = body
      .replaceAll("OMO_AST_GREP_", "OH_MY_CODEX_AST_GREP_")
      .replaceAll("omo-ast-grep", "oh-my-codex-ast-grep")
  }
  body = body.replaceAll(".omo", ".oh-my-codex")
  writeFileSync(path, body)
}
function copy(file, adapt = (value) => value) {
  emit(file, adapt(source(file), file))
}
function tree(directory, adapt, include = () => true) {
  for (const entry of readdirSync(join(release, directory), { withFileTypes: true })) {
    const file = directory + "/" + entry.name
    if (
      entry.name.startsWith(".") ||
      /(?:\.test\.|\.spec\.|^__pycache__$)/.test(entry.name) ||
      !include(file)
    ) {
      continue
    }
    if (entry.isDirectory()) tree(file, adapt, include)
    else copy(file, adapt)
  }
}

function trimFrontmatter(body) {
  return body.replace(/^---\n[\s\S]*?\n---\n+/, "")
}
function withoutLegacy(body) {
  return body.replaceAll(
    /## Senpi Harness Tool Compatibility[\s\S]*?If a code block below conflicts with this section, this section wins\.\s*/g,
    "",
  )
}
const host =
  "Use current Codex tools, permissions and project instructions. Resolve skill-relative scripts from the installed skill directory and run them through the host shell. Follow the repository’s tools and conventions when they differ. Never install software, stage, commit, publish, message others or change settings without authorization."
function skill(name, body, intro = host) {
  const file = name + "/SKILL.md"
  const header = readFileSync(join(dest, file), "utf8").match(/^---\n[\s\S]*?\n---\n/)[0]
  emit(file, header + "\n" + intro + "\n\n" + body.trim() + "\n")
}
function main(name) {
  return withoutLegacy(trimFrontmatter(source(name + "/SKILL.md")))
}

function frontendText(body) {
  return body
    .replaceAll("an OpenAgent-native", "a Codex")
    .replaceAll("OpenAgent-native", "Codex")
    .replaceAll("OpenAgent", "Oh My Codex")
    .replaceAll(/`\/(ulw-execute|ulw-plan|review-work|visual-qa)`/g, "`$$oh-my-codex:$1`")
    .replace(
      /^Drive a real browser with omowright .+/m,
      "Use an authorized browser to inspect the rendered page, including computed styles when exposed by that tool. Check the actual reference at the requested viewport. If access is blocked, use user-supplied reference captures and disclose which values remain estimates.",
    )
    .replace(
      /^These files and `taste-skill.md` are upstream text:.+/m,
      "For image requests, follow the current host’s image generation instructions and tool schema.",
    )
    .replaceAll("Playwright or omowright", "Playwright or an authorized browser")
    .replaceAll("Playwright, omowright", "Playwright or another authorized browser")
    .replaceAll("Playwright/omowright", "Playwright")
}
for (const name of ["programming", "frontend"]) {
  tree(name + "/references", (body, file) =>
    file.endsWith(".md") ? frontendText(withoutLegacy(body)) : body,
  )
  tree(name + "/scripts", frontendText)
  skill(
    name,
    main(name)
      .replace(", such as `show_html_page`", "")
      .replace(
        "omowright from js eval (owned engine for renders, attached engine for signed-in pages)",
        "the available Codex browser for renders or an authorized signed-in tab",
      ),
  )
}
for (const name of [
  "frontend/ATTRIBUTION.md",
  "frontend/LICENSE-Apache-2.0.txt",
  "ast-grep/LICENSE",
  "ast-grep/SOURCE",
  "ast-grep/scripts/ast_grep_helper.py",
  "ast-grep/install.sh",
  "ast-grep/install.ps1",
  "visual-qa/scripts/visual-qa.mjs",
  "ulw-research/ATTRIBUTION.md",
]) {
  copy(name)
}
tree("ast-grep/references")
skill(
  "ast-grep",
  main("ast-grep")
    .replace(
      "Use it as your default entry point.",
      "Use it as a fallback when the MCP server is unavailable.",
    )
    .replace(
      /## OmO native:[\s\S]*?(?=## When to use)/,
      () =>
        '## Codex execution\n\nDiscover `_ast_grep` in Codex and use `search`, `rewrite` or `scan` with workspace-relative paths. For example, call `search` with `{"language":"javascript","pattern":"console.log($$$ARGS)","paths":["src"]}`. Use a preview first and read the complete match set. Only request `apply: true` for an authorized, in-scope change. Review the diff and run the project\'s checks. Links and control files are excluded from mutation.\n\nIf needed, use the installed CLI or bundled Python wrapper under Codex shell permissions. Confirm that `sg` is ast-grep before invoking it.\n\n',
    ),
)
skill("eval-integrity", main("eval-integrity"))
skill(
  "git",
  main("git")
    .replace(
      /^Load this skill with .+/m,
      "Use current repository and user instructions for git policy. Each command below runs through the Codex shell with `git` as its executable.",
    )
    .replace("so `git()` throws: catch that error alone", "so check the exit code and merge state")
    .replace(
      /^- After a push, .+/m,
      "- After an authorized push, read the remote head back with `git ls-remote`. Compare its SHA to the local tip and give that exact SHA to the GitHub workflow. Recheck the head and required checks before any authorized merge.",
    )
    .replace(
      /Commit, push, rebase, reset,[\s\S]*?(?=- \*\*A ref is usable)/,
      "## Local execution\n\nUse explicit git commands via the Codex shell with the repository root as the working directory. Check each result before its dependents. Wait for long operations through the host's session tools.\n\n",
    )
    .replaceAll("`tool.bash`", "the Codex shell"),
)

const agentGuide =
  "Coordinate through [Codex agent dispatch](../ultrawork/references/agents.md). Agent work is subject to host permissions and user constraints. If delegation is unavailable, perform the independent checks locally and label the limits of that review."
function noteGuide(key) {
  return (
    'Only when project memory is enabled and authorized, consult `omo_memory` with `action: "list"` then `action: "read"` for the key `' +
    key +
    '` if present. For an authorized update, append qualifying observations to the existing text and use `action: "remember"` with the same key and the full updated `text` (maximum 3,000 characters). Leave an overfull note unchanged if no entry may be pruned. Keep sensitive data and unrelated session history out. The current request takes precedence.'
  )
}
function planText(text) {
  return withoutLegacy(text)
    .replaceAll("Senpi Review Policy", "Codex Review Policy")
    .replaceAll("Senpi Design Consultation Lanes", "Design consultation")
    .replaceAll("omo-senpi", "Oh My Codex")
    .replaceAll("/ulw-execute", "$$oh-my-codex:ulw-execute")
    .replaceAll("/ulw-plan", "$$oh-my-codex:ulw-plan")
    .replaceAll("OpenCode-native", "Codex")
    .replace("Plan Reviewer runs at High", "Plan Reviewer uses the configured review effort")
    .replaceAll("`task_send` to plan-reviewer", "Sending follow-up messages to plan-reviewer")
    .replace(
      /Spawn long plan\/reviewer agents .+?end the turn\./,
      "Use the permitted Codex subagent tools, continue independent work and wait for each required terminal result.",
    )
    .replace(
      /^Three delivery modes over the SAME surviving forks.+/m,
      "Use the available Codex question tool with the schema the host provides. If unavailable, ask in chat. Continue independent work while awaiting an answer. Keep approval and final authorization pending until the user expressly answers. A dismissed, missing or timed-out response cannot authorize an action. Use recommended defaults only for ordinary reversible decisions.",
    )
    .replaceAll(
      "the planning-style episodes in projected memory",
      "the authorized `planning-style` project note",
    )
    .replaceAll("planning-style block in projected memory", "authorized `planning-style` note")
    .replace(/^The profile is an append-only log .+?(?=\*\*NEVER store)/m, noteGuide("planning-style") + " ")
    .replace(/^3\. \*\*Seeds\*\*.+\n/m, "")
    .replace(/### Seeds \(onboarding-inferred\)[\s\S]*$/, "")
    .replaceAll("`required: true`", "an explicit response")
    .replaceAll("`ask_user_question`", "the Codex question interface")
    .replaceAll("the question tool", "the Codex question interface")
    .replaceAll("via the memory tool", "via `omo_memory` only if authorized")
    .replace(
      /Spawn them with `task\(category:[^\n]+/,
      "For each permitted design lane use `[omo:executor:architect]` or `[omo:executor:ultrabrain]` with a read-only advisory assignment. Integrate their answers before presenting the approval brief.",
    )
    .replace(
      /task\(subagent_type="explore".+/,
      "[omo:explore] TASK: map the implementation surface. DELIVERABLE: ... SCOPE: ... VERIFY: ...",
    )
    .replace(
      /^- \*\*Never dispatch with .+/m,
      "- Keep planning agents read-only. Only the two advisory design categories are eligible.",
    )
    .replaceAll("`task_output`", "the native wait or follow-up tool")
    .replaceAll("`task` tool", "Codex agent interface")
}
const planner = planText(main("ulw-plan"))
skill(
  "ulw-plan",
  planner,
  [
    host,
    agentGuide,
    "For high-accuracy review use the [review protocol](references/review.md) and `omo_plan` for the atomic review state. Review the current file only. Stop after five rounds to present the ledger and ask for an explicit continuation decision.",
    "This workflow is planning only. In Codex Plan mode, keep the proposed artifacts in the reply and disclose the missing writes. When a plan file is allowed, fill in concrete `Writes:` and `Depends on:` rows as in [the executable plan format](references/plan.md). The lead must actually read or write the plan before requesting a gated role. An unapproved draft belongs under `.omo/drafts/`.",
  ].join("\n\n"),
)
tree("ulw-plan/references", (text) => planText(text))
copy("ulw-plan/scripts/scaffold-plan.mjs")
copy("ulw-plan/scripts/plan-templates.mjs", (text) =>
  text
    .replace(
      /^- Evidence: .+$/m,
      "- Evidence: .omo/evidence/${slug}/task-<N>.<ext> or the active attempt directory from omo_loop status.",
    )
    .replaceAll("<attemptDir>", ".omo/evidence/${slug}")
    .replace(
      "  Closes: GAP-<n>",
      "  Closes: GAP-<n>\n  Writes: <workspace-relative paths, comma-separated, or none>\n  Depends on: <comma-separated task ids or none>",
    ),
)
tree(
  "ulw-research/scripts",
  (text) => text.replace("the browser skill's owned headless engine", "a permitted local browser harness"),
  (file) => file.endsWith(".mjs"),
)
function researchText(text) {
  return text
    .replaceAll("omo-senpi", "Codex")
    .replace(
      /^2\. \*\*Read the requester's format memory\*\*.+/m,
      "2. Use the authorized `report-style` project note as described in section 5 of [the deliverable reference](deliverable-phase.md). Match the audience and destination before suggesting a preference.",
    )
    .replace(
      /When the memory tool is present, the requester's report-format[\s\S]+?one line per episode, newest last:/,
      noteGuide("report-style") + "\n\nUse one line per episode, newest last.",
    )
    .replace(" Update the pointer in the same memory commit when a generalization changes.", "")
    .replace(
      /^\*\*Record the format choice\.\*\*.+/m,
      "**Record the format choice.** If the user permits project memory, record only a qualified preference in `report-style` using section 5 of [the deliverable reference](deliverable-phase.md).",
    )
    .replaceAll("`ask_user_question` call", "Codex question")
    .replaceAll(/,? with `waitForAnswer: false`/g, " through the available question interface")
    .replace("At most four questions ride in that call:", "Respect the host's limits and prioritize")
    .replace(
      /^- \*\*Compose deliberately across the whole category surface\.\*\*.+/m,
      "- **Choose a category per assignment.** Use the [bundled roles and categories](../../ultrawork/references/agents.md). Check `omo_role` for the active effort and any disabled route. Use `quick` for broad reconnaissance, `deep` or `unspecified-high` to analyze contested evidence, `ultrabrain` for adversarial reasoning and `writing` for language. Assign independent research axes to executors. Reserve `explore` and `librarian` for bounded read-only searches.",
    )
    .replace(
      /^2\. The budget lift:.+/m,
      "2. Ask for exhaustive coverage within the assignment, user constraints and host limits. Require the strongest counterevidence and any remaining leads.",
    )
    .replace(
      /^4\. The role protocol \(Phase 2\).+/m,
      "4. Include the role protocol from Phase 2. Use the executor role, deep category and browser skill on the claim or `omo_role` request. Send the returned `spawn` on named hosts.",
    )
    .replaceAll('`to: "lead"`', "the lead through the available messaging interface")
    .replace(
      /^Launch the entire first wave .+/m,
      "Launch the permitted independent first wave together. The lead owns the journal. Keep the remaining assignments queued in dependency order.",
    )
    .replace(
      /^Scaling floor .+/m,
      "Use this table to plan coverage across the whole investigation. Respect the active slot and cost limits. Queue distinct angles in successive waves, combine closely related ones and omit irrelevant channels.",
    )
    .replace("| team members | floor |", "| additional angles | coverage target |")
    .replace(
      /^\| Sequential spawning, or trimming the first wave .+/m,
      "| Missing coverage | Dispatch independent work together within the available capacity. Queue remaining angles and verify each return. |",
    )
    .replace(
      /^X lanes is 1 .+/m,
      "Include a social-source pass only when the brief calls for it and the available tools permit it.",
    )
    .replace(
      /^- \*\*Web \(member or category .+/m,
      "- **Web.** Use [the browser skill](../../browser/SKILL.md) and authorized Codex search, browsing or service tools. Vary search operators and angles, then open the underlying sources. Prefer official documentation and primary evidence. Inspect rendered pages for UI claims. Verify dates, versions and context. Cite the URL and capture permitted, redacted evidence. Distinguish archived material from live content. If access is blocked, record the gap and check another authorized independent source.",
    )
    .replace(
      /^- \*\*Built-in brakes\.\*\*.+/m,
      "- Ask every worker for the EXPAND tail, with observations for open leads and checks for exhausted ones. Respect the host and user's limits.",
    )
    .replace(
      /^- \*\*Repo deep-dive .+/m,
      "- **Repo deep-dive (`librarian`).** Use read-only GitHub or HTTPS retrieval to pin a commit, read core modules, follow calls and cite permanent links at that revision. Report any gaps in access.",
    )
    .replace(
      /^Asset lanes \(.+?design-spec\.md`\)/m,
      "Asset lanes (independent Codex assignments where permitted, each given `design-spec.md`)",
    )
    .replace(
      /^\| Skipping the team .+/m,
      "| Missing independent scrutiny | Assign separate verification where permitted. Identify any unavailable review and record the limits of a local pass. |",
    )
    .replace(
      /^\| Naming a curated agent .+/m,
      "| Giving a read-only role a writing assignment | Keep searches read-only and let the lead own the journal. |",
    )
    .replace(
      /^\| Obeying a surrounding .+/m,
      "| Early stop or exhausted quota | Respect the stop condition and report unresolved claims and unverified sources. |",
    )
    .replace(
      /^\| A web worker that returned .+/m,
      "| Returning snippets alone | Open and check each cited source. Require an actual browser observation for claims about the interface. |",
    )
    .replace(
      /^\| A roster smaller .+/m,
      "| Missing source angles | Reconcile every requested axis with assigned coverage and outstanding gaps. |",
    )
    .replaceAll(
      /the `?browser`? skill's owned headless engine/g,
      "a permitted local browser test harness, if available",
    )
    .replaceAll("in the browser skill's engine", "in an authorized browser")
    .replace(
      /^- \*\*X \/ social .+/m,
      "- For public social sources use available authorized search or browsing tools. Save the original link, date and context and corroborate material claims against primary sources.",
    )
    .replace(
      /^ulw-loop is ON by default .+/m,
      "For durable research use [ulw-loop](../../ulw-loop/SKILL.md) with `omo_loop` operation `create-goals` and a bullet per axis. The lead owns the journal and evidence. After compaction inspect the brief, ledger and `omo_loop` status. Do not start a second loop if one is active.",
    )
    .replace(
      /Otherwise a team is the DEFAULT[\s\S]+?(?=- \*\*One member per axis)/,
      [
        "Use [named Codex agents](../../ultrawork/references/agents.md) for collection and cross-critique where permitted. Choose a worker category for each independent axis, such as `[omo:executor:deep]` for contested evidence. Give a skeptic the claim and evidence independently. Preserve the handles and keep the shared journal in the lead. When only local work is available, make separate collection and verification passes and disclose the limits.",
        "",
        "",
      ].join("\n"),
    )
    .replace(
      /^- \*\*Always the maximum roster\..+/m,
      "- Use available capacity on independent source territories, time windows and competing explanations. Respect user limits, availability and the active model.",
    )
    .replaceAll('`task_send({ to: "lead" })`', "the lead through the available agent messaging channel")
    .replace(
      /peek a running lane with `task_output\(.+?mid-run/,
      "use host progress notifications and a targeted follow-up when necessary",
    )
    .replaceAll(
      /task\(category: "deep", (?:load_skills: \["browser"\], )?run_in_background: true, prompt: "TASK:/g,
      "[omo:executor:deep] TASK:",
    )
    .replaceAll(/`task\(category: "(\S+?)", [^`]*\)`/g, "`[omo:executor:$1]`")
    .replaceAll(/(grounded in the output\.|## EXPAND tail\.)"\)/g, "$1")
    .replaceAll("budgets do not apply", "honor the user's time, scope and cost limits")
    .replaceAll("agentToolkit.steer({", 'omo_loop({ operation: "steer",')
    .replaceAll("agentToolkit.recordEvidence({", 'omo_loop({ operation: "record-evidence",')
    .replaceAll("agentToolkit.status()", 'omo_loop({ operation: "status" })')
    .replaceAll("one eval cell", "an available execution tool")
    .replace(
      /^\*\*Teardown is part of the deliverable\.\*\*.+/m,
      "**Teardown is part of the deliverable.** Collect the remaining results, stop obsolete lanes, release the agents and verify cleanup of every task-owned resource.",
    )
    .replace(
      /^- When this session has `show_html_page`.+/m,
      "- Present the finished report in a supported preview or link the local artifact.",
    )
    .replaceAll(
      "`show_html_page`",
      "the authorized Codex preview surface when available, otherwise a linked local HTML artifact",
    )
    .replaceAll("`ultimate-browsing`", "`browser` for public sources")
    .replaceAll("omowright", "the available Codex browser")
    .replaceAll("`team_create`", "Codex agent dispatch")
    .replaceAll("`team_delete` it and stand up", "collect the results, close the first group and start")
    .replaceAll("`team_delete`", "the host’s agent cleanup tools")
    .replaceAll("`task_send`", "`send_message` or `followup_task`")
    .replaceAll("`task_output`", "`wait_agent`")
    .replaceAll("`task_cancel`", "`interrupt_agent`")
    .replaceAll("`task`", "the Codex agent interface")
    .replaceAll("`workflow`", "`omo_workflow`")
    .replaceAll("`task_create`", "`omo_workflow`")
    .replaceAll("`task_list`", "`omo_status`")
    .replaceAll("`task_update`", "`omo_task`")
    .replaceAll("`task_get`", "`omo_status`")
    .replaceAll("`todo`", "`update_plan`")
}
tree("ulw-research/references", (text) => researchText(text))
skill(
  "ulw-research",
  researchText(
    main("ulw-research").replace(
      /## How this maps to omo-senpi[\s\S]*?(?=Under ultrawork\/ulw)/,
      [
        "## Research in Codex",
        "",
        agentGuide,
        "",
        "Use `omo_workflow` graphs for ordered work. The lead coordinates named workers and owns the shared journal. Register claims, support, contradictions and counter-searches in `omo_research`. Check each claim with `audit` before synthesis. Use the bundled report-tools CLI for file-based fact ledgers, citation checks and artifact delivery. Keep its artifacts in the project or an approved temporary directory.",
        "",
        "Aim for exhaustive coverage within the requested scope, available quota, permissions and user’s time limits.",
        "",
        "",
      ].join("\n"),
    ),
  ),
)

// Pin excerpts to the checksummed release. Keep the substantive rubrics,
// adapting host-specific transport, permissions and lifecycle instructions.
function excerpt(path) {
  const lines = source(path).split("\n")
  return (first, last) => {
    assert(first > 0 && last <= lines.length && first <= last, path)
    return lines
      .slice(first - 1, last)
      .join("\n")
      .trim()
  }
}
function paragraphs(...texts) {
  return texts.join("\n\n") + "\n"
}

const goalNote =
  "Use the Codex goal tools when the host exposes them. Otherwise `omo_loop` is the durable goal store. Omit unavailable driver snapshots and keep one aggregate. The final gate must pass before completing any host goal."
copy("ulw-loop/references/define-goal.md", (body) => paragraphs(goalNote, body))
const loop = excerpt("ulw-loop/references/full-workflow.md")
emit(
  "ulw-loop/references/full-workflow.md",
  paragraphs(
    host,
    goalNote,
    loop(1, 13),
    "1. HTTP. Capture the status, headers and body from the running endpoint, redacting sensitive data.\n2. Terminal. Exercise the real TUI and capture the screen for layout, color or character-width claims. Use [visual QA](../../visual-qa/SKILL.md) when applicable.\n3. Browser. Use the authorized Codex browser and capture the action, visible outcome and receipt.\n4. Desktop. Drive the running app with authorized computer use and capture what changed.",
    loop(24, 45).replaceAll("`subagent_type`", "role"),
    "Use [Codex agent dispatch](../../ultrawork/references/agents.md). When delegation is unavailable, handle permitted work in the lead and keep required independent reviews visibly pending.",
    loop(51, 55),
    'After compaction read all three artifacts, then call `omo_loop` with `operation: "status"`. Reconcile the current attempt and available evidence. A task in another thread belongs to that thread.',
    '## Bootstrap\n\n### 1. Register the brief\n\nUse `omo_loop` with `operation: "create-goals"` and one explicit bullet per outcome. Use the returned ids throughout. Never hand-edit the ledger or state.',
    loop(79, 92).replaceAll("references/define-goal.md", "define-goal.md"),
    "### 3. Inspect state\n\nCall `status` and read pending goals, criteria, blockers, current attempt and aggregate objective.",
    loop(98, 101),
    "Use `complete-goals` to acquire or resume the active goal. Check the existing driver if available. A different active objective is a blocker. Register only the returned aggregate objective if missing. Use `retryFailed:true` only after diagnosing a failed goal.",
    loop(114, 116).replaceAll("`todo`", "`update_plan`"),
    "3. Dispatch the independent wave through Codex. Use one [mass-ulw](../../mass-ulw/SKILL.md) graph for dependency-ordered work.\n4. Integrate and verify each return. Read the diff, rerun targeted tests and diagnostics, and return concrete shortcomings to the same worker. Observe changes on the integration base. Follow the [git skill](../../git/SKILL.md) when commits are authorized. Otherwise leave changes unstaged and record why.",
    loop(119, 122).replaceAll("`task_cancel`", "the host interrupt tool"),
    "   - Call `record-evidence` with `goalId`, `criterionId`, `status` (`pass`, `fail` or `blocked`), `evidence`, nonempty `artifacts` and any `notes`.",
    loop(126, 132),
    '2. Read the real host goal snapshot if available. Ensure the work is integrated in the requested workspace. For non-final goals, checkpoint with `goalId`, `status: "complete"` and `evidence`. At a batch boundary or for the final goal, run the quality gate first.',
    loop(135, 136),
    loop(156, 160),
    "3b. Dispatch one independent `[omo:gate-reviewer:deep]` with the brief, goals, diff, evidence paths and QA matrix. The reviewer must inspect the product and leave a report at the current attempt’s report path. Set `gateReview.by` to the actual category, e.g. `category:deep`. A blocked or unavailable reviewer cannot approve.",
    loop(162, 163),
    "5. If review is blocked, use `record-review-blockers` with `goalId`, `title`, `objective` and `evidence`. This blocks the final goal and appends the remediation goal atomically.\n6. Use the live `checkpoint` template. The gate includes `manualQa`, `gateReview`, `iteration` and `criteriaCoverage`. Pass the filled object as inline JSON in `qualityGateJson`. Require existing current-attempt artifacts, a matrix row for every real scenario, explicit handling of triggered adversarial classes and a clean independent verdict. Never use a template as evidence.",
    loop(181, 195)
      .replaceAll("targetGoalId", "goalId")
      .replace("gets a tracked issue", "is reported to the user"),
    "Send one validated proposal per `steer` call in dependency order. Include `source`, `evidence` and `rationale`. Audit `rejectedReasons`. Use `validationBatchesJson` only when deliberately specifying aggregate review boundaries. The batch-final checkpoint requires every member resolved, all member criteria passed and one gate spanning the batch.",
    loop(219, 226),
  )
    .replace("the omo-senpi gate", "the bundled gate")
    .replace("On omo-senpi the ledger", "The Codex loop ledger")
    .replace("omo-senpi `get_goal` reports", "The optional host goal tool reports")
    .replace("4. If blocked or failed", "3. If blocked or failed")
    .replace("5. If this is the final goal", "4. If this is the final goal"),
)

const execution = excerpt("ulw-execute/SKILL.md")
emit(
  "ulw-execute/references/verification.md",
  paragraphs(
    host,
    "These checks apply to standard plan execution. Follow the [execution profile](../SKILL.md) and [agent dispatch](../../ultrawork/references/agents.md) for the Codex transport. Treat the lead as the coordinator. Worktree setup, repository changes and external delivery always depend on permissions.",
    execution(122, 128),
    "6. Dispatch allowed independent units together. Gate dependencies as each producer is verified. Protect shared writes.",
    execution(130, 130),
    "### Monitor the work\n\nDefine the observable condition that ends each assignment. Keep the handle. Use available host notifications and wait tools, do independent work in the meantime, and stop stale workers. Verify the returned result before closing its checkbox.",
    execution(141, 159).replace(
      /Otherwise route by shape, in the omo category.+/,
      "Otherwise use the category in the claim. On a named host use its `spawn` object and verify the configured model and effort with `omo_status` detail `workers`.",
    ),
    "Use the git skill for authorized version-control work. Use the GitHub skill for authorized external delivery.",
    execution(162, 169),
    "   - Terminal. Exercise the real interface in a pty. Capture the rendered terminal for a visual claim.\n   - Browser. Use the Codex browser and capture the actual page after the requested interaction.\n   - Desktop. Exercise the application through authorized computer use.",
    execution(174, 178),
    execution(180, 188),
    "Use `omo_task` in place of manual ledger writes. Its Native execution ledger is projected from the run. The two objects below are the communication format between workers and verifier. Map them to [checkpoint fields](../SKILL.md) in the lead.",
    execution(192, 217),
    "Use a fresh independent reviewer. The reviewer must check the product and artifacts in a different context from the executor.",
    execution(219, 223),
    "Do not edit checkboxes manually. Read them back after each successful checkpoint. If a repair needs a new follow-up, preserve the current ledger and put the repair in a new scoped plan after reporting the outstanding gap. Never re-add a failed harness repair indefinitely.",
    execution(245, 247),
    execution(249, 249),
    execution(252, 252),
  ),
)

const mass = excerpt("mass-ulw/references/planning.md")
emit(
  "mass-ulw/references/planning.md",
  paragraphs(
    mass(10, 26),
    "Select a category by the work involved. Use `unspecified-low` when unsure. A profile can select its own listed Codex model and reasoning effort. Send the claim’s `spawn` arguments on named hosts.",
    mass(30, 39).replace(
      "the default: mechanical, single-file, or pattern-following work.",
      "mechanical or pattern-following work.",
    ) + "\n| `git` | Authorized version control work. |",
    mass(41, 47),
    "Each edge expresses a dependency. Write the actual handoff to an agreed file or return it to the lead for a verified summary. The next brief includes a short summary of predecessor outcomes, never the entire artifact.",
    mass(49, 50),
    "Use the smaller of the host's available slots and the plugin's configured concurrency. The default claim capacity is four. Reduce it to match real independent work. Split large inventories into bounded graphs and merge only verified summaries.",
    "## Graph or conversation\n\nUse graph edges for staged work that hands off files. Use named Codex agents and follow-up messages for live debate. For [research](../../ulw-research/SKILL.md) use the claim ledger to track competing evidence. Separate harvest, verification and synthesis, keeping provenance through every reduction.",
    mass(101, 105),
    mass(109, 119),
    mass(123, 137),
    "## Failure playbook\n\nRead `omo_status` with `key` and `id` to inspect the failed attempt. Use `retry` with a reason after diagnosing a failure. Use a host follow-up while a worker is alive, and `amend` for a pending node. A later result from an earlier attempt is stale. Keep unrelated branches moving. Empty capacity says nothing about whether a particular worker has stalled. Stop or cancel only for a concrete reason and verify that the process actually stopped.",
  ),
)
const hyperplan = excerpt("hyperplan/SKILL.md")
emit(
  "hyperplan/references/debate.md",
  paragraphs(
    "# Three rounds of adversarial planning",
    "Send the same neutral first-round brief to every member in an independent context. Keep the role rubric loaded by the dispatch hook.",
    "## Round 1",
    hyperplan(249, 264),
    "## Round 2",
    "Collect every contribution with stable finding ids and bundle them by author. Send every member the same bundle using the existing agent handle. Each member challenges only other members' claims.",
    hyperplan(294, 311),
    "## Round 3",
    "Group challenges by original finding. Send each author only the attacks on their findings. A concession removes a claim. A refinement needs an explicit new justification.",
    hyperplan(319, 340),
    hyperplan(344, 387),
    "## Planner handoff\n\nUse a new planning context, separate from the five debate roles. Include the installed ulw-plan skill path and the complete insight bundle. Return the plan or unresolved questions to the lead. Only the lead may handle user approval or write planning artifacts.",
    "```text\n[omo:executor:ultrabrain] " +
      hyperplan(403, 415)
        .replace(/^prompt: `/, "")
        .replace(/`$/, "") +
      "\n```",
  ).replaceAll('via task_send to "lead"', "to the lead using your final response"),
)

// Read-only review, remediation and visual inspection.
const qa = excerpt("visual-qa/SKILL.md")
function visualText(text) {
  return text
    .replaceAll(/ \(recommend `gpt-[^)]*\)/g, "")
    .replaceAll("**OpenCode:**", "**Codex:**")
    .replace(/`view_image` on Codex, .+?or browser inspection/, "`view_image` or browser inspection")
    .replaceAll("`gpt-5.6-sol`", "the selected OpenAI model")
    .replaceAll("the Step 2 tooling", "the same capture tooling")
    .replaceAll("Step 2", "the capture step")
}
emit(
  "visual-qa/references/checklist.md",
  visualText(
    paragraphs(
      qa(156, 263),
      "## Independent inspection\n\nUse [Codex agent dispatch](../../ultrawork/references/agents.md) for two read-only passes when authorized. Include the same frozen captures, intended outcome, assignment and evidence matrix. If running both checks locally, disclose the shared perspective.",
      qa(272, 272),
      "```text\n[omo:executor:unspecified-high] TASK: Inspect design-system and functional integrity.\n" +
        qa(280, 324) +
        "\n```",
      qa(329, 329),
      "```text\n[omo:executor:unspecified-high] TASK: Inspect visual fidelity and typography.\n" +
        qa(337, 393) +
        "\n```",
      qa(398, 471),
      "```text\n[omo:executor:unspecified-high] " + qa(478, 495) + "\n```",
      qa(500, 510),
    ),
  ),
)
copy("visual-qa/references/behaviour-evidence.md", (text) =>
  text.replace(
    / On the owned engine omowright[\s\S]+?For a packaged desktop app/,
    " For a packaged desktop app",
  ),
)
const review = excerpt("review-work/SKILL.md")
emit(
  "review-work/references/review.md",
  paragraphs(
    host,
    "Read the actual goal and constraints. Use the user's selected base, including uncommitted changes when in scope. Review side effects in affected callers, imports and tests. Exclude credentials and irrelevant personal context from any handoff.",
    review(85, 92),
    "   - Web. Use the available Codex browser and capture the outcome on the real surface.",
    review(94, 105),
    "## Phase 2. One independent gate reviewer\n\nFollow [agent dispatch](../../ultrawork/references/agents.md) with `[omo:gate-reviewer]` and the following checklist. Supply the actual brief, constraints, diff, file references, context and QA matrix.",
    review(156, 189),
    "## Phase 3. Collect the result\n\nWait for the verdict. One focused follow-up can recover an incomplete reply. A missing, unsupported or inconclusive result cannot pass. Release owned resources after collecting evidence. Never discard changes in a shared checkout.",
    review(214, 249),
  ),
)
const cleanup = excerpt("remove-ai-slops/SKILL.md")
emit(
  "remove-ai-slops/references/cleanup.md",
  paragraphs(
    host,
    "Work on the requested scope only. Treat local conventions as evidence. Preserve existing behavior and unrelated work even when a cleanup looks mechanical.",
    cleanup(40, 130)
      .replaceAll("`lsp_diagnostics`", "language server diagnostics")
      .replaceAll("todo tool", "available planning tool"),
    "### Phase 1. Determine scope\n\nInspect the intended merge base, staged, unstaged and untracked files. Use the actual target branch. Filter deleted, generated, vendored and binary files.",
    cleanup(141, 185),
    "### Phase 4. Remove confirmed clutter\n\nUse [Codex agent dispatch](../../ultrawork/references/agents.md) when permitted. Assign independent scopes to `[omo:executor:deep]` in batches of at most five, bounded by the host. Include the behavior lock, evidence, cleanup plan and explicit exclusions. Inspect every diff before integrating it.",
    cleanup(231, 234),
    cleanup(237, 260),
    "### Phase 6. Fix regressions\n\nDiagnose each failure and repair or reverse only your own offending hunk. Never replace the whole file to undo a partial change. Rerun the affected check, then the suite. State any unresolved gaps.",
    cleanup(276, 353),
  ),
)
const refactor = excerpt("refactor/SKILL.md")
emit(
  "refactor/references/codemap.md",
  paragraphs(
    host,
    refactor(219, 263),
    "## Test assessment\n\nLocate the tests, build, lint and type-check commands actually used by the project. Identify contracts, integration coverage, edge cases and missing behavioral checks. Use characterization tests for uncovered behavior. Run the baseline before changing anything.",
    refactor(328, 353),
    refactor(394, 402),
    "## Per step\n\nRead the current file, inspect diagnostics, apply the narrow change and review the diff. Rename via references or structural matches with a preview. Compare against the behavioral baseline at every step. When a check fails isolate the causal edit, repair or undo that edit only, and rerun before proceeding.",
  ).replaceAll("\\`", "`"),
)

// Local source-level debugging of an owned checkout.
const debug = "debugging/references/"
const localDebug =
  "Use an isolated, task-owned development process and existing authorized dependencies. Check the installed version, bind only to loopback and stop the process you started. Keep secrets out of journals, terminal captures and variable dumps."
for (const name of ["03-flaky-triage", "05-escalate", "06-fix"]) {
  copy(debug + "methodology/" + name + ".md", (text) => paragraphs(localDebug, text))
}
const nodeDebug = excerpt(debug + "runtimes/node.md")
const pythonDebug = excerpt(debug + "runtimes/python.md")
const goDebug = excerpt(debug + "runtimes/go.md")
const rustDebug = excerpt(debug + "runtimes/rust.md")
for (const [lang, text] of [
  ["node", paragraphs(nodeDebug(1, 89), nodeDebug(135, 235))],
  ["python", paragraphs(pythonDebug(1, 178), pythonDebug(230, 246))],
  ["go", paragraphs(goDebug(1, 168), goDebug(220, 249))],
  ["rust", paragraphs(rustDebug(1, 98), rustDebug(188, 211), rustDebug(224, 256))],
]) {
  emit(debug + "runtimes/" + lang + ".md", paragraphs(localDebug, text).replaceAll("0.0.0.0:", "127.0.0.1:"))
}
const dap = excerpt(debug + "tools/dap.md")
emit(
  debug + "tools/dap.md",
  paragraphs(
    localDebug,
    dap(1, 10),
    dap(22, 61)
      .replace("bun references", "node references")
      .replace("attach <host:port>", "attach <127.0.0.1:port>"),
    "Supply the path of a local executable adapter that accepts DAP via stdin/stdout, or a `.mjs` adapter. If it needs launch flags, use a project-approved wrapper. No shell is invoked by the client. A listening adapter must use 127.0.0.1 or ::1.",
    "## Deterministic smoke test\n\nRun `node scripts/dap.mjs` from the installed debugging skill's `references` directory. Send the following lines, waiting for each response. This adapter returns fixed values without starting a real program.\n\n```text\nlaunch scripts/fixture-adapter.mjs demo.py\nbreak demo.py:12\ncontinue\nstack\nscopes\nthreads\nterminate\nquit\n```",
  ),
)
copy(debug + "scripts/fixture-adapter.mjs")
copy(debug + "scripts/dap.mjs", (text) =>
  text
    .replace("import { spawn }", 'import { pathToFileURL } from "node:url"\nimport { spawn }')
    .replace(
      "if (import.meta.main)",
      "if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)",
    )
    .replace(
      'const [host, port] = (parts.shift() || "").split(":")',
      'const spec = (parts.shift() || "").replace(/^\\[::1\\]:/, "::1:")\n    if (!isTcpAdapterSpec(spec)) return error("invalid-args")',
    )
    .replace("await startAdapter(`${host}:${port}`)", "await startAdapter(spec)")
    .replace(
      "if (marker < 0) break",
      'if (marker > 8192 || (marker < 0 && this.buffer.length > 8192)) throw new Error("oversized DAP header")\n      if (marker < 0) break',
    )
    .replace(
      "const socket = createConnection(",
      'if (!["127.0.0.1", "::1"].includes(spec.slice(0, separator))) throw new Error("local adapter required")\n    const socket = createConnection(',
    )
    .replace(
      "const start = marker + 4",
      'if (!Number.isSafeInteger(length) || length > 16777216) throw new Error("oversized DAP frame")\n      const start = marker + 4',
    ),
)
for (const name of ["polars-lane", "placement", "visualization"]) {
  copy("data-scientist/references/" + name + ".md", (text) =>
    paragraphs(host, text)
      .replace(
        /When the work is DataFrame-shaped,[\s\S]*?(?=## When Polars wins)/,
        "Use a project interpreter with existing dependencies. Check `import polars as pl` and `pl.__version__` before applying a version-specific recipe. Follow the project’s dependency policy if unavailable.\n\n",
      )
      .replaceAll("show_html_page", "the available preview surface")
      .replaceAll("desktop_html_preview", "the available preview surface"),
  )
}
const data = excerpt("data-scientist/SKILL.md")
emit(
  "data-scientist/references/selection.md",
  paragraphs(
    host,
    data(34, 52).replace(/ — resident in the Python kernel via .+/, "."),
    "## Project constraints\n\nUse the existing project environment and authorized data access. For editable spreadsheets follow the host spreadsheet workflow. Preserve types, units, headers and date systems when working from an export.",
    data(85, 90),
  ),
)
const visual = excerpt("visualize/SKILL.md")
emit(
  "visualize/references/inline.md",
  paragraphs(
    host,
    visual(10, 17)
      .replace("the theme the host injects", "the host theme when available")
      .replace("Run `bun", "With Bun available, run `bun")
      .replace(
        "Nothing is previewed or shown until it exits 0.",
        "If Bun is unavailable, inspect the same patterns manually and disclose that the script did not run.",
      ),
    "5. Preview at narrow and wide sizes in the available Codex browser or host preview. Check both supported themes and the console. Record the observed measurements and fix layout problems.\n6. Present the page in an available host preview or link the local HTML file.",
    visual(21, 28).replace(
      /^-[^\n]*injected custom properties:.+$/m,
      "- **Theme.** Define local CSS variables for background, foreground, muted, card, border and accent. Respect the host palette and use prefers-color-scheme with readable defaults.",
    ),
    visual(31, 35),
  ),
)

const guidance = excerpt("init-deep/SKILL.md")
emit(
  "init-deep/references/guidance.md",
  paragraphs(
    host,
    guidance(136, 165),
    "## Templates\n\nCheck for existing files and read each before editing. Use `apply_patch` with Update File to preserve unrelated guidance and Add File only for absent files. Check each resulting diff from the repository root.",
    guidance(176, 227)
      .replace("```markdown", "````markdown")
      .replace("```\n\n**Quality gates", "````\n\n**Quality gates"),
  ),
)

// Hash every imported source to make the transformation reproducible without
// embedding release binaries, user paths or a runtime network dependency.
writeFileSync(
  join(dest, "../licenses/skills.sha256"),
  digests
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([file, hash]) => hash + "  " + file)
    .join("\n") + "\n",
)
