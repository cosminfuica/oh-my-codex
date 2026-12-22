import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { promisify } from "node:util"
import { cli, fixture, plugin } from "./fixture.mjs"
import { desktop, model, sol } from "./worker-fixture.mjs"
import { json, sessionContext, write } from "../plugins/oh-my-codex/lib/storage.mjs"

const node = (id, fields) => ({ id, prompt: "Check " + id, ...fields })
const task = (id, attempt = 1) => ({ id, attempt, evidence: "Checked " + id })
const cancel = (id, attempt = 1) => ({ id, attempt, reason: "Withdraw " + id })

test("CLI waits track concurrent tasks, idle, retries and retired team history", async (t) => {
  const f = fixture(t)
  const call = async (name, args) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, [cli, name, JSON.stringify({ key: "work", ...args })], {
          cwd: f.root,
          env: { HOME: f.home, PATH: process.env.PATH, CODEX_THREAD_ID: f.ctx.session },
        })
      ).stdout,
    )
  const status = (detail, args) => call("status", { detail, ...args })
  const workflow = (action, args) => call("workflow", { action, ...args })
  await workflow("start", {
    name: "Review",
    pool: true,
    nodes: [node("a"), node("b"), node("c", { dependsOn: ["a"] })],
  })
  const first = await status("dag")
  assert.deepEqual(first.items[2].dependsOn, ["a"])
  const claims = await Promise.all(["a", "b"].map((id) => call("task", { action: "claim", id })))
  assert.deepEqual(
    claims.map((c) => c.assignments[0].id),
    ["a", "b"],
  )
  const changes = await status("dag", { after: first.position })
  assert.deepEqual(
    changes.items.map((row) => row.id),
    ["a", "b"],
  )
  assert.equal((await status("wait", { id: "a", timeoutMs: 20 })).timedOut, true)
  const [wake] = await Promise.all([
    status("wait", { id: "a", timeoutMs: 5000 }),
    call("task", { action: "fail", ...task("a") }),
  ])
  assert.equal(wake.task.status, "failed")
  assert.equal(wake.idle, false)
  assert.equal((await status("wait", { after: changes.position })).timedOut, false)
  await workflow("retry", { id: "a", reason: "Recheck" })
  await call("task", { action: "claim", id: "a" })
  await assert.rejects(workflow("cancel_task", cancel("a")), /stale/i)
  await call("task", { action: "complete", ...task("a", 2) })
  await call("task", { action: "claim", id: "c" })
  await Promise.all(["b", "c"].map((id) => call("task", { action: "complete", ...task(id) })))
  const idle = await status("wait", { timeoutMs: 0 })
  assert.equal(idle.idle, true)
  assert.equal(idle.status, "active")
  await assert.rejects(workflow("retire"), /close|active/i)
  await workflow("close")
  await workflow("retire")
  const team = await status("team")
  assert.equal(team.name, "Review")
  assert.ok(team.retiredAt)
  assert.deepEqual(
    team.items.filter((row) => row.id === "a").map((row) => [row.attempt, row.status]),
    [
      [1, "failed"],
      [2, "completed"],
    ],
  )
  assert.equal((await status("yield")).items.length, 4)
  assert.ok((await status("result", { id: "a", attempt: 2 })).sha256)
  await assert.rejects(workflow("resume"), /retired/)
})

function packets(f, requests) {
  const reply = execFileSync(process.execPath, [join(plugin, "bin/server.mjs")], {
    input: requests.map((r) => JSON.stringify({ jsonrpc: "2.0", ...r })).join("\n") + "\n",
    cwd: f.root,
    env: { HOME: f.home, PLUGIN_DATA: f.data, PATH: process.env.PATH },
    timeout: 5000,
  })
  return reply
    .toString()
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
}

function stdio(f, name, args) {
  const params = {
    name: "omo_" + name,
    arguments: { key: "work", ...args },
    _meta: { threadId: f.ctx.session },
  }
  const [{ result }] = packets(f, [{ id: 1, method: "tools/call", params }])
  if (result.isError) throw new Error(result.content[0].text)
  return JSON.parse(result.content[0].text)
}

