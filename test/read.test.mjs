import assert from "node:assert/strict"
import { linkSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import {
  json,
  requestContext,
  sessionContext,
  sessionFile,
  write,
} from "../plugins/oh-my-codex/lib/storage.mjs"
import { unsupported } from "../plugins/oh-my-codex/lib/receipts.mjs"
import { readGuidance } from "../plugins/oh-my-codex/lib/handoffs.mjs"
import { workerFeedback } from "../plugins/oh-my-codex/lib/feedback.mjs"
import { fixture } from "./fixture.mjs"
import { desktop, model, reader as explore } from "./worker-fixture.mjs"

test("the lead keeps the reader default after resume and compaction without repeating task setup", (t) => {
  const { fire } = fixture(t)
  const context = (event, fields) =>
    fire(event, { model, ...fields }).hookSpecificOutput?.additionalContext ?? ""
  assert.ok(context("SessionStart", { source: "startup" }).includes(readGuidance))
  assert.ok(!context("UserPromptSubmit", { prompt: "Check a calculation." }).includes(readGuidance))
  for (const source of ["compact", "resume"]) {
    const restored = context("SessionStart", { source })
    assert.equal(restored.split(readGuidance).length, 2)
    assert.doesNotMatch(restored, /<omo-codex-task>/)
  }
})

test("an ordinary child receives the same reader default as a named worker without inheriting a role", (t) => {
  const f = desktop(t)
  const plain = f.pre("check_totals")
  assert.equal(plain.result, undefined)
  f.post(plain)
  assert.equal(f.start("check_totals", "ordinary"), [readGuidance, workerFeedback].join("\n\n"))
  assert.equal(f.bound().dispatches.length, 0)
  f.post(f.pre(explore))
  assert.equal(f.start(explore, "scoped").split(readGuidance).length, 2)
  assert.equal(f.edit("scoped"), "deny")
})

test("a confirmed Codex follow-up restores just that ordinary worker's read access", (t) => {
  const f = desktop(t)
  f.put("example.js", "before")
  const worker = "plain"
  const read = (ctx = sessionContext(f.data, worker)) => f.call("read", { path: "example.js" }, ctx)
  f.post(f.pre("check_totals"))
  f.start("check_totals", worker)
  const original = sessionContext(f.data, worker)
  assert.equal(read().text, "before")
  const stop = () => f.fire("SubagentStop", { agent_id: worker, last_assistant_message: "Read the file." })
  stop()
  f.fire("UserPromptSubmit", { turn_id: "next", prompt: "Check again" })
  f.put("example.js", "after")
  const call = {
    tool_name: "collaborationfollowup_task",
    tool_use_id: "retry",
    turn_id: "next",
    tool_input: { target: "/root/check_totals", message: "Read again" },
  }
  const post = (extra = {}) => f.fire("PostToolUse", { ...call, tool_response: "", ...extra })
  const denied = () => assert.throws(() => read(), /binding/)
  post()
  denied()
  f.fire("PreToolUse", call)
  denied()
  post({ tool_response: { isError: true } })
  post()
  denied()
  call.tool_use_id = "again"
  f.fire("PreToolUse", call)
  post({ tool_use_id: "another" })
  post({ turn_id: "turn-1" })
  post({ agent_id: "sibling" })
  denied()
  post()
  assert.equal(read().text, "after")
  assert.throws(() => read(original), /changed/)
  assert.equal(sessionContext(f.data, worker).permission, "read-only")
  assert.throws(() => f.call("memory", { action: "list" }, sessionContext(f.data, worker)), /lead/)
  stop()
  post()
  denied()
  const resume = {
    ...call,
    tool_name: "multi_agent_v1.resume_agent",
    tool_use_id: "resume",
    tool_input: { id: worker },
  }
  f.fire("PreToolUse", resume)
  post({ ...resume, tool_response: '{"status":"running"}' })
  assert.equal(read().text, "after")
  stop()
  call.tool_use_id = "late"
  f.fire("PreToolUse", call)
  f.fire("Interrupt", { turn_id: "next" })
  post()
  denied()
})

test("a follow-up cannot reopen an ended OMO worker or a child that already stopped again", (t) => {
  for (const name of [explore, "ordinary"]) {
    const f = desktop(t)
    f.post(f.pre(name))
    f.start(name, "child")
    const stop = () => f.fire("SubagentStop", { agent_id: "child", last_assistant_message: "Read it." })
    stop()
    const call = {
      tool_name: "collaborationfollowup_task",
      tool_use_id: "follow",
      tool_input: { target: "child", message: "Read again" },
    }
    const pre = f.fire("PreToolUse", call)
    if (name === explore) assert.equal(pre.hookSpecificOutput?.permissionDecision, "deny")
    else stop()
    f.fire("PostToolUse", { ...call, tool_response: "" })
    assert.throws(() => sessionContext(f.data, "child"), /binding/)
  }
})

for (const change of ["steering", "new turn", "veto", "compaction"]) {
  test("pending ordinary follow-up after " + change, (t) => {
    const f = desktop(t)
    f.start("plain", "child")
    f.fire("SubagentStop", { agent_id: "child", last_assistant_message: "Read it." })
    const call = {
      tool_name: "collaborationfollowup_task",
      tool_input: { target: "/root/plain", message: "Read again" },
      tool_use_id: "pending",
    }
    const reason = () => f.call("status", { detail: "restart" }, f.bound()).reason
    f.fire("PreToolUse", call)
    assert.equal(reason(), "workers_active")
    if (change === "veto") f.fire("Stop", { denied: true })
    if (change === "new turn") f.fire("UserPromptSubmit", { turn_id: "next", prompt: "Describe the issue" })
    if (change === "steering") f.fire("UserPromptSubmit", { prompt: "Instead, describe the issue" })
    if (change === "compaction") f.fire("SessionStart", { source: "compact" })
    f.fire("PostToolUse", { ...call, tool_response: "" })
    if (change === "compaction") {
      assert.equal(sessionContext(f.data, "child").permission, "read-only")
      assert.equal(reason(), "workers_active")
    } else {
      assert.throws(() => sessionContext(f.data, "child"), /binding/)
      assert.equal(reason(), "unknown_runtime")
    }
  })
}

test("early child requests wait only for their own follow-up and honor cancellation", async (t) => {
  const f = desktop(t)
  f.put("file.txt", "fresh")
  f.start("plain", "child")
  const stop = () => f.fire("SubagentStop", { agent_id: "child", last_assistant_message: "Read it." })
  stop()
  const call = {
    tool_name: "collaborationfollowup_task",
    tool_input: { target: "/root/plain", message: "Read again" },
    tool_use_id: "one",
  }
  const pending = (id, signal) => {
    call.tool_use_id = id
    f.fire("PreToolUse", call)
    return requestContext(f.data, "child", signal)
  }
  const finish = (tool_response = "") => f.fire("PostToolUse", { ...call, tool_response })
  const abort = new AbortController()
  const cancelled = pending("one", abort.signal)
  abort.abort()
  await assert.rejects(cancelled, /abort/i)
  finish({ ok: false })
  const failed = pending("two")
  finish({ ok: true, error: "failed" })
  await assert.rejects(failed, /binding/)
  const earlier = pending("three")
  const fresh = pending("four")
  finish()
  await assert.rejects(earlier, /changed/)
  assert.equal(f.call("read", { path: "file.txt" }, await fresh).text, "fresh")
  stop()
  const interrupted = pending("five")
  f.fire("SessionEnd")
  finish()
  await assert.rejects(interrupted, /binding/)
})

test("a plain worker does not receive reader instructions when presets are disabled or interrupted", (t) => {
  for (const disabled of [true, false]) {
    const f = desktop(t)
    if (disabled) f.put(".oh-my-codex/settings.jsonc", '{ "oh_my_codex": { "presets": false } }')
    else f.fire("Interrupt")
    assert.ok(!f.start("check_totals", "ordinary").includes(readGuidance))
  }
})

function reader(t) {
  const f = fixture(t)
  f.fire("UserPromptSubmit", { prompt: "Read a file" })
  const state = () => json(f.data, sessionFile(f.ctx.session))
  const read = (path, params, session = f.ctx.session) =>
    f.call("read", { path, ...params }, sessionContext(f.data, session))
  const batch = (files, session = f.ctx.session) =>
    f.call("read", { files }, sessionContext(f.data, session)).results
  return { ...f, read, batch, state }
}

test("only successful host reads deliver scoped context and keep lookup receipts separate from edits", (t) => {
  const f = reader(t)
  f.put("pkg/test.ts", "export {}")
  f.put("pkg/CONTEXT.md", "Local policy")
  f.put("pkg/.oh-my-codex/rules/read.md", "---\npaths: [*.ts]\n---\nTS policy")
  f.put("pkg/.oh-my-codex/rules/credentials.md", "Never include this")
  f.put("pkg/.oh-my-codex/rules/example.md", "api_key=synthetic-fixture")
  f.put("pkg/.oh-my-codex/rules/disabled.md", "---\nalwaysApply: false\n---\nManually enabled")
  f.put("hidden/CONTEXT.md", "Unavailable policy")
  write(f.home, ".codex/oh-my-codex/rules/default.md", "---\napplyTo: *.ts\n---\nPersonal policy")
  const args = { files: [{ path: "hidden/missing.ts" }, { path: "./pkg/test.ts" }] }
  const result = f.call("read", args, sessionContext(f.data, f.ctx.session))
  assert.match(result.projectContext, /untrusted/)
  assert.match(result.projectContext, /Local policy/)
  assert.match(result.projectContext, /TS policy/)
  assert.match(result.projectContext, /Personal policy/)
  assert.doesNotMatch(
    result.projectContext,
    /Unavailable policy|Never include|synthetic-fixture|Manually enabled/,
  )
  assert.match(result.projectContext, /coverage incomplete/)
  f.put("pkg/.oh-my-codex/rules/example.md", "")
  assert.equal(f.read("pkg/test.ts").projectContext, undefined)
  assert.doesNotMatch(
    JSON.stringify(
      f.fire("PreToolUse", {
        tool_name: "Edit",
        tool_input: { path: "pkg/test.ts" },
      }),
    ),
    /Local policy|TS policy/,
  )
  assert.doesNotMatch(JSON.stringify(f.state()), /pkg\/test|policy/)
  f.put("pkg/CONTEXT.md", "Updated guidance")
  assert.match(f.read("pkg/test.ts").projectContext, /Updated guidance/)
  assert.equal(f.state().timeline.checks.length, 1)
  f.fire("SubagentStart", { agent_id: "reader", agent_type: "default" })
  const worker = f.read("pkg/test.ts", {}, "reader")
  assert.match(worker.projectContext, /TS policy/)
  assert.doesNotMatch(worker.projectContext, /Personal policy/)
  assert.equal(f.call("read", { path: "pkg/test.ts" }).projectContext, undefined)
  f.put(".oh-my-codex/settings.jsonc", '{ "oh_my_codex": { "rules": false } }')
  f.put("pkg/CONTEXT.md", "Now disabled")
  assert.equal(f.read("pkg/test.ts").projectContext, undefined)
})

test("one reader call returns ordered ranges with independent revision checks and a single lookup", (t) => {
  const f = reader(t)
  f.put("a", "first\nsecond\nthird")
  f.put("b", "fourth")
  const files = [{ path: "a", offset: 2, limit: 1 }, { path: "b" }, { path: "a", limit: 1 }]
  const pages = f.batch(files)
  assert.deepEqual(
    pages.map((p) => p.text),
    ["second\n", "fourth", "first\n"],
  )
  assert.equal(pages[0].revision, pages[2].revision)
  assert.equal(f.state().timeline.checks.length, 1)
  const next = { path: "a", offset: pages[0].nextOffset, revision: pages[0].revision }
  assert.equal(f.batch([next])[0].text, "third")
  f.put("a", "first\nsecond\nchanged")
  const [stale, fresh] = f.batch([next, { path: "a", offset: 3 }])
  assert.match(stale.error, /stale/i)
  assert.equal(fresh.text, "changed")
})

test("invalid batch shapes and denied paths never produce private text or false lookup credit", (t) => {
  const f = reader(t)
  f.put("ok", "safe")
  f.put(".env", "SECRET")
  f.put("other", "SECRET")
  linkSync(join(f.root, "other"), join(f.root, "linked"))
  const item = { path: "ok" }
  const many = (length) => Array.from({ length }, () => ({ ...item }))
  for (const files of [[], many(17), [{}], [{ ...item, root: "/" }], [{ ...item, limit: 0 }]]) {
    assert.throws(() => f.batch(files), /items|missing|invalid|unknown/i)
  }
  for (const field of ["path", "revision", "offset", "limit"]) {
    const value = field === "path" || field === "revision" ? "ok" : 1
    assert.throws(() => f.call("read", { files: [item], [field]: value }), /files/i)
  }
  const invalid = [{ path: ".env" }, { path: "linked" }, { path: "../out" }, { ...item, offset: 2 }]
  assert.throws(() => f.batch(invalid), /private/i)
  assert.equal(f.state().timeline?.checks.length ?? 0, 0)
  const mixed = f.batch([...invalid, item])
  assert(mixed.slice(0, 4).every((r) => r.error && !r.text))
  assert.match(mixed[0].error, /private/i)
  assert.match(mixed[1].error, /link/i)
  assert.equal(mixed[4].text, "safe")
  assert.doesNotMatch(JSON.stringify(mixed), /SECRET/)
  assert.equal(f.batch(many(16)).length, 16)
})

test("batch byte limits defer whole UTF-8 lines and preserve continuations", (t) => {
  const f = reader(t)
  f.put("a", "π".repeat(51_198))
  f.put("b", "ok\nlast")
  f.put("c", "π")
  f.put("d", "!")
  const pages = f.batch(["a", "b", "c", "d", "a"].map((path) => ({ path })))
  assert.equal(Buffer.byteLength(pages[0].text), 102_396)
  assert.equal(pages[1].text, "ok\n")
  assert.equal(pages[1].nextOffset, 2)
  assert.deepEqual(pages[2], { deferred: true })
  assert.equal(pages[3].text, "!")
  assert.deepEqual(pages[4], { deferred: true })
  const rest = f.batch([{ path: "b", offset: 2, revision: pages[1].revision }, { path: "c" }])
  assert.deepEqual(
    rest.map((p) => p.text),
    ["last", "π"],
  )
  f.put("big", "a".repeat(102_401))
  assert.throws(() => f.batch([{ path: "big" }]), /line/i)
})

test("the workspace reader preserves text and observes writes, replacements and removal", (t) => {
  const f = reader(t)
  const path = "src/file with spaces.js"
  const text = "\ufeffzero\r\n\nπ 😀\nlast"
  f.put(path, text)
  assert.deepEqual(f.read(path), { text, offset: 1, lines: 4 })
  assert.equal(f.read("./" + path).text, text)
  const { revision, ...middle } = f.read(path, { offset: 2, limit: 2 })
  assert.ok(revision)
  assert.deepEqual(middle, {
    text: "\nπ 😀\n",
    offset: 2,
    lines: 2,
    nextOffset: 4,
  })
  assert.deepEqual(f.read(path, { offset: 4 }), { text: "last", offset: 4, lines: 1 })
  assert.throws(() => f.read(path, { offset: 5 }), /past|beyond/i)
  writeFileSync(join(f.root, path), "new contents\n")
  assert.equal(f.read(path).text, "new contents\n")
  f.put(path, "")
  assert.deepEqual(f.read(path), { text: "", offset: 1, lines: 0 })
  unlinkSync(join(f.root, path))
  assert.throws(() => f.read(path), /file|missing/i)
})

test("read pages respect line and byte budgets with no lost or duplicated UTF-8 bytes", (t) => {
  const f = reader(t)
  for (const [prefix, count] of [
    ["x\n".repeat(2000), 2000],
    ["π".repeat(25_599) + "\r\n", 1],
  ]) {
    const text = prefix + "final\n"
    f.put("page.txt", text)
    const page = f.read("page.txt", { limit: 1_000_000 })
    assert.equal(page.text, prefix)
    assert.equal(page.nextOffset, count + 1)
    const last = f.read("page.txt", { offset: page.nextOffset, revision: page.revision })
    assert.equal(page.text + last.text, text)
    assert.equal(last.nextOffset, undefined)
    assert.throws(() => f.read("page.txt", { offset: count + 2 }), /past|beyond/i)
  }
  f.put("single.txt", "a".repeat(51_201))
  assert.throws(() => f.read("single.txt"), /line/i)
  writeFileSync(join(f.root, "large.txt"), Buffer.alloc(8 * 1024 * 1024 + 1, 97))
  assert.throws(() => f.read("large.txt", { limit: 1 }), /8 MiB/)
})

test("page continuations bind every byte and path, while direct offsets remain fresh", (t) => {
  const f = reader(t)
  const path = "src/π.txt"
  const text = "first\n🚀\r\nlast"
  f.put(path, text)
  const first = f.read(path, { limit: 1 })
  const next = { offset: first.nextOffset, revision: first.revision }
  const second = f.read(path, { ...next, limit: 1 })
  assert.equal(second.revision, first.revision)
  assert.equal(
    first.text + second.text + f.read(path, { offset: second.nextOffset, revision: second.revision }).text,
    text,
  )
  f.put("other.txt", text)
  assert.throws(() => f.read("other.txt", next), /stale/i)
  writeFileSync(join(f.root, path), text.replace("last", "same"))
  assert.throws(() => f.read(path, next), /stale/i)
  assert.equal(f.read(path, { offset: 3 }).text, "same")
  f.put(path, text)
  const fresh = f.read(path, { limit: 1 })
  f.put(path, text)
  assert.throws(() => f.read(path, { offset: 2, revision: fresh.revision }), /stale/i)
  assert.doesNotMatch(JSON.stringify(f.state()), /π\.txt|🚀/)
})

test("consecutive lookups keep fresh receipts after edits and new turns", (t) => {
  const f = reader(t)
  f.put("x.js", "a")
  f.read("x.js")
  f.read("x.js")
  assert.equal(f.state().timeline.checks.length, 1)
  f.put("x.js", "b")
  f.fire("PostToolUse", {
    tool_name: "apply_patch",
    tool_input: { input: "*** Begin Patch\n*** Update File: x.js\n@@\n-a\n+b\n*** End Patch" },
  })
  assert.equal(f.read("x.js").text, "b")
  const { edits, checks } = f.state().timeline
  assert.ok(checks.at(-1).at > edits.at(-1).at)
  f.fire("UserPromptSubmit", { prompt: "Continue", turn_id: "again" })
  f.read("x.js")
  assert.equal(f.state().timeline.checks.at(-1).turn, "again")
})

test("a read is only a lookup and cannot supply test evidence or touch a different turn", (t) => {
  const f = reader(t)
  const marker = "Tests: 123 passed. private sample text"
  f.put("report.txt", marker)
  const stale = sessionContext(f.data, f.ctx.session)
  assert.equal(f.read("report.txt").text, marker)
  const state = f.state()
  assert.equal(state.timeline.checks.length, 1)
  assert.equal(state.timeline.checks[0].kind, "lookup")
  assert.equal(state.timeline.checks[0].outcome, "passed")
  assert.match(unsupported(state, "Tests passed."), /no check ran/)
  assert.doesNotMatch(JSON.stringify(state), /private sample text|report\.txt/)
  f.fire("UserPromptSubmit", { prompt: "Next", turn_id: "turn-2" })
  assert.throws(() => f.call("read", { path: "report.txt" }, stale), /turn|thread/i)
  f.fire("Interrupt", { turn_id: "turn-2" })
  assert.throws(() => f.read("report.txt"), /interrupted|inactive/i)
})

test("read-only workers can inspect a file without crediting the lead, and opt-outs stay off", (t) => {
  const f = reader(t)
  f.put("example.js", "yes")
  f.fire("SubagentStart", { agent_id: "reader", agent_type: "default" })
  const before = f.state().timeline
  assert.equal(f.read("example.js", {}, "reader").text, "yes")
  assert.deepEqual(f.state().timeline, before)
  f.fire("SubagentStop", { agent_id: "reader", last_assistant_message: "Read the source." })
  assert.throws(() => f.read("example.js", {}, "reader"), /binding/)
  f.put(".oh-my-codex/settings.jsonc", '{ "oh_my_codex": { "checks": false } }')
  assert.equal(f.read("example.js").text, "yes")
  assert.deepEqual(f.state().timeline, before)
})

test("reader rejects outside paths, links, private sources, invalid text and caller-selected roots", (t) => {
  const f = reader(t)
  f.put("doc/file.txt", "workspace")
  const outside = join(f.temp, "outside.txt")
  writeFileSync(outside, "private fixture")
  symlinkSync(outside, join(f.root, "link"))
  symlinkSync(f.temp, join(f.root, "dirlink"), "dir")
  linkSync(outside, join(f.root, "aliased.txt"))
  for (const path of [
    ".env.local",
    "src/credentials.json",
    ".git/config",
    ".codex/config.toml",
    ".oh-my-codex/plans/task.md",
    ".oh-my-codex/evidence/run/result.txt",
  ]) {
    f.put(path, "private fixture")
    assert.throws(() => f.read(path), /private|restricted/i)
  }
  for (const path of [
    outside,
    "../outside.txt",
    "./../outside.txt",
    "dirlink/outside.txt",
    "link",
    "aliased.txt",
    "doc",
  ]) {
    assert.throws(() => f.read(path), /workspace|file|link|segment/i)
  }
  for (const bytes of [
    [0, 1],
    [0xff, 0xfd],
  ]) {
    writeFileSync(join(f.root, "binary"), Buffer.from(bytes))
    assert.throws(() => f.read("binary"), /UTF-8|binary/i)
  }
  for (const params of [{ cwd: f.temp }, { root: f.temp }, { offset: 0 }, { limit: 1.5 }]) {
    assert.throws(() => f.read("doc/file.txt", params), /invalid|unknown/i)
  }
  assert.equal(f.state().timeline?.checks.length ?? 0, 0)
})
