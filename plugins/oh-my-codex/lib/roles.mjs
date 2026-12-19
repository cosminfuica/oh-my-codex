import { check } from "./storage.mjs"
import { calibration, categoryPrompt, rolePrompt } from "./prompts.mjs"
import { resolveSkills } from "./skills.mjs"
import { resolveRouting } from "./routing.mjs"
import { leadProfiles } from "./model-profiles.mjs"
import { launchArgs, taskSuffix } from "./dispatch-name.mjs"
import { buildSubagentPrompt, dependencyBrief, readGuidance } from "./handoffs.mjs"

// OMO Native 5.1.118 retired the low/high split. Accept old plans and
// configuration, but dispatch the single current category in both cases.
export const categoryAliases = { "deep-low": "deep", "deep-high": "deep" }

export const categories = {
  quick: ["low", "Follow a proven local pattern for a mechanical change. Run the smallest decisive check."],
  "unspecified-low": ["medium", "Handle a small, bounded request. Identify the risky edge before editing."],
  "unspecified-high": ["medium", "Trace the integration points and test both ends of a multi-file change."],
  deep: [
    "medium",
    "Reproduce first, trace the causal chain across modules and disprove a plausible alternative.",
  ],
  ultrabrain: [
    "max",
    "Work through invariants and counterexamples before choosing the algorithm. Test its limits.",
  ],
  architect: ["xhigh", "Map boundaries, failure modes, migration costs and the smallest reversible design."],
  artistry: ["max", "Explore materially different approaches, test constraints and explain the selection."],
  "visual-engineering": [
    "low",
    "Inspect the live surface at representative sizes and states, then fix fidelity and accessibility.",
  ],
  writing: [
    "low",
    "Use the audience's vocabulary. Check each concrete example and preserve the author's voice.",
  ],
  git: [
    "medium",
    "Inspect status, staged changes and local history. Keep unrelated work out of the selected change.",
  ],
}

const inspect = "Work read-only. Report findings with paths, line numbers or source URLs. Do not edit files."
export const roles = {
  explore: [
    "quick",
    `${inspect} Trace entry points through the implementation and tests. Name the smallest change surface and remaining unknowns.`,
  ],
  librarian: [
    "unspecified-low",
    `${inspect} Check the installed version, primary documentation and upstream source. Separate observed behavior from assumptions.`,
  ],
  "plan-consultant": [
    "architect",
    `${inspect} Compare the requested outcome with the draft plan. Identify missing decisions, dependencies, scope creep and measurable acceptance criteria.`,
  ],
  "plan-reviewer": [
    "deep",
    `${inspect} Review one plan file for executability, references, coverage and QA scenarios.`,
  ],
  "gate-reviewer": [
    "deep",
    "Independently verify the result against the user’s goal, diff and current artifacts.",
  ],
  "code-reviewer": [
    "unspecified-high",
    "Review correctness, regression risk, maintenance, coverage and test integrity.",
  ],
  "qa-executor": ["deep", "Run real-surface scenarios and record a manual QA matrix with artifact paths."],
  executor: [
    "unspecified-low",
    "Own only the assigned writes. Preserve other edits, implement the smallest complete change, run tests and exercise the real surface. Return changed files, observations, cleanup and gaps.",
  ],
  qa: [
    "unspecified-high",
    "Exercise real entry points and edge cases using disposable fixtures. Record commands, observed output and cleanup. Do not change product files or weaken checks.",
  ],
  architect: ["ultrabrain", `${inspect} Evaluate coupling, interfaces and system boundaries.`],
  skeptic: [
    "unspecified-low",
    `${inspect} Find the strongest counterexample to the leading proposal. Name the observation that would overturn your objection.`,
  ],
  researcher: ["deep", `${inspect} Challenge the evidence behind every assumption.`],
  validator: [
    "unspecified-high",
    `${inspect} Verify disputed assumptions with concrete probes. List evidence, uncertainty and exact reproduction steps.`,
  ],
  creative: [
    "artistry",
    `${inspect} Find a simpler alternative by removing an assumed constraint. Show how to test whether it is genuinely optional.`,
  ],
}