test("finishing a prerequisite wakes its dependent without waking independent tasks", async (t) => {
  const f = fixture(t)
  f.workflow("start", { nodes: [node("build"), node("publish", { dependsOn: ["build"] }), node("other")] })
  f.task("claim", { id: "build" })
  const after = f.status({ detail: "dag" }).position
  f.task("complete", { id: "build", attempt: 1, evidence: "Build checked" })
  const wait = (id) => f.status({ detail: "wait", id, after, timeoutMs: 0 })
  assert.equal((await wait("publish")).timedOut, false)
  assert.equal((await wait("other")).timedOut, true)
  const delta = f.status({ detail: "dag", after })
  assert.deepEqual(
    delta.items.map((row) => row.id),
    ["build", "publish"],
  )
  assert(delta.ready.includes("publish"))
})

for (const pool of [false, true]) {
  for (const action of ["cancel_task", "retry"]) {
    test(`DAG and task waits agree on indirect changes after ${action} with pool=${pool}`, (t) => {
      const f = desktop(t)
      f.workflow("start", {
        pool,
        nodes: [node("build"), node("publish", { dependsOn: ["build"] }), node("other")],
      })
      if (action === "retry") {
        f.task("claim", { id: "build" })
        f.task("block", task("build"))
      }
      const after = f.status({ detail: "dag" }).position
      f.workflow(action, cancel("build", action === "retry" ? 1 : 0))
      const wait = (id) => stdio(f, "status", { detail: "wait", id, after, timeoutMs: 100 })
      const result = wait("publish")
      assert.equal(result.task.status, action === "retry" ? "pending" : "blocked")
      assert.equal(result.timedOut, false)
      const delta = f.status({ detail: "dag", after })
      assert.deepEqual(
        delta.items.map((row) => row.id),
        ["build", "publish"],
      )
      assert.equal(delta.items[1].status, result.task.status)
      assert.equal(wait("other").timedOut, true)
    })
  }
}

function assignedPool(t, fallback = false) {
  const f = desktop(t)
  if (fallback) {
    write(f.home, ".codex/models_cache.json", {
      models: [model, sol].map((slug) => ({
        slug,
        visibility: "list",
        supported_reasoning_levels: [{ effort: "high" }],
      })),
    })
    write(f.home, ".codex/oh-my-codex/settings.jsonc", { agents: { executor: { models: [model, sol] } } })
  }
  f.workflow("start", { pool: true, nodes: [node("a"), node("other")] }, f.bound())
  const { spawn } = f.task("claim", { id: "a" }, f.bound()).assignments[0]
  f.post(f.pre(spawn.task_name, spawn))
  f.start(spawn.task_name, "child")
  const worker = "/root/" + spawn.task_name
  f.task("assign", { worker, id: "a", attempt: 1 }, f.bound())
  return f
}

test("legacy cancellation after retry leaves the stopped worker superseded and the ledger intact", (t) => {
  const f = assignedPool(t)
  f.fire("SubagentStop", { agent_id: "child" })
  f.workflow("retry", { ...cancel("a"), inspection: "No partial writes" }, f.bound())
  const prior = f.status({ detail: "team" })
  f.workflow("cancel", {}, f.bound())
  // 0.6.6 wrote the pending cancellation against the previous attempt.
  const path = ".oh-my-codex/runs/work.json"
  const run = json(f.root, path)
  const pending = run.ledger.find((entry) => entry.event === "cancel-pending")
  Object.assign(pending, { event: "cancel-task", attempt: 1 })
  f.put(path, run)
  const saved = readFileSync(join(f.root, path))
  assert.deepEqual(stdio(f, "status", { detail: "team" }).items, prior.items)
  assert.deepEqual(
    stdio(f, "status", { detail: "yield" }).items.map((row) => [row.id, row.attempt]),
    [["other", 0]],
  )
  assert.equal(f.status({ detail: "dag", after: prior.position }).items[0].status, "cancelled")
  assert.deepEqual(f.status({ detail: "ledger" }).ledger, run.ledger)
  assert.deepEqual(readFileSync(join(f.root, path)), saved)
})

function restore(f) {
  return f.fire("SessionStart", { source: "resume" }).hookSpecificOutput?.additionalContext ?? ""
}

test("an idle pool accepts new work and a retired blocked team stays out of recovery", (t) => {
  const f = desktop(t)
  f.workflow("start", { pool: true, nodes: [node("a")] }, f.bound())
  f.task("claim", {}, f.bound())
  f.task("complete", task("a"), f.bound())
  assert.match(restore(f), /awaiting input/i)
  f.workflow("add", { nodes: [node("b")] }, f.bound())
  assert.match(restore(f), /Check readiness for row b/)
  f.task("claim", {}, f.bound())
  f.task("block", task("b"), f.bound())
  f.workflow("close", {}, f.bound())
  assert.match(restore(f), /run work is blocked/)
  f.workflow("retire", {}, f.bound())
  assert.doesNotMatch(restore(f), /run work/)
  assert.equal(f.status({ detail: "team" }).items[1].status, "blocked")
})

