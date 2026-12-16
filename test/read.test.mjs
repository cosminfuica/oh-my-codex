import assert from "node:assert/strict"
import { linkSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { json, sessionContext, sessionFile } from "../plugins/oh-my-codex/lib/storage.mjs"
import { unsupported } from "../plugins/oh-my-codex/lib/receipts.mjs"
import { readGuidance } from "../plugins/oh-my-codex/lib/handoffs.mjs"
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
  assert.equal(f.start("check_totals", "ordinary"), readGuidance)
  assert.equal(f.bound().dispatches.length, 0)
  f.post(f.pre(explore))
  assert.equal(f.start(explore, "scoped").split(readGuidance).length, 2)
  assert.equal(f.edit("scoped"), "deny")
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
  return { ...f, read, state }
}

test("the workspace reader preserves text and observes writes, replacements and removal", (t) => {
  const f = reader(t)
  const path = "src/file with spaces.js"
  const text = "\ufeffzero\r\n\nπ 😀\nlast"
  f.put(path, text)
  assert.deepEqual(f.read(path), { text, offset: 1, lines: 4 })
  assert.equal(f.read("./" + path).text, text)
  assert.deepEqual(f.read(path, { offset: 2, limit: 2 }), {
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
    const last = f.read("page.txt", { offset: page.nextOffset })
    assert.equal(page.text + last.text, text)
    assert.equal(last.nextOffset, undefined)
    assert.throws(() => f.read("page.txt", { offset: count + 2 }), /past|beyond/i)
  }
  f.put("single.txt", "a".repeat(51_201))
  assert.throws(() => f.read("single.txt"), /line/i)
  writeFileSync(join(f.root, "large.txt"), Buffer.alloc(8 * 1024 * 1024 + 1, 97))
  assert.throws(() => f.read("large.txt", { limit: 1 }), /8 MiB/)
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
