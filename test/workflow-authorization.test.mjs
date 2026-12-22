import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, rmdirSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { test } from "node:test"
import { setImmediate, setTimeout as delay } from "node:timers/promises"
import { publishDenial } from "../plugins/oh-my-codex/lib/decisions.mjs"
import { json, read, sessionFile } from "../plugins/oh-my-codex/lib/storage.mjs"
import { task } from "../plugins/oh-my-codex/lib/tasks.mjs"
import { invoke, writerIdle } from "../plugins/oh-my-codex/lib/tools.mjs"
import { plugin } from "./fixture.mjs"
import { prepare } from "./plan-fixture.mjs"
import { desktop } from "./worker-fixture.mjs"

const run = ".oh-my-codex/runs/work.json"
const writer = ".oh-my-codex/write.lock"
const nodes = [{ id: "draft", prompt: "Check the draft" }]

test("a hook taking the thread lock after discovery cannot lose a workflow start or its continuation", async (t) => {
  const f = desktop(t)
  const ctx = f.bound()
  const args = { action: "start", key: "work", nodes }
  const thread = join(f.data, sessionFile(ctx.session) + ".lock")
  const start = writerIdle(ctx, "omo_workflow", args).then(() => invoke(ctx, "omo_workflow", args))
  mkdirSync(thread)
  const release = setTimeout(() => rmdirSync(thread), 60)
  t.after(() => clearTimeout(release))
  const result = await start
  assert.equal(result.warning, undefined)
  assert.equal(result.status, "active")
  assert.equal(json(f.root, run).ledger.filter((e) => e.event === "started").length, 1)
  assert.match(
    f.fire("Stop", { last_assistant_message: "Fixture complete." }).reason,
    /unfinished work in work/,
  )
})

test("a workspace race after discovery frees the thread and honors cancellation before a write", async (t) => {
  const f = desktop(t)
  const ctx = f.bound()
  const args = { action: "start", key: "work", nodes }
  const controller = new AbortController()
  await writerIdle(ctx, "omo_workflow", args, controller.signal)
  const directory = join(f.root, writer)
  mkdirSync(directory, { recursive: true })
  const result = invoke(ctx, "omo_workflow", args, controller.signal)
  f.fire("UserPromptSubmit", { turn_id: "new", prompt: "Another turn" })
  controller.abort()
  rmdirSync(directory)
  await assert.rejects(result, { name: "AbortError" })
  assert.equal(read(f.root, run), null)
  assert.deepEqual(f.bound().plans, [])
  assert.equal(f.bound().turn, "new")
})

for (const [tool, args, change] of [
  ["task", { action: "claim" }, "interrupt"],
  ["workflow", { action: "resume" }, "veto"],
  ["workflow", { action: "start", nodes }, "next turn"],
  ["workflow", { action: "add", nodes: [{ id: "second", prompt: "Check" }] }, "plan"],
  ["research", { action: "claim", id: "fact", statement: "Check" }, "rebind"],
  ["task", { action: "claim" }, "busy writer"],
  ["workflow", { action: "resume" }, "busy thread"],
]) {
  test("queued " + tool + " " + args.action + " rejects " + change, { timeout: 10_000 }, async (t) => {
    const f = desktop(t)
    if (args.action !== "start") f.workflow("start", { nodes }, f.bound())
    if (args.action === "resume") f.workflow("pause", {}, f.bound())
    const before = read(f.root, run)
    const lock =
      change === "busy thread" ? join(f.data, sessionFile(f.ctx.session) + ".lock") : join(f.root, writer)
    mkdirSync(lock, { recursive: true })
    const child = spawn(process.execPath, [join(plugin, "bin/server.mjs")], {
      cwd: f.root,
      env: { HOME: f.home, CODEX_HOME: join(f.home, ".codex"), PLUGIN_DATA: f.data, PATH: "" },
      stdio: ["pipe", "pipe", "ignore"],
    })
    t.after(() => child.kill())
    const exit = once(child, "close")
    const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const send = (id, method, params) =>
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
    send(1, "tools/call", {
      name: "omo_" + tool,
      arguments: { key: "work", ...args },
      _meta: { threadId: f.ctx.session },
    })
    send(2, "ping")
    assert.equal(JSON.parse((await replies.next()).value).id, 2)
    if (change === "interrupt") f.fire("Interrupt")
    if (change === "veto") f.fire("Stop", { denied: true })
    if (change === "next turn") f.fire("UserPromptSubmit", { turn_id: "next", prompt: "Continue" })
    if (change === "plan") f.fire("SessionStart", { source: "resume", permission_mode: "plan" })
    if (change === "rebind") f.fire("UserPromptSubmit", { cwd: f.home, prompt: "Check" })
    if (change.startsWith("busy")) {
      // Release after the two-second budget but during a second, blocking wait if one starts.
      await delay(2300)
      send(undefined, "notifications/cancelled", { requestId: 1 })
      send(3, "ping")
      assert.equal(read(f.root, run), before)
    }
    rmdirSync(lock)
    child.stdin.end()
    const { id, result } = JSON.parse((await replies.next()).value)
    if (change.startsWith("busy")) assert.equal(JSON.parse((await replies.next()).value).id, 3)
    assert.deepEqual(await exit, [0, null])
    assert.equal(id, 1)
    assert.equal(read(f.root, run), before)
    for (const root of [f.root, f.home]) assert.equal(read(root, ".oh-my-codex/research/work.json"), null)
    assert.equal(result.isError, true)
    assert.match(result.content[0].text, change.startsWith("busy") ? /busy/i : /changed|veto|interrupt|plan/i)
  })
}