test("retirement keeps unresolved decisions and unconfirmed workers visible on resume", (t) => {
  const f = fixture(t)
  f.workflow("start", { nodes: [node("a")] })
  f.task("claim")
  f.task("assign", { id: "a", attempt: 1, worker: "external-worker" })
  f.task("complete", { ...task("a"), unresolved: "Choose region" })
  f.workflow("retire")
  const context = restore(f)
  assert.match(context, /run work is retired/)
  assert.match(context, /external-worker.*unconfirmed/)
  assert.match(context, /Choose region/)
})

test("an uncertain delivery remains visible until resolved before retirement", (t) => {
  const f = desktop(t)
  f.workflow("start", { nodes: [node("a")] }, f.bound())
  const record = (delivery) => f.workflow("delivery", { delivery }, f.bound()).delivery
  const intent = record({ operation: "send", target: "batch", stage: "intent", permission: true })
  const pending = record({ stage: "pending", revision: intent.revision, permission: true, observed: true })
  f.workflow("cancel", {}, f.bound())
  assert.throws(() => f.workflow("retire", {}, f.bound()), /Reconcile delivery/)
  assert.match(restore(f), /Reconcile the actual effect/)
  record({ stage: "absent", revision: pending.revision, observed: true })
  f.workflow("retire", {}, f.bound())
  assert.doesNotMatch(restore(f), /run work/)
})

test("escalating a stop to run cancellation yields the attempt only after the matching host stop", (t) => {
  const f = assignedPool(t)
  const results = (cursor = 0) => stdio(f, "status", { detail: "yield", cursor })
  const stop = stdio(f, "workflow", { action: "cancel_task", ...cancel("a") })
  assert.equal(stop.cancellation.status, "stopping")
  assert.deepEqual(stdio(f, "workflow", { action: "cancel" }).workersToStop, [stop.cancellation.target])
  for (const detail of ["pool", "dag", "team"]) {
    const view = stdio(f, "status", { detail })
    assert.equal(view.items.find((row) => row.id === "a").status, "stopping", detail)
  }
  const first = results()
  assert.deepEqual(
    first.items.map((row) => row.id),
    ["other"],
  )
  assert.ok(restore(f).includes(stop.cancellation.target))
  // Reload the old whole-run cancellation format with an early terminal entry.
  const path = ".oh-my-codex/runs/work.json"
  const run = json(f.root, path)
  run.ledger.splice(-2, 0, { event: "cancel-task", id: "a", attempt: 1, status: "cancelled" })
  f.put(path, run)
  f.fire("SubagentStop", { agent_id: "unrelated" })
  assert.deepEqual(results(first.total).items, [])
  assert.throws(() => stdio(f, "workflow", { action: "retire" }), /termination/)
  f.fire("SubagentStop", { agent_id: "child", status: "interrupted" })
  for (const detail of ["pool", "dag", "team"]) {
    const view = stdio(f, "status", { detail })
    assert.equal(view.items.find((row) => row.id === "a").status, "cancelled", detail)
  }
  assert.doesNotMatch(restore(f), /run work/)
  assert.deepEqual(
    results(first.total).items.map((row) => [row.id, row.status]),
    [["a", "cancelled"]],
  )
  stdio(f, "workflow", { action: "retire" })
  assert.equal(results().total, 2)
})

test("repeated cancellation keeps its first reason, rejects failed host observations and settles once", (t) => {
  const f = assignedPool(t)
  const stop = (reason) => stdio(f, "workflow", { action: "cancel_task", ...cancel("a"), reason })
  const { target } = stop("Original reason").cancellation
  const agent = { agent_name: target, agent_id: "child", agent_status: "completed" }
  const observe = (fields) =>
    f.fire("PostToolUse", {
      tool_name: "collaborationlist_agents",
      tool_response: { agents: [agent] },
      ...fields,
    })
  for (const failure of [
    { status: "failed" },
    { denied: true },
    { timed_out: true },
    { tool_response: { agents: [agent, agent] } },
    { tool_response: { agents: [{ ...agent, agent_id: "other-generation" }] } },
    { tool_response: { agents: [{ ...agent, agent_status: "not_found" }] } },
  ]) {
    observe(failure)
    assert.equal(stop("Retry").cancellation.status, "stopping")
    assert.equal(stdio(f, "status", { detail: "yield" }).total, 0)
  }
  observe()
  assert.match(restore(f), /cancel_task.*row a attempt 1/)
  assert.equal(stop("Final confirmation").cancellation.status, "cancelled")
  f.fire("SubagentStop", { agent_id: "child" })
  const results = stdio(f, "status", { detail: "yield" })
  assert.equal(results.total, 1)
  assert.equal(results.items[0].outcome, "Original reason")
  const { ledger } = f.status({ detail: "ledger" })
  assert.equal(ledger.filter((e) => e.event === "stop-requested").length, 1)
  assert.equal(ledger.filter((e) => e.event === "worker-terminal").length, 1)
})