const debate = new Set(["architect", "skeptic", "validator", "researcher", "creative"])
const readOnly = new Set([...debate, "plan-consultant", "plan-reviewer", "explore", "librarian"])
export const verifierRoles = new Set(["gate-reviewer", "code-reviewer", "qa-executor", "qa"])
// Keep the first OpenAI grade when available, the Native max grade for
// the consultant and the final reviewer's explicit high override.
const nativeEffort = new Map([
  ["explore", "low"],
  ["librarian", "low"],
  ["plan-consultant", "max"],
  ["plan-reviewer", "xhigh"],
  ["gate-reviewer", "high"],
])

function underlying(role, personas) {
  if (Object.hasOwn(roles, role)) return role
  const source = Object.hasOwn(personas?.agents ?? {}, role) && personas.agents[role].extends
  check(source && Object.hasOwn(roles, source), "Invalid OMO role. Check your personal agent definitions.")
  return source
}

export function profile(role = "executor", category, efforts, model, personas) {
  const template = underlying(role, personas)
  const [preferred, instructions] = roles[template]
  category ??= preferred
  if (Object.hasOwn(categoryAliases, category)) category = categoryAliases[category]
  check(Object.hasOwn(categories, category), `Unknown category: ${category}`)
  const [standard, guidance] = categories[category]
  const agent = personas?.agents[role]
  const lane = personas?.categories[category]
  check(
    !agent?.disable && !lane?.disable && !personas?.agents[template]?.disable,
    "This OMO agent or category is disabled in the user configuration",
  )
  const requested =
    efforts?.agents[role] ?? nativeEffort.get(role) ?? efforts?.categories[category] ?? standard
  const supportsMax = /(?:^|\/)gpt-(?:6(?:[.-]|$)|5\.6-luna\b)/i.test(model ?? "")
  const effort = requested === "max" && !supportsMax ? "xhigh" : requested
  // Named native agents keep their own persona. Category-only jobs and the
  // five Hyperplan lanes also receive the model-specific category appendix.
  const base =
    agent?.prompt ??
    (template === "executor" ? instructions : rolePrompt(template === "qa" ? "qa-executor" : template))
  const categorized = template === "executor" || debate.has(template)
  const body = [
    agent?.prompt_append ? base + "\n" + agent.prompt_append : base,
    categorized && (category === "git" ? guidance : categoryPrompt(category, model)),
    categorized && lane?.prompt_append,
    readOnly.has(template) && "Advisory only. Work read-only. Report findings to the lead.",
    verifierRoles.has(template) &&
      "Start your final reply with APPROVE or REJECT on its own line. Approve only after independently verifying all required checks. Give evidence and any blockers below.",
    template !== "plan-reviewer" && readGuidance,
    "Do the assigned unit yourself. Respect the assigned scope, Codex permissions and current user constraints. Leave further delegation and shared workflow state to the lead.",
  ]
    .filter(Boolean)
    .join("\n\n")
  return {
    role,
    template,
    agent: "omo-" + role,
    category,
    effort,
    readOnly: readOnly.has(template),
    kind: categorized ? "category" : readOnly.has(template) ? "advisory" : "reviewer",
    marker: `[omo:${role}:${category}]`,
    instructions: body,
  }
}

// Resolve model and effort before rendering. The same selection feeds previews,
// claims and actual spawns, including the model-dependent category template.
export function workerProfile(request, settings, parent) {
  const role = request.role ?? "executor"
  const template = underlying(role, settings.personas)
  const raw = request.category ?? roles[template][0]
  const category = Object.hasOwn(categoryAliases, raw) ? categoryAliases[raw] : raw
  check(Object.hasOwn(categories, category), "Unknown OMO category")
  const route = resolveRouting(request, settings, {
    role,
    category,
    parent,
    native: nativeEffort.get(template),
    standard: categories[category][0],
  })
  const p = profile(role, category, undefined, route.model, settings.personas)
  return { ...p, ...route }
}

