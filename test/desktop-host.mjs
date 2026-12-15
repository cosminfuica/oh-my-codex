// Additional live app-server contract. The fixture controls the assignments,
// while the plugin must route them without a readable role in the message.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const parent = "gpt-6.3-astra"
const sol = "gpt-6.2-sol"
const luna = "gpt-6-luna"
const cases = [
  ["explore", "quick", luna, "low"],
  ["librarian", "unspecified-low", sol, "medium"],
  ["gate-reviewer", "deep", parent, "xhigh"],
  ["executor", "deep", sol, "high"],
  ["executor", "ultrabrain", parent, "max"],
]

function workerSettings(set) {
  return {
    agents: {
      explore: {
        models: [
          { model: "gpt-9-unavailable", reasoning: "max" },
          { model: luna, reasoning: set ? "high" : "low" },
        ],
      },
      librarian: { model: sol, reasoning: "medium" },
      "gate-reviewer": { model: parent, reasoning: "xhigh" },
    },
    categories: { deep: { model: sol, reasoning: "high" }, ultrabrain: { model: parent, reasoning: "max" } },
  }
}

function reviewRow(row, body, receipt) {
  const { spawn, model, effort, prompt, role } = row
  assert(body, "Missing worker " + spawn.task_name)
  const request = JSON.parse(body)
  assert.equal(request.model, model, role)
  assert.equal(request.reasoning.effort, effort, role)
  assert.equal(
    body.split(JSON.stringify(prompt).slice(1, -1)).length,
    2,
    "One full installed template per worker",
  )
  assert.equal(body.split("<omo-native-preset ").length, 2, "One matching worker core")
  const preset = model === parent ? "gpt-6.3" : model === sol ? "gpt-6.2" : "gpt-6-astra"
  assert.ok(body.includes(JSON.stringify('<omo-native-preset name="' + preset + '">').slice(1, -1)), role)
  const inbox = request.input.filter(
    (item) => item.type === "agent_message" && item.recipient === "/root/" + spawn.task_name,
  )
  assert.equal(inbox.length, 1)
  const parts = inbox[0].content.filter((item) => item.type === "encrypted_content")
  assert.deepEqual(
    parts.map((item) => item.encrypted_content),
    [spawn.message],
    "Unmodified protected payload",
  )
  assert.ok(!JSON.stringify(inbox).includes(receipt?.delivery), "Receipt belongs to startup context")
  assert.equal(receipt?.confirmed, true, JSON.stringify(receipt))
  assert.equal(receipt.model, model)
  assert.equal(receipt.requestedEffort, effort)
  assert.equal(receipt.stopped, true)
  assert.ok(body.includes(receipt.delivery))
  return { role, model, effort, delivery: receipt.delivery }
}

export async function desktopChecks(harness) {
  const { home, installed, call, send, readWorker } = harness
  const models = [parent, sol, luna].map((slug) => ({
    slug,
    visibility: "list",
    supported_reasoning_levels: ["low", "medium", "high", "xhigh", "max"].map((effort) => ({ effort })),
  }))
  writeFileSync(join(home, "models_cache.json"), JSON.stringify({ models }))
  const settings = join(home, "oh-my-codex", "settings.jsonc")
  const results = []
  for (const [index, batch] of [cases, [["explore", "quick", luna, "high"]]].entries()) {
    writeFileSync(settings, JSON.stringify(workerSettings(index)))
    const rows = []
    for (const [i, [role, category, model, effort]] of batch.entries()) {
      const task = "Inspect disposable item " + index + "_" + i + "."
      const { spawn } = await call("omo_role", {
        role,
        category,
        task_name: "check_" + index + "_" + i,
        task,
      })
      assert.equal(spawn.model, model)
      assert.equal(spawn.reasoning_effort, effort)
      // No explicit model or reasoning is sent. Exercise hook selection.
      const group = role === "executor" ? "categories" : "agents"
      const label = role === "executor" ? category : role
      const prompt = readFileSync(join(installed, "prompts", group, label + ".md"), "utf8")
        .trim()
        .replace("{{year}}", String(new Date().getFullYear()))
      rows.push({
        spawn: { task_name: spawn.task_name, fork_turns: "none", message: task },
        model,
        effort,
        prompt,
        role: label,
      })
    }
    await send(rows.map((r) => r.spawn))
    const { workers } = await call("omo_status", { detail: "workers" })
    for (const row of rows) {
      const target = "/root/" + row.spawn.task_name
      results.push(
        reviewRow(
          row,
          readWorker(target),
          workers.find((job) => job.handle === target),
        ),
      )
    }
  }
  assert.equal(new Set(results.map((r) => r.delivery)).size, results.length)
  return results
}

