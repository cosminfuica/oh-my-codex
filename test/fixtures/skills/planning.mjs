import assert from "node:assert/strict"
import { read } from "../../../plugins/oh-my-codex/lib/storage.mjs"
import { parsePlan } from "../../../plugins/oh-my-codex/lib/plans.mjs"

const path = ".oh-my-codex/plans/catalog.md"

function plan(t, f, { run }) {
  const scaffold = (...flags) =>
    run(f, "ulw-plan/scripts/scaffold-plan.mjs", ["catalog", "--clear", "--review-required", ...flags])
  scaffold("--draft-only")
  f.fire("SessionStart", { source: "compact" })
  assert.equal(read(f.root, path), null)
  f.fire("UserPromptSubmit", { prompt: "Approve", turn_id: "approved" })
  scaffold()
  const skeleton = read(f.root, path)
  assert.throws(() => parsePlan(skeleton), /Unfinished/)
  // Fill the generated task fields the same way a planner would. The category
  // must reach the consumer, independent of the category inferred from the title.
  const todo = skeleton
    .slice(skeleton.indexOf("- [ ] 1."))
    .replace(/<title>/, "Document the catalog")
    .replace("<...>", "Show both a known and missing catalog entry")
    .replace("GAP-<n>", "GAP-1")
    .replace("<category>", "writing")
    .replace("Wave <N> | Blocked by: <...> | Blocks: <...>", "Wave 1 | Blocked by: none | Blocks: final wave")
    .replace("<src/path:lines>", "catalog.mjs:1")
    .replace("<ext>", "txt")
    .replace("<Y/N> | <type>(<scope>): <summary>", "N")
    .replace("<workspace-relative paths, comma-separated, or none>", "README.md")
    .replace("<comma-separated task ids or none>", "none")
    .replace("<exact command or assertion>", "Run node catalog.mjs")
    .split("## Commit strategy")[0]
  f.put("catalog.mjs", 'console.log(process.argv[2] === "A" ? "apple" : "missing")')
  const text = "## TL;DR (For humans)\nExplain catalog lookup.\n## Todos\n" + todo
  f.put(path, text)
  scaffold()
  const { nodes } = parsePlan(read(f.root, path))
  assert.equal(nodes[0].category, "writing")
  assert.deepEqual(nodes[0].writes, ["README.md"])
  assert.equal(nodes.filter((row) => row.final && row.dependsOn.includes("1")).length, 4)
  assert.throws(() => f.workflow("execute", { plan: "catalog" }, f.bound()), /Planning only/)
  const review = (action, args = {}) => f.call("plan", { plan: "catalog", action, ...args }, f.bound())
  const launch = () => {
    f.fire("PostToolUse", {
      turn_id: "approved",
      tool_name: "Bash",
      tool_input: { command: "cat " + path },
      tool_response: { exit_code: 0 },
    })
    const { revision, current } = review("inspect")
    const { round } = review("init", { revision, ...(current ? { round: current.round } : null) }).current
    const result = review("launch", { revision, round })
    return { revision, round, launch: result.current.launch, spawn: result.spawn }
  }
  const first = launch()
  const previous = first.spawn
  review("interrupt", { revision: first.revision, round: first.round, launch: first.launch })
  f.fire("SessionStart", { source: "compact", turn_id: "approved" })
  const { spawn, ...receipt } = launch()
  assert.equal(f.pre(previous.task_name, previous).result.permissionDecision, "deny")
  assert.equal(spawn.fork_turns, "none")
  assert.ok(spawn.message.includes(path))
  assert.doesNotMatch(spawn.message, /Approve|catalog lookup/i)
  f.post(f.pre(spawn.task_name, spawn))
  const instructions = f.start(spawn.task_name, "neutral")
  const [line] = instructions.match(/OMO neutral review [a-f0-9]+/)
  const worker = "/root/" + spawn.task_name
  review("receipt", { ...receipt, worker })
  const pass = () =>
    review("complete", { ...receipt, worker, result: "Checked dependency order", verdict: "approved" })
  assert.throws(pass, /verdict|acknowledgment/)
  f.fire("SubagentStop", { agent_id: "neutral", last_assistant_message: "[OKAY]\n" + line })
  assert.equal(pass().approved, true)
  f.put(path, text + "\nRevised scope")
  assert.equal(review("inspect").approved, false)
}

