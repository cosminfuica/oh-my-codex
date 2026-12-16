import assert from "node:assert/strict"
import { test } from "node:test"
import { fixture } from "./fixture.mjs"
import { sessionContext } from "../plugins/oh-my-codex/lib/storage.mjs"
import { desktop, model, command, reviewer } from "./worker-fixture.mjs"

test("claimed work remains distinct from confirmed delivery, and cancellation lists the real worker", (t) => {
  const f = desktop(t)
  f.workflow(
    "start",
    { nodes: [{ id: "find", role: "explore", skills: ["debugging"], prompt: "trace files" }] },
    f.bound(),
  )
  const claim = f.task("claim", {}, f.bound())
  const job = claim.assignments[0].spawn
  assert.equal(claim.running[0].dispatchStatus, "claimed")
  const args = { id: "find", attempt: 1, worker: "/root/" + job.task_name }
  assert.throws(() => f.task("assign", args, f.bound()), /delivery/)
  const call = f.pre(job.task_name, job)
  f.post(call)
  const text = f.start(job.task_name, "bound")
  assert(text.includes('<skill name="debugging"'))
  const proof = f.call("status", { detail: "workers" }, f.bound()).workers[0]
  assert.equal(proof.confirmed, true)
  assert.equal(proof.model, model)
  assert(text.includes(proof.delivery))
  assert.equal(f.task("assign", args, f.bound()).running[0].dispatchStatus, "confirmed")
  const cancelled = f.workflow("cancel", {}, f.bound())
  assert.deepEqual(cancelled.workersToStop, [args.worker])
  f.fire("SubagentStop", { agent_id: "bound", last_assistant_message: "The file is provided." })
  assert(f.call("status", { detail: "workers" }, f.bound()).workers[0].stopped)
})

test("desktop refuses stale graph launches after cancellation and mismatched effort after spawn", (t) => {
  const f = desktop(t)
  f.workflow("start", { nodes: [{ id: "a", role: "qa-executor", prompt: "check the work" }] }, f.bound())
  const { spawn } = f.task("claim", {}, f.bound()).assignments[0]
  f.workflow("cancel", {}, f.bound())
  assert.equal(f.pre(spawn.task_name, spawn).result?.permissionDecision, "deny")
  const bad = f.pre(reviewer)
  f.post({ ...bad, tool_input: { ...bad.tool_input, reasoning_effort: "low" } })
  f.start(reviewer, "wrong")
  assert.deepEqual(f.bound().verifierSpawns, [])
  assert.match(f.call("status", { detail: "workers" }, f.bound()).workers[0].failure, /effort/)
})

test("claimed desktop workers cannot substitute a different model or edit past the declared paths, including after cancel", (t) => {
  const f = desktop(t)
  f.workflow(
    "start",
    {
      nodes: [
        {
          id: "change",
          role: "executor",
          category: "deep",
          prompt: "Change the handler",
          writes: ["lib/handler"],
        },
      ],
    },
    f.bound(),
  )
  const { spawn } = f.task("claim", {}, f.bound()).assignments[0]
  assert.equal(
    f.pre(spawn.task_name, { ...spawn, reasoning_effort: "low" }).result.permissionDecision,
    "deny",
  )
  assert.equal(f.pre(spawn.task_name, { ...spawn, model: "gpt-6.2-sol" }).result.permissionDecision, "deny")
  const good = f.pre(spawn.task_name, spawn)
  f.post(good)
  f.start(spawn.task_name, "editor")
  assert.equal(f.edit("editor", "lib/handler/index.mjs"), undefined)
  assert.equal(f.edit("editor", "lib/handlers/wrong.mjs"), "deny")
  assert.equal(f.edit("editor", "lib/handler/../other.mjs"), "deny")
  const cancelled = f.workflow("cancel", {}, f.bound())
  assert.deepEqual(cancelled.workersToStop, ["/root/" + spawn.task_name])
  assert.equal(f.edit("editor", "lib/handler/index.mjs"), "deny")
})

