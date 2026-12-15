#!/usr/bin/env node
// Drive checkout binaries in a private workspace. Keep proof outside that workspace.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, isAbsolute, join, resolve } from "node:path"

const journeys = { workflow, plan, loop, research, host }
const feature = process.argv[2]
if (process.argv.length !== 3 || !Object.hasOwn(journeys, feature)) {
  throw new Error("Usage: verify.mjs " + Object.keys(journeys).join("|"))
}

const root = resolve(import.meta.dirname, "../../..")
const plugin = join(root, "plugins/oh-my-codex")
const cli = join(plugin, "bin/omc.mjs")
const state = ".oh-my-codex"
const evidence = join(root, state, "evidence")
for (const dir of [join(root, state), evidence]) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  assert(lstatSync(dir).isDirectory(), "Expected an unlinked directory at " + dir)
}
const output = mkdtempSync(join(evidence, "verify-" + feature + "-"))
const proof = join(output, "proof.json")
process.stdout.write("Evidence " + proof + "\n")

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "omc-verify-")))
const cwd = join(scratch, "project")
const home = join(scratch, "home")
const env = {
  PATH: process.env.PATH,
  SYSTEMROOT: process.env.SYSTEMROOT,
  SHELL: process.env.SHELL,
  HOME: home,
  USERPROFILE: home,
  CODEX_HOME: home,
  CODEX_THREAD_ID: "verify",
  PLUGIN_DATA: join(scratch, "data"),
  GIT_CEILING_DIRECTORIES: scratch,
  TMPDIR: scratch,
  TEMP: scratch,
  TMP: scratch,
}
const report = { feature, started: new Date().toISOString(), root, scratch, cwd, steps: [], passed: false }
const read = (file) => readFileSync(join(cwd, file), "utf8")
const sha256 = (text) => createHash("sha256").update(text).digest("hex")

function run(args, input, expected = 0) {
  const { status, signal, stdout, stderr, error } = spawnSync(process.execPath, args, {
    cwd,
    env,
    input,
    encoding: "utf8",
    timeout: feature === "host" ? 240_000 : 15_000,
  })
  report.steps.push({ argv: [process.execPath, ...args], stdin: input, stdout, stderr, status, signal })
  assert.ifError(error)
  assert.equal(status, expected, stderr || stdout)
  return expected === 0 ? stdout : stderr
}

function omc(tool, body) {
  const args = body ? [cli, tool, "-"] : [cli, tool]
  return JSON.parse(run(args, JSON.stringify(body)))
}

function capture(file, name) {
  const text = read(file)
  writeFileSync(join(output, name), text)
  return text
}

function doctor() {
  const info = omc("doctor")
  assert.equal(info.plugin, JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version)
  assert.equal(info.workspace, cwd)
  assert.equal(info.session, env.CODEX_THREAD_ID)
  assert.match(info.git, /^git version /)
  assert.equal(info.profileConfig, false)
  assert.equal(info.projectConfig, false)
  assert.deepEqual(info.settings.warnings, [])
  for (const tool of ["status", "workflow", "task", "plan", "loop", "research"]) {
    assert(info.tools.includes("omo_" + tool), "Missing omo_" + tool)
  }
  const status = omc("status")
  assert.equal(status.workspace, cwd)
  assert.equal(status.thread, info.session)
  assert.deepEqual([status.runs, status.plans, status.saved, status.warnings], [[], [], [], []])
  for (const dir of [cwd, home, env.PLUGIN_DATA]) assert.deepEqual(readdirSync(dir), [])
}

function workflow() {
  const key = "sample"
  const nodes = [{ id: "check", prompt: "Confirm the current run is visible in status" }]
  assert.deepEqual(omc("workflow", { action: "start", key, nodes }).ready, ["check"])
  const [{ id, attempt }] = omc("task", { action: "claim", key }).assignments
  assert.equal(id, "check")
  assert.equal(omc("workflow", { action: "pause", key }).status, "paused")
  const file = state + "/runs/sample.json"
  const paused = read(file)
  const task = { action: "complete", key, id, attempt, evidence: "Status shows the active check" }
  assert.match(run([cli, "task", JSON.stringify(task)], undefined, 1), /No active run/)
  assert.equal(read(file), paused)
  assert.equal(omc("workflow", { action: "resume", key }).status, "active")
  const status = run([cli, "status", JSON.stringify({ key })])
  assert.equal(JSON.parse(status).running[0].id, id)
  writeFileSync(join(cwd, "status.json"), status)
  assert.equal(omc("task", { ...task, artifacts: ["status.json"] }).status, "completed")
  const result = omc("status", { key, detail: "ledger" })
  assert.equal(result.owned, true)
  assert.equal(result.status, "completed")
  const saved = JSON.parse(capture(file, "run.json"))
  assert.deepEqual(result.ledger, saved.ledger)
  assert.deepEqual(
    result.ledger.map((row) => row.event),
    ["started", "claimed", "pause", "resume", "complete"],
  )
  assert.equal(saved.nodes[0].proofs[0].artifacts[0].sha256, sha256(capture("status.json", "status.json")))
  assert.equal(saved.status, "completed")
}