for (const action of ["cancel_task", "cancel"]) {
  for (const host of ["failed", "stopped"]) {
    test(`${action} after direct retry of a ${host} worker cancels only the pending task`, (t) => {
      const f = assignedPool(t, host === "failed")
      const status = (detail, args) => stdio(f, "status", { detail, ...args })
      if (host === "failed") {
        const agent_name = status("team").items[0].worker
        const agent_status = { errored: { code: "server_overloaded" } }
        f.fire("PostToolUse", {
          tool_name: "collaborationlist_agents",
          tool_input: {},
          tool_response: { agents: [{ agent_name, agent_status }] },
        })
      } else f.fire("SubagentStop", { agent_id: "child" })
      stdio(f, "workflow", { action: "retry", ...cancel("a"), inspection: "No partial writes" })
      const prior = status("team")
      assert.equal(prior.items[0].status, "superseded")
      assert.equal(prior.items[0].host, host)
      assert.equal(prior.items[0].terminal, true)
      stdio(f, "workflow", { action, ...(action === "cancel_task" ? cancel("a") : null) })
      assert.equal(status("dag", { after: prior.position }).items[0].status, "cancelled")
      assert.deepEqual(status("team").items, prior.items)
      const results = status("yield")
      assert.deepEqual(
        results.items.map((row) => [row.id, row.attempt, row.status]),
        action === "cancel" ? [["other", 0, "cancelled"]] : [],
      )
      assert.deepEqual(status("yield", { cursor: results.total }).items, [])
    })
  }

  test(`${action} after reclaim yields only the new attempt and never-claimed tasks`, (t) => {
    const f = assignedPool(t)
    f.fire("SubagentStop", { agent_id: "child" })
    f.workflow("retry", { ...cancel("a"), inspection: "No partial writes" }, f.bound())
    stdio(f, "task", { action: "claim", id: "a" })
    if (action === "cancel_task") stdio(f, "workflow", { action, ...cancel("a", 2) })
    stdio(f, "workflow", { action, ...(action === "cancel_task" ? cancel("other", 0) : null) })
    f.fire("SubagentStop", { agent_id: "child" })
    assert.deepEqual(
      f.status({ detail: "team" }).items.map((row) => row.status),
      ["superseded", "cancelled"],
    )
    const results = stdio(f, "status", { detail: "yield" })
    assert.deepEqual(
      results.items.map((row) => [row.id, row.attempt, row.status]),
      [
        ["a", 2, "cancelled"],
        ["other", 0, "cancelled"],
      ],
    )
    assert.deepEqual(stdio(f, "status", { detail: "yield", cursor: results.total }).items, [])
  })

  test(`${action} after takeover keeps an unlaunched claim superseded`, (t) => {
    const f = desktop(t)
    f.workflow("start", { pool: true, nodes: [node("a")] }, f.bound())
    f.task("claim", {}, f.bound())
    f.fire("UserPromptSubmit", { session_id: "other", prompt: "Take over" })
    const other = sessionContext(f.data, "other")
    f.workflow("resume", { takeover: true }, other)
    f.workflow(action, action === "cancel_task" ? cancel("a") : {}, other)
    const status = (detail) => f.call("status", { key: "work", detail }, other)
    assert.equal(status("dag").items[0].status, "cancelled")
    assert.equal(status("team").items[0].status, "superseded")
    assert.deepEqual(status("yield").items, [])
  })

  test(`${action} before reclaim preserves a single yield for the failed attempt`, (t) => {
    const f = assignedPool(t)
    f.fire("SubagentStop", { agent_id: "child" })
    f.task("fail", task("a"), f.bound())
    f.workflow("retry", { ...cancel("a"), inspection: "No partial writes" }, f.bound())
    stdio(f, "workflow", { action, ...(action === "cancel_task" ? cancel("a") : null) })
    const results = stdio(f, "status", { detail: "yield" }).items.filter((row) => row.id === "a")
    assert.deepEqual(
      results.map((row) => [row.attempt, row.status]),
      [[1, "failed"]],
    )
    assert.equal(f.status({ detail: "team" }).items[0].status, "failed")
    assert.equal(f.status({ detail: "dag" }).items[0].status, "cancelled")
  })
}

