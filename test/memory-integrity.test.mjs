import { test } from "node:test"
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { promisify } from "node:util"
import { cli } from "./fixture.mjs"
import { desktop, reader } from "./worker-fixture.mjs"
import { project, lesson } from "./memory-fixture.mjs"

test("compaction and distinct worker deliveries keep the actual matching passage without retaining text", (t) => {
  const f = project(t, { worker_recall: true }, desktop)
  const long = "Long introductory paragraph. ".repeat(65) + "Hydrangea is the important fact."
  f.memory("remember", { key: "flowers", text: long, workers: ["category:quick"] })
  assert.match(f.prompt("Hydrangea"), /important fact/)
  const compact = f.fire("SessionStart", { source: "compact" }).hookSpecificOutput?.additionalContext ?? ""
  assert.match(compact, /important fact/)
  f.pre(reader)
  const jobs = f.call("status", { detail: "workers" }, f.bound()).workers
  assert.ok(jobs.length)
  assert.ok(!jobs.some((j) => j.memory))
  assert.match(f.start(reader, "worker-103"), /important fact/)
  assert.doesNotMatch(
    readFileSync(join(f.data, "threads", f.ctx.session + ".json"), "utf8"),
    /Hydrangea|important fact/,
  )
})

test("memory tool calls wait out a slow Git while hook recall stays within its budget", (t) => {
  const f = project(t)
  f.memory("remember", lesson)
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim()
  const bin = join(f.temp, "slow-git")
  mkdirSync(bin)
  // Every open of an existing note repository lists its tree once.
  const script = `#!/bin/sh\ncase " $* " in *" ls-tree "*) sleep 2 ;; esac\nexec "${real}" "$@"\n`
  writeFileSync(join(bin, "git"), script, { mode: 0o755 })
  const original = process.env.PATH
  process.env.PATH = bin + delimiter + original
  try {
    assert.match(f.prompt("session rotation"), /memory could not be read/)
    const second = { key: "release-checklist", text: "Update the changelog before tagging a release." }
    assert.equal(f.memory("remember", second).changed, true)
    assert.equal(f.memory("read", { key: lesson.key }).text, lesson.text)
  } finally {
    process.env.PATH = original
  }
})

test("worker retrieval rechecks opt-outs, revision identity and delivery before disclosing notes", (t) => {
  const f = project(t, { worker_recall: true }, desktop)
  f.memory("remember", { ...lesson, workers: ["explore"] })
  f.prompt("authentication")
  f.pre(reader)
  f.memory("forget", { key: lesson.key })
  assert.doesNotMatch(f.start(reader, "worker-104"), /session nonce/)
  f.memory("remember", { ...lesson, workers: ["explore"] })
  f.prompt("authentication")
  const name = "omo_explore__quick__bad"
  const pre = f.pre(name)
  f.post(pre, { isError: true })
  const failed = f.start(name, "worker-105")
  assert.match(failed, /failed/i)
  assert.doesNotMatch(failed, /session nonce/)
  assert.deepEqual(f.fire("SubagentStart", { agent_id: "unknown", agent_type: "default" }), {})
})

test("a new private turn blocks all memory reads and writes in its live MCP binding", (t) => {
  const f = project(t, { learning: "auto" })
  f.memory("remember", lesson)
  const privatePrompt = "Don't use project memory for authentication"
  assert.doesNotMatch(f.prompt(privatePrompt), /session nonce/)
  for (const action of ["read", "search", "list", "history", "audit", "review", "forget", "remember"]) {
    assert.throws(() => f.memory(action, { ...lesson, query: "login" }, f.bound()), /disabled/i)
  }
  f.prompt("Look up the authentication policy", "turn-2")
  assert.equal(f.memory("read", { key: lesson.key }, f.bound()).text, lesson.text)
})

test("late or worker edits, stale sources and active unfinished runs cannot authorize reflection", (t) => {
  const f = project(t, { learning: "auto" })
  f.put("stale.js", "x")
  for (const fields of [{ turn_id: "old" }, { agent_id: "foreign" }]) {
    f.prompt("test edits")
    f.fire("PostToolUse", { tool_name: "Write", tool_input: { path: "stale.js" }, ...fields })
    f.verify()
    assert.throws(() => f.memory("reflect", lesson, f.bound()), /verified/i)
  }
  f.prompt("Verify the change")
  f.editFile()
  f.verify()
  f.put("src/token.js", "changed after the check")
  assert.throws(() => f.memory("reflect", lesson, f.bound()), /verified|stale/i)
  f.verify()
  f.workflow("start", { nodes: [{ id: "node", prompt: "check now" }] }, f.bound())
  assert.throws(() => f.memory("reflect", lesson, f.bound()), /verified|active|unfinished/i)
  assert.ok(!existsSync(join(f.data, "memory")))
})

test("time limits apply to retrieval and human proposals while Git history stays readable", (t) => {
  const f = project(t)
  const clock = Date.now()
  const key = lesson.key
  f.memory("remember", { ...lesson, ttlDays: 1, pinned: true })
  const other = f.memory("remember", { ...lesson, text: "Require a new nonce.", ttlDays: 1 })
  assert.ok(other.pending)
  t.mock.method(Date, "now", () => clock + 2 * 86_400_000)
  assert.deepEqual(f.memory("audit").stale, [key])
  assert.doesNotMatch(f.prompt("login"), /session nonce/)
  f.prompt("approve memory " + other.pending)
  assert.throws(() => f.memory("accept", { id: other.pending }, f.bound()), /stale/i)
  t.mock.method(Date, "now", () => clock + 32 * 86_400_000)
  assert.deepEqual(f.memory("review").pending, [])
  assert.equal(f.memory("history").changes.length, 1)
  assert.equal(f.memory("read", { key }).stale, true)
  f.memory("remember", { key: "new", text: "A new unrelated topic." })
  const queue = join(f.data, "memory", f.ctx.project + ".reviews.json")
  assert.doesNotMatch(readFileSync(queue, "utf8"), /Require a new nonce/)
})

