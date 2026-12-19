import assert from "node:assert/strict"
import { join } from "node:path"
import { test } from "node:test"
import { sessionFile, read, write } from "../plugins/oh-my-codex/lib/storage.mjs"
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

test("configured task lanes reserve pending starts until the host observes termination", (t) => {
  const f = desktop(t)
  write(f.home, ".codex/oh-my-codex/settings.jsonc", {
    task: { global_concurrency: 2, default_concurrency: 1, model_concurrency: { ["openai/" + sol]: 2 } },
  })
  f.put(".oh-my-codex/settings.jsonc", { task: { global_concurrency: 0, default_concurrency: 0 } })
  const next = (id, selected = model) => f.pre("omo_explore__quick__" + id, { model: selected })
  const first = next("a")
  assert.equal(first.result.permissionDecision, "allow")
  assert.match(next("b").result.permissionDecisionReason, /model.*limit/i)
  f.post(first)
  f.start(first.tool_input.task_name, "lane-a")
  const second = next("c", sol)
  assert.equal(second.result.permissionDecision, "allow")
  assert.match(next("d", sol).result.permissionDecisionReason, /global.*limit/i)
  f.fire("PostToolUse", {
    tool_name: "collaborationinterrupt_agent",
    tool_input: { target: "/root/" + first.tool_input.task_name },
    tool_response: { ok: true },
  })
  assert.match(next("d", sol).result.permissionDecisionReason, /global.*limit/i)
  f.fire("SubagentStop", { agent_id: "lane-a", status: "interrupted" })
  assert.equal(next("d", sol).result.permissionDecision, "allow")
  const active = f.bound().dispatches.filter((job) => !job.terminal)
  assert.equal(active.length, 2)
  assert.ok(active.every((job) => job.requestedModel === sol))
})

test("shared provider limits never guess a provider or override opt-outs", (t) => {
  const f = setup(t, { task: { provider_concurrency: { codex: 1 } } })
  assert.equal(f.pre({ task_name: reader }).permissionDecision, "allow")
  assert.match(f.pre({ task_name: executor, model: sol }).permissionDecisionReason, /provider.*limit/i)
  assert.match(
    f.pre({ task_name: "plain", message: "[omo:explore] Investigate" }).permissionDecisionReason,
    /named/,
  )
  for (const task of [{ max_depth: 0 }, { allowedProviders: [] }, { allowedProviders: ["openai"] }]) {
    f.save({ task })
    f.put(".oh-my-codex/settings.jsonc", { task: { max_depth: 1 } })
    assert.equal(f.call("status", { detail: "routes" }, f.ctx()).dispatchEnabled, false)
    assert.throws(() => f.role("explore", { task_name: "next", task: "Inspect" }), /depth|provider/i)
    assert.match(f.pre({ task_name: executor }).permissionDecisionReason, /depth|provider/i)
  }
})

test("a tighter task policy takes effect between dispatch and the child start", (t) => {
  const f = desktop(t)
  const launch = f.pre(reader)
  f.post(launch)
  write(f.home, ".codex/oh-my-codex/settings.jsonc", { task: { max_depth: 0 } })
  assert.match(f.start(reader, "late-reader"), /stop without acting.*max_depth/i)
  assert.ok(!f.bound().dispatches[0].confirmed)
  assert.equal(f.edit("late-reader", "index.mjs"), "deny")
})

