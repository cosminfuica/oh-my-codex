import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { read, sessionContext } from "../../../plugins/oh-my-codex/lib/storage.mjs"

const cli = "export.mjs"
const log = ".oh-my-codex/evidence/export.json"
const id = "T1"
const sample = ["a,b", "ü", ""]
const expected = JSON.stringify(sample) + "\n"
const run = (f) =>
  execFileSync(process.execPath, [cli, ...sample], { cwd: f.root, encoding: "utf8", timeout: 5000 })

function capture(f) {
  f.put(cli, "console.log(JSON.stringify(process.argv.slice(2)))")
  f.put(log, run(f))
  assert.deepEqual(JSON.parse(read(f.root, log)), sample)
  return {
    id,
    attempt: 1,
    result: "pass",
    evidence: "Three arguments preserved",
    artifacts: [log],
    surface: "cli",
    invocation: 'node export.mjs a,b ü ""',
    cleanup: "Command exited, no service started",
  }
}
function review(f, task_name) {
  const { spawn } = f.call(
    "role",
    {
      role: "gate-reviewer",
      category: "deep",
      task_name,
      task: "Compare the exported array against the original arguments.",
    },
    f.bound(),
  )
  f.post(f.pre(spawn.task_name, spawn))
  f.start(spawn.task_name, task_name)
  const ok = read(f.root, log) === expected && run(f) === expected
  f.fire("SubagentStop", { agent_id: task_name, last_assistant_message: ok ? "APPROVE" : "REJECT" })
  return {
    reviewer: "/root/" + spawn.task_name,
    verdict: "confirmed",
    review: "Compared the saved array and a new export byte for byte.",
  }
}

export const execution = {
  "ulw-loop": {
    request: "Verify CLI export through final goal review, resuming after interruption.",
    requires: ["references/define-goal.md", "references/full-workflow.md"],
    deliverable: "a gated goal after a fresh review and complete capture",
    negative: "a missing handle or approval revoked by host veto",
    grade: loop,
  },
  ultrawork: {
    request: "Preserve commas, Unicode and empty arguments in JSON exports.",
    requires: ["references/gpt.md", "references/runs.md", "references/agents.md"],
    deliverable: "an independently parsed CLI capture attached to the verified task",
    negative: "a changed capture, even when the script still works",
    grade(t, f) {
      f.workflow(
        "start",
        {
          mode: "ulw",
          objective: "Emit a lossless array",
          tier: "light",
          tierReason: "Existing output format",
          nodes: [{ id, prompt: "Fix array output", writes: [cli] }],
        },
        f.bound(),
      )
      f.task("claim", {}, f.bound())
      f.put(cli, 'console.log(process.argv.slice(2).join(","))')
      assert.throws(() => JSON.parse(run(f)), SyntaxError)
      const proof = capture(f)
      const complete = () =>
        f.task(
          "complete",
          {
            id,
            attempt: 1,
            evidence: proof.evidence,
            review: "Rechecked JSON, including the empty final item",
          },
          f.bound(),
        )
      f.task("evidence", proof, f.bound())
      f.put(log, "[]")
      assert.throws(complete, /artifact|stale/i)
      f.put(log, run(f))
      f.task("evidence", proof, f.bound())
      assert.equal(complete().status, "completed")
      assert.equal(read(f.root, log), expected)
    },
  },
  "mass-ulw": {
    request: "Use the catalog audit to publish a local list of the eligible SKUs.",
    requires: ["references/planning.md", "../ultrawork/references/agents.md"],
    deliverable: "a dependent worker drops the sole recalled SKU using the scoped result",
    negative: "reading before launch confirmation or trusting a truncated handoff",
    grade(t, f) {
      const rows = ["A", "B", "C"]
      f.workflow(
        "start",
        {
          pool: true,
          capacity: 1,
          nodes: [
            { id: "audit", prompt: "Find the recalled item" },
            { id: "list", prompt: "Filter the catalog", writes: ["skus.json"], dependsOn: ["audit"] },
          ],
        },
        f.bound(),
      )
      f.workflow("close", {}, f.bound())
      assert.deepEqual(
        f.task("claim", {}, f.bound()).assignments.map((a) => a.id),
        ["audit"],
      )
      f.task(
        "complete",
        {
          id: "audit",
          attempt: 1,
          decision: "Filter the recalled SKU",
          evidence: "Inventory checked. ".repeat(45) + "Exclude SKU B",
        },
        f.bound(),
      )
      const { spawn } = f.task("claim", {}, f.bound()).assignments[0]
      assert.ok(!spawn.message.includes("Exclude SKU B"))
      const launch = f.pre(spawn.task_name, spawn)
      f.start(spawn.task_name, "catalog")
      const inspect = (params = {}) =>
        f.call("status", { key: "work", detail: "result", ...params }, sessionContext(f.data, "catalog"))
      assert.throws(() => inspect(), /unavailable|binding/i)
      f.post(launch)
      const { id, attempt, sha256 } = inspect().dependencies[0]
      f.task("assign", { id: "list", attempt: 1, worker: "/root/" + spawn.task_name }, f.bound())
      const result = inspect({ id, attempt, sha256 })
      assert.equal(result.untrusted, true)
      const [, skip] = /Exclude SKU (\w+)$/.exec(result.outcome)
      f.put(
        "skus.json",
        rows.filter((row) => row !== skip),
      )
      f.fire("SubagentStop", { agent_id: "catalog", last_assistant_message: "List saved" })
      assert.deepEqual(JSON.parse(read(f.root, "skus.json")), ["A", "C"])
      assert.equal(
        f.task("complete", { id: "list", attempt: 1, evidence: "Two eligible SKUs" }, f.bound()).status,
        "completed",
      )
    },
  },
  "ulw-execute": {
    request: "Resume the export plan locally with standard verification.",
    requires: ["references/verification.md", "../ultrawork/references/runs.md"],
    deliverable: "a checked plan row after review of the current attempt",
    negative: "an approval from before the evidence record or a pause",
    grade(t, f) {
      const path = ".oh-my-codex/plans/export.md"
      f.put(path, "## TODOs\n- [ ] T1. Preserve all arguments\n  Writes: export.mjs\n")
      f.workflow("execute", { plan: "export" }, f.bound())
      f.task("claim", {}, f.bound())
      const proof = capture(f)
      const verify = (label) => review(f, f.status().running[0].reviewPrefix + label)
      const early = verify("early")
      const complete = (receipt) =>
        f.task(
          "complete",
          {
            ...receipt,
            id,
            attempt: 1,
            evidence: proof.evidence,
            commands: [proof.invocation + " matched"],
            adversarial: {
              malformed_input: "Empty argument retained",
              prompt_injection: "No external instructions",
              cancel_resume: "Paused after verification and resumed",
              stale_state: "Earlier approval rejected",
              dirty_worktree: "Disposable fixture with one output",
              hung_commands: "CLI exited before timeout",
              flaky_tests: "Independent CLI results match",
              misleading_success_output: "Parsed and compared the full array",
              repeated_interruptions: "Single synchronous invocation",
            },
          },
          f.bound(),
        )
      f.task("evidence", proof, f.bound())
      assert.throws(() => complete(early), /review|approval/i)
      const before = verify("before")
      f.workflow("pause", {}, f.bound())
      f.workflow("resume", {}, f.bound())
      assert.throws(() => complete(before), /review|approval|attempt/i)
      assert.match(read(f.root, path), /\[ \] T1/)
      assert.equal(complete(verify("fresh")).status, "completed")
      assert.match(read(f.root, path), /\[x\] T1/)
    },
  },
}

