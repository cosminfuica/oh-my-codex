import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { project, lesson } from "./memory-fixture.mjs"

function verified(f, turn = "turn-1") {
  f.prompt("Fix authentication", turn)
  f.editFile()
  f.verify()
  return f.bound()
}

test("automatic reflection needs fresh evidence and has one bounded reminder and one decision", (t) => {
  const f = project(t, { learning: "auto" })
  f.prompt("Check authentication")
  const reflect = (args = lesson) => f.memory("reflect", args, f.bound())
  f.verify()
  assert.throws(() => reflect(), /verified/i)
  f.editFile()
  f.verify(false)
  assert.deepEqual(f.stop(), {})
  assert.throws(() => reflect(), /verified/i)
  f.verify()
  f.editFile("src/other.js")
  assert.throws(() => reflect(), /verified/i)
  f.verify()
  const gate = f.stop()
  assert.equal(gate.decision, "block")
  assert.match(gate.reason, /omo_memory.*reflect/)
  assert.deepEqual(f.stop(), {})
  assert.throws(() => reflect({ ...lesson, text: "api_key = sensitivevalue" }), /credentials/)
  const saved = reflect({ ...lesson, sources: ["src/token.js"] })
  assert.equal(saved.changed, true)
  const note = f.memory("read", { key: lesson.key })
  assert.equal(note.origin, "verified")
  assert.equal(note.kind, "lesson")
  assert.equal(note.text, lesson.text)
  assert.throws(() => reflect(), /already|handled/)
  assert.match(f.prompt("authentication", "turn-2"), /session nonce/)
  assert.throws(() => reflect(), /verified/i)
  assert.deepEqual(f.stop({ turn_id: "turn-2" }), {})
  assert.equal(f.memory("history").changes.length, 1)
})

test("artifact-backed workflow completion prompts reflection even without shell output, and rechecks evidence", (t) => {
  const f = project(t, { learning: "auto" })
  f.prompt("Check a workflow")
  const ctx = f.bound()
  f.workflow("start", { nodes: [{ id: "a", prompt: "check a" }] }, ctx)
  f.task("claim", {}, ctx)
  f.put("proof.txt", "checked")
  const done = f.task(
    "complete",
    { id: "a", attempt: 1, evidence: "ran checks", artifacts: ["proof.txt"] },
    ctx,
  )
  assert.match(done.memory, /omo_memory.*reflect/)
  f.put("proof.txt", "changed")
  assert.throws(() => f.memory("reflect", lesson, ctx), /Stale|verified/i)
  assert.ok(!existsSync(join(f.data, "memory")))
})

test("manual, interruption, plan, skip, opt-out and no current lead all suppress learning", (t) => {
  const f = project(t)
  const unapproved = verified(f)
  assert.throws(() => f.memory("reflect", lesson, unapproved), /manual|disabled/i)
  assert.deepEqual(f.stop(), {})
  f.configure({ learning: "auto" })
  const ctx = verified(f)
  assert.throws(() => f.memory("reflect", lesson), /lead|turn/i)
  assert.throws(() => f.memory("reflect", lesson, { ...ctx, permission: "plan" }), /Plan mode/)
  assert.throws(() => f.memory("reflect", { ...lesson, kind: "agreement" }, ctx), /agreement|lesson/i)
  f.fire("Interrupt")
  assert.throws(() => f.memory("reflect", lesson, ctx), /active|interrupted/i)
  f.prompt("Do not remember anything about this change.")
  f.editFile()
  f.verify()
  assert.deepEqual(f.stop(), {})
  assert.throws(() => f.memory("reflect", lesson, f.bound()), /disabled|opted out/i)
  const next = verified(f, "turn-2")
  assert.equal(f.memory("reflect", {}, next).skipped, true)
  assert.deepEqual(f.stop({ turn_id: "turn-2" }), {})
  assert.ok(!existsSync(join(f.data, "memory")))
})