test("stdio cancels one attempt, requires its actual stop and rejects late callbacks", (t) => {
  const f = desktop(t)
  const workflow = (action, args) => stdio(f, "workflow", { action, ...args })
  workflow("start", {
    pool: true,
    nodes: [
      node("a", { writes: ["src"] }),
      node("b"),
      node("c", { dependsOn: ["a"] }),
      node("d", { writes: ["src"] }),
    ],
  })
  const { spawn } = stdio(f, "task", { action: "claim", id: "a" }).assignments[0]
  const worker = "/root/" + spawn.task_name
  const launch = f.pre(spawn.task_name, spawn)
  f.post(launch)
  f.start(spawn.task_name, "child")
  stdio(f, "task", { action: "assign", worker, id: "a", attempt: 1 })
  const path = ".oh-my-codex/runs/work.json"
  const original = json(f.root, path)
  assert.throws(
    () => f.call("status", { key: "work", detail: "team" }, sessionContext(f.data, "child")),
    /Workers/,
  )
  const stop = () => workflow("cancel_task", cancel("a"))
  const pending = stop()
  assert.deepEqual(pending.workersToStop, [worker])
  assert.equal(pending.cancellation.status, "stopping")
  assert.equal(f.edit("child", "src/item"), "deny")
  const stopping = json(f.root, path)
  f.put(path, original)
  assert.equal(f.edit("child", "src/item"), "deny")
  assert.throws(() => sessionContext(f.data, "child"), /binding/)
  const forged = structuredClone(stopping)
  forged.nodes[0].launch.terminal = true
  f.put(path, forged)
  assert.throws(stop, /verify current host/)
  f.put(path, stopping)
  assert.throws(() => f.task("claim", { id: "d" }, f.bound()), /ready/)
  assert.throws(() => f.task("block", task("a"), f.bound()), /cancell/i)
  f.task("claim", { id: "b" }, f.bound())
  f.task("complete", task("b"), f.bound())
  f.fire("PostToolUse", {
    tool_name: "collaborationinterrupt_agent",
    tool_input: { target: worker },
    tool_response: { timed_out: true },
  })
  f.fire("SubagentStop", { agent_id: "other" })
  assert.equal(stop().cancellation.status, "stopping")
  assert.equal(
    f.status({ detail: "yield" }).items.some((row) => row.id === "a"),
    false,
  )
  f.fire("SubagentStop", { agent_id: "child", status: "interrupted" })
  assert.equal(stop().cancellation.status, "cancelled")
  assert.deepEqual(f.status().ready, ["d"])
  assert.equal(f.status({ id: "c" }).task.blockedBy, "a")
  assert.throws(() => sessionContext(f.data, "child"), /binding/)
  f.post(launch)
  f.fire("SubagentStop", { agent_id: "child", status: "completed" })
  assert.throws(() => f.task("complete", task("a"), f.bound()), /Stale/)
  workflow("cancel_task", cancel("d", 0))
  workflow("close")
  workflow("retire")
  const members = stdio(f, "status", { detail: "team" })
  assert.equal(members.items[0].worker, worker)
  assert.equal(members.items[0].status, "cancelled")
  assert.equal(f.status({ detail: "yield" }).items.filter((row) => row.id === "a").length, 1)
})

test("DAG bytes, cursors and progress positions stay bounded across large fan-in and mutation", async (t) => {
  const f = fixture(t)
  const ids = Array.from({ length: 600 }, (_, i) => "task" + String(i).padStart(76, "0"))
  const nodes = [node("join", { dependsOn: ids }), ...ids.map((id) => node(id))]
  f.workflow("start", { nodes })
  const dag = (args = {}) => f.status({ detail: "dag", ...args })
  const page = dag()
  assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 50_000)
  const next = { cursor: page.nextCursor, revision: page.revision }
  assert.deepEqual(
    [...page.items, ...dag(next).items].filter((n) => n.id === "join").flatMap((n) => n.dependsOn),
    ids,
  )
  assert.deepEqual(dag({ after: page.position }).items, [])
  assert.throws(() => dag({ limit: 51 }), /limit/)
  assert.throws(() => dag({ after: page.position + 1 }), /position/)
  await assert.rejects(f.status({ detail: "wait", timeoutMs: 30_001 }), /30000/)
  f.workflow("cancel_task", cancel(ids[0], 0))
  assert.throws(() => dag(next), /Stale/)
  assert.equal(dag({ after: page.position }).items[0].blockedBy, ids[0])
})

