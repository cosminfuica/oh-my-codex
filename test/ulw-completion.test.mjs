import assert from "node:assert/strict"
import { existsSync, readFileSync, unlinkSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { desktop, reviewer } from "./worker-fixture.mjs"
import { fixture } from "./fixture.mjs"

function delivery(t, writes) {
  const f = fixture(t)
  const nodes = writes.map((paths, i) => ({
    id: "step" + i,
    prompt: "Verify output " + i,
    writes: paths,
    dependsOn: i ? ["step" + (i - 1)] : [],
  }))
  f.workflow("start", {
    mode: "ulw",
    tier: "light",
    tierReason: "Local output checks",
    objective: "Deliver verified files",
    nodes: nodes.toReversed(),
  })
  const finish = (i) => {
    const { id } = nodes[i]
    f.put(id + ".log", "passed")
    return f.task("complete", {
      id,
      attempt: 1,
      surface: "CLI",
      invocation: "node check.mjs",
      artifacts: [id + ".log"],
      evidence: "Verified output",
      cleanup: "Exited",
      review: "Inspected all logs",
    })
  }
  return { ...f, finish }
}

test("final review catches a changed or removed earlier deliverable even when its log survives", (t) => {
  const f = delivery(t, [["out"], []])
  f.task("claim")
  f.put("out", "original")
  f.finish(0)
  f.task("claim")
  f.put("out", "changed")
  assert.throws(() => f.finish(1), /[Ss]tale.*out/)
  unlinkSync(join(f.root, "out"))
  assert.throws(() => f.finish(1), /[Ss]tale.*out/)
  f.put("out", "original")
  assert.equal(f.finish(1).status, "completed")
})

test("a later verified write replaces its own snapshot without masking sibling drift", (t) => {
  const f = delivery(t, [["src"], ["src/main.js"], ["src/main.js"], []])
  f.task("claim")
  f.put("src/helper.js", "shared")
  for (const i of [0, 1, 2]) {
    if (i) f.task("claim")
    f.put("src/main.js", String(i))
    f.finish(i)
  }
  f.task("claim")
  f.put("src/helper.js", "stale")
  assert.throws(() => f.finish(3), /[Ss]tale.*src/)
  f.put("src/helper.js", "shared")
  f.put("src/main.js", "1")
  assert.throws(() => f.finish(3), /[Ss]tale.*main\.js/)
  f.put("src/main.js", "2")
  assert.equal(f.finish(3).status, "completed")
})

test("a later writer may create the parent directories needed for its new output", (t) => {
  const f = delivery(t, [["src"], ["src/tools/new.js"]])
  f.task("claim")
  f.put("src/main.js", "shared")
  f.finish(0)
  f.task("claim")
  f.put("src/tools/new.js", "new")
  assert.equal(f.finish(1).status, "completed")
})

for (const existing of [true, false]) {
  test(`new parent directories cannot hide undeclared siblings (existing root: ${existing})`, (t) => {
    const f = delivery(t, [["src"], ["src/tools/new.js"]])
    f.task("claim")
    if (existing) f.put("src/main.js", "shared")
    f.finish(0)
    f.task("claim")
    f.put("src/tools/new.js", "new")
    f.put("src/tools/extra.js", "unverified")
    assert.throws(() => f.finish(1), /Stale output.*src/)
    unlinkSync(join(f.root, "src/tools/extra.js"))
    assert.equal(f.finish(1).status, "completed")
  })
}

test("a verified deletion must survive until final review", (t) => {
  const f = delivery(t, [["old.js"], []])
  f.put("old.js", "old")
  f.task("claim")
  unlinkSync(join(f.root, "old.js"))
  f.finish(0)
  f.task("claim")
  f.put("old.js", "returned")
  assert.throws(() => f.finish(1), /Stale output.*old\.js/)
})

test("a declared writer may restore a deleted output under another filesystem spelling", (t) => {
  const f = delivery(t, [["old.js"], ["OLD.js"]])
  f.put("old.js", "old")
  f.task("claim")
  unlinkSync(join(f.root, "old.js"))
  f.finish(0)
  f.task("claim")
  f.put("OLD.js", "restored")
  assert.equal(f.finish(1).status, "completed")
})

for (const [scope, original, next] of [
  ["out.js", "out.js", "OUT.js"],
  ["ς.js", "ς.js", "Σ.js"],
  ["ß.js", "ß.js", "SS.js"],
  ["ı.js", "ı.js", "I.js"],
  ["café.js", "café.js", "cafe\u0301.js"],
  ["src", "src/café.js", "src/cafe\u0301.js"],
]) {
  test(`handoff from ${scope} honors the filesystem's spelling of ${next}`, (t) => {
    const f = delivery(t, [[scope], [next], []])
    f.task("claim")
    f.put(original, "original")
    const same = existsSync(join(f.root, next))
    f.finish(0)
    f.task("claim")
    f.put(next, "revised")
    f.finish(1)
    f.task("claim")
    if (!same) {
      f.put(original, "drift")
      assert.throws(() => f.finish(2), /Stale output/)
      f.put(original, "original")
    }
    assert.equal(f.finish(2).status, "completed")
  })
}

test("potential Unicode aliases cannot be claimed by concurrent writers", (t) => {
  const f = fixture(t)
  f.put(".oh-my-codex/settings.jsonc", '{ "oh_my_codex": { "concurrency": 3 } }')
  const nodes = ["ς.js", "Σ.js", "other.js"].map((name, i) => ({
    id: "step" + i,
    prompt: "Write " + name,
    writes: [name],
  }))
  f.workflow("start", { nodes })
  assert.deepEqual(
    f.task("claim", { limit: 3 }).assignments.map((n) => n.id),
    ["step0", "step2"],
  )
})

test("approval follows one active attempt, output, and capture through completion", (t) => {
  const f = desktop(t)
  const create = (key) => {
    f.workflow(
      "start",
      {
        key,
        mode: "ulw",
        tier: "light",
        tierReason: "One output",
        objective: "Verify " + key,
        independentReview: true,
        nodes: [{ id: "check", prompt: "Verify", writes: [key] }],
      },
      f.bound(),
    )
    f.task("claim", { key }, f.bound())
    f.put(key, "verified")
    f.put(key + ".txt", "observed")
    return {
      key,
      id: "check",
      attempt: 1,
      artifacts: [key + ".txt"],
      evidence: "observed",
      invocation: "cat " + key,
      surface: "CLI",
      cleanup: "No processes",
      review: "Reviewed",
      verdict: "confirmed",
    }
  }
  const launch = (name, reply = "APPROVE") => {
    const id = reviewer.replace("audit", name)
    const call = f.pre(id)
    f.post(call)
    f.start(id, name)
    f.fire("SubagentStop", { agent_id: name, last_assistant_message: reply })
    return "/root/" + id
  }
  const complete = (args, worker) => f.task("complete", { ...args, reviewer: worker }, f.bound())
  const first = create("one")
  const second = create("two")
  const ambiguous = launch("both")
  for (const args of [first, second]) assert.throws(() => complete(args, ambiguous), /review|approval/i)
  f.workflow("pause", { key: "two" }, f.bound())
  const old = launch("initial")
  f.put("one.txt", "replaced")
  assert.throws(() => complete(first, old), /review|approval/i)
  f.task("evidence", first, f.bound())
  const verified = launch("captured")
  f.put("one", "edited")
  f.put("one", "verified")
  assert.throws(() => complete(first, verified), /review|approval/i)
  const stale = launch("before")
  f.task("evidence", first, f.bound())
  assert.throws(() => complete(first, stale), /review|approval/i)
  for (const [name, reply] of [
    ["duplicate", '{"verdict":"APPROVE","verdict":"APPROVE"}'],
    ["nested", '{"AdversarialVerify":{"verdict":"confirmed","status":false}}'],
    ["invalid", '{"verdict":"APPROVE","status":["ok"]}'],
    ["escaped", String.raw`{"verdict":"APPROVE","sta\u0074us":"RE\u004aECT"}`],
    ["hidden", String.raw`{"verdict":"APPROVE","status":"failed","sta\u0074us":"ok"}`],
    ["failed", '{"recommendation":"APPROVE","status":"failed"}'],
    ["repeated", '{"verdict":"confirmed","recommendation":"APPROVE"}'],
    ["mixed", 'APPROVE\n{"verdict":"APPROVE","verdict":"APPROVE"}'],
    ["markdown", "APPROVE\n**Verdict:** APPROVE"],
    ["status", "APPROVE\nStatus: FAILED"],
    ["recommendation", "APPROVE\nRecommendation: DO NOT MERGE"],
    ["contradiction", "APPROVE\nRecommendation: DO NOT APPROVE"],
  ]) {
    assert.throws(() => complete(first, launch(name, reply)), /approval/i, name)
  }
  f.workflow("resume", { key: "two" }, f.bound())
  const prefix = f.status({ key: "one" }).running[0].reviewPrefix
  const fresh = launch(prefix + "fresh", "APPROVE\nThe run printed 'REJECT' as expected.")
  assert.throws(() => complete(second, fresh), /review|approval/i)
  assert.equal(complete(first, fresh).status, "completed")
  assert.throws(() => complete(second, ambiguous), /review|approval/i)
  const other = launch("other", '{"recommendation":"APPROVE","status":"ok"}')
  assert.equal(complete(second, other).status, "completed")
})

test("host veto and consumption survive new turns, late callbacks and workspace rollback", (t) => {
  const f = desktop(t)
  const file = ".oh-my-codex/runs/work.json"
  f.workflow(
    "start",
    {
      mode: "ulw",
      tier: "light",
      tierReason: "One file",
      objective: "Verify",
      independentReview: true,
      nodes: [{ id: "check", prompt: "Verify" }],
    },
    f.bound(),
  )
  f.task("claim", {}, f.bound())
  f.put("out", "checked")
  const proof = {
    id: "check",
    attempt: 1,
    verdict: "confirmed",
    review: "Reviewed",
    artifacts: ["out"],
    evidence: "checked",
    surface: "CLI",
    invocation: "cat out",
    cleanup: "Exited",
  }
  f.task("evidence", proof, f.bound())
  const before = readFileSync(join(f.root, file), "utf8")
  const launch = (id) => {
    const name = reviewer + "_" + id
    const call = f.pre(name)
    f.post(call)
    f.start(name, id)
    f.fire("SubagentStop", { agent_id: id, last_assistant_message: "APPROVE" })
    return {
      call,
      complete: (extra) => f.task("complete", { ...proof, reviewer: "/root/" + name, ...extra }, f.bound()),
    }
  }
  const denied = launch("denied")
  f.fire("Stop", { denied: true })
  assert.throws(denied.complete, /veto|review/i)
  f.fire("UserPromptSubmit", { turn_id: "other", prompt: "Inspect another file." })
  assert.throws(denied.complete, /review|verifier/i)
  const late = launch("late")
  f.post(late.call, { denied: true })
  assert.throws(late.complete, /review|verifier/i)
  const uuid = (worker) => {
    const event = {
      tool_name: "spawn_agent",
      tool_use_id: "launch_" + worker,
      tool_input: { message: "[omo:gate-reviewer] Verify", fork_context: false },
    }
    const { updatedInput } = f.fire("PreToolUse", event).hookSpecificOutput
    f.fire("PostToolUse", { ...event, tool_input: updatedInput, tool_response: { agent_id: worker } })
    f.fire("SubagentStart", { agent_id: worker, agent_type: "default" })
    f.fire("SubagentStop", { agent_id: worker, last_assistant_message: "APPROVE" })
    return () => f.task("complete", { ...proof, reviewer: worker }, f.bound())
  }
  const interrupted = uuid("interrupted")
  f.fire("PostToolUse", {
    tool_name: "collaborationinterrupt_agent",
    tool_input: { target: "interrupted" },
    tool_response: { previous_status: "running" },
  })
  assert.throws(interrupted, /review|verifier/i)
  assert.equal(uuid("once")().status, "completed")
  f.put(file, before)
  assert.throws(uuid("once"), /review|verifier/i)
  const replaced = launch("replaced")
  f.task("evidence", proof, f.bound())
  f.put(file, before)
  assert.throws(replaced.complete, /stale|review/i)
  const fresh = launch("fresh")
  assert.throws(() => fresh.complete({ decision: "" }), /decision/i)
  assert.equal(fresh.complete().status, "completed")
  f.put(file, before)
  assert.throws(fresh.complete, /fresh.*verifier/i)
  assert.equal(f.status().status, "active")
  assert.equal(launch("again").complete().status, "completed")
})

test("only an inspected legacy completion can reopen for read-only evidence capture", (t) => {
  const f = fixture(t)
  const file = ".oh-my-codex/runs/work.json"
  f.workflow("start", {
    nodes: [
      { id: "producer", prompt: "Create", writes: ["out"] },
      { id: "next", prompt: "Read", dependsOn: ["producer"] },
    ],
  })
  f.task("claim")
  f.put("out", "original")
  f.put("capture", "checked")
  const proof = { id: "producer", attempt: 1, evidence: "checked", artifacts: ["capture"] }
  f.task("complete", proof)
  const run = JSON.parse(readFileSync(join(f.root, file)))
  const task = run.nodes[0]
  const completed = run.ledger.at(-1)
  const retry = (extra) =>
    f.workflow("retry", {
      id: "producer",
      attempt: 1,
      inspection: "Checked outputs and no active writers",
      reason: "Verify only the existing files",
      ...extra,
    })
  delete task.proofs[0].artifacts[0].execute
  f.put(file, run)
  assert.throws(() => retry(), /completed|legacy/i)
  delete task.resultHash
  delete completed.resultHash
  delete completed.proof.artifacts[0].execute
  for (const [node, key, value] of [
    [task, "worker", "unknown"],
    [task, "handoffs", { 0: null }],
    [run.nodes[1], "attempt", 1],
  ]) {
    const old = node[key]
    node[key] = value
    f.put(file, run)
    assert.throws(() => retry(), /legacy|fresh run/i)
    if (old === undefined) delete node[key]
    else node[key] = old
  }
  f.put(file, run)
  assert.throws(() => retry({ attempt: 2 }), /attempt/i)
  assert.throws(() => retry({ inspection: "" }), /inspection/i)
  assert.deepEqual(retry().ready, ["producer"])
  assert.throws(() => retry(), /pending|legacy|inspection/i)
  f.put("out", "changed")
  assert.throws(() => f.task("claim"), /stale/i)
  f.put("out", "original")
  const [assignment] = f.task("claim").assignments
  assert.deepEqual(assignment.writes, [])
  assert.equal(assignment.attempt, 2)
  assert.match(assignment.spawn.message, /Read-only/)
  assert.throws(() => f.task("complete", { ...proof, attempt: 2, artifacts: [] }), /capture/i)
  assert.deepEqual(f.task("complete", { ...proof, attempt: 2 }).ready, ["next"])
  const status = f.status({ detail: "ledger", id: "producer" })
  assert.deepEqual(status.ledger.slice(0, run.ledger.length), run.ledger)
  assert.equal(status.task.proofs[0].artifacts[0].execute, 0)
})

test("a cached binding and a pending send cannot advance a vetoed worker", (t) => {
  const f = desktop(t)
  const ctx = f.bound()
  f.workflow("start", { pool: true, nodes: [{ id: "check", prompt: "Inspect" }] }, ctx)
  const { spawn, id, attempt } = f.task("claim", {}, ctx).assignments[0]
  f.post(f.pre(spawn.task_name, spawn))
  f.start(spawn.task_name, "child")
  const active = f.bound()
  const actor = { id, attempt, worker: "/root/" + spawn.task_name }
  f.task("assign", actor, active)
  const send = () => f.task("update", { ...actor, message: "Check" }, active)
  const { send: tool_input, update } = send()
  const event = { tool_input, tool_name: "collaborationsend_message", tool_use_id: "send" }
  f.fire("PreToolUse", event)
  f.fire("Stop", { denied: true })
  assert.throws(send, /veto/i)
  assert.throws(() => f.task("evidence", { id, attempt, evidence: "Passing" }, active), /veto/i)
  assert.equal(f.fire("PreToolUse", event).hookSpecificOutput.permissionDecision, "deny")
  f.fire("PostToolUse", { ...event, tool_response: { ok: true } })
  f.fire("SubagentStop", { agent_id: "child", last_assistant_message: "OMO ACK " + update.token })
  assert.deepEqual(
    f.status({ detail: "updates" }).items.map((u) => u.delivered),
    [false],
  )
})
