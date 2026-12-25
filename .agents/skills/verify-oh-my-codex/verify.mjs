#!/usr/bin/env node
// Drive checkout binaries in a private workspace. Keep proof outside that workspace.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  appendFileSync,
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const journeys = { workflow, plan, loop, research, memory, hooks, host, upgrade }
const groups = { cli: ["workflow", "plan", "loop", "research", "memory", "hooks"] }
groups.all = [...groups.cli, "host"]
const usage = `Usage: verify.mjs [--keep] [--rev <commit>] <target>...  or  verify.mjs gate
Targets: ${Object.keys(journeys).join(", ")}, cli, all (cli and host), or a repro module path ending in .mjs
The release rehearsal requires --rev <trusted previous commit> upgrade.`

const root = resolve(import.meta.dirname, "../../..")
const state = ".oh-my-codex"
const evidence = join(root, state, "evidence")
const stamp = new Date().toISOString().replaceAll(/[-:]|\.\d+/g, "")
const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout?.trim() ?? ""
const sha256 = (text) => createHash("sha256").update(text).digest("hex")
const clip = (text, count) => text.trim().split("\n").slice(0, count).join("\n")
const splitStrings = (_key, value) =>
  typeof value === "string" && value.includes("\n") ? value.split("\n") : value
const request = (id, method, params) => JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"
const additionalContext = (reply) => reply.hookSpecificOutput?.additionalContext ?? ""
const tokenPatch = (from, to) => ({
  command: `*** Begin Patch\n*** Update File: token.js\n@@\n-export const version = ${from}\n+export const version = ${to}\n*** End Patch`,
})

const flags = []
const targets = []
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i]
  if (arg === "--keep") flags.push(arg)
  else if (arg === "--rev") flags.push(arg, process.argv[++i])
  else targets.push(...(groups[arg] ?? [arg.endsWith(".mjs") ? resolve(arg) : arg]))
}
const keep = flags.includes("--keep")
const rev = flags.includes("--rev") ? flags[flags.indexOf("--rev") + 1] : undefined
const gating = targets.length === 1 && targets[0] === "gate" && !flags.length
const unknown = targets.filter((t) => !Object.hasOwn(journeys, t) && !(t.endsWith(".mjs") && existsSync(t)))
if (!gating && (!targets.length || unknown.length || (flags.includes("--rev") && !rev))) {
  throw new Error((unknown.length ? "Unknown target " + unknown.join(", ") + "\n" : "") + usage)
}
assert(!rev || !targets.includes("host"), "The host journey installs the checkout. Run it without --rev.")
assert(rev || !targets.includes("upgrade"), "Supply --rev <trusted previous commit> for upgrade.")

// Set by single() for the journey or repro that this process drives.
let output, scratch, cwd, home, subject, plugin, cli, env, report

if (gating) gate()
else if (targets.length > 1) await batch()
else await single(targets[0])

function evidenceDir(prefix) {
  for (const dir of [join(root, state), evidence]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    assert(lstatSync(dir).isDirectory(), "Expected an unlinked directory at " + dir)
  }
  return mkdtempSync(join(evidence, `${prefix}-${stamp}-`))
}