test("conflicting lessons cannot override agreements without a fresh, exact human decision", (t) => {
  const f = project(t, { learning: "auto" })
  const key = lesson.key
  const head = f.memory("remember", {
    key,
    kind: "agreement",
    pinned: true,
    text: "Never rotate the nonce before deployment.",
  }).head
  const change = f.memory("reflect", lesson, verified(f))
  assert.equal(change.changed, false)
  assert.ok(change.pending)
  assert.equal(f.memory("list").head, head)
  assert.equal(f.memory("status").pending, 1)
  assert.match(f.memory("review").pending[0].candidate.text, /session nonce/)
  assert.doesNotMatch(f.prompt("authentication"), /Rotate the session/)
  const accept = () => f.memory("accept", { id: change.pending }, f.bound())
  assert.throws(accept, /user/i)
  f.prompt("Please quote 'approve memory " + change.pending + "' in documentation", "turn-2")
  assert.throws(accept, /user/i)
  f.prompt("approve memory " + change.pending, "turn-3")
  assert.equal(accept().changed, true)
  const current = f.memory("read", { key })
  assert.equal(current.text, lesson.text)
  assert.equal(current.kind, "agreement")
  assert.equal(current.pinned, true)
  assert.equal(f.memory("review").pending.length, 0)
  assert.throws(accept, /Unknown|pending|user/i)
  assert.equal(f.memory("history").changes.length, 2)
})

test("review mode, rejection, equivalence and forgetting don't generate repeated notes", (t) => {
  const f = project(t, { learning: "review" })
  const pending = f.memory("reflect", lesson, verified(f))
  assert.equal(f.memory("list").keys.length, 0)
  assert.equal(f.memory("review").pending.length, 1)
  f.prompt("reject memory " + pending.pending, "turn-2")
  assert.equal(f.memory("reject", { id: pending.pending }, f.bound()).rejected, true)
  f.configure({ learning: "auto" })
  assert.equal(f.memory("reflect", lesson, verified(f, "turn-3")).suppressed, true)
  f.memory("remember", lesson)
  const duplicate = f.memory(
    "reflect",
    { ...lesson, key: "elsewhere", text: lesson.text.replace(" ", "  ") },
    verified(f, "turn-4"),
  )
  assert.equal(duplicate.changed, false)
  assert.equal(f.memory("history").changes.length, 1)
  f.memory("forget", { key: lesson.key })
  assert.equal(f.memory("reflect", lesson, verified(f, "turn-5")).suppressed, true)
  assert.deepEqual(f.memory("list").keys, [])
  assert.equal(f.memory("history").changes.length, 2)
  assert.doesNotMatch(
    readFileSync(join(f.data, "threads", f.ctx.session + ".json"), "utf8"),
    /session nonce|cookie integration/,
  )
})

test("review cannot apply a stale replacement or revive a forgotten topic", (t) => {
  const f = project(t, { learning: "auto" })
  f.memory("remember", lesson)
  const candidate = f.memory("remember", { ...lesson, text: "Use a short signing window." })
  assert.ok(candidate.pending)
  f.memory("forget", { key: lesson.key })
  f.prompt("approve memory " + candidate.pending)
  assert.throws(() => f.memory("accept", { id: candidate.pending }, f.bound()), /stale|Unknown|pending/i)
  assert.equal(f.memory("review").pending.length, 0)
  assert.deepEqual(f.memory("list").keys, [])
})

test("likely contradictory lessons with different keys are checked against the same subject", (t) => {
  const f = project(t, { learning: "auto" })
  f.memory("remember", { key: "verify", text: "Use pnpm for repository checks." })
  const conflict = f.memory(
    "reflect",
    { key: "checking", text: "Use npm for repository checks." },
    verified(f),
  )
  assert.ok(conflict.pending)
  assert.equal(f.memory("review").pending[0].target, "verify")
  assert.deepEqual(f.memory("list").keys, ["verify"])
})