// Exercise every remaining named template and category. Use the same public
// MCP and hook paths as the first batch. Nothing in the assignment selects a role.
export async function fullRoster({ home, cwd, call, send, readWorker, startPlan, installed, newThread }) {
  writeFileSync(join(cwd, ".oh-my-codex/settings.jsonc"), "{}")
  const groups = [
    ["code-reviewer", "unspecified-high"],
    ["qa-executor", "deep"],
    ["qa", "unspecified-high"],
    ["architect", "ultrabrain"],
    ["skeptic", "unspecified-low"],
    ["researcher", "deep"],
    ["validator", "unspecified-high"],
    ["creative", "artistry"],
    ...[
      "quick",
      "unspecified-low",
      "unspecified-high",
      "writing",
      "visual-engineering",
      "artistry",
      "architect",
      "git",
    ].map((c) => ["executor", c]),
    ["plan-consultant", "architect"],
    ["plan-reviewer", "deep"],
  ]
  const all = { agents: {}, categories: {}, memory: { worker_recall: true } }
  const roster = groups.map(([role, category], i) => {
    const choice = { model: [luna, sol, parent][i % 3], reasoning: ["high", "medium", "xhigh", "low"][i % 4] }
    if (role === "executor") all.categories[category] = choice
    else all.agents[role] = choice
    return { role, category, model: choice.model, effort: choice.reasoning }
  })
  writeFileSync(join(home, "oh-my-codex", "settings.jsonc"), JSON.stringify(all))
  const shared = "WORKER_POLICY_FIXTURE_6625"
  await call("omo_memory", {
    action: "remember",
    key: "worker-policy",
    text: shared,
    pinned: true,
    workers: ["*"],
  })
  const results = []
  for (let offset = 0; offset < roster.length; offset += 4) {
    await newThread()
    const rows = []
    let pending
    if (offset === 16) await startPlan()
    for (const entry of roster.slice(offset, offset + 4)) {
      const { role, category, model, effort } = entry
      let spawn
      if (role === "plan-reviewer") {
        const plan = "typed"
        const { revision } = await call("omo_plan", { action: "inspect", plan })
        const { round } = (await call("omo_plan", { action: "init", plan, revision })).current
        const packet = await call("omo_plan", { action: "launch", plan, revision, round })
        spawn = packet.spawn
        pending = { plan, revision, round, launch: packet.current.launch, worker: "/root/" + spawn.task_name }
      } else {
        const suffix = "verify_" + (offset + rows.length)
        const args = { role, category, task_name: suffix, task: "Inspect sample " + suffix + "." }
        spawn = (await call("omo_role", args)).spawn
      }
      assert.equal(spawn.model, model)
      assert.equal(spawn.reasoning_effort, effort)
      const group = role === "executor" ? "categories" : "agents"
      const label = role === "executor" ? category : role === "qa" ? "qa-executor" : role
      const prompt =
        label === "git"
          ? (await call("omo_role", { role, category })).instructions
          : readFileSync(join(installed, "prompts", group, label + ".md"), "utf8").trim()
      rows.push({ ...entry, role: role === "executor" ? category : role, spawn, prompt })
    }
    await send(rows.map((r) => r.spawn))
    const { workers } = await call("omo_status", { detail: "workers" })
    for (const row of rows) {
      const target = "/root/" + row.spawn.task_name
      assert.equal(
        readWorker(target)?.includes(shared),
        row.role !== "plan-reviewer",
        row.role + " memory scope",
      )
      results.push(
        reviewRow(
          row,
          readWorker(target),
          workers.find((job) => job.handle === target),
        ),
      )
    }
    if (pending) {
      const receipt = await call("omo_plan", { action: "receipt", ...pending })
      assert.equal(receipt.current.status, "in_flight")
      const done = await call("omo_plan", {
        action: "complete",
        ...pending,
        verdict: "changes_requested",
        result: "Fixture lacks required QA scenarios.",
      })
      assert.equal(done.current.status, "changes_requested")
    }
  }
  return results
}