async function single(target) {
  const repro = target.endsWith(".mjs") && target
  const feature = repro ? basename(repro, ".mjs").replaceAll(/[^\w.-]+/g, "-") : target
  output = evidenceDir("verify-" + feature)
  const proof = join(output, "proof.json")
  process.stdout.write("Evidence " + proof + "\n")
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "omc-verify-")))
  cwd = join(scratch, "project")
  home = join(scratch, "home")
  subject = rev ? join(scratch, "subject") : root
  plugin = join(subject, "plugins/oh-my-codex")
  cli = join(plugin, "bin/omc.mjs")
  env = {
    PATH: process.env.PATH,
    SYSTEMROOT: process.env.SYSTEMROOT,
    SHELL: process.env.SHELL,
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: home,
    CODEX_THREAD_ID: "verify",
    PLUGIN_DATA: join(scratch, "data"),
    PLUGIN_ROOT: plugin,
    GIT_CEILING_DIRECTORIES: scratch,
    TMPDIR: scratch,
    TEMP: scratch,
    TMP: scratch,
  }
  report = {
    feature,
    started: new Date().toISOString(),
    root,
    revision: git("rev-parse", "HEAD"),
    dirty: git("status", "--porcelain").split("\n").filter(Boolean),
    subject: rev ? git("rev-parse", "--verify", rev + "^{commit}") || rev : "checkout",
    node: process.version,
    scratch,
    cwd,
    steps: [],
    passed: false,
  }
  try {
    for (const dir of [cwd, home, env.PLUGIN_DATA]) mkdirSync(dir)
    if (rev) exportRevision()
    doctor()
    // Relative writes in a repro module land in the sandbox, not the checkout.
    process.chdir(cwd)
    if (repro) {
      const helpers = { omc, run, hook, mcp, read, put, capture, cwd, env, cli, plugin }
      await (await import(pathToFileURL(repro).href)).default(helpers)
    } else journeys[target]()
    report.passed = true
  } catch (error) {
    report.error = error.message
    explain(error, repro)
  } finally {
    process.chdir(root)
    report.seconds = (Date.now() - Date.parse(report.started)) / 1000
    try {
      if (!keep) rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
    } finally {
      report.cleaned = !existsSync(scratch)
      writeFileSync(proof, JSON.stringify(report, null, 2) + "\n")
      writeFileSync(
        join(output, "transcript.json"),
        JSON.stringify(report.steps.map(normalize), null, 2) + "\n",
      )
    }
    assert(keep || report.cleaned)
  }
  if (keep) {
    const vars = Object.entries(env)
      .filter(([key, value]) => value && !["PATH", "SHELL", "SYSTEMROOT"].includes(key))
      .map(([key, value]) => key + "=" + JSON.stringify(value))
    process.stdout.write(`Kept sandbox ${scratch}
Replay a call: (cd ${JSON.stringify(cwd)} && env ${vars.join(" ")} node ${JSON.stringify(cli)} status)
Remove it: rm -rf ${JSON.stringify(scratch)}
`)
  }
  if (report.passed) process.stdout.write(`PASS ${feature} — scratch ${keep ? "kept" : "removed"}\n`)
  else process.exitCode = 1
}

// Print the failing assertion, its source line and the last command, then keep the sandbox state.
function explain(error, repro) {
  const sources = [import.meta.url, repro && pathToFileURL(repro).href].filter(Boolean)
  const site = error.stack?.split("\n").find((line) => sources.some((source) => line.includes(source)))
  const step = report.steps.at(-1)
  try {
    cpSync(cwd, join(output, "state/project"), { recursive: true })
    cpSync(env.PLUGIN_DATA, join(output, "state/data"), { recursive: true })
  } catch (error_) {
    report.stateError = error_.message
  }
  process.stderr.write(
    [
      `FAIL ${report.feature}${site ? " " + site.trim() : ""}`,
      clip(error.message, 24),
      step && `Last step: ${step.argv.map(normal).join(" ")} exited ${step.status ?? step.signal}`,
      step?.stderr && "stderr: " + clip(normal(step.stderr), 12),
      "State: " + join(output, "state"),
    ]
      .filter(Boolean)
      .join("\n") + "\n",
  )
}