test("a deadline crossed during lock inspection reports Busy without a timer warning", async (t) => {
  const f = desktop(t)
  const ctx = f.bound()
  const lock = join(f.root, writer)
  mkdirSync(lock, { recursive: true })
  const warnings = []
  const record = (warning) => warnings.push(warning.name)
  process.on("warning", record)
  t.after(() => process.off("warning", record))
  let now = 0
  t.mock.method(performance, "now", () => (now += 2001))
  await assert.rejects(writerIdle(ctx, "omo_task", { action: "claim" }), /busy/i)
  await setImmediate()
  assert.deepEqual(warnings, [])
  rmdirSync(lock)
})

test("an interrupt while acquiring the writer prevents a direct claim but permits cleanup", (t) => {
  const f = desktop(t)
  const ctx = f.bound()
  f.workflow("start", { nodes }, ctx)
  const before = read(f.root, run)
  const lock = join(f.root, writer)
  mkdirSync(lock)
  t.mock.method(
    Atomics,
    "wait",
    () => {
      f.fire("Interrupt")
      rmdirSync(lock)
    },
    { times: 1 },
  )
  assert.throws(() => f.task("claim", {}, ctx), /interrupt/i)
  assert.equal(read(f.root, run), before)
  assert.equal(f.workflow("pause", {}, f.bound()).status, "paused")
  assert.equal(f.workflow("cancel", {}, f.bound()).status, "cancelled")
})

test("withdrawal during evidence capture leaves the approved attempt unchanged", (t) => {
  const f = desktop(t)
  f.workflow("start", { nodes }, f.bound())
  const { decision } = f.workflow("request_decision", { id: "draft", actionLabel: "Check" }, f.bound())
  f.fire("UserPromptSubmit", { turn_id: "approved", prompt: decision.approve })
  f.task("claim", {}, f.bound())
  const ctx = f.bound()
  const before = read(f.root, run)
  const args = {
    action: "evidence",
    key: "work",
    id: "draft",
    attempt: 1,
    // Deliver the host's denial after authorization, while the writer holds both locks.
    get evidence() {
      publishDenial(ctx, json(ctx.data, sessionFile(ctx.session)), {
        hook_event_name: "UserPromptSubmit",
        turn_id: "withdraw",
        prompt: decision.deny,
      })
      return "Observed the draft"
    },
  }
  assert.throws(() => task(ctx, args, { concurrency: 1 }), /decision withdrawn/i)
  assert.equal(read(f.root, run), before)
})

test("cached planning permission cannot open a review in Codex Plan mode", (t) => {
  const f = prepare(t)
  const ctx = f.bound()
  const { revision } = f.review("inspect")
  f.fire("SessionStart", { source: "resume", permission_mode: "plan" })
  assert.throws(() => f.review("init", { revision }, ctx), /changed|plan/i)
  assert.equal(f.review("inspect").current, undefined)
})

test("an intervening user turn cannot inherit an in-flight loop mutation", async (t) => {
  const f = desktop(t)
  const create = () => f.call("loop", { operation: "create-goals", brief: "- Check input" }, f.bound())
  const pending = create()
  f.fire("UserPromptSubmit", { turn_id: "next", prompt: "Check something else" })
  const result = await pending
  assert.equal(read(f.root, ".oh-my-codex/ulw-loop/thread-1/goals.json"), null)
  assert.equal(result.ok, false)
  assert.match(result.error.message, /changed/i)
  assert.equal((await create()).ok, true)
})

for (const event of ["steering", "cancel", "compaction"]) {
  test("queued loop publication checks same-turn " + event, async (t) => {
    const f = desktop(t)
    const file = ".oh-my-codex/ulw-loop/thread-1/goals.json"
    const controller = new AbortController()
    const args = { operation: "create-goals", brief: "- Check input" }
    const start = () => invoke(f.bound(), "omo_loop", args, controller.signal)
    const pending = start()
    if (event === "cancel") controller.abort()
    else if (event === "steering") {
      f.fire("UserPromptSubmit", { prompt: "Instead, just summarize the evidence." })
    } else f.fire("SessionStart", { source: "compact" })
    const result = await pending
    if (event === "compaction") {
      assert.equal(result.ok, true)
      assert.equal(json(f.root, file).revision, 1)
      return
    }
    assert.equal(read(f.root, file), null)
    assert.equal(result.ok, false)
    assert.match(result.error.message, event === "cancel" ? /abort/i : /changed/i)
    assert.deepEqual(f.fire("Stop", { last_assistant_message: "Fixture complete." }), {})
    assert.equal((await f.call("loop", args, f.bound())).ok, true)
    assert.equal(json(f.root, file).revision, 1)
  })
}