test("isolated work never silently falls back to a shared Codex worker", (t) => {
  const f = setup(t, { task: { isolation: { enabled: true } } })
  f.put(".oh-my-codex/settings.jsonc", { task: { isolation: { enabled: false } } })
  const routes = f.call("status", { detail: "routes" }, f.ctx())
  assert.equal(routes.dispatchEnabled, false)
  assert.match(routes.dispatchHold, /worktree/)
  assert.match(f.pre({ task_name: reader }).permissionDecisionReason, /worktree/)
  f.workflow("start", { nodes: [{ id: "local", prompt: "Check the selected checkout" }] }, f.ctx())
  assert.equal(f.task("claim", {}, f.ctx()).assignments[0].dispatchHold, routes.dispatchHold)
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

function childHeader(f, id, name) {
  const file = `.codex/sessions/rollout-${id}.jsonl`
  const header = {
    type: "session_meta",
    payload: {
      id,
      session_id: f.ctx.session,
      parent_thread_id: f.ctx.session,
      agent_path: "/root/" + name,
    },
  }
  write(f.home, file, JSON.stringify(header) + "\n")
  return join(f.home, file)
}

test("a host veto at startup prevents delivery even if the worker starts again", (t) => {
  for (const veto of ["turn", "worker"]) {
    const f = desktop(t)
    const call = f.pre(executor)
    if (veto === "turn") f.fire("Stop", { status: "denied" })
    const result = f.fire("SubagentStart", {
      agent_id: "child",
      model,
      transcript_path: childHeader(f, "child", executor),
      denied: veto === "worker",
    })
    assert(!result.hookSpecificOutput?.additionalContext?.includes("worker receipt"))
    f.post(call)
    assert.doesNotMatch(f.start(executor, "child"), /worker receipt/)
    assert.equal(f.edit("child"), "deny")
    const [job] = f.bound().dispatches
    assert(!job.delivery && !job.confirmed)
  }
})

test("the parent cannot take a pending child's assignment", (t) => {
  const f = desktop(t)
  f.post(f.pre(executor))
  assert(!f.start(executor, f.ctx.session).includes("worker receipt"))
  assert(!f.bound().dispatches[0].confirmed)
  assert.match(f.start(executor, "child"), /worker receipt/)
})

test("a late spawn veto supersedes a successful handle only for the matching launch", (t) => {
  for (const status of ["denied", "interrupted"]) {
    const f = desktop(t)
    const call = f.pre(executor)
    const gate = f.pre(reviewer)
    f.post(call)
    f.post(gate)
    const denial = { task_name: "/root/" + executor, status }
    f.post({ ...call, tool_use_id: gate.tool_use_id }, denial)
    f.post(call, { ...denial, task_name: "/root/" + reviewer })
    assert.match(f.start(reviewer, "gate"), /worker receipt/)
    f.post(gate, { task_name: "/root/" + reviewer, agent_id: "other", status })
    f.post(call, denial)
    f.post(call)
    assert(!f.start(executor, "child").includes("worker receipt"))
    assert.equal(f.edit("child"), "deny")
    assert.equal(f.bound().verifierSpawns[0].worker, "/root/" + reviewer)
    f.post({ ...gate, status })
    assert.deepEqual(f.bound().verifierSpawns, [])
    assert.equal(f.edit("gate", ".oh-my-codex/evidence/run/gate.md"), "deny")
  }
})

test("a late host veto prevents assignment and cannot turn into a technical retry", (t) => {
  for (const marker of [false, true]) {
    const f = desktop(t)
    f.workflow("start", { nodes: [{ id: "work", prompt: "Fix", writes: ["out"] }] }, f.bound())
    const { dispatch, spawn } = f.task("claim", {}, f.bound()).assignments[0]
    const call = marker
      ? {
          tool_name: "spawn_agent",
          tool_use_id: "marker",
          tool_input: { message: dispatch, fork_context: false },
        }
      : f.pre(spawn.task_name, spawn)
    if (marker) call.tool_input = f.fire("PreToolUse", call).hookSpecificOutput.updatedInput
    const handle = marker ? { agent_id: "child" } : { task_name: "/root/" + spawn.task_name }
    const worker = handle.agent_id ?? handle.task_name
    f.post(call, handle)
    if (marker) {
      f.post(call, { agent_id: "other", denied: true })
      assert.equal(f.edit("child", "out"), undefined)
    }
    f.post({ ...call, isError: true }, { ...handle, status: "denied" })
    f.post(call, handle)
    if (!marker) assert(!f.start(spawn.task_name, "child").includes("worker receipt"))
    assert.equal(f.edit("child", "out"), "deny")
    const task = { id: "work", attempt: 1 }
    assert.throws(() => f.task("assign", { ...task, worker }, f.bound()), /delivery/)
    f.fire("SubagentStop", { agent_id: "child", isError: true, code: "server_overloaded" })
    f.post(call, { ...handle, status: "interrupted" })
    const result = f.status({ id: "work" })
    assert.equal(result.task.launch.status, "denied")
    assert.equal(result.history.filter((e) => e.event === "worker-terminal").length, 1)
    assert.throws(() => f.workflow("retry", { ...task, reason: "Retry" }, f.bound()), /denial/)
  }
})

test("a child veto before startup prevents delivery on either side of the launch handle", (t) => {
  for (const handleFirst of [true, false]) {
    for (const status of ["denied", "interrupted"]) {
      const f = desktop(t)
      f.workflow("start", { nodes: [{ id: "work", prompt: "Fix", writes: ["out"] }] }, f.bound())
      const { spawn } = f.task("claim", {}, f.bound()).assignments[0]
      const call = f.pre(spawn.task_name, spawn)
      const worker = "/root/" + spawn.task_name
      const child = { task_name: worker, agent_id: "child" }
      if (handleFirst) f.post(call)
      if (status === "denied") f.post(call, { ...child, error: { code: "permission_denied" } })
      else f.post({ ...call, cancelled: true }, child)
      f.post(call, { ...child, agent_id: "other", status: "denied" })
      if (!handleFirst) f.post(call, { isError: true, code: "server_overloaded" })
      assert.equal(f.status({ id: "work" }).task.launch.terminal, false)
      f.post(call)
      assert.equal(f.edit("child", "out"), "deny")
      const startup = f.start(spawn.task_name, "child")
      assert(!startup.includes("worker receipt"))
      assert(!f.bound().workerRoles.some((r) => r.worker === "child"))
      assert.equal(f.edit("child", "out"), "deny")
      const task = { id: "work", attempt: 1 }
      assert.throws(() => f.task("assign", { ...task, worker }, f.bound()), /delivery/)
      const { launch } = f.status({ id: "work" }).task
      assert.equal(launch.status, status)
      assert(launch.revoked && !launch.terminal && !launch.confirmed)
      f.fire("SubagentStop", { agent_id: "child", isError: true, code: "server_overloaded" })
      assert.throws(() => f.workflow("retry", { ...task, reason: "Retry" }, f.bound()), /denial|interrupt/)
    }
  }
})

test("a pending veto follows only its child and launch, preserving a later valid receipt", (t) => {
  for (const handleFirst of [true, false]) {
    const f = desktop(t)
    const call = f.pre(executor)
    if (handleFirst) f.post(call)
    const denial = { task_name: "/root/" + executor, agent_id: "child", denied: true }
    f.post(call, { ...denial, agent_id: "other" })
    f.post(call, { ...denial, task_name: "/root/" + reader })
    f.post(call)
    assert.match(f.start(executor, "child"), /worker receipt/)
    assert.equal(f.edit("child"), undefined)
    const receipt = f.bound().dispatches[0].delivery
    f.post(call, denial)
    assert.equal(f.edit("child"), "deny")
    assert.equal(f.bound().dispatches[0].delivery, receipt)
  }
})

test("absent or malformed host identities cannot hide a refusal on the matching call", (t) => {
  for (const fields of [
    { agent_id: null },
    { agent_id: "child", task_name: null },
    { agent_id: {} },
    { agent_id: "" },
    { agent_id: "child " },
    { agent_id: "bad/id" },
    { task_name: false },
    { task_name: "/root/" + executor + " " },
    { task_name: "/root/bad/id" },
  ]) {
    const f = desktop(t)
    const call = f.pre(executor)
    f.post(call)
    f.post(call, { task_name: "/root/" + executor, denied: true, ...fields })
    assert(!f.start(executor, "child").includes("worker receipt"))
    assert.equal(f.edit("child"), "deny")
  }
})

test("an anonymous start cannot consume a veto pending for a different child", (t) => {
  const f = desktop(t)
  const call = f.pre(executor)
  f.post(call)
  f.post(call, { task_name: "/root/" + executor, agent_id: "child", denied: true })
  const result = f.fire("SubagentStart", { agent_id: "other", model })
  assert(!result.hookSpecificOutput?.additionalContext?.includes("worker receipt"))
  assert.equal(f.edit("other"), "deny")
  assert(!f.start(executor, "child").includes("worker receipt"))
  assert.equal(f.edit("child"), "deny")
})

test("a stale child refusal cannot veto a new attempt awaiting the same child ID", (t) => {
  const f = desktop(t)
  f.workflow("start", { nodes: [{ id: "work", prompt: "Fix", writes: ["out"] }] }, f.bound())
  const launch = () => {
    const { spawn } = f.task("claim", {}, f.bound()).assignments[0]
    const call = f.pre(spawn.task_name, spawn)
    f.post(call)
    return call
  }
  const old = launch()
  f.start(old.tool_input.task_name, "first")
  f.fire("SubagentStop", { agent_id: "first" })
  f.workflow("retry", { id: "work", attempt: 1, reason: "Redo", inspection: "No changes" }, f.bound())
  const current = launch()
  f.post(old, { task_name: "/root/" + old.tool_input.task_name, agent_id: "next", denied: true })
  assert.match(f.start(current.tool_input.task_name, "next"), /worker receipt/)
  f.task("assign", { id: "work", attempt: 2, worker: "/root/" + current.tool_input.task_name }, f.bound())
  assert.equal(f.edit("next", "out"), undefined)
  assert.equal(f.edit("first", "out"), "deny")
})

test("a stale UUID callback cannot withdraw a different verifier's receipt", (t) => {
  const f = desktop(t)
  const event = {
    tool_name: "spawn_agent",
    tool_use_id: "check",
    tool_input: { message: "[omo:gate-reviewer] Verify", fork_context: false },
  }
  event.tool_input = f.fire("PreToolUse", event).hookSpecificOutput.updatedInput
  f.post(event, { agent_id: "current" })
  f.post(event, { agent_id: "stale", status: "denied" })
  assert.equal(f.bound().verifierSpawns[0].worker, "current")
  f.post({ ...event, cancelled: true }, { agent_id: "current" })
  f.post(event, { agent_id: "current" })
  assert.deepEqual(f.bound().verifierSpawns, [])
})

test("a stop before startup closes only the matching launch in either callback order", (t) => {
  for (const postFirst of [true, false]) {
    const f = desktop(t)
    const call = f.pre(executor)
    f.post(f.pre(reader))
    if (postFirst) f.post(call)
    f.fire("SubagentStop", { agent_id: "child" })
    assert.match(f.start(reader, "other"), /worker receipt/)
    if (postFirst) f.fire("Stop", { status: "denied" })
    assert(!f.start(executor, "child").includes("worker receipt"))
    if (!postFirst) f.post(call)
    assert.doesNotMatch(f.start(executor, "child"), /worker receipt/)
    const [job, other] = f.bound().dispatches
    assert.equal(job.status, "stopped")
    assert(job.terminal && !job.delivery && !job.confirmed)
    assert(other.confirmed)
    assert.equal(f.edit("child"), "deny")
  }
})

test("a missing or delayed worker start cannot open marker writes before or after the spawn result", (t) => {
  const f = desktop(t)
  f.start("ordinary", "existing")
  const call = f.pre("research", { message: "[omo:librarian] Inspect" })
  const patch = (agent_id, transcript_path) =>
    f.fire("PreToolUse", {
      agent_id,
      agent_type: "default",
      transcript_path,
      tool_name: "apply_patch",
      tool_input: { command: "*** Begin Patch\n*** Add File: forbidden.txt\n+no\n*** End Patch" },
    }).hookSpecificOutput?.permissionDecision
  assert.equal(patch("child"), "deny")
  f.post(call)
  assert.equal(patch("child"), "deny")
  assert.equal(patch("child", "/bad/header"), "deny")
  assert.equal(patch("existing"), undefined)
  assert.equal(patch("other", childHeader(f, "other", "other")), undefined)
  f.start("research", "child")
  assert.equal(patch("child"), "deny")
  assert.equal(patch("other"), undefined)
})

test("a late verified header restores only the recorded restriction in a mixed native batch", (t) => {
  const f = desktop(t)
  const reader = f.pre("research", { message: "[omo:librarian] Inspect" })
  const native = f.pre("ordinary")
  f.post(reader)
  for (const agent_id of ["first", "second"]) f.fire("SubagentStart", { agent_id, model })
  f.post(native)
  const edit = (agent_id, name) =>
    f.fire("PreToolUse", {
      agent_id,
      transcript_path: childHeader(f, agent_id, name),
      tool_name: "Write",
      tool_input: { path: "source.mjs" },
    }).hookSpecificOutput?.permissionDecision
  assert.equal(edit("first", "ordinary"), undefined)
  assert.equal(edit("second", "research"), "deny")
  assert.equal(
    f.bound().workerRoles.some((entry) => entry.worker === "second"),
    false,
  )
})

test("ordinary Codex workers keep their scope alongside a pending librarian in either callback order", (t) => {
  for (const startFirst of [true, false]) {
    const f = desktop(t)
    f.post(f.pre("research", { message: "[omo:librarian] Inspect" }))
    const normal = f.pre("ordinary")
    if (startFirst) f.start("ordinary", "native")
    f.post(normal)
    if (!startFirst) f.start("ordinary", "native")
    assert.equal(f.edit("native"), undefined)
    assert.equal(f.edit("reader"), "deny")
    f.start("research", "reader")
    assert.equal(f.edit("native"), undefined)
    assert.equal(f.edit("reader"), "deny")
  }
})

test("an unreadable start header cannot open a librarian edit before the spawn result", (t) => {
  const f = desktop(t)
  const call = f.pre("research", { message: "[omo:librarian] Inspect" })
  f.fire("SubagentStart", { agent_id: "child", model, transcript_path: "/bad/header" })
  assert.equal(f.edit("child"), "deny")
  f.post(call)
  assert.equal(f.edit("child"), "deny")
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

test("a named receipt separates preferred, selected, sent and observed settings", (t) => {
  const f = desktop(t)
  write(f.home, ".codex/oh-my-codex/settings.jsonc", {
    agents: { explore: { models: [{ model: sol, reasoning: "high" }] } },
  })
  const call = f.pre(reader)
  const status = () => f.call("status", { detail: "workers" }, f.bound()).workers[0].routing
  assert.deepEqual(status().requested, { model: sol, effort: "high" })
  assert.deepEqual(status().selected, { model, effort: "low" })
  assert.equal(status().sent, undefined)
  f.post(call, { task_name: "/root/" + reader, reasoning_effort: "low" })
  assert.deepEqual(status().sent, { model: null, effort: "low" })
  assert.equal(status().observed, undefined)
  f.start(reader, "probe")
  assert.deepEqual(status().observed, { model, effort: null })
})

test("model restriction reload at startup stops an otherwise valid worker before delivery", (t) => {
  const f = desktop(t)
  const call = f.pre(executor)
  f.post(call)
  write(f.home, ".codex/oh-my-codex/settings.jsonc", { oh_my_codex: { allowed_models: [sol] } })
  assert.match(f.start(executor, "blocked"), /stop/i)
  assert.equal(f.edit("blocked"), "deny")
  assert.equal(f.bound().dispatches[0].delivery, undefined)
})

test("failed delivery preserves the first post-tool settings in either callback order", (t) => {
  for (const startupFirst of [true, false]) {
    const f = desktop(t)
    write(f.home, ".codex/oh-my-codex/settings.jsonc", { oh_my_codex: { allowed_models: [sol] } })
    write(f.home, ".codex/models_cache.json", {
      fetched_at: new Date().toISOString(),
      models: [{ slug: sol, visibility: "list", supported_reasoning_levels: [{ effort: "medium" }] }],
    })
    const call = f.pre(executor)
    if (!startupFirst) f.post(call)
    assert.match(f.start(executor, "wrong"), /Unexpected child model/)
    if (startupFirst) f.post(call)
    f.post({ ...call, tool_input: { ...call.tool_input, model, reasoning_effort: "low" } })
    const [job] = f.call("status", { detail: "workers" }, f.bound()).workers
    assert.deepEqual(job.routing.sent, { model: sol, effort: "medium" })
    assert.deepEqual(job.routing.observed, { model, effort: null })
    assert.match(job.failure, /Unexpected child model/)
    assert.equal(job.confirmed, undefined)
    assert.equal(job.delivery, undefined)
  }
})