// Mask what differs between two runs of the same code: paths, times and digests over them.
// Journeys assert the digests themselves. Dispatch names hash the run's creation time.
// shortcut: JSON-escaped Windows paths stay as they are; normalize them too if transcripts are diffed on Windows.
function normal(text) {
  return text
    .replaceAll(process.execPath, "node")
    .replaceAll(plugin, "<plugin>")
    .replaceAll(scratch, "<scratch>")
    .replaceAll(root, "<root>")
    .replaceAll(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, "<time>")
    .replaceAll(/\b[0-9a-f]{64}\b/g, "<sha256>")
    .replaceAll(/\b[0-9a-f]{40}\b/g, "<git>")
    .replaceAll(/(memory |"pending": ")[0-9a-f]{16}\b/g, "$1<id>")
    .replaceAll(/g_[0-9a-f]{12}_/g, "g_<digest>_")
}

// Expand JSON and its multi-line strings so a diff points at the changed line, not one long reply.
function pretty(source) {
  try {
    return JSON.stringify(JSON.parse(source), splitStrings, 2).split("\n")
  } catch {
    return undefined
  }
}

function lines(text) {
  if (typeof text !== "string") return text
  const plain = normal(text)
  return pretty(plain) ?? plain.split("\n").flatMap((line) => pretty(line) ?? [line])
}

function normalize({ argv, thread, stdin, status, signal, stdout, stderr }) {
  return {
    argv: argv.map(normal),
    thread,
    stdin: lines(stdin),
    status,
    signal,
    stdout: lines(stdout),
    stderr: lines(stderr),
  }
}

function exportRevision() {
  const archive = join(scratch, "subject.tar")
  mkdirSync(subject)
  for (const [command, ...args] of [
    ["git", "archive", "--format=tar", "--output=" + archive, rev, "package.json", "plugins/oh-my-codex"],
    ["tar", "-xf", archive, "-C", subject],
  ]) {
    const { status, stderr, error } = spawnSync(command, args, { cwd: root, encoding: "utf8" })
    assert.ifError(error)
    assert.equal(status, 0, stderr)
  }
  rmSync(archive)
}

async function batch() {
  const results = await Promise.all(
    targets.map(
      (target) =>
        new Promise((done) => {
          const started = Date.now()
          const child = spawn(process.execPath, [import.meta.filename, ...flags, target], {
            stdio: ["ignore", "pipe", "pipe"],
          })
          let log = ""
          for (const stream of [child.stdout, child.stderr]) {
            stream.setEncoding("utf8").on("data", (text) => (log += text))
          }
          child.on("close", (status) => {
            const proof = log.match(/^Evidence (.+)$/m)?.[1]
            const seconds = ((Date.now() - started) / 1000).toFixed(1)
            const where = proof ? relative(root, dirname(proof)) : ""
            process.stdout.write(
              `${status === 0 ? "PASS" : "FAIL"} ${basename(target)} ${seconds}s ${where}\n`,
            )
            if (status !== 0 || keep) process.stdout.write(log.replaceAll(/^(?=.)/gm, "  "))
            done(status === 0)
          })
        }),
    ),
  )
  if (!results.every(Boolean)) process.exitCode = 1
}

// The pre-push gate covers static checks, the Node suite and the standard journeys.
function gate() {
  const dir = evidenceDir("gate")
  const npm = process.platform === "win32" ? "npm.cmd" : "npm"
  const summary = {
    started: new Date().toISOString(),
    revision: git("rev-parse", "HEAD"),
    dirty: git("status", "--porcelain").split("\n").filter(Boolean),
    steps: [],
  }
  for (const [name, command, ...args] of [
    ["format", npm, "run", "--silent", "format:check"],
    ["lint", npm, "run", "--silent", "lint"],
    ["knip", npm, "run", "--silent", "knip"],
    ["test", npm, "test", "--silent"],
    ["journeys", process.execPath, import.meta.filename, "all"],
  ]) {
    const log = join(dir, name + ".log")
    const fd = openSync(log, "w")
    const started = Date.now()
    const { status, error } = spawnSync(command, args, {
      cwd: root,
      stdio: ["ignore", fd, fd],
      shell: process.platform === "win32",
    })
    closeSync(fd)
    if (error) appendFileSync(log, error.message + "\n")
    const seconds = (Date.now() - started) / 1000
    summary.steps.push({ name, command: [command, ...args].join(" "), status, seconds, log })
    process.stdout.write(`${status === 0 ? "PASS" : "FAIL"} ${name} ${seconds.toFixed(1)}s\n`)
    if (status !== 0) {
      const tail = readFileSync(log, "utf8").trimEnd().split("\n").slice(-20)
      process.stdout.write(tail.map((line) => "  " + line).join("\n") + "\n")
    }
  }
  summary.passed = summary.steps.every((step) => step.status === 0)
  writeFileSync(join(dir, "gate.json"), JSON.stringify(summary, null, 2) + "\n")
  process.stdout.write(`${summary.passed ? "PASS" : "FAIL"} gate — ${relative(root, dir)}\n`)
  if (!summary.passed) process.exitCode = 1
}

function run(args, input, expected = 0) {
  const started = performance.now()
  const { status, signal, stdout, stderr, error } = spawnSync(process.execPath, args, {
    cwd,
    env,
    input,
    encoding: "utf8",
    timeout: report.feature === "host" ? 240_000 : 15_000,
  })
  const ms = Math.round(performance.now() - started)
  const thread = env.CODEX_THREAD_ID
  report.steps.push({
    argv: [process.execPath, ...args],
    thread,
    stdin: input,
    stdout,
    stderr,
    status,
    signal,
    ms,
  })
  assert.ifError(error)
  assert.equal(status, expected, stderr || stdout)
  return expected === 0 ? stdout : stderr
}

function omc(tool, body) {
  const args = body ? [cli, tool, "-"] : [cli, tool]
  return JSON.parse(run(args, JSON.stringify(body)))
}

// Codex runs bin/hook.mjs once per event with the event as JSON on stdin.
function hook(type, fields = {}) {
  const event = { session_id: env.CODEX_THREAD_ID, cwd, model: "gpt-5.5", permission_mode: "default" }
  return JSON.parse(
    run([join(plugin, "bin/hook.mjs")], JSON.stringify({ ...event, hook_event_name: type, ...fields })),
  )
}

// One tools/call through the stdio server, attributed to the hook-bound thread like a Codex request.
function mcp(tool, args = {}) {
  const name = /^(omo|lsp)_/.test(tool) ? tool : "omo_" + tool
  const input =
    request(0, "initialize", { protocolVersion: "2025-06-18" }) +
    request(1, "tools/call", { name, arguments: args, _meta: { threadId: env.CODEX_THREAD_ID } })
  const replies = run([join(plugin, "bin/server.mjs")], input)
    .trim()
    .split("\n")
  const { result } = replies.map((line) => JSON.parse(line)).find((reply) => reply.id === 1)
  assert(!result.isError, result.content[0].text)
  return JSON.parse(result.content[0].text)
}

function read(file) {
  return readFileSync(join(cwd, file), "utf8")
}

function put(file, text) {
  mkdirSync(dirname(join(cwd, file)), { recursive: true })
  writeFileSync(join(cwd, file), text)
}

function capture(file, name) {
  const text = read(file)
  writeFileSync(join(output, name), text)
  return text
}

function doctor() {
  const info = omc("doctor")
  assert.equal(info.plugin, JSON.parse(readFileSync(join(subject, "package.json"), "utf8")).version)
  assert.equal(info.workspace, cwd)
  assert.equal(info.session, env.CODEX_THREAD_ID)
  assert.match(info.git, /^git version /, "Git is not on PATH")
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
  put("status.json", status)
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

function upgrade() {
  const key = "weekly"
  const note = "Group weekday reports by owner."
  const file = state + "/runs/weekly.json"
  const previous = omc("doctor").plugin
  omc("memory", { action: "remember", key, text: note })
  const saved = omc("memory", { action: "read", key })
  assert.equal(saved.text, note)
  omc("workflow", { action: "start", key, nodes: [{ id: "count", prompt: "Count rows" }] })
  const [{ id, attempt }] = omc("task", { action: "claim", key }).assignments
  put("proof.log", "Eight rows\n")
  put("draft.txt", "My draft\n")
  omc("task", { action: "evidence", key, id, attempt, evidence: "Eight rows", artifacts: ["proof.log"] })
  assert.equal(omc("workflow", { action: "pause", key }).status, "paused")
  const paused = capture(file, "paused.json")
  const stores = [join(cwd, state), env.PLUGIN_DATA]
  for (const dir of stores) cpSync(dir, join(scratch, "backup", basename(dir)), { recursive: true })
  function resume() {
    const restored = omc("memory", { action: "read", key })
    assert.equal(restored.text, note)
    assert.equal(restored.revision, saved.revision)
    assert.equal(omc("status", { key }).status, "paused")
    assert.equal(read(file), paused)
    assert.equal(omc("workflow", { action: "resume", key }).status, "active")
    const { task } = omc("status", { key, id })
    assert.equal(task.status, "running")
    assert.equal(task.attempt, attempt)
    assert.equal(task.proofs[0].artifacts[0].sha256, sha256("Eight rows\n"))
    assert.equal(read("proof.log"), "Eight rows\n")
  }
  env.PLUGIN_ROOT = join(root, "plugins/oh-my-codex")
  cli = join(env.PLUGIN_ROOT, "bin/omc.mjs")
  assert.notEqual(omc("doctor").plugin, previous, "Upgrade requires a distinct checkout version")
  resume()
  assert.equal(omc("workflow", { action: "pause", key }).status, "paused")
  appendFileSync("draft.txt", "My follow-up\n")
  put(file, "{incomplete")
  assert.match(run([cli, "workflow", JSON.stringify({ action: "resume", key })], undefined, 1), /json/i)
  assert.equal(read(file), "{incomplete")
  for (const dir of stores) {
    renameSync(dir, join(scratch, "damaged-" + basename(dir)))
    cpSync(join(scratch, "backup", basename(dir)), dir, { recursive: true })
  }
  env.PLUGIN_ROOT = plugin
  cli = join(plugin, "bin/omc.mjs")
  assert.equal(omc("doctor").plugin, previous)
  resume()
  assert.equal(
    omc("task", { action: "complete", key, id, attempt, evidence: "Checked rows" }).status,
    "completed",
  )
  assert.equal(capture("draft.txt", "draft.txt"), "My draft\nMy follow-up\n")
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
    put(source, count + "\n")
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

function notes(action, fields) {
  return omc("memory", { action, ...fields })
}

function memory() {
  const key = "checks"
  const query = "release"
  const text = "Run the smoke suite before packaging."
  const edited = "Run the full suite before packaging."
  put("testing.md", text + "\n")
  assert.equal(notes("readiness").ready, true)
  const note = { key, text, sources: ["testing.md"], tags: [query] }
  assert.equal(notes("remember", note).changed, true)
  env.CODEX_THREAD_ID = "later"
  assert.equal(notes("search", { query }).matches[0].text, text)
  const saved = notes("read", { key })
  assert.equal(saved.stale, false)
  assert.equal(saved.sources[0].hash, sha256(text + "\n"))
  writeFileSync(join(output, "note.json"), JSON.stringify(saved, null, 2) + "\n")
  put("testing.md", edited + "\n")
  assert.equal(notes("read", { key }).stale, true)
  assert.deepEqual(notes("search", { query }).matches, [])
  const update = notes("remember", { ...note, text: edited })
  assert.deepEqual([update.changed, update.reason], [false, "conflict"])
  assert.equal(notes("read", { key }).text, text)
  const secret = { action: "remember", key: "token", text: "The deploy token is ghp_" + "a1".repeat(18) }
  assert.match(run([cli, "memory", JSON.stringify(secret)], undefined, 1), /Remove credentials/)
  assert.deepEqual(notes("list").keys, [key])
  assert.equal(notes("forget", { key }).changed, true)
  const missing = JSON.stringify({ action: "read", key })
  assert.match(run([cli, "memory", missing], undefined, 1), /Unknown memory key/)
  assert.deepEqual(notes("list").keys, [])
  assert.deepEqual(readdirSync(cwd), ["testing.md"])
}

function hooks() {
  put("token.js", "export const version = 0\n")
  const session = hook("SessionStart", { source: "startup" })
  assert.match(additionalContext(session), /<omo-native-preset name="gpt-5\.5">/)
  const armed = hook("UserPromptSubmit", { turn_id: "t1", prompt: "ulw finish the sample run" })
  assert.match(additionalContext(armed), /skills\/ultrawork\/SKILL\.md/)
  const nodes = [{ id: "check", prompt: "Confirm the run is visible" }]
  assert.deepEqual(mcp("workflow", { action: "start", key: "sample", nodes }).ready, ["check"])
  assert.equal(omc("status", { key: "sample" }).status, "active")
  const finish = { turn_id: "t1", last_assistant_message: "Started the sample run." }
  const reminder = hook("Stop", { ...finish, stop_hook_active: false })
  assert.equal(reminder.decision, "block")
  assert.match(reminder.reason, /unfinished work in sample/)
  assert.deepEqual(hook("Stop", { ...finish, stop_hook_active: true }), {})
  put("token.js", "export const version = 1\n")
  const edit = { turn_id: "t1", tool_name: "apply_patch", tool_use_id: "c1", tool_input: tokenPatch(0, 1) }
  const edited = hook("PostToolUse", { ...edit, tool_response: "Success" })
  assert.match(additionalContext(edited), /\["token\.js"\]/)
  const planning = hook("UserPromptSubmit", { turn_id: "t2", prompt: "ulw-plan the token migration" })
  assert.match(additionalContext(planning), /skills\/ulw-plan\/SKILL\.md/)
  const write = { turn_id: "t2", tool_name: "apply_patch", tool_use_id: "c2", tool_input: tokenPatch(1, 2) }
  const guard = hook("PreToolUse", write).hookSpecificOutput
  assert.equal(guard?.permissionDecision, "deny")
  assert.match(guard.permissionDecisionReason, /planning is read-only/)
  const skipped = JSON.parse(run([join(plugin, "bin/hook.mjs")], "{not json"))
  assert.match(skipped.systemMessage, /^Oh My Codex skipped this hook: /)
  writeFileSync(join(output, "thread.json"), readFileSync(join(env.PLUGIN_DATA, "threads/verify.json")))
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
  assert.match(log, /^Verified compaction manual /m)
  assert.match(log, /^Verified compaction auto /m)
  assert.match(log, /^Verified live list_agents, send_message, child ACK and downstream DEFER_SHIPPING$/m)
  assert.match(log, /^Verified local handoff and feedback after simulated device loss$/m)
  assert.match(log, /^Desktop dispatch and reload /m)
  assert(!readdirSync(scratch).some((name) => name.startsWith("omo-codex-")))
}
