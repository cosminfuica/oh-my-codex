import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdirSync, rmdirSync, unlinkSync } from "node:fs"
import { join } from "node:path"
import { json, list, sessionContext, sessionFile, write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { publishDenial } from "../plugins/oh-my-codex/lib/decisions.mjs"
import { desktop, model } from "./worker-fixture.mjs"

const id = "draft"
const child = "draft-worker"
const path = ".oh-my-codex/runs/work.json"

function gated(t, marker = false) {
  const f = desktop(t)
  const nodes = [
    { id: "facts", prompt: "Check facts" },
    { id, prompt: "Draft report", writes: ["report"], dependsOn: ["facts"] },
    { id: "other", prompt: "Check references", writes: ["references"] },
  ]
  f.workflow("start", { nodes, pool: true }, f.bound())
  f.task("claim", { id: "facts" }, f.bound())
  f.task("complete", { id: "facts", attempt: 1, evidence: "Keep appendix B" }, f.bound())
  const ask = () => f.workflow("request_decision", { id, actionLabel: "Draft report" }, f.bound()).decision
  const decision = ask()
  const prompt = (prompt, turn_id) => f.fire("UserPromptSubmit", { prompt, turn_id })
  prompt(decision.approve, "approved")
  const { spawn, dispatch } = f.task("claim", { id }, f.bound()).assignments[0]
  const worker = marker ? child : "/root/" + spawn.task_name
  const task = { id, attempt: 1, worker }
  const launch = () => {
    if (!marker) return f.pre(spawn.task_name, spawn)
    const event = {
      tool_name: "spawn_agent",
      tool_use_id: "uuid",
      tool_input: { message: dispatch, fork_context: false },
    }
    const result = f.fire("PreToolUse", event).hookSpecificOutput
    return { ...event, result, tool_input: result.updatedInput }
  }
  const start = () =>
    marker ? f.fire("SubagentStart", { agent_id: child, model }) : f.start(spawn.task_name, child)
  const confirm = (call) => f.post(call, marker ? { agent_id: child } : { task_name: worker })
  const contact = (target = worker) =>
    f.fire("PreToolUse", {
      tool_name: "collaboration.send_message",
      tool_input: { target, message: "Proceed" },
    }).hookSpecificOutput?.permissionDecision
  const read = () =>
    f.call(
      "status",
      { key: "work", detail: "result", id: "facts", attempt: 1 },
      sessionContext(f.data, child),
    )
  function assigned() {
    const call = launch()
    confirm(call)
    start()
    f.task("assign", task, f.bound())
    assert.equal(read().outcome, "Keep appendix B")
    assert.equal(f.edit(child, "report"), undefined)
    assert.equal(f.edit(child, "references"), "deny")
  }
  function denied() {
    assert.equal(f.edit(child, "report"), "deny")
    assert.equal(contact(), "deny")
    assert.equal(contact(child), "deny")
    assert.throws(read, /unavailable|binding/i)
    assert.throws(() => f.task("update", { ...task, message: "Finish" }, f.bound()))
  }
  return {
    ...f,
    ask,
    prompt,
    decision,
    launch,
    startup: start,
    confirm,
    contact,
    assigned,
    denied,
    read,
    target: task,
  }
}

for (const marker of [false, true]) {
  const protocol = marker ? "UUID" : "named"
  test(protocol + " interrupted launch with missing dispatch stays restricted across both callbacks", (t) => {
    for (const first of ["startup", "response"]) {
      const f = gated(t, marker)
      const call = f.launch()
      f.fire("Interrupt", { turn_id: "approved" })
      const file = sessionFile(f.ctx.session)
      const state = json(f.data, file)
      delete state.dispatches
      write(f.data, file, state)
      if (first === "response") f.confirm(call)
      f.startup()
      assert.equal(f.contact(child), "deny")
      if (first === "startup") f.confirm(call)
      f.prompt("Check references", "fresh")
      f.denied()
      assert.equal(f.status({ id }).task.launch.confirmed, false)
    }
  })

  test(protocol + " damaged dispatch cannot become an unclaimed writer or message target", (t) => {
    const f = gated(t, marker)
    f.assigned()
    const file = sessionFile(f.ctx.session)
    const original = json(f.data, file)
    const [job] = original.dispatches
    for (const dispatches of [
      [],
      [{ ...job, claimed: false }],
      [{ ...job, worker: "wrong-child" }],
      [job, { ...job, claimed: false }],
      [job, { worker: child, name: "unrelated" }],
    ]) {
      write(f.data, file, { ...original, dispatches })
      assert.equal(f.edit(child, "references"), "deny")
      f.denied()
      assert.equal(f.edit("ordinary"), undefined)
    }
    write(f.data, file, { ...original, dispatches: [], claims: [] })
    f.denied()
  })

  test(protocol + " live and withdrawn writers survive history turnover until a genuine stop", (t) => {
    const f = gated(t, marker)
    f.assigned()
    const file = sessionFile(f.ctx.session)
    const state = json(f.data, file)
    for (let i = 0; i < 255; i++) {
      state.dispatches.push({ name: "worker" + i, worker: "other" + i, terminal: true })
      state.children.push("other" + i)
      state.claims.push({ name: "task" + i, active: false })
    }
    write(f.data, file, state)
    f.task("claim", { id: "other" }, f.bound())
    const next = f.pre("omo_executor__deep__extra")
    assert.equal(next.result.permissionDecision, "allow")
    f.post(next)
    f.start(next.tool_input.task_name, "extra")
    assert.equal(f.edit("extra"), undefined)
    assert.equal(f.edit(child, "references"), "deny")
    assert.equal(f.read().outcome, "Keep appendix B")
    assert.equal(f.edit(child, "report"), undefined)
    f.prompt(f.decision.deny, "withdraw")
    assert.equal(f.pre("omo_explore__quick__paths").result.permissionDecision, "allow")
    f.denied()
    f.fire("SubagentStop", { agent_id: child })
    assert.equal(f.status({ id }).task.launch.terminal, true)
    assert.equal(f.edit(child, "report"), "deny")
  })

  test(protocol + " claims with inconsistent scope cannot edit or fetch a dependency", (t) => {
    for (const change of [{ writes: ["references"] }, { role: "explore" }, { category: "quick" }]) {
      const f = gated(t, marker)
      f.assigned()
      const file = sessionFile(f.ctx.session)
      const state = json(f.data, file)
      Object.assign(
        state.claims.find((claim) => claim.id === id),
        change,
      )
      write(f.data, file, state)
      assert.equal(f.edit(child, "references"), "deny")
      assert.equal(f.edit(child, "report"), "deny")
      assert.throws(f.read, /unavailable/i)
      assert.equal(f.contact(), "deny")
      f.fire("SubagentStop", { agent_id: child })
      assert.equal(f.status({ id }).task.launch.terminal, true)
    }
  })

  test(protocol + " dispatch and delivery honor withdrawal on either side of startup", (t) => {
    for (const phase of ["before", "after-result", "after-start"]) {
      const f = gated(t, marker)
      const deny = () => f.prompt(f.decision.deny, "withdraw")
      if (phase === "before") {
        deny()
        assert.equal(f.launch().result.permissionDecision, "deny")
        continue
      }
      const call = f.launch()
      assert.equal(call.result.permissionDecision, "allow")
      if (phase === "after-result") f.confirm(call)
      else f.startup()
      deny()
      if (phase === "after-start") {
        assert.equal(f.contact(), "deny")
        f.confirm(call)
      } else {
        const startup = f.startup()
        if (!marker) assert.doesNotMatch(startup, /OMO worker receipt/)
      }
      f.denied()
      const { launch } = f.status({ id }).task
      assert.equal(launch.confirmed, marker && phase === "after-result")
      assert.equal(launch.revoked, true)
      assert.equal(launch.terminal, false)
      f.fire("SubagentStop", { agent_id: child })
      assert.equal(f.status({ id }).task.launch.terminal, true)
    }
  })

  test(protocol + " worker loses access after a host veto even across a new turn and graph restore", (t) => {
    const f = gated(t, marker)
    f.assigned()
    const before = json(f.root, path)
    f.fire("Stop", { turn_id: "approved", denied: true })
    f.denied()
    f.prompt("Check references", "fresh")
    f.put(path, before)
    f.denied()
  })
}

test("pending UUID startup and role survive unrelated launch and child turnover", (t) => {
  const f = gated(t, true)
  const call = f.launch()
  f.startup()
  const file = sessionFile(f.ctx.session)
  const state = json(f.data, file)
  for (let i = 0; i < 63; i++) state.workerStarts.push({ name: "older" + i })
  write(f.data, file, state)
  const unrelated = (tool_use_id) => {
    const event = {
      tool_name: "spawn_agent",
      tool_use_id,
      tool_input: { message: "[omo:explore] Inspect", fork_context: false },
    }
    assert.equal(f.fire("PreToolUse", event).hookSpecificOutput.permissionDecision, "allow")
    f.post(event, { agent_id: tool_use_id })
  }
  unrelated("before")
  assert.equal(f.contact(), "deny")
  f.confirm(call)
  const started = json(f.data, file)
  while (started.workerRoles.length < 256) started.workerRoles.push({ worker: "other", role: "explore" })
  write(f.data, file, started)
  unrelated("after")
  unrelated("again")
  f.task("assign", f.target, f.bound())
  assert.equal(f.contact(), undefined)
  assert.equal(f.edit(child, "report"), undefined)
  assert.equal(f.edit(child, "references"), "deny")
  assert.equal(f.read().outcome, "Keep appendix B")
})

test("a veto before UUID startup blocks contact until and after the late launch response", (t) => {
  for (const veto of ["Stop", "Interrupt"]) {
    const f = gated(t, true)
    const call = f.launch()
    if (veto === "Stop") f.fire(veto, { turn_id: "approved", denied: true })
    else {
      f.fire(veto, { turn_id: "approved" })
      f.fire(veto, { turn_id: "approved" })
    }
    f.startup()
    assert.equal(f.contact(), "deny")
    assert.equal(f.contact("ordinary"), undefined)
    f.confirm(call)
    f.denied()
    f.fire("SubagentStop", { agent_id: child })
    assert.equal(f.status({ id }).task.launch.terminal, true)
  }
})

test("a full dispatch history releases stopped workers only after any claim is resolved", (t) => {
  const f = gated(t)
  f.assigned()
  const spare = f.pre("omo_executor__deep__spare")
  assert.equal(spare.result.permissionDecision, "allow")
  f.post(spare)
  assert.match(f.start(spare.tool_input.task_name, "spare"), /OMO worker receipt/)
  const file = sessionFile(f.ctx.session)
  const state = json(f.data, file)
  for (let i = 0; i < 254; i++) state.dispatches.push({ name: "other" + i, worker: "other" + i })
  write(f.data, file, state)
  const launch = (name) => f.pre("omo_executor__deep__" + name).result.permissionDecision
  assert.equal(f.bound().dispatches.length, 256)
  assert.equal(launch("extra"), "deny")
  assert.equal(f.edit(child, "references"), "deny")
  f.fire("SubagentStop", { agent_id: "spare" })
  assert.equal(launch("extra"), "allow")
  assert.equal(launch("next"), "deny")
  assert.equal(f.edit(child, "report"), undefined)
  assert.equal(f.contact(), undefined)

  f.fire("SubagentStop", { agent_id: child })
  f.denied()
  assert.equal(launch("next"), "deny")
  assert.equal(f.bound().dispatches.length, 256)
  f.task("complete", { id, attempt: 1, evidence: "Checked appendix B" }, f.bound())
  const { task } = f.status({ id })
  assert.equal(task.status, "completed")
  assert.equal(task.worker, f.target.worker)
  assert.equal(task.launch.child, child)
  assert.equal(task.outcome, "Checked appendix B")
  const next = f.pre("omo_executor__deep__next")
  assert.equal(next.result.permissionDecision, "allow")
  f.post(next)
  assert.match(f.start(next.tool_input.task_name, "next"), /OMO worker receipt/)
  f.denied()
  assert.equal(f.bound().dispatches.length, 256)
})

test("a scoped denial preserves sibling work and the reservation until genuine stop and fresh consent", (t) => {
  const f = gated(t)
  f.assigned()
  const other = f.task("claim", { id: "other" }, f.bound()).assignments[0].spawn
  f.post(f.pre(other.task_name, other))
  f.start(other.task_name, "sibling")
  f.prompt(JSON.stringify(f.decision.deny), "quoted")
  assert.equal(f.contact(), undefined)
  assert.equal(f.edit(child, "report"), undefined)
  const { send } = f.task("update", { ...f.target, message: "Review facts" }, f.bound())
  const message = { tool_name: "collaboration.send_message", tool_input: send, tool_use_id: "update" }
  f.fire("PreToolUse", message)
  f.prompt(f.decision.deny, "denied")
  f.prompt(f.decision.approve, "replay")
  f.denied()
  assert.equal(f.edit("sibling", "references"), undefined)
  assert.deepEqual(f.status().workersToStop, [f.target.worker])
  const retry = () =>
    f.workflow("retry", { id, attempt: 1, reason: "Request consent", inspection: "No effects" }, f.bound())
  assert.throws(retry, /stop/)
  f.fire("PostToolUse", { ...message, tool_response: { ok: true } })
  f.fire("SubagentStop", { agent_id: child, last_assistant_message: send.message })
  assert.equal(f.status({ detail: "updates" }).items[0].status, "undelivered")
  retry()
  assert.throws(() => f.task("claim", { id }, f.bound()))
  const fresh = f.ask()
  f.prompt(fresh.approve, "renewed")
  const { spawn } = f.task("claim", { id }, f.bound()).assignments[0]
  f.post(f.pre(spawn.task_name, spawn))
  assert.match(f.start(spawn.task_name, "replacement"), /OMO worker receipt/)
  assert.equal(f.edit("replacement", "report"), undefined)
  assert.equal(f.edit(child, "report"), "deny")
})

test("private decision damage cannot turn an approved worker into an ungated one", (t) => {
  for (const damage of ["missing", "both missing", "mismatch", "malformed", "duplicate"]) {
    const f = gated(t)
    f.assigned()
    const file = "decisions/" + list(f.data, "decisions", ".json")[0] + ".json"
    const data = json(f.data, file)
    if (damage === "both missing") {
      const run = json(f.root, path)
      delete run.nodes.find((n) => n.id === id).gate
      f.put(path, run)
    }
    if (damage.endsWith("missing")) unlinkSync(join(f.data, file))
    else {
      if (damage === "mismatch") data.gates[0].revision = "different"
      if (damage === "duplicate") data.gates.push({ ...data.gates[0], status: "denied" })
      write(f.data, file, damage === "malformed" ? "{" : data)
    }
    f.denied()
  }
})

test("late user denial withdraws completion after a real stop without erasing its receipt", (t) => {
  const f = gated(t)
  f.assigned()
  f.fire("SubagentStop", { agent_id: child })
  f.prompt(f.decision.deny, "withdraw")
  const { task } = f.status({ id })
  assert.equal(task.launch.terminal, true)
  assert.equal(task.launch.status, "stopped")
  assert.equal(task.launch.revoked, true)
  assert.throws(() => f.task("complete", { id, attempt: 1, evidence: "Too late" }, f.bound()), /decision/i)
})

test("repeated interrupts preserve pending identities for a genuine stop without granting access", (t) => {
  for (const marker of [false, true]) {
    const f = gated(t, marker)
    const call = f.launch()
    if (marker) f.startup()
    else f.confirm(call)
    f.fire("Interrupt", { turn_id: "approved" })
    f.fire("Interrupt", { turn_id: "approved" })
    if (!marker) assert.doesNotMatch(f.startup(), /OMO worker receipt/)
    f.prompt("Check references", "fresh")
    if (marker) f.confirm(call)
    f.denied()
    assert.equal(f.status({ id }).task.launch.terminal, false)
    f.fire("SubagentStop", { agent_id: child })
    assert.equal(f.status({ id }).task.launch.terminal, true)
  }
})

test("expired plan claims lose launch, edit and follow-up rights but still require a real stop", (t) => {
  for (const phase of ["before", "active"]) {
    const f = desktop(t)
    f.put(
      ".oh-my-codex/plans/demo.md",
      "# Demo\n## TODOs\n- [ ] T1. Check\n  Writes: report\n  Category: deep\n  Acceptance criteria: inspect\n",
    )
    f.workflow("execute", { plan: "demo" }, f.bound())
    const { spawn } = f.task("claim", { id: "T1" }, f.bound()).assignments[0]
    const launch = () => f.pre(spawn.task_name, spawn)
    const followup = () =>
      f.fire("PreToolUse", {
        tool_name: "collaboration.followup_task",
        tool_input: { target: "/root/" + spawn.task_name, message: "Finish" },
      }).hookSpecificOutput?.permissionDecision
    if (phase === "active") {
      f.post(launch())
      assert.match(f.start(spawn.task_name, child), /OMO worker receipt/)
      assert.equal(f.edit(child, "report"), undefined)
      assert.equal(followup(), undefined)
    }
    const run = json(f.root, path)
    run.nodes[0].opened = new Date(Date.now() - 5 * 3_600_000).toISOString()
    f.put(path, run)
    assert.equal(f.status().running[0].expired, true)
    if (phase === "before") assert.equal(launch().result.permissionDecision, "deny")
    else {
      assert.equal(f.edit(child, "report"), "deny")
      assert.equal(followup(), "deny")
      assert.equal(f.status().running[0].launch.terminal, false)
      f.fire("SubagentStop", { agent_id: child })
      assert.equal(f.status().running[0].launch.terminal, true)
    }
  }
})

test("only a matching named startup resolves an early stop across repeated interrupts", (t) => {
  for (const interruptFirst of [true, false]) {
    const f = gated(t)
    const call = f.launch()
    const interrupt = () => {
      f.fire("Interrupt", { turn_id: "approved" })
      f.fire("Interrupt", { turn_id: "approved" })
    }
    if (interruptFirst) interrupt()
    f.confirm(call)
    f.fire("SubagentStop", { agent_id: child, denied: true })
    if (!interruptFirst) interrupt()
    for (const fields of [{ parent_thread_id: "another" }, { agent_path: "/root/stale" }]) {
      f.start(call.tool_input.task_name, child, fields)
      assert.equal(f.status({ id }).task.launch.terminal, false)
    }
    assert.doesNotMatch(f.startup(), /OMO worker receipt/)
    const { launch } = f.status({ id }).task
    assert.equal(launch.terminal, true)
    assert.equal(launch.status, "interrupted")
    assert.equal(launch.child, child)
    assert.equal(launch.handle, f.target.worker)
    f.prompt("Check references", "fresh")
    f.denied()
  }
})

test("a denial survives a blocked writer even if the host stops waiting", (t) => {
  for (const thread of [true, false]) {
    const f = gated(t)
    f.assigned()
    const lock = thread
      ? join(f.data, sessionFile(f.ctx.session) + ".lock")
      : join(f.root, ".oh-my-codex/write.lock")
    mkdirSync(lock)
    const abort = new Error("Host ended hook")
    const wait = t.mock.method(Atomics, "wait", () => {
      throw abort
    })
    try {
      if (thread) f.prompt(f.decision.deny, "withdraw")
      else f.fire("Stop", { denied: true, turn_id: "approved" })
    } catch (error) {
      if (error !== abort) throw error
    } finally {
      wait.mock.restore()
      rmdirSync(lock)
    }
    const before = json(f.root, path)
    const result = f.call("status", { key: "work", id }, f.bound())
    assert.equal(result.task.gate.status, thread ? "denied" : "revoked")
    assert.deepEqual(result.workersToStop, [f.target.worker])
    assert.deepEqual(json(f.root, path), before)
    assert.throws(f.read, /unavailable|binding/i)
    assert.throws(() => f.task("evidence", { id, attempt: 1, evidence: "Late" }, f.bound()))
    f.denied()
    assert.equal(f.status({ id }).task.launch.terminal, false)
    f.fire("SubagentStop", { agent_id: child })
    assert.equal(f.status({ id }).task.launch.terminal, true)
  }
})

test("a late launch response records only the exact handle for an already stopped child", (t) => {
  const f = gated(t)
  const call = f.launch()
  f.fire("SubagentStop", { agent_id: child })
  assert.doesNotMatch(f.startup(), /OMO worker receipt/)
  f.post(call, { task_name: "/root/stale" })
  assert.equal(f.status({ id }).task.launch.handle, undefined)
  f.confirm(call)
  const { launch } = f.status({ id }).task
  assert.equal(launch.child, child)
  assert.equal(launch.handle, f.target.worker)
  assert.equal(launch.terminal, true)
  assert.equal(launch.confirmed, false)
  assert.equal(f.edit(child, "report"), "deny")
})

test("waiting for a launch reservation cannot outlive a denial", (t) => {
  for (const marker of [false, true]) {
    const f = gated(t, marker)
    const lock = join(f.root, ".oh-my-codex/write.lock")
    mkdirSync(lock)
    const wait = t.mock.method(
      Atomics,
      "wait",
      () => {
        publishDenial(f.ctx, json(f.data, sessionFile(f.ctx.session)), {
          hook_event_name: "UserPromptSubmit",
          turn_id: "withdraw",
          prompt: f.decision.deny,
        })
        rmdirSync(lock)
      },
      { times: 1 },
    )
    const call = f.launch()
    wait.mock.restore()
    assert.equal(call.result.permissionDecision, "deny")
    assert.equal(f.status({ id }).task.launch, undefined)
  }
})