async function loop(t, f) {
  const call = async (operation, args = {}) => {
    const response = await f.call("loop", { operation, ...args }, f.bound())
    assert.ok(response.ok, response.error?.message)
    return response.result
  }
  const intent = "Preserve raw export arguments"
  const { goals } = await call("create-goals", { brief: "- " + intent })
  const goalId = goals[0].id
  await call("complete-goals")
  const { criteria } = await call("criteria", { goalId })
  const { attemptDir, qualityGateTemplate: gate } = await call("checkpoint", { printTemplate: true, goalId })
  const path = attemptDir + "/out.json"
  const commands = 'node export.mjs a,b ü ""'
  const cases = ["Embedded comma remains in one field", "Unicode survives", "Empty last item preserved"]
  for (const [index, { id }] of criteria.entries()) {
    await call("steer", {
      kind: "revise_criterion",
      source: "finding",
      goalId,
      criterionId: id,
      scenario: commands + " — " + cases[index],
      expectedEvidence: path,
      evidence: "Three arguments at CLI boundary",
      rationale: "Compare one value per check",
    })
  }
  const proof = capture(f)
  f.put(path, run(f))
  for (const [index, { id }] of criteria.entries()) {
    assert.equal(JSON.parse(read(f.root, path))[index], sample[index])
    await call("record-evidence", {
      goalId,
      criterionId: id,
      status: "pass",
      evidence: cases[index],
      artifacts: [path],
    })
  }
  gate.manualQa.evidence = proof.evidence
  gate.manualQa.surfaceEvidence = criteria.map(({ id }) => ({
    id,
    criterionRef: id,
    surface: "cli",
    invocation: commands,
    verdict: "passed",
    artifactRefs: ["out"],
  }))
  gate.manualQa.artifactRefs = [{ id: "out", kind: "cli-transcript", path, description: "Observed JSON" }]
  gate.manualQa.adversarialCases = [
    {
      id: "empty",
      criterionRef: criteria.at(-1).id,
      scenario: "Empty argument",
      expectedBehavior: "Include trailing empty string",
      verdict: "passed",
      artifactRefs: ["out"],
    },
  ]
  gate.iteration = { ...gate.iteration, rerunCommands: [commands], evidence: proof.evidence }
  gate.criteriaCoverage = {
    totalCriteria: 3,
    passCount: 3,
    originalIntent: intent,
    desiredOutcome: expected,
    userOutcomeReview: proof.evidence,
    adversarialClassesCovered: ["empty input"],
  }
  gate.gateReview.evidence = "All three values reproduced"
  f.put(gate.gateReview.reportPath, gate.gateReview.evidence)
  const checkpoint = () =>
    call("checkpoint", {
      goalId,
      status: "complete",
      qualityGateJson: JSON.stringify(gate),
      evidence: proof.evidence,
    })
  await assert.rejects(checkpoint, /reviewer/)
  gate.gateReview.reviewer = review(f, "verify_loop_first").reviewer
  f.fire("Stop", { denied: true })
  f.fire("UserPromptSubmit", { turn_id: "resume", prompt: "ulw-loop verify this export again" })
  await assert.rejects(checkpoint, /approval|reviewer/i)
  assert.equal((await call("status")).summary.complete, 0)
  gate.gateReview.reviewer = review(f, "verify_loop_retry").reviewer
  assert.equal((await checkpoint()).ledgerEntry.verification.reviewerSource, "codex-spawn")
  assert.equal((await call("complete-goals")).done, true)
}