test("parallel processes preserve committed notes and converge on one review for the same change", async (t) => {
  const f = project(t)
  const args = {
    cwd: f.root,
    env: { ...process.env, HOME: f.home, CODEX_HOME: join(f.home, ".codex"), PLUGIN_DATA: f.data },
  }
  const submit = async (item) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [cli, "memory", JSON.stringify({ action: "remember", ...item })],
      args,
    )
    return JSON.parse(stdout)
  }
  const created = await Promise.all(
    [0, 1, 2, 3].map((i) => submit({ key: "save-" + i, text: "Another unique lesson " + i })),
  )
  assert.equal(new Set(created.map((row) => row.head)).size, 4)
  const queue = await Promise.all(
    [1, 2, 3].map(() => submit({ key: "save-2", text: "A new version to review." })),
  )
  assert.equal(new Set(queue.map((row) => row.pending)).size, 1)
  assert.equal(f.memory("review").pending.length, 1)
  assert.equal(f.memory("history").changes.length, 4)
  assert.equal(f.memory("list").keys.length, 4)
  assert.ok(!readdirSync(join(f.data, "memory")).some((name) => name.endsWith(".lock")))
})

test("failed forget preserves the active note, pending correction and suppressions", (t) => {
  const f = project(t)
  const { head } = f.memory("remember", lesson)
  assert.ok(f.memory("remember", { ...lesson, text: "Use a shorter signing window." }).pending)
  const base = join(f.data, "memory", f.ctx.project)
  const queue = () => readFileSync(base + ".reviews.json", "utf8")
  const before = queue()
  writeFileSync(join(base + ".git", "refs", "heads", "main.lock"), "busy")
  assert.throws(() => f.memory("forget", { key: lesson.key }), /Git operation failed/)
  assert.equal(f.memory("list").head, head)
  assert.equal(f.memory("read", { key: lesson.key }).text, lesson.text)
  assert.equal(queue(), before)
})

test("malformed queues and missing Git objects fail without clobbering files or blocking the lead", (t) => {
  const f = project(t)
  const result = f.memory("remember", lesson)
  const base = join(f.data, "memory", f.ctx.project)
  const file = base + ".reviews.json"
  writeFileSync(file, "{corrupt")
  assert.throws(() => f.memory("remember", { key: "other", text: "Another fact." }), /Invalid JSON/)
  assert.equal(readFileSync(file, "utf8"), "{corrupt")
  assert.equal(f.memory("list").head, result.head)
  writeFileSync(join(base + ".git", "refs", "heads", "main"), "1".repeat(40) + "\n")
  assert.match(f.prompt("authentication"), /memory could not be read/i)
  assert.throws(() => f.memory("forget", { key: lesson.key }), /Git operation failed/)
  assert.equal(readFileSync(file, "utf8"), "{corrupt")
})

test("escaped notes fit the hook budget as valid untrusted JSON without encoding partial items", (t) => {
  const f = project(t, { recall: { max_items: 5 } })
  for (let i = 0; i < 5; i++) {
    f.memory("remember", { key: "quoted-" + i, text: "Hydrangea " + i + String.raw` "\"`.repeat(220) })
  }
  const out = f.prompt("Hydrangea")
  const json = out.slice(out.indexOf("["))
  assert.ok(json.length <= 4800)
  assert.ok(JSON.parse(json).length > 0)
})

test("ordinary file lookups do not invalidate passing proof or count as a verification", (t) => {
  const f = project(t, { learning: "auto" })
  const lookup = () =>
    f.fire("PostToolUse", {
      tool_name: "Bash",
      tool_input: { command: "cat src/token.js" },
      tool_response: "export const version = 1",
    })
  f.prompt("Fix the login bug")
  f.editFile()
  lookup()
  assert.throws(() => f.memory("reflect", lesson, f.bound()), /verified/i)
  f.verify()
  lookup()
  assert.equal(f.memory("reflect", lesson, f.bound()).changed, true)
})

test("damaged memory metadata cannot leave a finished workflow armed for continuation", (t) => {
  const f = project(t, { learning: "auto", auto_identity: "git" })
  f.prompt("Finish one task")
  const ctx = f.bound()
  f.workflow("start", { nodes: [{ id: "a", prompt: "check the workflow" }] }, ctx)
  f.task("claim", {}, ctx)
  f.put("proof.txt", "checked")
  f.memory("remember", lesson)
  const file = join(f.data, "memory", f.ctx.project + ".identity")
  writeFileSync(file, "corrupt")
  const done = f.task(
    "complete",
    { id: "a", attempt: 1, evidence: "ran checks", artifacts: ["proof.txt"] },
    ctx,
  )
  assert.equal(done.status, "completed")
  assert.ok(!done.memory)
  assert.match(done.warning, /memory/i)
  const state = JSON.parse(readFileSync(join(f.data, "threads", f.ctx.session + ".json"), "utf8"))
  assert.deepEqual(state.active, [])
  assert.deepEqual(f.stop(), {})
  assert.equal(readFileSync(file, "utf8"), "corrupt")
})
