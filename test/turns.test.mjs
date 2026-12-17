import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, rmdirSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { cli, fixture } from "./fixture.mjs"
import { sessionContext } from "../plugins/oh-my-codex/lib/storage.mjs"

function host(t) {
  const f = fixture(t)
  const live = () => sessionContext(f.data, f.ctx.session)
  const start = (turn_id, permission_mode = "default", source = "resume") =>
    f.fire("SessionStart", { source, turn_id, permission_mode })
  const prompt = (turn_id, permission_mode) =>
    f.fire("UserPromptSubmit", { prompt: "Configure routing", turn_id, permission_mode })
  const configure = (revision) =>
    f.call(
      "workflow",
      {
        action: "configure",
        configuration: { routing: "weighted", ...(revision ? { apply: true, revision } : null) },
      },
      live(),
    )
  return { ...f, start, prompt, live, configure }
}

const claim = { action: "claim", key: "notes", id: "one", statement: "Check the local example" }
const processOptions = (f) => ({
  cwd: f.root,
  timeout: 5000,
  env: { HOME: f.home, PLUGIN_DATA: f.data, CODEX_THREAD_ID: f.ctx.session, PATH: "" },
})

test("a cold startup can inspect the project but needs real input before either entry point can write", (t) => {
  for (const turn_id of ["one", undefined]) {
    const f = host(t)
    f.start(turn_id, "default", "startup")
    assert.equal(f.call("status", {}, f.live()).workspace, f.root)
    assert.throws(() => f.call("research", claim, f.live()), /prompt|read-only/i)
    const write = () =>
      spawnSync(process.execPath, [cli, "research", JSON.stringify(claim)], processOptions(f))
    assert.equal(write().status, 1)
    assert(!existsSync(join(f.root, ".oh-my-codex/research/notes.json")))
    f.prompt("one", "default")
    assert.equal(write().status, 0)
    assert.equal(f.call("research", { key: "notes", action: "audit" }, f.live()).claims[0].id, "one")
  }
})

test("a known CLI thread cannot replace a required host receipt with a reported assignment or review", (t) => {
  const f = host(t)
  f.prompt("one", "default")
  const nodes = [{ id: "check", prompt: "Inspect the output" }]
  const request = (name, args) =>
    spawnSync(process.execPath, [cli, name, JSON.stringify(args)], processOptions(f))
  const send = (args) => request("task", { key: "work", id: "check", attempt: 1, ...args })
  f.workflow(
    "start",
    {
      nodes,
      mode: "ulw",
      objective: "Verify the scoped output",
      tier: "light",
      tierReason: "one sample",
      independentReview: true,
    },
    f.live(),
  )
  const { spawn } = f.task("claim", {}, f.live()).assignments[0]
  f.put("observed.txt", "checked")
  const assignment = send({ action: "assign", worker: "/root/" + spawn.task_name })
  assert.equal(assignment.status, 1)
  assert.match(assignment.stderr.toString(), /host|Codex/)
  const review = send({
    action: "complete",
    review: "Check the artifact",
    surface: "CLI",
    invocation: "read observed.txt",
    evidence: "observed",
    artifacts: ["observed.txt"],
    cleanup: "No fixture processes",
    reviewer: "/root/ghost",
    verdict: "confirmed",
  })
  assert.equal(review.status, 1)
  assert.match(review.stderr.toString(), /host|Codex/)
  const loop = request("loop", { operation: "checkpoint", qualityGateJson: "{}" })
  assert.equal(loop.status, 1)
  assert.match(loop.stderr.toString(), /host|Codex/)
  assert.equal(f.status().counts.running, 1)
  assert.equal(f.status({ id: "check" }).task.worker, undefined)
})

test("a bound CLI writer respects host changes while queued behind another writer", async (t) => {
  for (const end of [true, false]) {
    const f = host(t)
    f.prompt("one", "default")
    const lock = join(f.root, ".oh-my-codex/write.lock")
    mkdirSync(lock, { recursive: true })
    const child = spawn(process.execPath, [cli, "research", JSON.stringify(claim)], processOptions(f))
    const finished = once(child, "close")
    let message = ""
    child.stderr.on("data", (chunk) => {
      message += chunk
    })
    try {
      await delay(350)
      assert.equal(child.exitCode, null)
      if (end) f.fire("SessionEnd", { turn_id: "one" })
      else f.start("one", "read-only", "compact")
      assert(f.live().interrupted || f.live().permission === "read-only")
    } finally {
      rmdirSync(lock)
    }
    assert.deepEqual(await finished, [1, null])
    assert.match(message, /read-only|changed|interrupt|veto/)
    assert(!existsSync(join(f.root, ".oh-my-codex/research/notes.json")))
  }
})

for (const mode of ["read-only", "plan"]) {
  test("duplicate compact guidance still records " + mode + " permission", (t) => {
    const f = host(t)
    f.prompt("one", "default")
    const { revision } = f.configure()
    f.start("one", "default", "compact")
    assert.deepEqual(f.start("one", mode, "compact"), {})
    assert.equal(f.live().permission, mode)
    assert.throws(() => f.configure(revision), /read-only|plan/i)
  })
  test(
    "a named resume carries " + mode + " into its matching prompt when another turn already closed",
    (t) => {
      const f = host(t)
      f.prompt("one", "default")
      const { revision } = f.configure()
      f.fire("SessionEnd", { turn_id: "one" })
      f.start("two", mode)
      f.prompt("two", undefined)
      assert.equal(f.live().turn, "two")
      assert.equal(f.live().permission, mode)
      assert.throws(() => f.configure(revision), /read-only|plan/i)
      f.prompt("fresh", "default")
      assert(f.configure(f.configure().revision).applied)
    },
  )
}

test("a skipped announced turn cannot displace the live one or reopen a later shutdown", (t) => {
  const f = host(t)
  f.prompt("a", "default")
  const old = f.configure()
  f.fire("SessionEnd", { turn_id: "a" })
  f.start("b")
  assert.throws(() => f.configure(old.revision), /interrupt|veto/)
  f.prompt("c", "default")
  const current = f.configure()
  for (const id of ["a", "b"]) {
    f.prompt(id, "default")
    assert.equal(f.live().turn, "c")
  }
  f.fire("SessionEnd", { turn_id: "c" })
  f.prompt("b", "default")
  assert.equal(f.live().turn, "c")
  assert(f.live().interrupted)
  assert.throws(() => f.configure(current.revision), /interrupt|veto/)
})

for (const action of ["SessionEnd", "Interrupt", "Stop"]) {
  test("fresh user input recovers a startup-only " + action + " with or without a named resume", (t) => {
    for (const id of [undefined, "two"]) {
      const f = host(t)
      f.start("one")
      f.fire(action, { turn_id: "one", denied: true })
      f.prompt("one", "default")
      assert(f.live().interrupted || f.live().hostVeto)
      f.start(id)
      f.prompt("two", "default")
      assert.equal(f.live().turn, "two")
      assert(f.configure(f.configure().revision).applied)
    }
  })
}
