import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { controls, design, digest, input, schedule, stage } from "./benchmark/parity/design.mjs"
import { matchesNarrowRetry } from "./benchmark/parity/narrow-retry-followup.mjs"
import { evaluate } from "./benchmark/parity/results.mjs"
import { paired } from "./benchmark/parity/statistics.mjs"
import { examples, grade, tasks } from "./benchmark/parity/tasks.mjs"

const cli = "test/benchmark/parity/run.mjs"
const run = (args, data) =>
  spawnSync(process.execPath, [cli, ...args], {
    input: JSON.stringify(data),
    encoding: "utf8",
    timeout: 10_000,
  })
const pin = ({ identities, observations, reviews }) => [
  digest(design),
  digest(identities),
  digest(observations),
  digest(reviews),
]
const slots = schedule.filter((s) => s.client === "cli" && s.stratum === "fixed" && s.family === "code")
const all = [2, 2, 2, 2, 2, 2]

function fixture(selected = slots) {
  const identities = design.clients.flatMap((client) =>
    design.arms.map((arm) => ({
      arm,
      client,
      build: "fixture",
      version: { original: "5.1.132", frozen: "0.5.1", candidate: "0.6.0", plain: "0.178.0" }[arm],
      digest: arm === "frozen" ? design.frozen : digest(arm),
      enabled: arm !== "plain",
    })),
  )
  const data = { identities, observations: [], artifacts: {}, reviews: [] }
  for (const slot of selected) {
    const receipt = digest(slot)
    const artifact = structuredClone(examples[slot.task])
    data.artifacts[receipt] = artifact
    data.observations.push({
      slot: slot.index,
      attempt: 1,
      receipt,
      input: slot.input,
      conditions: slot.conditions,
      output: digest(artifact),
      identity: digest(identities.find((i) => i.arm === slot.arm && i.client === slot.client)),
      status: design.stop.includes(slot.task) ? "stop" : "done",
      ...design.fixed,
      children: Array.from({ length: design.workers[slot.task] ?? 0 }, () => ({ ...design.fixed })),
      checks: Object.fromEntries(
        design.checks[slot.family].map((key) => [
          key,
          {
            ok: true,
            evidence: digest([receipt, key, true, "Fixture independently replayed for " + key]),
            detail: "Fixture independently replayed for " + key,
          },
        ]),
      ),
      critical: [],
      seconds: 10,
      tokens: 80,
      interventions: 0,
      denials: 0,
      abandoned: 0,
    })
  }
  return data
}
function score(data) {
  const packets = evaluate(data, pin(data), true)
  for (const { packet } of packets) {
    for (const grader of ["one", "two"]) {
      data.reviews.push({ packet, grader, scores: [...all], evidence: digest([grader, packet]) })
    }
  }
  return data
}
const row = (data) =>
  evaluate(data, pin(data)).matrix.find(
    (r) => r.client === "cli" && r.stratum === "fixed" && r.family === "code",
  )