test("a resumed desktop session without a prompt event still requires observed reviewer and claim receipts", (t) => {
  const f = fixture(t)
  f.fire("SessionStart", { model, source: "resume" })
  const bound = () => sessionContext(f.data, f.ctx.session)
  assert.equal(bound().turn, undefined)
  f.workflow(
    "start",
    {
      mode: "ulw",
      objective: "Verify on a resumed session",
      tier: "light",
      tierReason: "one sample",
      independentReview: true,
      nodes: [{ id: "check", prompt: "Review this file" }],
    },
    bound(),
  )
  const { spawn } = f.task("claim", {}, bound()).assignments[0]
  f.put("fixture.txt", "sample result")
  const args = { id: "check", attempt: 1 }
  assert.throws(() => f.task("assign", { ...args, worker: "/root/" + spawn.task_name }, bound()), /delivery/)
  assert.throws(
    () =>
      f.task(
        "complete",
        {
          ...args,
          verdict: "confirmed",
          review: "Review appropriate checks",
          surface: "CLI",
          invocation: "cat fixture.txt",
          evidence: "sample result",
          artifacts: ["fixture.txt"],
          cleanup: "No fixture processes",
          reviewer: "/root/ghost",
        },
        bound(),
      ),
    /Missing fresh/,
  )
  const call = f.fire("PreToolUse", { tool_name: command, tool_use_id: "resume", tool_input: spawn })
  assert.equal(call.hookSpecificOutput.permissionDecision, "allow")
})

test("an independent gate needs the actual reviewer's approval after it stops", (t) => {
  const f = desktop(t)
  f.workflow(
    "start",
    {
      mode: "ulw",
      objective: "Verify one file",
      tier: "light",
      tierReason: "Small sample",
      independentReview: true,
      nodes: [{ id: "check", prompt: "verify" }],
    },
    f.bound(),
  )
  f.task("claim", {}, f.bound())
  f.put("fixture.txt", "sample content")
  const launch = f.pre(reviewer)
  f.post(launch)
  f.start(reviewer, "reviewer")
  const complete = (worker = "/root/" + reviewer) =>
    f.task(
      "complete",
      {
        id: "check",
        attempt: 1,
        verdict: "confirmed",
        review: "Review finished",
        surface: "CLI",
        invocation: "cat fixture.txt",
        evidence: "sample content",
        artifacts: ["fixture.txt"],
        cleanup: "No fixture processes",
        reviewer: worker,
      },
      f.bound(),
    )
  assert.throws(complete, /wait|running/i)
  for (const [id, reply] of [
    ["negative", "REJECT\nThe observed output disagrees with the fixture."],
    ["ambiguous", "APPROVE\nREJECT"],
    ["conflict", "APPROVE\n<verdict>REJECT</verdict>"],
    ["structured", '{"verdict":"confirmed","recommendation":"REQUEST_CHANGES"}'],
    ["mixed", 'APPROVE\n{"verdict":"needs-fix"}'],
    ["quoted", "APPROVE\nVerdict: `REJECT`"],
    ["multiline", 'APPROVE\n{"AdversarialVerify":{"verdict":\n"needs-fix"}}'],
    ["reason", "APPROVE\nVerdict: REJECTED — missing artifact"],
    ["jsonfield", 'APPROVE\n{"verdict":"REJECTED"}'],
    ["xmlfield", "APPROVE\n<verdict>REJECTED</verdict>"],
    ["emphasis", "APPROVE\nVerdict: __REJECT__"],
    ["changes", "APPROVE\n__Recommendation__: __REQUEST_CHANGES__"],
    ["unclear", "APPROVE\nFinal verdict: INCONCLUSIVE"],
    ["duplicate", '{"verdict":"REJECT","verdict":"APPROVE"}'],
    ["second", "APPROVE\nREJECTED because the artifact is missing."],
    ["sentence", "APPROVE\nRejected because the artifact is missing."],
    ["list", "APPROVE\n+ **REJECTED** — missing artifact."],
    ["table", "APPROVE\n| Verdict | REJECTED |"],
    ["attribute", 'APPROVE\n<verdict reason="missing output">REJECTED</verdict>'],
    ["status", '{"verdict":"APPROVE","status":"REJECTED"}'],
    ["invalid", '{"verdict":"confirmed"'],
    ["missing", ""],
  ]) {
    const name = reviewer + "_" + id
    const call = f.pre(name)
    f.start(name, id)
    f.post(call)
    f.fire("SubagentStop", { agent_id: id, last_assistant_message: reply })
    assert.throws(() => complete("/root/" + name), /approval/i)
    f.fire("SubagentStop", { agent_id: id, last_assistant_message: "APPROVE" })
    assert.throws(() => complete("/root/" + name), /approval/i)
  }
  const marker = f.pre("legacy", { message: "[omo:gate-reviewer] Verify" })
  f.post(marker)
  f.start("legacy", "legacy-id")
  f.fire("SubagentStop", { agent_id: "legacy-id", last_assistant_message: "REJECT" })
  assert.throws(() => complete("/root/legacy"), /approval/i)
  f.fire("SubagentStop", {
    agent_id: "reviewer",
    last_assistant_message:
      "CONFIRMED. I saw the sample.\nRejected an invalid login in the failure scenario.\nOptional recommendation: add a fixture.\nRecommendation: keep this test.",
  })
  assert.equal(complete().status, "completed")
})