// Use the dispatch resolver without exposing personal prompts or granting a review.
export function routes(settings, parent) {
  function preview(request) {
    try {
      const { routing } = workerProfile(request, settings, parent)
      return routing
    } catch (error) {
      return { unavailable: error.message }
    }
  }
  const agents = Object.keys({ ...roles, ...settings.personas.agents })
  return {
    parent: parent ?? null,
    lead: leadProfiles(settings),
    dispatchEnabled: settings.tasks && !settings.taskLimits.hold,
    ...(settings.taskLimits.hold && { dispatchHold: settings.taskLimits.hold }),
    agents: Object.fromEntries(agents.map((role) => [role, preview({ role })])),
    categories: Object.fromEntries(
      Object.keys(categories).map((category) => [category, preview({ category })]),
    ),
  }
}

// Named Native agents receive their identity and instructions before the
// task. Category workers receive the task followed by the category appendix.
export function workerMessage(p, task, options = {}) {
  const core = options.model && calibration(options.model, p.kind)
  let message
  if (p.kind === "category") message = task + "\n\n" + p.instructions
  else if (options.name && options.parent && !options.nested) {
    const role = p.role === "qa" ? "qa-executor" : p.role
    message = buildSubagentPrompt({
      taskId: options.name,
      agentType: p.kind === "reviewer" ? "omo-native-" + role : role,
      parentSessionId: options.parent,
      rootSessionId: options.parent,
      depth: 1,
      instructions: p.instructions,
      prompt: task,
    })
  } else message = "Instructions:\n" + p.instructions + "\n\nTask:\n" + task
  return [core, message].filter(Boolean).join("\n\n")
}

export function brief(node, run, settings, model) {
  const p = workerProfile(node, settings, model)
  const { loaded, missing } = resolveSkills(node.skills, settings)
  const tag = node.skills.length ? `[skills:${node.skills.join(",")}] ` : ""
  const fallback = [
    loaded.length &&
      "Read the assigned skills in full before working. Resolve relative paths from each skill directory.",
    ...loaded.map((s) => s.source),
    missing.length &&
      "Use authorized Codex skill discovery for " + missing.join(", ") + ". Report any missing skill.",
  ]
    .filter(Boolean)
    .join("\n")
  const dependencies = dependencyBrief(run, node)
  const assignment = [
    `TASK: ${node.id} — ${node.prompt}`,
    `DELIVERABLE  ${run.name} / ${node.id}`,
    `SCOPE  ${node.writes.length ? node.writes.join(", ") : "Read-only. Report the result to the lead."}`,
    node.skills.length ? `SKILLS  ${node.skills.join(", ")}` : "",
    dependencies?.text,
    node.steering ? `FOLLOW-UP  ${node.steering}` : "",
    `VERIFY  ${node.criteria.join(" | ")}`,
    "STOP WHEN  You can report observations for each criterion, or a specific blocker with the last result.",
  ]
    .filter(Boolean)
    .join("\n")
  const spawn = launchArgs(p, taskSuffix(run, node), assignment)
  return {
    ...p,
    id: node.id,
    attempt: node.attempt,
    writes: node.writes,
    dependencyHash: dependencies?.hash,
    skillDigests: loaded.map(({ name, sha256 }) => ({ name, sha256 })),
    missingSkills: missing,
    ...(settings.taskLimits.hold && { dispatchHold: settings.taskLimits.hold }),
    spawn,
    dispatch: `${p.marker} ${tag}${assignment}\n[claim:${spawn.task_name}]`,
    message: workerMessage(p, [fallback, assignment].filter(Boolean).join("\n\n")),
  }
}
