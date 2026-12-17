import assert from "node:assert/strict"
import { test } from "node:test"
import { json, sessionContext, sessionFile, write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { desktop, model } from "./worker-fixture.mjs"

function launched(t, marker, gated = true) {
  const f = desktop(t)
  const id = "draft"
  const child = "original"
  f.workflow("start", { nodes: [{ id, prompt: "Draft", writes: ["report"] }] }, f.bound())
  if (gated) {
    const { decision } = f.workflow("request_decision", { id, actionLabel: "Draft" }, f.bound())
    f.fire("UserPromptSubmit", { prompt: decision.approve, turn_id: "approved" })
  }
  const { dispatch, spawn } = f.task("claim", { id }, f.bound()).assignments[0]
  const worker = marker ? child : "/root/" + spawn.task_name
  if (marker) {
    const event = {
      tool_name: "spawn_agent",
      tool_use_id: "uuid",
      tool_input: { message: dispatch, fork_context: false },
    }
    const { updatedInput } = f.fire("PreToolUse", event).hookSpecificOutput
    f.post({ ...event, tool_input: updatedInput }, { agent_id: child })
    f.fire("SubagentStart", { agent_id: child, model })
  } else {
    f.post(f.pre(spawn.task_name, spawn))
    f.start(spawn.task_name, child)
  }
  assert.equal(f.edit(child, "report"), undefined)
  return { f, id, child, worker }
}

for (const marker of [false, true]) {
  const transport = marker ? "UUID" : "named"
  test(transport + " stopped proof survives turnover only until the lead resolves the claim", (t) => {
    const { f, id, child, worker } = launched(t, marker)
    f.fire("SubagentStop", { agent_id: child })
    const file = sessionFile(f.ctx.session)
    const state = json(f.data, file)
    for (let i = 0; i < 255; i++) {
      const worker = "other" + i
      state.dispatches.push({ name: worker, worker, terminal: true })
      state.workerRoles.push({ worker, role: "explore" })
    }
    write(f.data, file, state)
    const launch = (name) => {
      const call = f.pre("omo_explore__quick__" + name)
      assert.equal(call.result.permissionDecision, "allow")
      f.post(call)
      f.start(call.tool_input.task_name, name)
    }
    launch("next")
    assert.equal(f.edit(child, "report"), "deny")
    const task = { id, attempt: 1 }
    const assign = (worker) => f.task("assign", { ...task, worker }, f.bound())
    assert.throws(() => assign("next"), /delivery/)
    assign(worker)
    f.task("evidence", { ...task, evidence: "Checked the draft" }, f.bound())
    f.task("complete", { ...task, evidence: "Draft accepted" }, f.bound())
    assert.equal(f.status({ id }).task.status, "completed")
    launch("last")
    assert.equal(f.bound().dispatches.length, 256)
    assert.equal(f.bound().workerRoles.length, 256)
    assert(!f.bound().dispatches.some((j) => j.worker === child))
    if (marker) assert(!f.bound().workerRoles.some((r) => r.worker === child))
    assert.equal(f.edit(child, "report"), "deny")
  })

  test(transport + " takeover preserves the new claim across restored retries", (t) => {
    const { f, id, child, worker } = launched(t, marker, false)
    const path = ".oh-my-codex/runs/work.json"
    const task = { id, attempt: 1 }
    f.task("assign", { ...task, worker }, f.bound())
    f.fire("SubagentStop", { agent_id: child })
    const stopped = json(f.root, path)
    f.fire("UserPromptSubmit", { session_id: "next", prompt: "Take over" })
    const owner = () => sessionContext(f.data, "next")
    const resume = () => f.workflow("resume", { takeover: true }, owner())
    const retry = () =>
      f.workflow("retry", { id, attempt: 1, reason: "Redo", inspection: "Checked output" }, owner())
    const claim = () => f.task("claim", { id }, owner())
    resume()
    const transferred = json(f.root, path)
    retry()
    const pending = json(f.root, path)
    retry()
    assert.equal(claim().assignments[0].attempt, 2)
    const current = json(f.data, sessionFile("next")).claims
    const previous = json(f.data, sessionFile(f.ctx.session)).claims
    assert(current.some((c) => c.id === id && c.attempt === 2 && c.active))
    for (const [snapshot, action] of [
      [transferred, retry],
      [pending, retry],
      [pending, claim],
      [stopped, resume],
      [stopped, () => f.task("complete", { ...task, evidence: "Stale" }, f.bound())],
      [stopped, () => f.workflow("retry", { ...task, reason: "Redo", inspection: "Stale" }, f.bound())],
      [pending, () => f.workflow("resume", { takeover: true }, f.bound())],
    ]) {
      f.put(path, snapshot)
      assert.throws(action, /assignment/)
      assert.deepEqual(json(f.root, path), snapshot)
      assert.deepEqual(json(f.data, sessionFile("next")).claims, current)
      assert.deepEqual(json(f.data, sessionFile(f.ctx.session)).claims, previous)
      assert.equal(f.edit(child, "report"), "deny")
    }
  })

  test(transport + " takeover cannot revive a running writer even after ownership returns", (t) => {
    const { f, id, child } = launched(t, marker)
    const path = ".oh-my-codex/runs/work.json"
    const running = json(f.root, path)
    f.fire("UserPromptSubmit", { session_id: "next", prompt: "Take over" })
    f.workflow("resume", { takeover: true }, sessionContext(f.data, "next"))
    const transferred = json(f.root, path)
    f.put(path, running)
    assert.equal(f.edit(child, "report"), "deny")
    f.put(path, transferred)
    f.workflow("resume", { takeover: true }, f.bound())
    const returned = json(f.root, path)
    f.put(path, running)
    assert.equal(f.edit(child, "report"), "deny")
    f.put(path, returned)
    f.fire("SubagentStop", { agent_id: child })
    assert.equal(f.status({ id }).task.launch.status, "stopped")
    f.workflow("retry", { id, attempt: 1, reason: "Redo", inspection: "Checked output" }, f.bound())
    assert.throws(() => f.task("claim", { id }, f.bound()), /ready|decision/)
    const { decision } = f.workflow("request_decision", { id, actionLabel: "Retry" }, f.bound())
    f.fire("UserPromptSubmit", { prompt: decision.approve, turn_id: "retry" })
    assert.equal(f.task("claim", { id }, f.bound()).assignments[0].attempt, 2)
    assert.equal(f.edit(child, "report"), "deny")
  })

  for (const status of ["denied", "interrupted"]) {
    test(transport + " private " + status + " supersedes restored stopped and missing launches", (t) => {
      const { f, id, child, worker } = launched(t, marker)
      const task = { id, attempt: 1 }
      const path = ".oh-my-codex/runs/work.json"
      const running = json(f.root, path)
      f.fire("SubagentStop", { agent_id: child })
      const stopped = json(f.root, path)
      f.put(path, running)
      assert.throws(() => f.task("evidence", { ...task, evidence: "Stale" }, f.bound()), /assignment/)
      f.put(path, stopped)
      f.fire("SubagentStop", { agent_id: child, status })
      f.fire("SubagentStop", { agent_id: child, last_assistant_message: "Success" })
      assert.equal(f.bound().dispatches[0].status, status)
      for (const strip of [false, true]) {
        if (strip) delete stopped.nodes[0].launch
        f.put(path, stopped)
        for (const action of ["assign", "update", "evidence", "complete"]) {
          assert.throws(() => f.task(action, { ...task, worker, evidence: "Stale" }, f.bound()), /assignment/)
        }
        assert.throws(
          () => f.workflow("retry", { ...task, reason: "Redo", inspection: "Checked output" }, f.bound()),
          /assignment/,
        )
        assert.deepEqual(json(f.root, path), stopped)
        assert.equal(f.edit(child, "report"), "deny")
      }
      f.task("note", { ...task, evidence: "Investigating" }, f.bound())
      assert.equal(f.workflow("cancel", {}, f.bound()).status, "cancelled")
    })
  }
}