test("a hand-typed or stale arbitrary host worker cannot bind to a different graph attempt", (t) => {
  const f = desktop(t)
  const a = f.pre("non_graph", { message: "[omo:explore] find papers" })
  f.post(a)
  f.workflow("start", { nodes: [{ id: "lookup", role: "explore", prompt: "read" }] }, f.bound())
  f.task("claim", {}, f.bound())
  for (const worker of ["/root/missing", "nonexistent", "/root/non_graph"]) {
    assert.throws(
      () => f.task("assign", { id: "lookup", attempt: 1, worker }, f.bound()),
      /observed|delivery/i,
    )
  }
})

test("cancellation invalidates a claimed gate in either callback order and after confirmation", (t) => {
  for (const timing of ["before-start", "before-result", "after-confirmation"]) {
    const f = desktop(t)
    f.workflow(
      "start",
      { nodes: [{ id: "gate", role: "gate-reviewer", prompt: "check the release" }] },
      f.bound(),
    )
    const { spawn } = f.task("claim", {}, f.bound()).assignments[0]
    const call = f.pre(spawn.task_name, spawn)
    if (timing !== "before-result") f.post(call)
    if (timing !== "before-start") f.start(spawn.task_name, "old")
    f.workflow("cancel", {}, f.bound())
    if (timing === "before-result") f.post(call)
    if (timing === "before-start") assert.match(f.start(spawn.task_name, "old"), /stop/i)
    const { dispatches, verifierSpawns } = f.bound()
    assert.equal(verifierSpawns.length, 0, timing)
    assert(!dispatches[0].confirmed || dispatches[0].revoked, timing)
    assert.equal(f.edit("old", ".oh-my-codex/evidence/run/gate.md"), "deny")
  }
})

test("ownership transfer voids the previous lead's outstanding launch even with cached claim metadata", (t) => {
  const f = desktop(t)
  f.workflow(
    "start",
    { nodes: [{ id: "build", role: "executor", writes: ["data.json"], prompt: "fix data" }] },
    f.bound(),
  )
  const { spawn } = f.task("claim", {}, f.bound()).assignments[0]
  const call = f.pre(spawn.task_name, spawn)
  f.post(call)
  f.workflow("resume", { takeover: true }, { session: "other-thread" })
  assert.match(f.start(spawn.task_name, "old"), /stop/i)
  assert.equal(f.edit("old", "data.json"), "deny")
})