// Model the short-session fallback. Each fresh context receives the previous
// round's public packet. Codex hooks bind actual roles and worker receipts.
function debate(t, f) {
  const roster = ["architect", "skeptic", "validator", "researcher", "creative"]
  const findings = {
    architect: "Keep export adapters separate",
    skeptic: "Every legacy row has an ID",
    validator: "Restore the same number of rows",
    researcher: "Legacy examples include unnumbered rows",
    creative: "Use a streaming decoder",
  }
  f.put("legacy.json", [{ id: 1, title: "alpha" }, { title: "beta" }])
  const rows = JSON.parse(read(f.root, "legacy.json"))
  const task = "Plan an export that preserves all rows in legacy.json."
  const dispatch = (role, stage, packet, reply) => {
    const task_name = role + "_" + stage
    const { spawn } = f.call("role", { role, task_name, task: task + "\n" + packet }, f.bound())
    assert.equal(spawn.fork_turns, "none")
    f.post(f.pre(spawn.task_name, spawn))
    f.start(spawn.task_name, task_name)
    f.fire("SubagentStop", { agent_id: task_name, last_assistant_message: reply })
    const workers = f.call("status", { detail: "workers" }, f.bound()).workers
    const receipt = workers.find((w) => w.handle === "/root/" + spawn.task_name)
    assert.equal(receipt?.confirmed, true)
    assert.equal(receipt.role, role)
  }
  const missing = () => {
    const list = f.call("status", { detail: "workers" }, f.bound()).workers
    const delivered = new Set(list.filter((w) => w.confirmed).map((w) => w.role))
    return roster.filter((role) => !delivered.has(role))
  }
  for (const role of roster.slice(0, 4)) dispatch(role, "first", "Analyze independently", findings[role])
  assert.deepEqual(missing(), ["creative"])
  dispatch("creative", "first", "Analyze independently", findings.creative)
  assert.deepEqual(missing(), [])
  const objection =
    "legacy.json has " + rows.filter((row) => row.id === undefined).length + " row without an ID"
  const bundle = JSON.stringify(findings)
  for (const role of roster) {
    dispatch(role, "cross", bundle, role === "skeptic" ? "Validator count must include blank IDs" : objection)
  }
  const kept = {}
  for (const role of roster) {
    const concede = role === "skeptic" && rows.some((row) => row.id === undefined)
    dispatch(role, "reply", bundle + "\n" + objection, concede ? "CONCEDE" : "DEFEND " + findings[role])
    if (!concede) kept[role] = findings[role]
  }
  const next = f.call(
    "role",
    {
      role: "executor",
      category: "ultrabrain",
      task_name: "planning",
      skills: ["ulw-plan"],
      task: task + "\n" + JSON.stringify(kept),
    },
    f.bound(),
  )
  assert.equal(next.spawn.fork_turns, "none")
  assert.ok(next.spawn.message.includes(findings.researcher))
  assert.ok(!next.spawn.message.includes(findings.skeptic))
  assert.equal(read(f.root, path), null)
}

export const planning = {
  "ulw-plan": {
    request: "Plan catalog documentation with a neutral final review.",
    requires: [
      "scripts/scaffold-plan.mjs",
      "references/full-workflow.md",
      "references/intent-clear.md",
      "references/stance-calibration.md",
      "references/review.md",
    ],
    deliverable: "an executable plan with a fresh neutral review and no implementation",
    negative: "an interrupted round and changed plan",
    grade: plan,
  },
  hyperplan: {
    request: "Pressure-test the lossless catalog export plan.",
    requires: ["references/debate.md", "../ulw-plan/SKILL.md"],
    deliverable: "five confirmed perspectives and a separate planner packet without the conceded assertion",
    negative: "a missing perspective or unsupported assumption about IDs",
    grade: debate,
  },
}
