import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { mkdirSync, rmdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { once } from "node:events"
import { setTimeout as delay } from "node:timers/promises"
import { fixture, cli, plugin } from "./fixture.mjs"
import { desktop, executor } from "./worker-fixture.mjs"
import {
  interruptFile,
  json,
  sessionFile,
  sessionContext,
  write,
} from "../plugins/oh-my-codex/lib/storage.mjs"

const prefs = (f, settings) => write(f.home, ".codex/oh-my-codex/settings.json", { oh_my_codex: settings })
const data = (f) => json(f.data, sessionFile(f.ctx.session))
const view = (f) => f.call("status", { detail: "overview" })
const start = (f) => f.fire("UserPromptSubmit", { prompt: "Check my ledger" })
const usage = {
  status: "completed",
  token_usage: { input_tokens: 4, output_tokens: 8, total_tokens: 12, unexpected: "DO_NOT_KEEP" },
  error: "PRIVATE",
}
test("local event totals require personal opt-in and never collect arguments or model errors", (t) => {
  const f = fixture(t)
  f.put(".oh-my-codex/settings.json", { oh_my_codex: { activity: true } })
  start(f)
  assert.deepEqual(f.fire("PostModelRequest", usage), {})
  assert.equal(data(f).activity, undefined)
  prefs(f, { activity: true })
  start(f)
  f.fire("PreToolUse", { tool_name: "Bash", tool_input: { command: "echo PRIVATE" } })
  f.fire("PostToolUse", { tool_name: "Bash", tool_response: { exit_code: 1 } })
  f.fire("PostModelRequest", usage)
  f.fire("PostModelRequest", { status: "failed", error: "PRIVATE" })
  f.fire("PostModelRequest", { status: "cancelled" })
  f.fire("PostModelRequest", { ...usage, turn_id: "old" })
  f.fire("PostModelRequest", { ...usage, agent_id: "x" })
  const a = view(f).activity
  assert.equal(a.models.completed, 1)
  assert.equal(a.models.failed, 1)
  assert.equal(a.models.cancelled, 1)
  assert.equal(a.events.PostToolUse, 1)
  assert.equal(a.tokens.total_tokens, 12)
  assert.doesNotMatch(JSON.stringify(a), /PRIVATE|DO_NOT_KEEP|command|Bash/)
  assert.throws(() => f.call("status", { detail: "overview" }, { child: true }), /worker/i)
  prefs(f, { activity: false })
  assert.equal(view(f).activity, undefined)
  start(f)
  assert.equal(data(f).activity, undefined)
})
test("overview displays only owned work, and dashboard renders a plain-text view through the CLI", (t) => {
  const f = fixture(t)
  f.workflow("start", {
    nodes: [
      { id: "docs", prompt: "PRIVATE", writes: ["PRIVATE"] },
      { id: "test", dependsOn: ["docs"], prompt: "more" },
    ],
  })
  f.workflow("start", { key: "elsewhere", nodes: [{ id: "foreign", prompt: "no" }] }, { session: "other" })
  const snap = view(f)
  assert.deepEqual(
    snap.runs.map((r) => r.key),
    ["work"],
  )
  assert.equal(snap.runs[0].next.id, "docs")
  assert.doesNotMatch(JSON.stringify(snap), /PRIVATE|foreign|elsewhere/)
  assert.throws(() => f.call("status", { key: "elsewhere", detail: "overview" }), /owned|unavailable/i)
  f.task("claim", { id: "docs" })
  f.task("complete", { id: "docs", attempt: 1, evidence: "PRIVATE" })
  assert.equal(view(f).runs[0].next.id, "test")
  const out = execFileSync(process.execPath, [cli, "dashboard", "work"], {
    cwd: f.root,
    env: { HOME: f.home, PLUGIN_DATA: f.data, CODEX_THREAD_ID: f.ctx.session },
    encoding: "utf8",
  })
  assert.match(out, /work.*1\/2.*test/)
  assert.doesNotMatch(out, /PRIVATE|foreign/)
  f.workflow("pause")
  assert.match(view(f).runs[0].next.hold, /paused/)
})
test("session end withholds access without inventing a worker stop, and fresh input restores the checkpoint", (t) => {
  const f = fixture(t)
  prefs(f, { activity: true })
  start(f)
  const live = sessionContext(f.data, f.ctx.session)
  f.workflow("start", { nodes: [{ id: "item", prompt: "PRIVATE" }] }, live)
  f.task("claim", { id: "item" }, live)
  f.fire("SessionEnd", { turn_id: "wrong" })
  assert(!sessionContext(f.data, f.ctx.session).interrupted)
  assert.deepEqual(f.fire("SessionEnd", { reason: "other", turn_id: undefined }), {})
  assert.equal(sessionContext(f.data, f.ctx.session).interrupted, true)
  assert.throws(
    () => f.task("complete", { id: "item", attempt: 1, evidence: "done" }, live),
    /interrupt|veto/i,
  )
  assert.equal(f.status().counts.running, 1)
  assert.deepEqual(f.fire("SessionEnd", { reason: "other", turn_id: undefined }), {})
  assert.equal(data(f).activity.events.SessionEnd, 1)
  const awake = f.fire("SessionStart", { source: "resume", turn_id: undefined })
  assert.match(awake.hookSpecificOutput.additionalContext, /item attempt 1/)
  f.fire("UserPromptSubmit", { prompt: "Inspect it", turn_id: "two" })
  assert(!sessionContext(f.data, f.ctx.session).interrupted)
})

test("replayed or unidentified input cannot reopen a closed turn or count a second close", (t) => {
  const f = fixture(t)
  prefs(f, { activity: true })
  f.fire("UserPromptSubmit", { prompt: "Ignore this input", turn_id: { invalid: true } })
  assert.equal(data(f), null)
  start(f)
  f.fire("SessionEnd")
  for (const turn_id of [f.input.turn_id, undefined, "", null, "   ", 7]) {
    f.fire("UserPromptSubmit", { prompt: "Check my ledger", turn_id })
    assert.ok(sessionContext(f.data, f.ctx.session).interrupted)
    f.fire("SessionEnd", { turn_id: undefined })
    assert.equal(view(f).activity.events.SessionEnd, 1)
    f.fire("SessionStart", { source: "resume", turn_id: undefined })
  }
  assert.equal(view(f).activity.events.UserPromptSubmit, 1)
  f.fire("UserPromptSubmit", { prompt: "Check my ledger", turn_id: "new" })
  assert(!sessionContext(f.data, f.ctx.session).interrupted)
  f.fire("SessionEnd", { turn_id: "new" })
  assert.equal(view(f).activity.events.SessionEnd, 2)
})

test("input without a turn id cannot lift an interruption or a host veto", (t) => {
  for (const [hook, field] of [
    ["Stop", "hostVeto"],
    ["Interrupt", "interrupted"],
  ]) {
    const f = fixture(t)
    start(f)
    f.fire(hook, { denied: true })
    f.fire("UserPromptSubmit", { prompt: "Continue", turn_id: undefined })
    assert.ok(sessionContext(f.data, f.ctx.session)[field])
    f.fire("UserPromptSubmit", { prompt: "Continue", turn_id: "new" })
    assert(!sessionContext(f.data, f.ctx.session)[field])
  }
})

test("delivery failures suggest a separate architect only on unambiguous technical failure", (t) => {
  const failed = { isError: true, code: "server_overloaded" }
  for (const [response, enabled] of [
    [failed, true],
    [{ isError: true, code: "permission_denied" }, true],
    [{ isError: true, message: "server_overloaded" }, true],
    [failed, false],
  ]) {
    const f = desktop(t)
    prefs(f, { fallback: enabled })
    const call = f.pre(executor)
    const outcome = f.post(call, response)
    const text = outcome.hookSpecificOutput?.additionalContext
    if (response === failed && enabled) {
      assert.match(text, /technical launch failure/)
      assert.match(text, /architect/)
      assert.doesNotMatch(text, /retry with inspection/)
    } else assert(!text)
    assert.deepEqual(f.post(call, response), {})
    assert.equal(f.bound().dispatches.length, 1)
  }
})
test("progress after a local task is bounded, deduplicated and disabled on request", (t) => {
  const f = desktop(t)
  f.workflow("start", { nodes: [{ id: "check", prompt: "PRIVATE" }] }, f.bound())
  const update = () =>
    f.fire("PostToolUse", { tool_name: "mcp__oh_my_codex__omo_workflow", tool_response: { ok: true } })
  const line = update().hookSpecificOutput.additionalContext
  assert.match(line, /0\/1 complete.*check/)
  assert.doesNotMatch(line, /PRIVATE/)
  assert.deepEqual(update(), {})
  f.task("claim", { id: "check" }, f.bound())
  assert.match(update().hookSpecificOutput.additionalContext, /1 running/)
  prefs(f, { progress: false })
  f.workflow("pause", {}, f.bound())
  assert.deepEqual(update(), {})
})
test("shutdown revokes the child binding and preserves outstanding work for the next lead", (t) => {
  const f = desktop(t)
  f.workflow("start", { nodes: [{ id: "check", prompt: "Inspect", writes: ["data.txt"] }] }, f.bound())
  const job = f.task("claim", {}, f.bound()).assignments[0].spawn
  const launch = f.pre(job.task_name, job)
  f.post(launch)
  f.start(job.task_name, "editor")
  assert(sessionContext(f.data, "editor").child)
  f.fire("SessionEnd", { turn_id: undefined, reason: "other" })
  assert.throws(() => sessionContext(f.data, "editor"), /binding/)
  const result = f.status({ id: "check" })
  assert.equal(result.task.status, "running")
  assert(result.task.launch.revoked)
  assert(!result.task.launch.terminal)
  assert.equal(f.edit("editor", "data.txt"), "deny")
})
test("settings reload informs the lead once and can withdraw a pending dispatch", (t) => {
  const f = desktop(t)
  const launch = f.pre(executor)
  f.post(launch)
  prefs(f, { tasks: false })
  assert.doesNotMatch(f.start(executor, "late"), /omo-role|<omo.*preset/)
  assert(!f.bound().dispatches.at(-1).confirmed)
  assert.equal(f.pre("omo_explore__quick__paths").result?.permissionDecision, "deny")
  const prompt = { turn_id: "another", prompt: "Inspect the results" }
  assert.match(
    f.fire("UserPromptSubmit", prompt).hookSpecificOutput.additionalContext,
    /configuration changed/,
  )
  assert.doesNotMatch(
    f.fire("UserPromptSubmit", prompt).hookSpecificOutput?.additionalContext ?? "",
    /configuration changed/,
  )
})

test("two SessionEnd processes waiting on the same thread close it exactly once", async (t) => {
  const f = fixture(t)
  prefs(f, { activity: true })
  start(f)
  const file = join(f.data, interruptFile(data(f))),
    lock = join(f.data, sessionFile(f.ctx.session) + ".lock")
  const hooks = []
  mkdirSync(lock)
  try {
    for (let i = 0; i < 2; i++) {
      const previous = statSync(file, { throwIfNoEntry: false })?.ino
      const c = spawn(process.execPath, [join(plugin, "bin/hook.mjs")], {
        cwd: f.root,
        env: { HOME: f.home, PATH: "", PLUGIN_ROOT: plugin, PLUGIN_DATA: f.data },
      })
      hooks.push(once(c, "close"))
      c.stdin.end(JSON.stringify({ ...f.input, hook_event_name: "SessionEnd", reason: "other" }))
      const until = performance.now() + 1700
      while (!statSync(file, { throwIfNoEntry: false })?.ino || statSync(file).ino === previous) {
        assert(performance.now() < until, "second shutdown did not reach the thread lock")
        await delay(5)
      }
    }
  } finally {
    rmdirSync(lock)
  }
  for (const [code] of await Promise.all(hooks)) assert.equal(code, 0)
  assert.equal(data(f).activity.events.SessionEnd, 1)
  assert(sessionContext(f.data, f.ctx.session).interrupted)
})