test("stdio serves ping and aborts a pending wait without a write", (t) => {
  const f = desktop(t)
  f.workflow("start", { nodes: [node("a")] }, f.bound())
  const params = {
    name: "omo_status",
    arguments: { detail: "wait", key: "work", id: "a", timeoutMs: 30_000 },
    _meta: { threadId: f.ctx.session },
  }
  const [ping, wait] = packets(f, [
    { id: 1, method: "tools/call", params },
    { id: 2, method: "ping" },
    { method: "notifications/cancelled", params: { requestId: 1 } },
  ])
  assert.equal(ping.id, 2)
  assert.equal(wait.result.isError, true)
  assert.match(wait.result.content[0].text, /abort/i)
  assert.equal(f.status({ detail: "ledger" }).ledger.length, 1)
})

test("a moved lead cannot wait, stop, or retire the new owner's work", async (t) => {
  const f = desktop(t)
  const session_id = "other"
  f.fire("UserPromptSubmit", { session_id, prompt: "Take over" })
  const other = sessionContext(f.data, session_id)
  f.workflow("start", { pool: true, nodes: [node("a")] }, f.bound())
  const spawn = f.task("claim", {}, f.bound()).assignments[0].spawn
  const launch = f.pre(spawn.task_name, spawn)
  const wait = f.status({ detail: "wait", id: "a", timeoutMs: 1000 })
  f.workflow("resume", { takeover: true }, other)
  await assert.rejects(wait, /owned/)
  assert.throws(() => f.workflow("cancel_task", cancel("a"), f.bound()), /another thread/)
  assert.throws(() => f.workflow("retire", {}, f.bound()), /owned/)
  const stop = () => f.workflow("cancel_task", cancel("a"), other).cancellation
  assert.equal(stop().status, "stopping")
  f.post(launch)
  f.start(spawn.task_name, "late")
  assert.equal(f.edit("late"), "deny")
  assert.equal(stop().target, "/root/" + spawn.task_name)
  f.fire("SubagentStop", { agent_id: "late" })
  assert.equal(stop().status, "cancelled")
  f.workflow("close", {}, other)
  assert.ok(f.workflow("retire", {}, other).retiredAt)
})

test("prior members remain visible without controlling a replacement or retiring its live worker", async (t) => {
  const f = desktop(t)
  const workflow = (action, args = {}) => f.workflow(action, args, f.bound())
  workflow("start", { pool: true, nodes: [node("a", { writes: ["src"] })] })
  function launch(child) {
    const { spawn, attempt } = f.task("claim", {}, f.bound()).assignments[0]
    f.post(f.pre(spawn.task_name, spawn))
    f.start(spawn.task_name, child)
    const worker = "/root/" + spawn.task_name
    f.task("assign", { id: "a", attempt, worker }, f.bound())
    return worker
  }
  const first = launch("first")
  f.fire("SubagentStop", { agent_id: "first" })
  f.task("fail", task("a"), f.bound())
  workflow("retry", { id: "a", attempt: 1, reason: "Check again", inspection: "No partial writes" })
  const next = launch("replacement")
  f.fire("SubagentStop", { agent_id: "first", status: "interrupted" })
  assert.equal(f.edit("first", "src/a"), "deny")
  assert.equal(f.edit("replacement", "src/a"), undefined)
  const team = () => f.status({ detail: "team" })
  assert.deepEqual(
    team().items.map((m) => [m.attempt, m.worker, m.confirmed, m.status]),
    [
      [1, first, true, "failed"],
      [2, next, true, "running"],
    ],
  )
  workflow("cancel")
  assert.throws(() => workflow("retire"), /termination/)
  assert.equal((await f.status({ detail: "wait", timeoutMs: 0 })).idle, false)
  f.fire("SubagentStop", { agent_id: "replacement" })
  assert.deepEqual(workflow("retire").running, [])
  assert.deepEqual(
    team().items.map((m) => m.status),
    ["failed", "cancelled"],
  )
})
