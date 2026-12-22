import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fixture, plugin } from "./fixture.mjs"
import { parsePlan } from "../plugins/oh-my-codex/lib/plans.mjs"
import { probes } from "../plugins/oh-my-codex/lib/execution.mjs"
import { json, read, sessionContext } from "../plugins/oh-my-codex/lib/storage.mjs"

const plan = [
  "# Plan",
  "- [ ] unrelated",
  "## TODOs",
  "- [ ] T1. Ship it",
  "  - Writes: example.js",
  "  - Category: deep-low",
  "  - [ ] nested note",
  "```js",
  "- [ ] T3. a literal",
  "```",
  "- [ ] T2. Document it",
  "  - Depends on: T1",
  "## Final Verification Wave",
  "- [ ] F1. Verify",
  "~~~",
  "- [ ] F2. Ignore this",
  "~~~",
  "",
].join("\r\n")
const path = ".oh-my-codex/plans/demo.md"
const proof = (id) => ({
  id,
  attempt: 1,
  evidence: "Ran passing probe " + id,
  verdict: "confirmed",
  review: "Separate output comparison",
  reviewer: "reviewer",
  commands: ["node --test passed"],
  adversarial: Object.fromEntries(probes.map((k) => [k, "Fixture checked"])),
  artifacts: [".oh-my-codex/evidence/out"],
  cleanup: "Exited",
  invocation: "node demo.mjs",
  surface: "CLI",
})