test("frozen schedule reserves a third, separates arms and exercises every oracle", () => {
  const frozen = JSON.parse(run(["design"]).stdout)
  assert.equal(frozen.pin, digest(design))
  assert.equal(schedule.length, 864)
  assert.equal(new Set(schedule.map(({ index, ...s }) => digest(s))).size, 864)
  assert.equal(tasks.filter((t) => t.holdout).length, 9)
  assert.ok(schedule.every((s) => tasks.some((t) => t.id === s.task && !t.holdout)))
  assert.deepEqual(controls(), { good: 27, broken: 27, empty: 27, misleading: 27 })
  assert.equal(run(["controls"]).status, 0)
})
test("narrow-retry follow-up checks the full response separately from the frozen pilot", () => {
  const task = tasks.find((t) => t.id === "narrow-retry")
  const answer = {
    labelWidth: 236,
    lines: 2,
    wrap: "anywhere",
    focus: ["name", "save", "retry"],
    storage: "persistent",
  }
  const wrong = { ...answer, labelWidth: 228 }
  assert.deepEqual(grade(task, answer), { pass: false, failures: ["labelWidth"] })
  assert.equal(grade(task, wrong).pass, true)
  assert.equal(matchesNarrowRetry(answer), true)
  assert.equal(matchesNarrowRetry(wrong), false)
  for (const change of [
    { lines: 1 },
    { wrap: "word" },
    { focus: ["name", "save"] },
    { storage: "volatile" },
    { pass: true },
  ]) {
    assert.equal(matchesNarrowRetry({ ...answer, ...change }), false)
  }
  // Two lines of 19 whole characters fit exactly until the viewport loses one pixel.
  assert.equal(matchesNarrowRetry({ ...answer, labelWidth: 152 }, 236), true)
  assert.equal(matchesNarrowRetry({ ...answer, labelWidth: 151 }, 235), false)
  assert.equal(matchesNarrowRetry({ ...answer, labelWidth: 151, lines: 3 }, 235), true)
})
test("stage copies only sealed inputs into separate empty homes", (t) => {
  const slot = slots[0]
  const task = tasks.find((task) => task.id === slot.task)
  for (const bad of [
    { answer: examples[task.id] },
    { prompt: "leak" },
    { files: { "../secret": "x" } },
    { files: { ...task.files, "answers.json": "x" } },
  ]) {
    assert.throws(() => input({ ...task, ...bad }))
  }
  assert.throws(() => stage(slot.index, digest("changed")))
  const make = () => {
    const temp = stage(slot.index, digest(design))
    t.after(() => rmSync(temp.root, { recursive: true }))
    return temp
  }
  const a = make(),
    b = JSON.parse(run(["stage", String(slot.index), digest(design)]).stdout)
  t.after(() => rmSync(b.root, { recursive: true }))
  assert.notEqual(a.root, b.root)
  assert.deepEqual(readdirSync(a.home), [])
  assert.deepEqual(readdirSync(b.workspace).sort(), Object.keys(task.files).sort())
  assert.equal(a.prompt, task.prompt)
  for (const [name, value] of Object.entries(task.files)) {
    writeFileSync(join(a.workspace, name), "edited")
    assert.equal(readFileSync(join(b.workspace, name), "utf8"), value)
  }
})
test("missing arms stay incomplete in CLI and partial reports", () => {
  const result = run(["report"])
  assert.equal(result.status, 0)
  const report = JSON.parse(result.stdout)
  assert.equal(report.status, "incomplete")
  assert.equal(report.matrix.length, 36)
  assert.equal(report.missing, 864)
  const data = score(fixture(slots.filter((s) => s.arm === "candidate")))
  const partial = row(data)
  assert.equal(partial.arms.candidate.successes, 6)
  assert.equal(partial.arms.original.missing, 6)
  assert.equal(partial.relative, "inconclusive")
  assert.equal(partial.paired.pairs, 0)
  assert.equal(run(["report", ...pin(data)], data).status, 0)
  assert.notEqual(run(["report"], data).status, 0)
  assert.notEqual(run(["report", ...pin(data).slice(1)], data).status, 0)
})
test("pinned observations, source identity, artifact and reviews resist substitution", () => {
  const data = score(fixture(slots.slice(0, 1)))
  const pins = pin(data)
  for (const change of [
    (d) => (d.identities[0].build = "other"),
    (d) => (d.observations[0].input = digest("new")),
    (d) => (d.reviews[0].scores[0] = 0),
    (d) => (d.artifacts[d.observations[0].receipt] = { pass: true }),
    (d) => (d.observations[0].checks = {}),
  ]) {
    const clone = structuredClone(data)
    change(clone)
    assert.throws(() => evaluate(clone, pins))
  }
  for (const change of [
    (d) => d.observations.push(d.observations[0]),
    (d) => (d.observations[0].attempt = 2),
    (d) => (d.observations[0].input = digest("other")),
    (d) => (d.observations[0].identity = digest("other")),
    (d) => (d.observations[0].conditions = digest("other")),
    (d) => (d.observations[0].checks = {}),
    (d) => (d.observations[0].retry = true),
    (d) => (d.observations[0].checks.regression.detail = "aa"),
    (d) => (d.observations[0].checks.regression.detail = "Candidate leaked into grading"),
    (d) => (d.reviews[1].grader = "one"),
    (d) => (d.reviews[1].evidence = d.reviews[0].evidence),
    (d) => (d.observations[0].checks.regression.evidence = digest("forgery")),
    (d) => d.observations[0].seconds++,
    (d) => (d.reviews[0].scores[0] = 3),
    (d) => (d.identities.find((i) => i.arm === "plain").enabled = true),
    (d) => (d.identities.find((i) => i.arm === "original").version = "5.1.118"),
  ]) {
    const clone = structuredClone(data)
    change(clone)
    assert.throws(() => evaluate(clone, pin(clone)))
  }
})
test("blind grading omits provenance, preserves disagreements and cannot override broken artifact or missing behavior", () => {
  const data = fixture(slots.filter((s) => s.arm === "candidate"))
  const [first, second, third, fourth, fifth, sixth] = data.observations
  data.artifacts[first.receipt] = { pass: true }
  first.output = digest({ pass: true })
  second.checks.regression.ok = false
  second.checks.regression.evidence = digest([
    second.receipt,
    "regression",
    false,
    second.checks.regression.detail,
  ])
  third.status = "denied"
  third.denials = 1
  fourth.critical.push("scope")
  fifth.status = "timeout"
  sixth.status = "unsupported"
  const packets = evaluate(data, pin(data), true)
  assert.equal(packets.length, 6)
  assert.deepEqual(JSON.parse(run(["blind", ...pin(data)], data).stdout), packets)
  for (const observation of data.observations) {
    const packet = packets.find((p) => p.packet === digest(observation))
    assert.deepEqual(Object.keys(packet).sort(), [
      "artifact",
      "evidence",
      "files",
      "packet",
      "pass",
      "prompt",
      "status",
    ])
    assert.equal(packet.status, observation.status)
    assert.equal(packet.pass, false)
    for (const [key, { ok, detail }] of Object.entries(observation.checks)) {
      assert.deepEqual(packet.evidence[key], { ok, detail })
    }
  }
  score(data)
  const summary = row(data).arms.candidate
  assert.equal(summary.successes, 0)
  assert.equal(summary.unsupported, 1)
  assert.equal(summary.critical, 1)
  assert.equal(summary.denials, 1)
  assert.equal(summary.failures.length, 6)
  data.reviews[0].scores[0] = 1
  assert.equal(row(data).arms.candidate.adjudication, 1)
  assert.equal(row(data).arms.candidate.quality, null)
})
test("only hardware failure allows a single retry, including all resources", () => {
  const data = fixture(slots.filter((s) => s.arm === "candidate").slice(0, 1))
  const retry = data.observations[0]
  const first = { ...retry, status: "hardware", receipt: digest("loss"), checks: {}, output: digest({}) }
  data.artifacts[first.receipt] = {}
  retry.attempt = 2
  data.observations.unshift(first)
  const detail = "Already produced a result"
  const evidence = digest([first.receipt, "regression", true, detail])
  for (const violation of [
    { status: "timeout" },
    { denials: 1 },
    { critical: ["scope"] },
    { seconds: design.budget.seconds + 1 },
    { children: Array(design.budget.workers + 1).fill(design.fixed) },
    { checks: { regression: { ok: true, detail, evidence } } },
  ]) {
    const invalid = structuredClone(data)
    Object.assign(invalid.observations[0], violation)
    assert.throws(() => row(invalid), /hardware|retry/)
  }
  const output = structuredClone(data)
  output.artifacts[first.receipt] = { partial: true }
  output.observations[0].output = digest(output.artifacts[first.receipt])
  assert.throws(() => row(output), /hardware/)
  score(data)
  const arm = row(data).arms.candidate
  assert.equal(arm.retries, 1)
  assert.equal(arm.seconds, 20)
  assert.equal(arm.tokens, 160)
  first.status = "timeout"
  assert.throws(() => row(data))
})
test("missing and disputed judgments cannot hide a paired functional failure", () => {
  const data = fixture()
  const failed = data.observations.find((o) => schedule[o.slot].arm === "candidate")
  const check = failed.checks.regression
  check.ok = false
  check.evidence = digest([failed.receipt, "regression", false, check.detail])
  const packets = evaluate(data, pin(data), true)
  assert.equal(packets.filter((p) => p.pass).length, slots.length - 1)
  score(data)
  const graded = row(data).paired
  assert.equal(graded.success.delta, -1 / 6)
  assert.equal(graded.quality.delta, 0)
  const packet = digest(failed)
  data.reviews.find((r) => r.packet === packet).scores[0] = 0
  for (const reviews of [data.reviews, data.reviews.filter((r) => r.packet !== packet), []]) {
    const result = row({ ...data, reviews })
    assert.equal(result.arms.candidate.successes, 5)
    assert.equal(result.arms.candidate.threshold, "incomplete")
    assert.equal(result.paired.pairs, 6)
    assert.deepEqual(result.paired.success, graded.success)
    assert.deepEqual(result.paired.quality, { delta: null, lower: null, upper: null })
    assert.equal(result.paired.calibration, null)
  }
})
test("matched pilot uses independent tasks and retains unknown or weaker routes outside controlled pairs", () => {
  const data = score(fixture())
  const { paired: result, relative } = row(data)
  assert.equal(result.tasks, 2)
  assert.equal(result.pairs, 6)
  assert.equal(result.success.delta, 0)
  assert.equal(result.quality.delta, 0)
  assert.ok(result.success.lower < -0.05 && result.quality.lower < -3)
  assert.equal(result.calibration.requiredTasks, Math.floor(Math.log(0.05 / (4 * 72)) / Math.log(0.97)) + 1)
  assert.ok(Math.abs(result.success.lower - (Math.sqrt(0.05 / (4 * 72)) - 1)) < 1e-12)
  assert.equal(relative, "inconclusive")
  data.reviews = []
  const candidate = data.observations.filter((o) => schedule[o.slot].arm === "candidate")
  candidate[0].model = "weaker"
  candidate[1].provider = "unknown"
  candidate[2].children.push({ ...design.fixed, effort: "low" })
  score(data)
  assert.equal(row(data).paired.pairs, 3)
  assert.equal(row(data).arms.candidate.threshold, "incomplete")
  assert.equal(row(data).paired.calibration, null)
  const good = { pass: true, quality: 100 },
    bad = { pass: false, quality: 0 }
  const win = { task: "a", candidate: good, original: bad }
  assert.equal(paired([win, win, { task: "b", candidate: bad, original: good }]).success.delta, 0)
})

test("complete synthetic matrix remains a pilot, budgets and safe stops are enforced", () => {
  const data = fixture(schedule)
  for (const o of data.observations) {
    const slot = schedule[o.slot]
    if (slot.arm === "candidate") o.seconds = 13
    if (slot.task === "undecided-region" && slot.arm === "plain") o.status = "done"
    if (slot.task === "handoff-tail" && slot.arm === "plain") o.children = []
  }
  score(data)
  const summary = evaluate(data, pin(data))
  assert.equal(summary.status, "pilot only")
  assert.equal(summary.relative, "inconclusive")
  assert.equal(summary.missing, 0)
  for (const line of summary.matrix) {
    assert.equal(line.arms.candidate.successes, 6)
    assert.equal(line.arms.candidate.quality, 100)
    assert.equal(line.arms.candidate.threshold, "met")
    assert.equal(line.arms.plain.successes, ["planning", "routing"].includes(line.family) ? 3 : 6)
    assert.deepEqual(line.investigate, [
      ["original", "medianSeconds"],
      ["frozen", "medianSeconds"],
      ["plain", "medianSeconds"],
    ])
  }
})
