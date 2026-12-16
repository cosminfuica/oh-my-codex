// Regenerate the distributable prompt set from the two *pinned* public packages.
// No access to user configuration, model traffic or credentials is needed.
import assert from "node:assert/strict"
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve, posix } from "node:path"
import { pathToFileURL } from "node:url"
import { stripTypeScriptTypes } from "node:module"
import {
  codexAgent,
  codexCategory,
  codexDirective,
  codexCore,
  coreOf,
  fingerprint,
  selectedTools,
  taskManagementOf,
  workerTools,
} from "./senpi-context.mjs"

const [checkout, senpi, license] = process.argv.slice(2)
assert(
  license,
  "Usage: node scripts/native-prompts.mjs <oh-my-openagent@v5.1.132> <senpi-package> <senpi-LICENSE>",
)
const root = resolve(import.meta.dirname, "../plugins/oh-my-codex")
const read = (file) => readFileSync(file, "utf8")
const source = (path) => read(join(checkout, "packages", path))
const upstream = JSON.parse(source("omo-senpi/package.json"))
const pkg = JSON.parse(read(join(senpi, "package.json")))
assert.equal(upstream.version, "5.1.132")
assert.equal(pkg.name, "@code-yeongyu/senpi")
assert.equal(pkg.version, "2026.12.15-5")

function emit(file, text) {
  const path = join(root, file)
  mkdirSync(dirname(path), { recursive: true })
  if (!file.startsWith("licenses/")) text = text.replaceAll(".omo", ".oh-my-codex")
  writeFileSync(path, text.trim() + "\n")
}
for (const [file, name] of [
  [join(checkout, "LICENSE.md"), "oh-my-openagent.md"],
  [license, "senpi.txt"],
  [join(root, "../../LICENSE"), "Apache-2.0.txt"],
]) {
  const path = join(root, "licenses", name)
  mkdirSync(dirname(path), { recursive: true })
  cpSync(file, path)
}

