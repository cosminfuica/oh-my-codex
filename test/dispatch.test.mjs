import assert from "node:assert/strict"
import { test } from "node:test"
import { sessionFile, read } from "../plugins/oh-my-codex/lib/storage.mjs"
import { desktop, model, reader, executor, reviewer, opaque, setup, sol } from "./worker-fixture.mjs"

test("Native variant sets the actual launch effort unless reasoning overrides it", (t) => {
  const f = setup(t, {
    agents: {
      explore: { models: [{ model: "openai/" + sol, variant: "xhigh" }] },
      "omo-native-gate-reviewer": { model, variant: "xhigh", reasoning: "medium" },
    },
    categories: { deep: { model, variant: "xhigh" } },
  })
  for (const [task_name, expected] of [
    [reader, "xhigh"],
    [executor, "xhigh"],
    [reviewer, "medium"],
  ]) {
    assert.equal(f.pre({ task_name }).updatedInput.reasoning_effort, expected)
  }
})

test("desktop routes a protected assignment without rewriting it and certifies only a bound launch", (t) => {
  const f = desktop(t)
  const call = f.pre(reviewer)
  assert.equal(call.result?.permissionDecision, "allow")
  assert.equal(call.tool_input.message, opaque)
  assert.equal(call.tool_input.reasoning_effort, "high")
  f.post(call)
  assert.deepEqual(f.bound().verifierSpawns, [])
  const context = f.start(reviewer, "worker-a")
  const expected = f.call("role", { role: "gate-reviewer" }, { model })
  assert(context.includes(expected.instructions))
  assert(!context.includes(opaque))
  assert.deepEqual(
    f.bound().verifierSpawns.map((v) => v.worker),
    ["/root/" + reviewer],
  )
  assert.equal(f.edit("worker-a"), "deny")
  assert.equal(f.edit("worker-a", ".oh-my-codex/evidence/run/gate.md"), undefined)
  const state = read(f.data, sessionFile(f.ctx.session))
  assert(!state.includes(opaque))
  assert(!state.includes(expected.instructions))
  assert(!state.includes("DO-NOT-READ"))
})

test("simultaneous roles follow child identity, including start before post and reversed callbacks", (t) => {
  const f = desktop(t)
  const a = f.pre(reader),
    b = f.pre(executor),
    c = f.pre(reviewer)
  f.post(a)
  const gate = f.start(reviewer, "third")
  assert.deepEqual(f.bound().verifierSpawns, [])
  const edit = f.start(executor, "second")
  f.post(c)
  f.post(b)
  const look = f.start(reader, "first")
  const instructions = (role, category) =>
    f.call("role", { role, ...(category ? { category } : null) }, { model }).instructions
  assert(look.includes(instructions("explore")))
  assert(edit.includes(instructions("executor", "deep")))
  assert(gate.includes(instructions("gate-reviewer")))
  assert(!look.includes(instructions("gate-reviewer")))
  assert.equal(f.edit("first"), "deny")
  assert.equal(f.edit("second"), undefined)
  assert.equal(f.edit("third"), "deny")
  assert.deepEqual(
    f.bound().verifierSpawns.map((x) => x.worker),
    ["/root/" + reviewer],
  )
})

test("a foreign header, a failed launch and an unrelated returned handle cannot create gate evidence", (t) => {
  const f = desktop(t)
  const spoof = f.pre(reviewer)
  f.post(spoof)
  const context = f.start(reviewer, "foreign", { parent_thread_id: "somebody-else" })
  assert(!context.includes(f.call("role", { role: "gate-reviewer" }, { model }).instructions))
  const other = f.pre("omo_gate_reviewer__deep__other")
  f.post(other, { task_name: "/root/unrelated" })
  f.start(other.tool_input.task_name, "wrong")
  const failed = f.pre("omo_gate_reviewer__deep__failed")
  f.post(failed, { task_name: "/root/" + failed.tool_input.task_name, isError: true })
  f.start(failed.tool_input.task_name, "failed")
  assert.deepEqual(f.bound().verifierSpawns, [])
})

test("an explicit desktop route rejects conflicting markers, unknown roles and full forks", (t) => {
  const f = desktop(t)
  for (const [name, opts] of [
    [reader, { message: "[omo:executor:deep] edit" }],
    ["omo_ghost__quick__one", {}],
    [reviewer, { fork_turns: "all" }],
  ]) {
    assert.equal(f.pre(name, opts).result?.permissionDecision, "deny")
  }
  assert.equal(f.pre("normal_worker").result, undefined)
  assert.equal(f.pre("normal_search", { message: "  [omo:explore] find" }).tool_input.reasoning_effort, "low")
})

test("an interrupted or replayed child start never receives a stale assignment", (t) => {
  const f = desktop(t)
  const a = f.pre(reader)
  f.post(a)
  const first = f.start(reader, "reader")
  const expected = f.call("role", { role: "explore" }, { model }).instructions
  assert(first.includes(expected))
  assert(!f.start(reader, "unrelated").includes(expected))
  const b = f.pre(reviewer)
  f.fire("Interrupt")
  f.post(b)
  f.start(reviewer, "late")
  assert.deepEqual(f.bound().verifierSpawns, [])
})

