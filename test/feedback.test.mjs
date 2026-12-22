import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { promisify } from "node:util"
import { mkdirSync, readdirSync, readFileSync, statSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fixture, plugin } from "./fixture.mjs"
import { desktop, model, reader } from "./worker-fixture.mjs"
import { sessionContext, write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { observeTool } from "../plugins/oh-my-codex/lib/feedback-signals.mjs"

const report = {
  component: "omo_read",
  expected: "fresh-data",
  actual: "incorrect-result",
  impact: "blocked",
  confidence: "high",
  workaround: "shell",
  steps: ["read", "edit", "page"],
}
const path = "feedback/inbox.json"
const rows = (f) => JSON.parse(readFileSync(join(f.data, path), "utf8"))
function mcp(f, name, args, threadId = f.ctx.session) {
  const params = { _meta: { threadId }, name, arguments: args }
  const input = JSON.stringify({ jsonrpc: "2.0", method: "tools/call", id: 1, params }) + "\n"
  return JSON.parse(
    execFileSync(process.execPath, [join(plugin, "bin/server.mjs")], {
      input,
      cwd: f.home,
      timeout: 5000,
      env: { HOME: f.home, CODEX_HOME: join(f.home, ".codex"), PLUGIN_DATA: f.data },
    }),
  ).result
}
const start = (f, fields) => f.fire("UserPromptSubmit", { prompt: "PRIVATE change", model, ...fields })
const current = (f) => ({ ...sessionContext(f.data, f.ctx.session), home: f.home })

test("ordinary MCP leads share counts across projects without revealing reports to the sender", (t) => {
  const f = fixture(t)
  const other = join(f.temp, "PRIVATE app")
  mkdirSync(other)
  start(f, { model: "PRIVATE-provider" })
  const send = (thread, input) => {
    const result = mcp(f, "omo_feedback", input, thread)
    assert.ok(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  const first = send(f.ctx.session, report)
  assert.equal(rows(f)[0].model, "other")
  start(f, { session_id: "PRIVATE-thread", cwd: other })
  const second = send("PRIVATE-thread", { ...report, impact: "delay", workaround: "none", confidence: "low" })
  const [item] = rows(f)
  assert.deepEqual(first, { recorded: true, localOnly: true, id: item.id })
  assert.deepEqual(second, first)
  assert.equal(rows(f).length, 1)
  assert.equal(item.count, 2)
  assert.equal(item.model, model)
  assert.equal(item.version, JSON.parse(readFileSync(join(plugin, "plugin.json"))).version)
  for (const [k, v] of Object.entries(report)) assert.deepEqual(item[k], v)
  assert.doesNotMatch(JSON.stringify(item), /PRIVATE|thread-1/)
  assert.equal(statSync(join(f.data, path)).mode & 0o777, 0o600)
  for (const dir of [other, f.root]) assert.deepEqual(readdirSync(dir), [])
})

test("retry restores only this lead's original local report and never counts a resend", (t) => {
  const f = fixture(t)
  start(f)
  const { id } = JSON.parse(mcp(f, "omo_feedback", report).content[0].text)
  const retry = (prompt, fields) =>
    start(f, { prompt, ...fields }).hookSpecificOutput?.additionalContext ?? ""
  const command = "/bug retry " + id
  const other = { session_id: "other" }
  assert.match(retry(command, other), /no saved report/i)
  mcp(f, "omo_feedback", { ...report, impact: "critical", workaround: "manual" }, "other")
  const before = readFileSync(join(f.data, path))
  f.fire("SessionStart", { source: "compact" })
  for (const prefix of ["/bug", "/feedback"]) {
    const hint = retry(prefix + " retry " + id)
    assert.match(hint, /[Ss]aved local report.*check.*receipt.*permission/i)
    assert.ok(hint.includes('"workaround":"shell"'))
    assert.ok(hint.includes('"impact":"blocked"'))
    assert.doesNotMatch(hint, /critical|manual|PRIVATE|"count"|"model"|record the symptom/)
  }
  assert.deepEqual(readFileSync(join(f.data, path)), before)
  assert.match(retry("/bug retry INVALID"), /retry.*receipt/i)
  assert.doesNotMatch(retry("Explain " + command), /saved local report/i)
  assert.doesNotMatch(retry("Never run " + command), /saved local report/i)
  assert.doesNotMatch(retry(command + " then publish it"), /saved local report/i)
  retry("Do not record plugin feedback.")
  assert.doesNotMatch(retry(command), /saved local report/i)
  write(f.home, ".codex/oh-my-codex/settings.jsonc", { oh_my_codex: { feedback: false } })
  assert.match(retry(command, { turn_id: "changed" }), /disabled/i)
  assert.deepEqual(readFileSync(join(f.data, path)), before)
})

test("unbound, child, read-only and stale or vetoed callers cannot report", (t) => {
  const f = fixture(t)
  start(f)
  const stale = current(f)
  f.fire("SubagentStart", { agent_id: "child", agent_type: "default" })
  for (const id of ["child", "unknown"]) assert.ok(mcp(f, "omo_feedback", report, id).isError)
  for (const mode of ["read-only", "plan"]) {
    start(f, { permission_mode: mode, turn_id: mode })
    assert.ok(mcp(f, "omo_feedback", report).isError)
  }
  start(f, { turn_id: "fresh" })
  assert.throws(() => f.call("feedback", report, stale), /changed/)
  f.fire("Interrupt", { turn_id: "fresh" })
  assert.ok(mcp(f, "omo_feedback", report).isError)
  assert.ok(!readdirSync(f.data).includes("feedback"))
})

test("invalid inputs, private text, corrupt settings or personal opt-out never enter the inbox", (t) => {
  const f = fixture(t)
  start(f)
  for (const fields of [
    { actual: "PRIVATE" },
    { steps: ["read", "PRIVATE"] },
    { steps: [] },
    { steps: Array(9).fill("read") },
    { message: "PRIVATE" },
    { action: "publish" },
  ]) {
    const r = mcp(f, "omo_feedback", { ...report, ...fields })
    assert.ok(r.isError)
    assert.doesNotMatch(r.content[0].text, /PRIVATE/)
  }
  f.put(".oh-my-codex/settings.json", { oh_my_codex: { feedback: true } })
  for (const value of ["{", { oh_my_codex: { feedback: "false" } }, { oh_my_codex: { feedback: false } }]) {
    write(f.home, ".codex/oh-my-codex/settings.jsonc", value)
    assert.ok(mcp(f, "omo_feedback", report).isError)
    for (let i = 0; i < 3; i++) mcp(f, "omo_read", { path: "absent" })
    const text = f.fire("SessionStart", { model, source: "compact" }).hookSpecificOutput?.additionalContext
    assert.doesNotMatch(text ?? "", /omo_feedback/)
  }
  assert.ok(!readdirSync(f.data).includes("feedback"))
})

test("private prompts suppress manual and automatic reporting through steering and compaction", (t) => {
  const f = fixture(t)
  for (const prompt of ["Do not save anything.", "Don't record plugin feedback."]) {
    const turn_id = prompt.split(" ")[0]
    start(f, { prompt, turn_id })
    f.fire("SessionStart", { source: "compact", turn_id })
    start(f, { turn_id })
    assert.ok(mcp(f, "omo_feedback", report).isError)
    observeTool(current(f), { name: "omo_read" }, { ms: 5000 })
  }
  assert.ok(!readdirSync(f.data).includes("feedback"))
  start(f, { turn_id: "public" })
  assert.equal(f.call("feedback", report, current(f)).recorded, true)
})

test("competing CLI writers merge a symptom without lost occurrences", async (t) => {
  const f = fixture(t)
  const send = () =>
    promisify(execFile)(process.execPath, [join(plugin, "bin/omc.mjs"), "feedback", JSON.stringify(report)], {
      cwd: f.root,
      env: { HOME: f.home, PLUGIN_DATA: f.data },
      timeout: 5000,
    })
  const replies = await Promise.all(Array.from({ length: 4 }, send))
  assert.equal(new Set(replies.map((r) => JSON.parse(r.stdout).id)).size, 1)
  assert.deepEqual(
    rows(f).map((r) => r.count),
    [4],
  )
})

test("linked or corrupt private data survives intact and cannot turn an observation into a tool failure", (t) => {
  const f = fixture(t)
  start(f)
  const bad = [{ unexpected: "PRIVATE" }]
  write(f.data, path, bad)
  assert.throws(() => f.call("feedback", report), /Invalid feedback/)
  for (let i = 0; i < 3; i++) {
    assert.match(mcp(f, "omo_read", { path: "absent" }).content[0].text, /existing regular/)
  }
  assert.deepEqual(rows(f), bad)
  const g = fixture(t)
  symlinkSync(g.root, join(g.data, "feedback"))
  assert.throws(() => g.call("feedback", report), /symlink/)
  assert.deepEqual(readdirSync(g.root), [])
})

test("retries are turn-local, reset on success, and separate stale revisions from identical errors", (t) => {
  const f = fixture(t)
  start(f)
  const read = (args) => mcp(f, "omo_read", args)
  const missing = { path: "PRIVATE" }
  const file = { path: "sample.txt" }
  f.put(file.path, "first\nsecond\n")
  read(missing)
  read(missing)
  start(f, { turn_id: "second" })
  read(missing)
  const page = JSON.parse(read({ ...file, limit: 1 }).content[0].text)
  read(missing)
  read(missing)
  assert.ok(!readdirSync(f.data).includes("feedback"))
  read(missing)
  read(missing)
  f.put(file.path, "new\nmore\n")
  for (let i = 0; i < 3; i++) {
    const result = read({ files: [file, { ...file, revision: page.revision, offset: page.nextOffset }] })
    assert.match(result.content[0].text, /Stale file/)
  }
  assert.deepEqual(
    rows(f).map((r) => [r.actual, r.count, r.source]),
    [
      ["repeated-error", 1, "runtime"],
      ["stale-retry", 1, "runtime"],
    ],
  )
  assert.doesNotMatch(JSON.stringify(rows(f)), /PRIVATE|sample|Stale file/)
})

test("two failed reads followed by corresponding shell reads trigger a workaround, other commands do not", (t) => {
  const f = fixture(t)
  start(f)
  const shell = (command) =>
    f.fire("PostToolUse", { tool_name: "Bash", tool_input: { command }, tool_response: { exit_code: 0 } })
  for (const name of ["PRIVATE-alpha", "PRIVATE-beta"]) {
    mcp(f, "omo_read", { path: name })
    shell("cat unrelated")
    shell("echo cat " + name)
    shell("cat " + name)
    shell("cat " + name)
  }
  assert.deepEqual(
    rows(f).map((r) => [r.actual, r.workaround, r.count]),
    [["shell-fallback", "shell", 1]],
  )
})

test("a slow operation crosses the threshold at five seconds and an intentional wait is excluded", (t) => {
  const f = fixture(t)
  start(f)
  const observe = (ms, detail) =>
    observeTool(current(f), { name: "omo_status", arguments: { detail } }, { ms })
  observe(4999, "overview")
  observe(12_000, "wait")
  observe(5000, "overview")
  assert.deepEqual(
    rows(f).map((r) => [r.actual, r.component, r.count]),
    [["slow", "omo_status", 1]],
  )
})

test("a confirmed worker stopping with no result is reported once, never for a denial or normal answer", (t) => {
  const f = desktop(t)
  for (const [suffix, reply] of [
    ["ok", { last_assistant_message: "Done" }],
    ["veto", { denied: true }],
    ["empty", {}],
  ]) {
    const name = reader + suffix
    f.post(f.pre(name))
    f.start(name, suffix)
    f.fire("SubagentStop", { agent_id: suffix, ...reply })
    f.fire("SubagentStop", { agent_id: suffix })
  }
  assert.deepEqual(
    rows(f).map((r) => [r.actual, r.count]),
    [["missing-result", 1]],
  )
})

test("stalled reminders stay bounded while two repeated identical stops record one incident", (t) => {
  const f = fixture(t)
  start(f)
  f.workflow("start", { nodes: [{ id: "a", prompt: "PRIVATE task" }] }, current(f))
  const stop = () => f.fire("Stop", { last_assistant_message: "Finished." })
  assert.equal(stop().decision, "block")
  assert.deepEqual(stop(), {})
  assert.ok(!readdirSync(f.data).includes("feedback"))
  assert.deepEqual(stop(), {})
  assert.deepEqual(stop(), {})
  assert.deepEqual(
    rows(f).map((r) => [r.actual, r.count]),
    [["no-progress", 1]],
  )
})
