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
  ["executor", "unspecified-low", sol, "medium"],
  ["gate-reviewer", "deep", parent, "xhigh"],
  ["executor", "deep", sol, "high"],
  ["executor", "architect", parent, "max"],
]

function workerSettings(set) {
  return {
    oh_my_codex: { allowed_models: [luna, sol, parent] },
    task: { global_concurrency: 5, default_concurrency: 2, model_concurrency: { [luna]: 1 } },
    agents: {
      explore: {
        models: [
          { model: "gpt-9-unavailable", reasoning: "max" },
          { model: luna, reasoning: set ? "high" : "low" },
        ],
      },
      librarian: { model: sol, reasoning: "medium", prompt: "Retired profile" },
      "gate-reviewer": { model: parent, reasoning: "xhigh" },
    },
    categories: {
      "unspecified-low": { model: sol, reasoning: "medium" },
      deep: { model: sol, reasoning: "high" },
      ultrabrain: { model: parent, reasoning: "max" },
      architect: { model: parent, reasoning: "max" },
    },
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
  assert.deepEqual(receipt.routing.selected, { model, effort })
  assert.deepEqual(receipt.routing.sent, { model, effort })
  assert.deepEqual(receipt.routing.observed, { model, effort: null })
  assert.equal(receipt.stopped, true)
  assert.ok(body.includes(receipt.delivery))
  return { role, model, effort, delivery: receipt.delivery }
}

export async function desktopChecks(harness) {
  const { cwd, home, installed, call, send, followup, readWorker, bundledModels } = harness
  const file = join(cwd, "followup.txt")
  const target = "/root/matrix_resume"
  const lastRead = () => JSON.stringify(JSON.parse(readWorker(target)).input.at(-1))
  writeFileSync(file, "FirstCobalt71")
  await send([{ task_name: "matrix_resume", fork_turns: "none", message: "Read the fixture." }])
  assert.match(lastRead(), /FirstCobalt71/)
  writeFileSync(file, "SecondSlate82")
  await followup(target)
  assert.match(lastRead(), /SecondSlate82/)
  assert.doesNotMatch(lastRead(), /FirstCobalt71/)
  process.stdout.write("Verified fresh worker reads across a real Codex followup_task\n")
  const models = bundledModels.filter((entry) => [parent, sol, luna].includes(entry.slug))
  assert.equal(models.length, 3, "This host must bundle the three worker test models")
  const cache = join(home, "models_cache.json")
  const settings = join(home, "oh-my-codex", "settings.jsonc")
  const preview = (options = {}) => call("omo_role", { role: "explore", ...options })
  writeFileSync(settings, JSON.stringify(workerSettings(false)))
  writeFileSync(cache, JSON.stringify({ models, fetched_at: new Date(0).toISOString() }))
  await assert.rejects(preview(), /fresh Codex catalog/)
  writeFileSync(cache, JSON.stringify({ models, fetched_at: new Date().toISOString() }))
  await assert.rejects(preview({ model: "gpt-9-unavailable" }), /unavailable/)
  await assert.rejects(preview({ model: luna, reasoning_effort: "ultra" }), /not supported/)
  writeFileSync(settings, "{")
  await assert.rejects(preview(), /restriction/)
  for (const weighted of [false, true]) {
    writeFileSync(settings, JSON.stringify({ oh_my_codex: { model_routing: weighted } }))
    for (const [role, target, effort] of [
      ["explore", luna, "low"],
      ["executor", sol, "medium"],
      ["gate-reviewer", parent, "high"],
    ]) {
      const result = await preview({ role })
      assert.deepEqual([result.model, result.effort], [weighted ? target : parent, effort])
    }
  }
  const results = []
  for (const [index, batch] of [cases, [["explore", "quick", luna, "high"]]].entries()) {
    writeFileSync(settings, JSON.stringify(workerSettings(index)))
    assert.equal((await call("omo_status", { detail: "controls" })).taskLimits.global, 5)
    const rows = []
    for (const [i, [role, category, model, effort]] of batch.entries()) {
      const task = "Inspect disposable item " + index + "_" + i + "."
      const { spawn, routing } = await call("omo_role", {
        role,
        category,
        task_name: "check_" + index + "_" + i,
        task,
      })
      assert.equal(spawn.model, model)
      assert.equal(routing.restricted, true)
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
  const key = "claimed-host"
  const id = "trace"
  await call("omo_workflow", {
    action: "start",
    key,
    pool: true,
    capacity: 1,
    nodes: [
      { id: "source", prompt: "Inspect the disposable caveat" },
      { id, role: "explore", prompt: "Trace the disposable file", dependsOn: ["source"] },
    ],
  })
  await call("omo_workflow", { action: "close", key })
  await call("omo_task", { action: "claim", key, id: "source" })
  await call("omo_task", {
    action: "complete",
    key,
    id: "source",
    attempt: 1,
    decision: "Inspect caveat",
    evidence: "x".repeat(680) + "HOLD_RELEASE",
  })
  const source = await call("omo_status", { key, id: "source", attempt: 1, detail: "result" })
  assert.equal(source.outcome.indexOf("HOLD_RELEASE"), 680)
  const [assignment] = (await call("omo_task", { action: "claim", key })).assignments
  const { spawn, attempt } = assignment
  assert.ok(spawn.message.includes(source.sha256))
  assert.match(spawn.message, /omo_status/)
  assert.doesNotMatch(spawn.message, /HOLD_RELEASE/)
  const worker = "/root/" + spawn.task_name
  await send([spawn], "Check the disposable assignments", { key, id, worker, attempt })
  const [receipt] = (await call("omo_status", { key, detail: "updates" })).items
  assert.equal(receipt.status, "acknowledged")
  assert.equal(receipt.delivered, true)
  const decision = JSON.parse(readWorker(worker)).input.find(
    (item) => item.type === "custom_tool_call_output",
  )
  assert.match(JSON.stringify(decision) ?? "missing", /DEFER_SHIPPING/)
  const { task } = await call("omo_status", { key, id })
  assert.equal(task.launch.handle, worker)
  assert.equal(task.launch.status, "stopped")
  assert.equal(task.launch.confirmed, true)
  assert.ok(readWorker(worker).includes(task.launch.delivery))
  assert.ok(readWorker(worker).includes(source.sha256))
  assert.equal(task.worker, worker)
  await call("omo_task", {
    action: "complete",
    key,
    id,
    attempt,
    evidence: "Checked the worker receipt on the outgoing fixture request",
  })
  const result = await call("omo_status", { key, id })
  assert.equal(result.status, "completed")
  assert.equal(result.history.filter((e) => e.event === "worker-terminal").length, 1)
  assert.equal(result.task.delivery, task.launch.delivery)
  results[0].claimed = { attempt, delivery: task.launch.delivery, status: result.status }
  // Report an interrupted fixture action. No device operation is issued.
  const record = async (delivery) =>
    (await call("omo_workflow", { action: "delivery", key, delivery })).delivery
  const intent = { stage: "intent", operation: "desktop", target: "fixture-window", permission: true }
  const { revision } = await record(intent)
  const pending = await record({ stage: "pending", revision, permission: true, observed: true })
  const lost = await record({ stage: "device_unavailable", revision: pending.revision })
  await assert.rejects(record({ ...intent, revision: lost.revision }), /Reconcile/)
  const handoff = await call("omo_status", { key, detail: "handoff" })
  assert.equal(handoff.next.hold, "reconcile_delivery")
  assert.equal(handoff.inspectEffect, true)
  for (const report of [handoff, await call("omo_status", { key, detail: "feedback" })]) {
    assert.equal(report.status, "completed")
    assert.equal(report.localOnly, true)
    assert.equal(report.delivery.stage, "device_unavailable")
    assert.doesNotMatch(JSON.stringify(report), /fixture-window|claimed-host|HOLD_RELEASE/)
  }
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
    ["architect", "unspecified-high"],
    ["skeptic", "unspecified-low"],
    ["researcher", "deep"],
    ["validator", "unspecified-high"],
    ["creative", "visual-engineering"],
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
  const legacy = { writing: "unspecified-low", artistry: "visual-engineering", git: "quick" }
  const roster = groups.map(([role, category], i) => {
    const choice = all.categories[legacy[category]] ?? {
      model: [luna, sol, parent][i % 3],
      reasoning: ["high", "medium", "xhigh", "low"][i % 4],
    }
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
      const label =
        role === "executor" ? (legacy[category] ?? category) : role === "qa" ? "qa-executor" : role
      const prompt = readFileSync(join(installed, "prompts", group, label + ".md"), "utf8").trim()
      if (role === "executor") assert.ok(spawn.task_name.includes("__" + label.replaceAll("-", "_") + "__"))
      rows.push({ ...entry, role: role === "executor" ? category : role, spawn, prompt })
    }
    const starts = await send(rows.map((r) => r.spawn))
    const { workers } = await call("omo_status", { detail: "workers" })
    for (const row of rows) {
      const target = "/root/" + row.spawn.task_name
      const request = readWorker(target)
      const receipt = workers.find((job) => job.name === row.spawn.task_name)
      const diagnostic = {
        request: Boolean(request),
        handle: receipt?.handle === target,
        delivery: Boolean(receipt?.delivery),
        confirmed: Boolean(receipt?.confirmed),
        failure: receipt?.failure,
        observed: receipt?.routing?.observed,
        identityRejected: request?.includes("OMO could not identify this worker safely"),
        skipped: request?.includes("Oh My Codex skipped this hook"),
        received: request?.includes("OMO worker receipt"),
        starts,
      }
      assert.equal(
        request?.includes(shared),
        row.role !== "plan-reviewer",
        row.role + " memory scope " + JSON.stringify(diagnostic),
      )
      assert.equal(receipt?.handle, target)
      results.push(reviewRow(row, request, receipt))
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
