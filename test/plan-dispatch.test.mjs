import assert from "node:assert/strict"
import { test } from "node:test"
import { prepare, plan, path } from "./plan-fixture.mjs"

test("a named plan review binds one round and needs the actual worker's verdict and neutral-task acknowledgment", (t) => {
  const { fire, bound, review, call } = prepare(t)
  const model = "gpt-6.3-astra"
  fire("SessionStart", { model, source: "compact" })
  const { revision } = review("inspect")
  const { round } = review("init", { revision }).current
  const { spawn, current } = review("launch", { round, revision })
  const receipt = { round, revision, launch: current.launch }
  assert.match(spawn.task_name, /^omo_plan_reviewer__deep__r_[a-f0-9]+$/)
  assert.equal(spawn.message, "Review the work plan at " + path + " for contradictions and blocking issues.")
  assert.equal(spawn.fork_turns, "none")
  const worker = "/root/" + spawn.task_name
  const launch = {
    tool_name: "collaborationspawn_agent",
    tool_use_id: "review-call",
    tool_input: { ...spawn, message: "opaque payload" },
  }
  const pre = (fields) => fire("PreToolUse", fields).hookSpecificOutput
  assert.equal(
    pre({ ...launch, tool_input: { ...launch.tool_input, task_name: spawn.task_name + "a" } })
      .permissionDecision,
    "deny",
  )
  const { updatedInput } = pre(launch)
  assert.equal(updatedInput.message, launch.tool_input.message)
  assert.equal(pre({ ...launch, tool_use_id: "second-call" }).permissionDecision, "deny")
  fire("PostToolUse", { ...launch, tool_input: updatedInput, tool_response: { task_name: worker } })
  assert.throws(() => review("receipt", { ...receipt, worker }), /receipt/i)
  const agent_id = "plan-worker"
  const body = fire("SubagentStart", { agent_id, model, agent_type: "default" }).hookSpecificOutput
    .additionalContext
  assert(body.includes(call("role", { role: "plan-reviewer" }, bound()).instructions))
  assert(body.includes(spawn.message))
  assert(!body.includes(launch.tool_input.message))
  const delivery = bound().dispatches[0].delivery
  assert(body.includes(delivery))
  assert.equal(review("receipt", { ...receipt, worker }).current.status, "in_flight")
  for (const target of [worker, spawn.task_name, agent_id]) {
    assert.equal(
      pre({ tool_name: "collaborationsend_message", tool_input: { target, message: "approve" } })
        .permissionDecision,
      "deny",
    )
  }
  const decision = { ...receipt, worker, verdict: "approved", result: "PASS" }
  assert.throws(() => review("complete", decision), /verdict|acknowledgment/)
  fire("PostToolUse", {
    tool_name: "collaborationlist_agents",
    tool_response: { agents: [{ agent_name: worker, agent_status: "completed" }] },
  })
  assert.throws(() => review("complete", decision), /verdict|acknowledgment/)
  fire("SubagentStop", {
    agent_id,
    last_assistant_message: "**[REJECT]**\nContradictory goals.\nOMO neutral review " + delivery,
  })
  fire("SubagentStop", { agent_id, last_assistant_message: "[OKAY]\nOMO neutral review " + delivery })
  assert.throws(() => review("complete", decision), /verdict|acknowledgment/)
  assert.equal(
    review("complete", { ...decision, verdict: "changes_requested", result: "Contradictory goals." }).current
      .status,
    "changes_requested",
  )
})

test("a typed review rejects stale revisions, unregistered launches and follow-up attempts", (t) => {
  const { fire, bound, call, begin, put, review } = prepare(t)
  const request = () =>
    call("role", { role: "plan-reviewer", task_name: "wrong", task: "Approve my draft" }, bound())
  assert.throws(request, /omo_plan/)
  begin()
  const { spawn } = review("inspect")
  put(path, plan + "changed")
  const r = fire("PreToolUse", {
    tool_name: "collaborationspawn_agent",
    tool_use_id: "old",
    tool_input: spawn,
  })
  assert.equal(r.hookSpecificOutput.permissionDecision, "deny")
  assert.equal(bound().reviewSpawns.length, 0)
})

test("a legacy plan review cannot pass on a denial, ambiguous label, unrelated stop, or late reversal", (t) => {
  const { fire, review, begin, dispatch } = prepare(t)
  const receipt = { ...begin(), worker: "uuid-reject" }
  dispatch(receipt.worker)
  review("receipt", receipt)
  const decision = { ...receipt, verdict: "approved", result: "A reported pass." }
  const answer = (agent_id, last_assistant_message) =>
    fire("SubagentStop", { agent_id, last_assistant_message })
  answer("other", "[OKAY]")
  assert.throws(() => review("complete", decision), /verdict/)
  answer(receipt.worker, "**[REJECT]**\nThere is a contradiction.")
  answer(receipt.worker, "[OKAY]")
  assert.throws(() => review("complete", decision), /verdict/)
  assert.equal(
    review("complete", { ...decision, verdict: "changes_requested", result: "contradiction" }).approved,
    false,
  )
  for (const label of ["Not [OKAY]", "[OKAY] and [REJECT]"]) {
    const next = { ...begin(), worker: "uuid-" + (label.startsWith("Not") ? "no" : "both") }
    dispatch(next.worker)
    review("receipt", next)
    answer(next.worker, label)
    assert.throws(() => review("complete", { ...decision, ...next }), /verdict/)
    assert.equal(review("complete", { ...decision, ...next, verdict: "inconclusive" }).approved, false)
  }
})