test("ambiguous ephemeral starts do not get a guessed role or write access", (t) => {
  const f = desktop(t)
  f.pre(reader)
  f.pre(executor)
  const start = f.fire("SubagentStart", { agent_id: "ambiguous", model, agent_type: "default" })
  assert.match(start.hookSpecificOutput.additionalContext, /could not identify/i)
  assert.equal(f.edit("ambiguous"), "deny")
  assert.equal(
    f.call("status", { detail: "workers" }, f.bound()).workers.some((w) => w.confirmed),
    false,
  )
})

test("desktop failures cannot grant a stale or mismatched review", (t) => {
  const f = desktop(t)
  const call = f.pre(reviewer)
  f.post(call)
  f.fire("SubagentStart", { agent_id: "wrong-model", model: "gpt-6.2-sol", agent_type: "default" })
  const status = f.call("status", { detail: "workers" }, f.bound())
  assert.match(status.workers[0].failure, /model/)
  assert.equal(f.bound().verifierSpawns.length, 0)
})

test("direct named work receives each selected bundled skill once with the assignment", (t) => {
  const f = desktop(t)
  const { spawn } = f.call(
    "role",
    { role: "explore", task_name: "lookup", task: "Find the export", skills: ["debugging", "debugging"] },
    f.bound(),
  )
  assert.equal(spawn.message.split('<skill name="debugging"').length, 2)
  assert(spawn.message.endsWith("Find the export"))
  assert.equal(f.pre(spawn.task_name, spawn).tool_input.message, spawn.message)
})

test("mixed legacy specialist batches without identities cannot grant advisory workers write access", (t) => {
  const f = desktop(t)
  const readJob = f.pre("legacy_read", { message: "[omo:explore] Inspect" })
  const writeJob = f.pre("legacy_write", { message: "[omo:executor] Change" })
  f.post(writeJob)
  f.post(readJob)
  for (const agent_id of ["first", "second"]) {
    f.fire("SubagentStart", { agent_id, model, agent_type: "default" })
    assert.equal(f.edit(agent_id), "deny")
  }
})

test("when a host ignores requested effort, the affected child stops without write access or a receipt", (t) => {
  const f = desktop(t)
  const bad = f.pre(reader)
  f.post({ ...bad, tool_input: { ...bad.tool_input, reasoning_effort: "medium" } })
  const outcome = f.start(reader, "mismatch")
  assert.match(outcome, /stop/i)
  assert.equal(f.edit("mismatch"), "deny")
  assert.equal(f.bound().dispatches[0].confirmed, undefined)
})

test("conflicting child header identifiers never transfer a specialist role", (t) => {
  const f = desktop(t)
  const call = f.pre(reviewer)
  f.post(call)
  const text = f.start(reviewer, "wrong", {
    source: {
      subagent: {
        thread_spawn: { parent_thread_id: f.ctx.session, agent_path: "/root/" + reader },
      },
    },
  })
  assert.match(text, /stop/i)
  assert.equal(f.edit("wrong"), "deny")
  assert.equal(f.bound().verifierSpawns.length, 0)
})

test("late anonymous workers cannot acquire another launch across a new prompt", (t) => {
  const f = desktop(t)
  f.post(f.pre(reader))
  f.fire("UserPromptSubmit", { prompt: "also check the other case", model, turn_id: "new-turn" })
  f.post(f.pre(executor))
  for (const agent_id of ["late", "new"]) {
    const startup = f.fire("SubagentStart", { agent_id, model, agent_type: "default" })
    assert.match(startup.hookSpecificOutput?.additionalContext ?? "", /stop/i)
    assert.equal(f.edit(agent_id), "deny")
  }
  assert.equal(
    f.bound().dispatches.some((j) => j.confirmed),
    false,
  )
  const named = f.pre("omo_executor__deep__after")
  f.post(named)
  const text = f.start(named.tool_input.task_name, "identified")
  assert.match(text, /worker receipt/)
  assert.equal(f.edit("identified"), undefined)
})

test("an interrupted call cannot transfer its late anonymous child to the next active worker", (t) => {
  for (const stop of ["Interrupt", "UserPromptSubmit"]) {
    const f = desktop(t)
    const old = f.pre(reader)
    f.fire(stop, { prompt: "stop" })
    f.fire("UserPromptSubmit", { prompt: "Continue elsewhere", model, turn_id: "new-turn" })
    f.post(f.pre(executor))
    f.post(old)
    const start = f.fire("SubagentStart", { agent_id: "old", model, agent_type: "default" })
    assert.match(start.hookSpecificOutput?.additionalContext ?? "", /stop/i)
    assert.equal(f.edit("old"), "deny")
    assert(!f.bound().dispatches.some((j) => j.confirmed))
    const identified = f.start(executor, "fresh")
    assert.match(identified, /worker receipt/)
    assert.equal(f.edit("fresh"), undefined)
  }
})

test("a worker that starts during interruption stays read-only even after the lead resumes", (t) => {
  const f = desktop(t)
  const old = f.pre(executor)
  f.post(old)
  f.fire("Interrupt")
  const message = f.start(executor, "late")
  assert.match(message, /stop/i)
  assert.equal(f.edit("late"), "deny")
  f.fire("UserPromptSubmit", { prompt: "Continue now", model, turn_id: "next" })
  assert.equal(f.edit("late"), "deny")
})