function plan() {
  const scaffold = [join(plugin, "skills/ulw-plan/scripts/scaffold-plan.mjs"), "sample", "--clear"]
  const file = state + "/plans/sample.md"
  assert.match(run([...scaffold, "--draft-only"]), /created: .*drafts/)
  assert(!existsSync(join(cwd, file)))
  assert.deepEqual(omc("status").plans, [])
  const draft = capture(state + "/drafts/sample.md", "draft.md")
  assert.match(draft, /## Approval gate/)
  assert.match(run(scaffold), /created: .*plans/)
  assert.deepEqual(omc("status").plans, ["sample"])
  const edit = "\nKeep this user edit.\n"
  const edited = capture(file, "before-edit.md") + edit
  appendFileSync(join(cwd, file), edit)
  assert.match(run(scaffold), /exists: .*plans/)
  assert.equal(capture(file, "plan.md"), edited)
  assert.equal(read(state + "/drafts/sample.md"), draft)
  const result = omc("plan", { action: "inspect", plan: "sample" })
  assert.equal(result.revision, sha256(edited))
  assert.equal(result.approved, false)
}

function goal(operation, fields = {}, expectedError) {
  const reply = omc("loop", { operation, ...fields })
  assert.equal(reply.ok, !expectedError, JSON.stringify(reply.error))
  assert.equal(reply.error?.code, expectedError)
  return reply.result
}

function loop() {
  goal("status", {}, "ULW_LOOP_PLAN_MISSING")
  const created = goal("create-goals", { brief: "- Verify local CLI output" })
  const goalId = created.goals[0].id
  assert.equal(goal("complete-goals").goal.id, goalId)
  goal(
    "checkpoint",
    { goalId, status: "complete", evidence: "No proof supplied." },
    "ulw_loop_criteria_not_all_pass",
  )
  const resumed = goal("complete-goals")
  assert.equal(resumed.resumed, true)
  assert.equal(resumed.goal.id, goalId)
  const { summary } = goal("status")
  assert.equal(summary.in_progress, 1)
  assert.equal(summary.criteria.pending, 3)
  const saved = JSON.parse(capture(state + "/ulw-loop/verify/goals.json", "goals.json"))
  assert.equal(saved.goals[0].id, goalId)
  assert.equal(saved.goals[0].status, "in_progress")
}

function research() {
  const key = "stock"
  const call = (action, fields) => omc("research", { action, key, id: "count", ...fields })
  const claim = call("claim", { statement: "There are three boxes." })
  assert.equal(claim.ready, false)
  assert(claim.claims[0].reasons.includes("no support"))
  const counts = { intake: "Delivery receipt: 3 boxes", recount: "Shelf count: three boxes" }
  for (const [group, count] of Object.entries(counts)) {
    const source = group + ".txt"
    writeFileSync(join(cwd, source), count + "\n")
    const observation = { source, group, anchor: "line 1", evidence: capture(source, source).trim() }
    const observed = call("observe", { ...observation, stance: "supports" })
    assert.equal(observed.ready, false)
    assert.equal(observed.claims[0].reasons.includes("needs independent corroboration"), group === "intake")
  }
  assert.deepEqual(call("audit").claims[0].reasons, ["missing counter-search"])
  assert.equal(call("review", { counterSearch: "Both counts agree. No other counts supplied." }).ready, true)
  const result = call("audit", { detail: true })
  assert.equal(result.ready, true)
  assert.equal(result.sources, 2)
  assert.deepEqual(result.book, JSON.parse(capture(state + "/research/stock.json", "book.json")))
}

function host() {
  // The host fixture drops PATH directories containing OMO. Keep a colocated compiler available on its own.
  if (process.platform !== "win32") {
    const tsc = env.PATH.split(delimiter)
      .filter(isAbsolute)
      .map((dir) => join(dir, "tsc"))
      .find(existsSync)
    if (tsc) {
      const bin = join(scratch, "bin")
      mkdirSync(bin)
      symlinkSync(tsc, join(bin, "tsc"))
      env.PATH = bin + delimiter + env.PATH
    }
  }
  const log = run([join(root, "test/codex-smoke.mjs")])
  writeFileSync(join(output, "host.log"), log)
  assert.match(log, /^PASS\s+/m)
  assert.match(log, /^Desktop dispatch and reload /m)
  assert(!readdirSync(scratch).some((name) => name.startsWith("omo-codex-")))
}

try {
  for (const dir of [cwd, home, env.PLUGIN_DATA]) mkdirSync(dir)
  doctor()
  journeys[feature]()
  report.passed = true
} catch (error) {
  report.error = error.message
  throw error
} finally {
  try {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
  } finally {
    report.cleaned = !existsSync(scratch)
    writeFileSync(proof, JSON.stringify(report, null, 2) + "\n")
  }
  assert(report.cleaned)
}
process.stdout.write("PASS " + feature + " — scratch removed\n")