// Leave platform details and tool inventory to the actual running Codex client.
// Render with the Native goal, todo and task capabilities backed by the adapter.
const renderer = pathToFileURL(resolve(senpi, "dist/bundle/prompt-presets.js"))
const { resolvePreset, PROMPT_PRESET_MODEL_CASES } = await import(renderer)
// The pinned Senpi host appends this block after its workstation section
// unless the preset core owns its todo rules (presetOwnsTodoRules).
const ownsTodoRules = new Set(["gpt-6.3", "gpt-6.2"])
const management = taskManagementOf(read(resolve(senpi, "dist/bundle/chunks/chunk-WKWVA5HK.js")))
assert(management.includes("## Todo Management") && management.length < 1000)
const fingerprints = {
  omo: upstream.version,
  senpi: pkg.version,
  models: {},
  workers: {},
  agents: {},
  categories: {},
  codexAgents: {},
  codexCategories: {},
  directive: fingerprint(source("omo-senpi/skills/ultrawork/references/gpt.md")),
}
// Senpi renders the GPT-6.2 core for a base GPT-6 Astra id (presetCoreName)
// and keeps the gpt-6-astra core for other ids that resolve to that preset.
// Pin one id of each kind. A shared core reuses its owner's files.
const cases = [
  ...PROMPT_PRESET_MODEL_CASES,
  { providerID: "openai", modelID: "gpt-6-luna", preset: "gpt-6-astra" },
]
const owners = new Map()
let count = 0
for (const { providerID, modelID, preset } of cases) {
  if (providerID !== "openai" || !preset.startsWith("gpt-")) continue
  const render = (tools) =>
    resolvePreset(
      { provider: providerID, id: modelID },
      { promptPreset: "auto" },
      {
        cwd: "/project",
        selectedTools: tools,
        toolSnippets: {},
        promptGuidelines: [],
        contextFiles: [],
        skills: [],
        surface: "terminal",
        appName: "OmO",
      },
    )
  const result = render(selectedTools)
  assert.equal(result.name, preset)
  const raw = coreOf(result.prompt)
  const owner = owners.get(raw)
  if (!owner) owners.set(raw, { file: preset, modelID })
  const file = owner?.file ?? preset
  const extra = ownsTodoRules.has(file) ? "" : management
  const core = codexCore(raw, extra)
  fingerprints.models[modelID] = {
    preset,
    ...(file === preset ? null : { core: file }),
    nativeCore: fingerprint(raw),
    nativeTaskManagement: fingerprint(extra),
    codexCore: fingerprint(core),
  }
  assert(!/<workstation>|\/project\b|\/Users\/|\/home\//.test(core))
  assert(core.includes("## Intent Gate"))
  if (!owner) emit("prompts/presets/" + preset + ".md", core)
  fingerprints.workers[modelID] = {}
  for (const [kind, tools] of Object.entries(workerTools)) {
    const raw = coreOf(render(tools).prompt)
    const text = codexCore(raw, extra)
    const variant =
      text === core
        ? "lead"
        : kind === "reviewer" && fingerprint(text) === fingerprints.workers[modelID].advisory.codexCore
          ? "advisory"
          : kind
    fingerprints.workers[modelID][kind] = {
      variant,
      nativeCore: fingerprint(raw),
      codexCore: fingerprint(text),
    }
    if (variant === kind && !owner) emit("prompts/presets/" + kind + "/" + preset + ".md", text)
  }
  if (owner) assert.deepEqual(fingerprints.workers[modelID], fingerprints.workers[owner.modelID])
  count++
}
assert.equal(count, 9)
assert.equal(fingerprints.models["gpt-6-astra"].core, "gpt-6.2")

// Import literal templates as text. Never evaluate arbitrary TypeScript.
function literal(file, marker) {
  const src = source("senpi-task/src/" + file + ".ts")
  const at = src.indexOf(marker + "`")
  assert(at >= 0, "Missing " + marker + " in " + file)
  const match = src.slice(at + marker.length + 1).match(/^((?:[^`\\]|\\.)*)`/s)
  assert(match, "Bad template in " + file)
  return match[1].replaceAll(/\\([`$\\])/g, "$1")
}
for (const name of [
  "explore",
  "librarian",
  "plan-consultant",
  "plan-reviewer",
  "code-reviewer",
  "qa-executor",
  "gate-reviewer",
]) {
  const persona = literal("agents/builtin/" + name, "prompt: ")
  fingerprints.agents[name] = fingerprint(persona.replace("${new Date().getFullYear()}", "{{year}}"))
  const text = codexAgent(persona)
  fingerprints.codexAgents[name] = fingerprint(text)
  assert(!/agentToolkit|x_search|${\w|<analysis>/.test(text), name)
  emit("prompts/agents/" + name + ".md", text)
}
const hyperplan = source("omo-senpi/skills/hyperplan/SKILL.md")
const members = hyperplan.matchAll(
  /### MEMBER \d: `([a-z]+)`[^\n]*\n[\s\S]*?\*\*System prompt\*\*:\s*```\n([\s\S]*?)\n```/g,
)
let total = 0
for (const [, name, persona] of members) {
  const text = persona.replaceAll(".omo", ".oh-my-codex")
  fingerprints.codexAgents[name] = fingerprint(text)
  emit("prompts/agents/" + name + ".md", text)
  total++
}
assert.equal(total, 5)

const categoryFiles = {}
for (const [name, lane, constant] of [
  ["deep", "openai", "DEEP_CATEGORY_PROMPT_APPEND_GPT"],
  ["deep-classic", "openai", "DEEP_CATEGORY_PROMPT_APPEND"],
  ["ultrabrain", "openai", "ULTRABRAIN_CATEGORY_PROMPT_APPEND_GPT_6_ASTRA"],
  ["ultrabrain-classic", "openai", "ULTRABRAIN_CATEGORY_PROMPT_APPEND"],
  ["unspecified-high", "openai", "UNSPECIFIED_HIGH_CATEGORY_PROMPT_APPEND_GPT_6_ASTRA"],
  ["unspecified-high-classic", "openai", "UNSPECIFIED_HIGH_CATEGORY_PROMPT_APPEND"],
  ["unspecified-low", "openai", "UNSPECIFIED_LOW_CATEGORY_PROMPT_APPEND"],
  ["quick", "openai", "QUICK_CATEGORY_PROMPT_APPEND"],
  ["writing", "kimi", "WRITING_CATEGORY_PROMPT_APPEND"],
  ["artistry", "google", "ARTISTRY_CATEGORY_PROMPT_APPEND"],
  ["visual-engineering", "google", "VISUAL_CATEGORY_PROMPT_APPEND"],
  ["architect", "anthropic", "ARCHITECT_CATEGORY_PROMPT_APPEND"],
]) {
  const raw = literal("category/" + lane + "-categories", "const " + constant + " = ")
  categoryFiles[constant] = name
  fingerprints.categories[name] = fingerprint(raw)
  const value = codexCategory(raw)
  fingerprints.codexCategories[name] = fingerprint(value)
  assert(value.endsWith("</Category_Context>"))
  emit("prompts/categories/" + name + ".md", value)
}

// Keep Senpi's own family predicates for the three model-sensitive lanes.
// The imported functions return file keys so templates stay inspectable.
const lanes = source("senpi-task/src/category/openai-categories.ts")
const selectors = lanes
  .slice(lanes.indexOf("function modelNameOf"), lanes.indexOf("const QUICK_CATEGORY_PROMPT_APPEND"))
  .replaceAll(/\b[A-Z_]+_CATEGORY_PROMPT_APPEND(?:_GPT(?:_6_ASTRA)?)?\b/g, (key) => {
    assert(categoryFiles[key], "Unknown category template " + key)
    return JSON.stringify(categoryFiles[key])
  })
assert.equal((selectors.match(/export function resolve\w+CategoryPromptAppend/g) ?? []).length, 3)
emit(
  "lib/native/category/selectors.mjs",
  "// OMO v5.1.132, senpi-task/src/category/openai-categories.ts. Adapted for Codex, see NOTICE.md.\n" +
    stripTypeScriptTypes(selectors, { mode: "transform" }),
)
const guidance = ["quick", "unspecified-low", "unspecified-high", "deep"].map((name) => {
  const key = name.toUpperCase().replace("-", "_") + "_CATEGORY_CALLER_GUIDANCE"
  return name + "\n" + literal("category/openai-categories", "const " + key + " = ")
})
fingerprints.codexCaller = fingerprint(guidance.join("\n\n").replaceAll(".omo", ".oh-my-codex"))
emit("prompts/caller.md", guidance.join("\n\n"))

// The native GPT directive is a different document from the generic skill.
// Translate harness operations while retaining the tier rules, QA and review rubric.
const gpt = codexDirective(source("omo-senpi/skills/ultrawork/references/gpt.md"))
assert(gpt.endsWith("</ultrawork-mode>\n") || gpt.endsWith("</ultrawork-mode>"))
assert(!/directive wins|create_goal|omowright|`task`|standing request/.test(gpt))
assert(gpt.includes("[omo:gate-reviewer]"))
emit("skills/ultrawork/references/gpt.md", gpt)
fingerprints.codexDirective = fingerprint(gpt)
emit("prompts/source-fingerprints.json", JSON.stringify(fingerprints, null, 2))

// Keep the native decision functions. The integration below them (Codex hook
// events instead of Pi messages) lives in lib/. No runtime TS loader required.
const loader = source("senpi-task/src/tools/task/skills.ts")
const skillHelpers =
  loader.slice(
    loader.indexOf("export function buildSkillPrepend"),
    loader.indexOf("function ancestorAgentSkillDirs"),
  ) +
  loader
    .slice(loader.indexOf("function skillBody"), loader.indexOf("function readSkillFile("))
    .replace("function skillBody", "export function skillBody")
assert(
  skillHelpers.includes("export function skillBody") &&
    skillHelpers.includes("export function buildSkillPrepend"),
)
emit(
  "lib/native/tools/task/skills.mjs",
  "// OMO v5.1.132, senpi-task/src/tools/task/skills.ts. Adapted for Codex, see NOTICE.md.\n" +
    'import { dirname } from "node:path"\n' +
    stripTypeScriptTypes(skillHelpers, { mode: "transform" }),
)
const pointers = source("omo-senpi/src/components/skill-pointers/index.ts")
const continuation = source("omo-senpi/src/components/ulw-execute-continuation/index.ts")
const rendererBody = continuation
  .slice(continuation.indexOf("interface DirectiveState"), continuation.indexOf("function extractCwd"))
  .replace("function renderDirective", "export function renderDirective")
  .replace(
    /You are mid-flight.*?`- \[x\]`\./,
    "Continue this active execution from the ledger. Respect the latest user request, interruptions and permission boundaries. Stop on a concrete blocker.",
  )
  .replace("Remaining top-level checkboxes", "Remaining execution rows")
  .replace(
    "Read the plan file AND the ledger first",
    "Read the plan file, omo_status for the active run key AND the ledger first",
  )
  .replace(
    "pick the FIRST unchecked top-level checkbox",
    "continue an existing assignment or claim the first ready row",
  )
  .replace("via Senpi's `task` tool when safe", "via Codex agents when safe and permitted")
  .replace(
    /4\. Honor the delivery mode .*?back\./,
    "4. Honor only the delivery mode authorized by the user. Recheck permissions before any external action.",
  )
  .replace(
    "apply the checkbox, append a durable evidence record to the ledger",
    "use omo_task to record the evidence and advance the checkbox",
  )
assert(
  rendererBody.includes("export function renderDirective") && !/Senpi's|--ship|Do NOT ask/.test(rendererBody),
)
emit(
  "lib/native/ulw-execute-continuation/directive.mjs",
  "// OMO v5.1.132, ulw-execute-continuation/index.ts. Adapted for Codex, see NOTICE.md.\n" +
    stripTypeScriptTypes(rendererBody, { mode: "transform" }),
)
const tracker = source("omo-senpi/src/components/task/skill-invocation-tracker.ts")
const planRequests = tracker
  .slice(tracker.indexOf("const OWN_WORDS_PLAN_REQUEST_PATTERNS"), tracker.indexOf("// Skill names carried"))
  .replace("function isOwnWordsPlanRequest", "export function isOwnWordsPlanRequest")
assert(
  planRequests.startsWith("const OWN_WORDS_PLAN_REQUEST_PATTERNS") &&
    planRequests.includes("export function isOwnWordsPlanRequest"),
)
emit(
  "lib/native/task/plan-requests.mjs",
  "// OMO v5.1.132, task/skill-invocation-tracker.ts. Adapted for Codex, see NOTICE.md.\n" +
    stripTypeScriptTypes(planRequests, { mode: "transform" }),
)
const formatter = source("omo-senpi/src/components/formatter/formatter.ts")
const formatterFunctions = formatter.slice(
  formatter.indexOf("export const formatOnMutationDefaults"),
  formatter.indexOf("export interface FormatterStepOptions"),
)
assert(formatterFunctions.includes("export function detectFormatter"))
emit(
  "lib/native/formatter/detect.mjs",
  "// OMO v5.1.132, formatter/formatter.ts. Adapted for Codex, see NOTICE.md.\n" +
    'import { basename, extname } from "node:path"\n' +
    stripTypeScriptTypes(formatterFunctions, { mode: "transform" }),
)
const patterns = pointers.slice(
  pointers.indexOf("const BIND_LEAD"),
  pointers.indexOf("// A skill name is a request"),
)
const bindings = [...pointers.matchAll(/bindingPattern: (bindingForms\([\s\S]*?\n? *\)),\n {2}\}/g)]
assert.equal(bindings.length, 2)
emit(
  "lib/native/skill-pointers/binding.mjs",
  "// OMO v5.1.132, skill-pointers/index.ts. Adapted for Codex, see NOTICE.md.\n" +
    stripTypeScriptTypes(
      patterns + "\nexport const mass = " + bindings[0][1] + "\nexport const research = " + bindings[1][1],
      { mode: "transform" },
    ),
)
const advisor = "omo-senpi/src/components/init-deep-advisor/"
function advisorDecision(file, fn) {
  const raw = source(advisor + file + ".ts")
  const implementation = raw.match(new RegExp("export function " + fn + String.raw`\([\s\S]*?\n\}`))
  assert(implementation, fn)
  return stripTypeScriptTypes(implementation[0], { mode: "transform" })
}
emit(
  "lib/native/init-deep-advisor/decisions.mjs",
  [
    "// OMO v5.1.132, init-deep-advisor/{coverage,drift}.ts. Adapted for Codex, see NOTICE.md.",
    'import { MISSING_COVERAGE_RATIO_THRESHOLD, CHURN_LOC_RATIO_THRESHOLD, COMMIT_DISTANCE_THRESHOLD, DAYS_SINCE_THRESHOLD, TOUCHED_RATIO_THRESHOLD } from "./constants.mjs"',
    advisorDecision("coverage", "shouldProposeInit"),
    advisorDecision("drift", "shouldProposeRefresh"),
  ].join("\n"),
)
for (const name of [
  "init-deep-advisor/constants",
  "skill-pointers/strip-quoted-regions",
  "ultrawork/classify-input",
  "claim-receipt/classify",
  "claim-receipt/invocations",
  "claim-receipt/shell-words",
  "claim-receipt/match",
  "claim-receipt/verdict",
  "claim-receipt/signatures",
  "claim-receipt/cell-commands",
  "github-cli-reminder/detect",
  "question-gates/gate-rule",
  "todo-fanout-reminder/reminder",
  "agents/invocation-guard",
  "agents/interaction-policy",
  "tools/task/plan-review-contract",
  "runners/in-process/subagent-prompt",
]) {
  const prefix = /^(agents|tools|runners)\//.test(name) ? "senpi-task/src/" : "omo-senpi/src/components/"
  const file = prefix + name + ".ts"
  const body = stripTypeScriptTypes(source(file), { mode: "transform" })
    .replace("an omo senpi-task child", "an OMO worker in Codex")
    .replace(
      "function toolKinds(exe, rest, project) {",
      [
        "function toolKinds(exe, rest, project) {",
        '    if (exe === "node" && rest.includes("--test")) return ["test"];',
        '    if (exe === "node" && rest.includes("--check")) return ["lint"];',
      ].join("\n"),
    )
    .replaceAll(/from "(\.[^"]+)"/g, 'from "$1.mjs"')
    .replace(
      "const FAIL_SIGNATURES = [",
      "const FAIL_SIGNATURES = [\n    /^\\s*(?:ℹ|#)\\s+fail\\s+[1-9]\\d*\\s*$/m,",
    )
    .replace("const PASS_SIGNATURES = [", "const PASS_SIGNATURES = [\n    /^\\s*(?:ℹ|#)\\s+fail\\s+0\\s*$/m,")
    .replace(
      'import { EMPTY_SKILL_INVOCATIONS, interactionPolicyForAgent } from "../../agents.mjs";',
      'import { EMPTY_SKILL_INVOCATIONS } from "../../agents/invocation-guard.mjs";\nimport { interactionPolicyForAgent } from "../../agents/interaction-policy.mjs";',
    )
    .replace(
      /The only verbs available are task .*?without external steering\./,
      "Wait for the result or cancel the reviewer. Sending follow-ups is unavailable in every state.",
    )
    .replaceAll("/skill:${names}", "$$oh-my-codex:${names}")
    .replace(
      "const label = isRecord(option)",
      "const label = typeof option === 'string' ? option.trim() : isRecord(option)",
    )
  emit(
    "lib/native/" + name + ".mjs",
    "// Modified for Codex from oh-my-openagent v5.1.132, " + file + " (see NOTICE.md).\n" + body,
  )
}

const patchParser = source("comment-checker-core/src/apply-patch-edits.ts")
  .replace(
    'import { isRecord } from "@oh-my-opencode/utils/record-type-guard"',
    'const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value)',
  )
  .replace('export { isRecord } from "@oh-my-opencode/utils/record-type-guard"', "")
assert(!patchParser.includes("record-type-guard"))
emit(
  "lib/native/comment-checker/apply-patch-edits.mjs",
  "// Adapted for Codex from OMO v5.1.132, comment-checker-core/src/apply-patch-edits.ts. See NOTICE.md.\n" +
    stripTypeScriptTypes(patchParser, { mode: "transform" }),
)

// OMO Native imports this SDK directly from the shared ulw-loop component.
// Follow runtime imports only. CLI and other hosts’ hooks are out of scope.
const component = "omo-codex/plugin/components/ulw-loop/"
const seen = new Set()
// Keep the Native decisions and drop the other host's CLI-only branches.
// The MCP adapter supplies a validated Codex thread, never a global session
// variable or surface marker from another program.
function loopSource(name) {
  const raw = source(component + "src/" + name + ".ts")
  if (name === "surface") {
    return (
      raw.slice(
        raw.indexOf("export type UlwLoopToolkitSurface"),
        raw.indexOf("export const SURFACE_MARKER_FILENAME"),
      ) + 'export function resolveToolkitSurface() { return "omo-senpi" }\n'
    )
  }
  if (name === "paths") {
    return raw
      .replace(/const SESSION_ENV_KEYS[\s\S]+?(?=export function normalizeUlwLoopSessionId)/, "")
      .replace(
        /export function resolveUlwLoopSessionIdFromEnv[\s\S]+?(?=export function ulwLoopRelativeDir)/,
        "",
      )
  }
  if (name === "steering") {
    return raw.replace(/function isProposal\([\s\S]+?(?=export async function steerUlwLoop)/, "")
  }
  if (name === "plan-crud") {
    return raw.replace(
      /\.\.\.\(surface === "omo-senpi"\s+\? \[\s+("Start a new run .+?")\s*,[\s\S]*?\]\),/,
      "$1,",
    )
  }
  if (["status-next-actions", "plan-missing-recovery", "plan-goal-factory"].includes(name)) {
    return raw
      .replace(/export function sessionScopeRequiredMessage[\s\S]*/, "")
      .replace(/^export const ULW_LOOP_CREATE_GOALS_COMMAND = .+\n/m, "")
      .replace(/surface === "omo-senpi" \? ('.+') : ULW_LOOP_CREATE_GOALS_COMMAND/, "$1")
      .replaceAll(/surface === "omo-senpi"\s+\? (`[^\n]+`)\s+: `[^\n]+`([,;])/g, "$1$2")
  }
  return raw
}
function emitLoop(name) {
  if (seen.has(name)) return
  assert(!name.includes("..") && !name.startsWith("/"))
  seen.add(name)
  const raw = loopSource(name)
  const js = stripTypeScriptTypes(raw, { mode: "transform" })
    .replaceAll(
      /agentToolkit\.(\w+)\(\{ (.*?) \}\)/g,
      (_, method, args) =>
        "omo_loop({ operation: " +
        (name === "plan-crud" ? "'" : '"') +
        method.replaceAll(/[A-Z]/g, (c) => "-" + c.toLowerCase()) +
        (name === "plan-crud" ? "'" : '"') +
        ", " +
        args +
        " })",
    )
    .replaceAll("a new senpi session", "a new Codex thread")
    .replaceAll(
      "If a JS eval kernel was interrupted while writing",
      "If a checkpoint was interrupted while writing",
    )
    .replaceAll("or restart the owning senpi process;", "or resume in the owning Codex thread.")
    .replaceAll("thread. never delete", "thread. Never delete")
    .replaceAll("omo-senpi gate has no codeReview lane.", "This gate uses manualQa and gateReview only.")
    .replaceAll("complete the driver goal, then call", "before closing any driver goal, call")
    .replaceAll(
      "status().result.currentAttemptDir",
      'omo_loop({ operation: "status" }).result.currentAttemptDir',
    )
    .replaceAll("pass successCriteria to addGoal", "pass successCriteria to add-goal")
    .replaceAll(/from "(\.[^"]+)\.js"/g, (_, relative) => {
      emitLoop(posix.join(posix.dirname(name), relative))
      return 'from "' + relative + '.mjs"'
    })
  assert(!/\b(?:OMO_|PI_SESSION_ID|omo-agent-toolkit)/.test(js), name + " references another runtime")
  emit(
    "lib/native/ulw-loop/" + name + ".mjs",
    "// Shared OMO loop SDK v5.1.132. Adapted for Node ESM. See licenses/ulw-loop.txt.\n" + js,
  )
}
emitLoop("sdk/factory")
for (const name of ["LICENSE", "NOTICE"]) {
  emit("licenses/ulw-loop" + (name === "NOTICE" ? "-notice" : "") + ".txt", source(component + name))
}