test("the native continuation restores the correct execution row, plan and ledger once", (t) => {
  const f = fixture(t)
  f.put(path, plan)
  f.fire("UserPromptSubmit", { prompt: "ulw-execute demo" })
  const ctx = sessionContext(f.data, f.ctx.session)
  f.workflow("execute", { plan: "demo" }, ctx)
  f.task("claim", {}, ctx)
  const restored = f.fire("SessionStart", { source: "compact" }).hookSpecificOutput.additionalContext
  assert.match(restored, /0 of 3 rows are complete.*row T1.*ledgerPage\.nextBefore/)
  const stop = (text) => f.fire("Stop", { last_assistant_message: text })
  assert.deepEqual(stop("I can’t help with that request."), {})
  const reminder = stop("All done.")
  assert.equal(reminder.decision, "block")
  assert.match(reminder.reason, /<omo-senpi-ulw-execute-continuation>/)
  for (const token of [
    "Active run work",
    path,
    "Status: 0/3, next: T1",
    ".oh-my-codex/boulder.json",
    ".oh-my-codex/ulw-execute/ledger.jsonl",
    "codex:thread-1",
    "omo_task",
  ]) {
    assert.ok(reminder.reason.includes(token), token)
  }
  assert.doesNotMatch(reminder.reason, /--ship|--make-pr|Senpi's/)
  assert.deepEqual(stop("All done."), {})
})

test("a bound execution checkpoint needs its own fresh independent dispatch", (t) => {
  const f = fixture(t)
  f.put(path, plan)
  f.put(".oh-my-codex/evidence/out", "observations")
  f.fire("UserPromptSubmit", { prompt: "ulw-execute demo" })
  const ctx = () => sessionContext(f.data, f.ctx.session)
  f.workflow("execute", { plan: "demo" }, ctx())
  f.task("claim", {}, ctx())
  const complete = (id, name) => f.task("complete", { ...proof(id), reviewer: "/root/" + name }, ctx())
  const launch = (name, role, fork = "none") => {
    const fields = {
      tool_name: "collaborationspawn_agent",
      tool_use_id: "id_" + name,
      tool_input: { task_name: name, message: "[omo:" + role + "] Check the task", fork_turns: fork },
    }
    assert.equal(f.fire("PreToolUse", fields).hookSpecificOutput.permissionDecision, "allow")
    f.fire("PostToolUse", { ...fields, tool_response: { task_name: "/root/" + name } })
    f.fire("SubagentStart", { agent_id: name, agent_type: "default" })
  }
  const approve = (name, reply = "APPROVE") =>
    f.fire("SubagentStop", { agent_id: name, last_assistant_message: reply })
  assert.throws(() => complete("T1", "unknown"), /spawn receipt/)
  launch("unrelated", "explore")
  approve("unrelated")
  assert.throws(() => complete("T1", "unrelated"), /spawn receipt/)
  launch("shared", "qa-executor", "all")
  approve("shared")
  assert.throws(() => complete("T1", "shared"), /spawn receipt/)
  launch("independent", "qa-executor")
  assert.throws(() => complete("T1", "independent"), /approval/)
  approve("independent", JSON.stringify({ AdversarialVerify: { verdict: "confirmed" } }))
  assert.deepEqual(complete("T1", "independent").ready, ["T2"])
  f.task("claim", {}, ctx())
  assert.throws(() => complete("T2", "independent"), /fresh/)
  launch("second", "gate-reviewer")
  approve("second", "<verdict>APPROVE</verdict>\nVerified the REJECT case in the fixture.")
  f.put(".oh-my-codex/evidence/out", "observations")
  assert.throws(() => complete("T2", "second"), /approval|review/i)
  launch("fresh", "gate-reviewer")
  approve("fresh", "<verdict>APPROVE</verdict>\nVerified the REJECT case in the fixture.")
  assert.deepEqual(complete("T2", "fresh").ready, ["F1"])
})

test("read native structured plans, CRLF, fences, simple checklists and blocked rows", () => {
  const { nodes } = parsePlan(plan)
  assert.deepEqual(
    nodes.map((n) => n.id),
    ["T1", "T2", "F1"],
  )
  assert.deepEqual(nodes[2].dependsOn, ["T1", "T2"])
  assert.deepEqual(nodes[0].writes, ["example.js"])
  const mixed = plan.replace("T2. Document it", "Document it\r\n- [ ] Test rollback")
  assert.throws(() => parsePlan(mixed), /lines 11, 12\b/)
  const simple = parsePlan("* [X] old\n- [~] issue\n- [ ] new\n")
  assert.deepEqual(
    simple.nodes.map((n) => n.status),
    ["completed", "blocked", "pending"],
  )
  assert.throws(() => parsePlan("# no tasks"), /no top-level tasks/)
})

test("plan template shipped with the skill is executable", (t) => {
  const { workflow, put, status } = fixture(t)
  const template = readFileSync(join(plugin, "skills/ulw-plan/references/plan.md"), "utf8")
  put(path, template.split("```markdown\n")[1].split("```")[0])
  assert.deepEqual(workflow("execute").ready, ["T1"])
  const { nodes } = status({ detail: "nodes" })
  assert.equal(nodes[0].criteria.length, 2)
  assert.equal(nodes[1].category, "unspecified-low")
  assert.equal(nodes[2].role, "gate-reviewer")
})

test("Boulder mirrors progress without clobbering unrelated works or plan text", (t) => {
  const { workflow, task, put, root } = fixture(t)
  const old = {
    work_id: "old",
    active_plan: "old.md",
    plan_name: "other",
    status: "completed",
    ended_at: "earlier",
  }
  put(".oh-my-codex/boulder.json", { schema_version: 2, works: { old }, active_work_id: "old", ...old })
  put(path, plan)
  const state = () => json(root, ".oh-my-codex/boulder.json")
  put(".oh-my-codex/evidence/out", "observed")
  assert.deepEqual(workflow("execute").ready, ["T1"])
  assert.deepEqual(state().session_ids, ["codex:thread-1"])
  assert.equal(state().ended_at, undefined)
  assert.equal(parsePlan(plan).nodes[0].category, "deep-low")
  const first = task("claim").assignments[0]
  assert.equal(first.category, "deep")
  assert.match(first.dispatch, /^\[omo:executor:deep\]/)
  assert.throws(() => task("complete", { ...proof("T1"), verdict: "needs-fix" }), /non-confirmed/)
  assert.throws(() => task("complete", { ...proof("T1"), review: "" }), /review/)
  assert.equal(read(root, path), plan)
  task("complete", proof("T1"))
  assert.equal(read(root, path), plan.replace("[ ] T1", "[x] T1"))
  for (const id of ["T2", "F1"]) {
    task("claim")
    task("complete", proof(id))
  }
  assert.equal(state().status, "completed")
  assert.equal(state().works["codex-work"].status, "completed")
  assert.deepEqual(state().works.old, old)
  assert.equal(read(root, path), plan.replaceAll(/\[ \] (T1|T2|F1)/g, "[x] $1"))
})

test("blocked prerequisites propagate but the final wave can verify partial delivery", (t) => {
  const { workflow, task, put, root } = fixture(t)
  put(path, plan)
  put(".oh-my-codex/evidence/out", "observed")
  workflow("execute")
  task("claim")
  const result = task("block", { id: "T1", attempt: 1, evidence: "Missing input" })
  assert.equal(result.counts.blocked, 2)
  assert.deepEqual(result.ready, ["F1"])
  assert.match(read(root, path), /\[~\] T2/)
  task("claim")
  assert.equal(task("complete", proof("F1")).status, "blocked")
  assert.equal(json(root, ".oh-my-codex/boulder.json").status, "paused")
  assert.deepEqual(workflow("retry", { id: "T1", reason: "input supplied" }).ready, ["T1"])
  assert.equal(read(root, path), plan)
})

test("a manual plan edit is never overwritten, including a changed checkbox", (t) => {
  const { workflow, task, put, root } = fixture(t)
  put(path, plan)
  put(".oh-my-codex/evidence/out", "observed")
  workflow("execute")
  task("claim")
  for (const edited of [plan.replace("Ship", "Skip"), plan.replace("[ ] T1", "[x] T1")]) {
    put(path, edited)
    assert.throws(() => task("complete", proof("T1")), /changed outside/)
    assert.equal(read(root, path), edited)
  }
  assert.equal(workflow("pause").status, "paused")
  assert.equal(workflow("cancel").status, "cancelled")
  assert.equal(json(root, ".oh-my-codex/boulder.json").status, "abandoned")
})

test("sync repairs an interrupted projection even after the last task", (t) => {
  const { workflow, task, put, root } = fixture(t)
  put(path, "- [ ] T1. Verify")
  put(".oh-my-codex/evidence/out", "observed")
  workflow("execute")
  task("claim")
  task("complete", proof("T1"))
  put(path, "- [ ] T1. Verify")
  assert.equal(workflow("sync").status, "completed")
  assert.equal(read(root, path), "- [x] T1. Verify")
})

test("ambiguous plans, legacy state and another active lead are not overwritten", (t) => {
  const { workflow, put, root } = fixture(t)
  put(path, plan)
  put(".oh-my-codex/plans/spare.md", plan)
  assert.throws(() => workflow("execute"), /Select a plan/)
  put(".oh-my-codex/boulder.json", { active_plan: "old.md" })
  assert.throws(() => workflow("execute", { plan: "demo" }), /not v2/)
  assert.deepEqual(json(root, ".oh-my-codex/boulder.json"), { active_plan: "old.md" })
  put(".oh-my-codex/boulder.json", { schema_version: 2, works: {} })
  workflow("execute", { plan: "demo" })
  assert.throws(() => workflow("execute", { plan: "demo", key: "another" }), /already has an active/)
})

const ledger = (root) =>
  read(root, ".oh-my-codex/ulw-execute/ledger.jsonl")
    .trim()
    .split("\n")
    .map((row) => JSON.parse(row))

test("standard profile requires independent, real-surface and adversarial receipts and projects once", (t) => {
  const { put, workflow, root, task } = fixture(t)
  put(path, "- [ ] T1. Run")
  assert.equal(workflow("execute", { plan: "dem" }).profile, "standard")
  task("claim")
  task("assign", { id: "T1", worker: "alice", attempt: 1 })
  const complete = (params) => task("complete", { ...proof("T1"), ...params })
  assert.throws(() => complete({ artifacts: [] }), /real-surface/)
  put(".oh-my-codex/evidence/out", "observed")
  assert.throws(() => complete({ reviewer: "alice" }), /different reviewer/)
  assert.throws(() => complete({ reviewer: "thread-1" }), /different reviewer/)
  assert.throws(() => complete({ adversarial: {} }), /malformed_input/)
  assert.throws(() => complete({ commands: [] }), /commands/)
  assert.equal(complete({}).status, "completed")
  const before = ledger(root)
  assert.deepEqual(
    before.map((row) => row.event),
    ["run-start", "claimed", "assign", "task-completed"],
  )
  assert.ok(before.at(-1).checkpoint_opened_at)
  assert.equal(before.at(-1).reviewerSource, "reported")
  assert.deepEqual(before.at(-1).artifact, [".oh-my-codex/evidence/out"])
  put(
    ".oh-my-codex/ulw-execute/ledger.jsonl",
    before
      .slice(0, -1)
      .map((row) => JSON.stringify(row) + "\n")
      .join(""),
  )
  workflow("sync")
  workflow("sync")
  assert.deepEqual(ledger(root), before)
})

test("light profile collapses the entire final wave into one captured integration pass", (t) => {
  const { put, workflow, task, root } = fixture(t)
  put(
    path,
    "- [ ] T1. Feature\n## TODOs\n- [ ] 1. Feature\n## Final verification wave\n- [ ] F1. QA\n- [ ] F2. Diff",
  )
  workflow("execute", { profile: "light" })
  workflow("pause")
  assert.equal(workflow("resume").profile, "light")
  const id = task("claim").assignments[0].id
  assert.deepEqual(task("complete", { id, attempt: 1, evidence: "Worker tests passed" }).ready, [
    "final-verification",
  ])
  const [final] = task("claim").assignments
  assert.match(final.message, /F1\. QA/)
  assert.match(final.message, /F2\. Diff/)
  assert.throws(() => task("complete", { id: final.id, attempt: 1, evidence: "OK" }), /artifact/)
  put(".oh-my-codex/evidence/out", "observed")
  assert.equal(task("complete", proof(final.id)).status, "completed")
  assert.match(read(root, path), /\[x\] F1\. QA\n- \[x\] F2/)
  assert.deepEqual(
    ledger(root).map((row) => row.event),
    ["run-start", "final-verification"],
  )
})

test("a fresh light run retries failed synthetic verification after cancellation", (t) => {
  const { put, workflow, task } = fixture(t)
  put(path, "- [ ] T1. Feature")
  workflow("execute", { profile: "light" })
  task("claim")
  task("complete", { id: "T1", attempt: 1, evidence: "Tests passed" })
  task("claim")
  const id = "final-verification"
  assert.equal(task("fail", { id, attempt: 1, evidence: "QA failed" }).status, "blocked")
  workflow("cancel")
  assert.deepEqual(workflow("execute", { key: "fresh", profile: "light" }).ready, [id])
})

test("identical failure signatures ignore run ids and clock noise. Repeated harness failures stop", (t) => {
  for (const kind of ["product", "harness"]) {
    const { put, workflow, task, root } = fixture(t)
    put(path, plan)
    workflow("execute")
    for (let attempt = 1; attempt <= 2; attempt++) {
      task("claim", { id: "T1" })
      task("fail", {
        id: "T1",
        attempt,
        failureClass: kind,
        evidence:
          kind === "product"
            ? `run-${attempt} crashed after ${attempt * 16}ms`
            : `Broken runner case ${attempt}`,
      })
      if (attempt === 1) workflow("retry", { id: "T1", reason: "Changed probe" })
    }
    assert.match(read(root, path), /\[~\] T1/)
    assert.equal(ledger(root).filter((e) => e.event === "unmet").length, 2)
    if (kind === "harness") assert.ok(ledger(root).find((e) => e.repair_needed))
  }
})

function expireFirstCheckpoint({ root, put }) {
  const file = ".oh-my-codex/runs/work.json"
  const run = json(root, file)
  run.nodes[0].opened = new Date(Date.now() - 14_400_000).toISOString()
  put(file, run)
}

for (const timing of ["before retry", "before reclaim"]) {
  test(`expired plan checkpoints cannot be dispatched again when time runs out ${timing}`, (t) => {
    const { put, workflow, task, root, status } = fixture(t)
    put(path, plan)
    workflow("execute")
    task("claim")
    const retry = () => workflow("retry", { id: "T1", reason: "interrupted" })
    if (timing === "before reclaim") retry()
    expireFirstCheckpoint({ root, put })
    if (timing === "before retry") {
      assert.throws(retry, /expired/)
      assert.match(read(root, path), /\[~\] T1/)
    }
    assert.ok(!status().ready.includes("T1"))
    assert.throws(() => task("claim", { id: "T1" }), /ready|expired/)
    const { task: checkpoint } = status({ id: "T1" })
    assert.equal(checkpoint.status, "blocked")
    assert.equal(checkpoint.attempt, 1)
  })
}

test("a failed checkpoint expiring before retry blocks dependents and retains its failure", (t) => {
  for (const independent of ["", "- [ ] T4. Independent\r\n  Depends on: none\r\n"]) {
    const f = fixture(t)
    const source = plan.replace("## Final", independent + "## Final")
    f.put(path, source)
    f.workflow("execute")
    f.task("claim", { id: "T1" })
    const evidence = "Probe returned 37"
    const failure = f.task("fail", { id: "T1", attempt: 1, evidence })
    assert.equal(failure.status, independent ? "active" : "blocked")
    expireFirstCheckpoint(f)
    const retry = () => f.workflow("retry", { id: "T1", reason: "try again" })
    assert.throws(retry, /expired/)
    assert.equal(read(f.root, path), source.replaceAll(/\[ \] (T1|T2)/g, "[~] $1"))
    assert.throws(retry, /expired/)
    assert.throws(() => f.task("claim", { id: "T1" }), /ready/)
    assert.deepEqual(f.status().ready, independent ? ["T4"] : ["F1"])
    const { task, history } = f.status({ id: "T1" })
    assert.equal(task.status, "blocked")
    assert.equal(task.attempt, 1)
    assert.match(task.outcome, /Four-hour.*Probe returned 37/)
    assert.deepEqual(
      history.map((e) => e.event),
      ["claimed", "fail", "block"],
    )
    assert.equal(history[1].summary, evidence)
    assert.equal(f.status({ id: "T2" }).task.blockedBy, "T1")
  }
})

test("a running plan checkpoint expires at four hours even on a late success", (t) => {
  const { put, workflow, task, root, status } = fixture(t)
  put(path, plan)
  workflow("execute")
  task("claim")
  expireFirstCheckpoint({ root, put })
  assert.ok(status().running[0].expired)
  assert.throws(() => task("complete", proof("T1")), /Four-hour/)
  assert.match(read(root, path), /\[~\] T1/)
  assert.throws(() => workflow("retry", { id: "T1", reason: "retry" }), /expired/)
})

test("recovery does not continue a changed plan or an expired checkpoint", (t) => {
  for (const change of ["edited", "expired"]) {
    const f = fixture(t)
    f.put(path, plan)
    f.fire("UserPromptSubmit", { prompt: "ulw-execute demo" })
    const ctx = sessionContext(f.data, f.ctx.session)
    f.workflow("execute", { plan: "demo" }, ctx)
    f.task("claim", {}, ctx)
    if (change === "edited") f.put(path, plan.replace("Ship", "Skip"))
    else expireFirstCheckpoint(f)
    assert.deepEqual(f.fire("Stop", { last_assistant_message: "Done" }), {})
    assert.match(
      f.fire("SessionStart", { source: "resume" }).hookSpecificOutput.additionalContext,
      /changed|expired/i,
    )
  }
})

test("delivery flags are remembered as intent only, superseded by local steering", (t) => {
  const f = fixture(t)
  f.put(path, plan)
  f.fire("UserPromptSubmit", { prompt: "ulw-execute demo --make-pr" })
  const ctx = sessionContext(f.data, f.ctx.session)
  f.workflow("execute", { plan: "demo" }, ctx)
  const compact = () => f.fire("SessionStart", { source: "compact" }).hookSpecificOutput.additionalContext
  const restore = compact()
  assert.match(restore, /--make-pr/)
  assert.match(restore, /no permission/)
  f.fire("UserPromptSubmit", { prompt: "Keep it local. Do not publish." })
  const local = compact()
  assert.doesNotMatch(local, /--make-pr/)
  assert.match(local, /keep local/i)
  assert.deepEqual(f.fire("Stop", { last_assistant_message: "Done." }), {})
})

for (const profile of ["standard", "light"]) {
  test(profile + " final verification checks earlier outputs after scoped handoff", (t) => {
    const f = fixture(t)
    f.put(
      path,
      "## TODOs\n- [ ] T1. Write\n  Writes: src\n- [ ] T2. Update\n  Writes: src/index\n## Final Verification Wave\n- [ ] F1. Review",
    )
    f.put(".oh-my-codex/evidence/out", "observed")
    f.workflow("execute", { profile })
    f.task("claim")
    f.put("src/index", "old")
    f.put("src/other", "stable")
    f.task("complete", proof("T1"))
    f.task("claim")
    f.put("src/index", "new")
    f.task("complete", proof("T2"))
    const { id } = f.task("claim").assignments[0]
    f.put("src/other", "drift")
    assert.throws(() => f.task("complete", proof(id)), /stale output/i)
    f.put("src/other", "stable")
    assert.equal(f.task("complete", proof(id)).status, "completed")
  })
}
