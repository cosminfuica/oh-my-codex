import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, linkSync, readFileSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { execFileSync } from "node:child_process"
import { project, lesson } from "./memory-fixture.mjs"
import { createHash } from "node:crypto"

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
  f.prompt("Do not remember anything about this change.", "private")
  f.editFile()
  f.verify()
  assert.deepEqual(f.stop({ turn_id: "private" }), {})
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

const sample = {
  key: "cache",
  text: "Cache builds use Quartz32 on tagged releases.",
  sources: ["guide.md"],
  tags: ["build"],
}

test("revoking memory while Git runs prevents both disclosure and branch updates", (t) => {
  const f = project(t)
  f.prompt("Check the session rules")
  const { head } = f.memory("remember", lesson)
  const git = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim()
  const path = process.env.PATH
  const settings = join(f.home, ".codex/oh-my-codex/settings.jsonc")
  process.env.PATH = f.home + delimiter + path
  try {
    for (const [phase, action] of [
      ["log", "history"],
      ["commit-tree", "remember"],
    ]) {
      writeFileSync(
        join(f.home, "git"),
        '#!/bin/sh\ncase " $* " in *" ' +
          phase +
          ' "*) echo \'{"memory":false}\' > "' +
          settings +
          '" ;; esac\nexec "' +
          git +
          '" "$@"\n',
        { mode: 0o755 },
      )
      assert.throws(() => f.memory(action, { key: "other", text: "A new rule." }, f.bound()), /disabled/i)
      f.configure({})
      assert.equal(f.memory("list").head, head)
    }
  } finally {
    process.env.PATH = path
  }
})

test("understanding returns independent, evidence-backed previews and only the selected fact reaches review", (t) => {
  const f = project(t)
  const run = (action, args = {}) => f.memory(action, args, f.bound())
  const sources = ["guide.md"]
  const a = {
    key: "migrations",
    text: "Migration jobs use the primary database.",
    kind: "fact",
    tags: ["database"],
  }
  const b = { key: "releases", text: "A new version is tagged after review.", kind: "agreement" }
  const first = "Run migrations against the primary database."
  const last = "Tag each release after review."
  const candidates = [
    { ...a, quote: first, line: 1 },
    { ...b, quote: last, line: 3 },
  ]
  f.put("guide.md", first + "\n\n" + last)
  f.prompt("Check onboarding")
  assert.throws(() => run("understand", { sources, candidates }), /select/i)
  f.prompt("preview memory guide.md", "chosen")
  const options = run("understand", { sources, candidates })
  assert.equal(options.changed, false)
  assert.equal(options.previews.length, 2)
  const [one, two] = options.previews
  assert.equal(one.id, run("preview", { ...a, sources }).id)
  assert.equal(two.id, run("preview", { ...b, sources }).id)
  assert.deepEqual(one.evidence, { line: 1, quote: first })
  assert.ok(!existsSync(join(f.data, "memory")))
  assert.throws(() => run("understand", { sources, candidates: [candidates[1], candidates[1]] }), /unique/i)
  assert.throws(
    () => run("understand", { sources, candidates: [{ ...candidates[1], line: 1 }] }),
    /quote|source/i,
  )
  assert.throws(
    () => run("understand", { sources, candidates: [{ ...candidates[0], quote: "unrelated project rule" }] }),
    /quote|source/i,
  )
  assert.throws(() => run("understand", { sources: ["other.md"], candidates }), /select/i)
  assert.throws(() => run("remember", { ...a, candidates }), /understand/i)
  f.prompt("propose memory " + two.id, "select")
  assert.throws(() => run("propose", { ...a, sources, id: two.id }), /preview/i)
  const { pending } = run("propose", { ...b, sources, id: two.id })
  assert.equal(run("review").pending.length, 1)
  f.prompt("approve memory " + pending, "apply")
  assert.ok(run("accept", { id: pending }).changed)
  assert.deepEqual(run("list", { kind: "fact" }).keys, [])
  assert.deepEqual(run("list", { kind: "agreement" }).keys, ["releases"])
  assert.deepEqual(run("search", { query: "tagged", kind: "fact" }).matches, [])
  assert.equal(run("search", { query: "tagged", kind: "agreement" }).matches.length, 1)
  assert.match(f.prompt("Which releases are tagged?", "recall"), /tagged after review/)
  f.put("guide.md", first)
  assert.doesNotMatch(f.prompt("Which releases are tagged?", "expired"), /tagged after review/)
})

test("only an explicitly selected source can reach a pending import and a separately approved note", (t) => {
  const f = project(t)
  const run = (action, args = {}) => f.memory(action, args, f.bound())
  f.put("guide.md", sample.text)
  f.put("other.md", sample.text)
  f.prompt("Check readiness")
  assert.equal(run("readiness").ready, true)
  assert.throws(() => run("preview", sample), /select/i)
  f.prompt("preview memory guide.md", "scope")
  assert.throws(() => run("preview", { ...sample, sources: ["other.md"] }), /select/i)
  assert.throws(() => run("preview", { ...sample, sources: ["guide.md", "other.md"] }), /one|select/i)
  const preview = run("preview", sample)
  assert.equal(preview.operation, "import")
  assert.deepEqual(preview.candidate.sources, [
    { path: "guide.md", hash: createHash("sha256").update(sample.text).digest("hex") },
  ])
  assert.deepEqual(preview.candidate.workers, [])
  const proposal = { ...sample, id: preview.id }
  assert.throws(() => run("propose", proposal), /user/i)
  assert.throws(() => run("remember", sample), /user|preview/i)
  assert.ok(!existsSync(join(f.data, "memory")))
  f.prompt("propose memory " + preview.id, "create")
  for (const fields of [
    { text: "changed" },
    { pinned: true },
    { tags: ["deployment"] },
    { workers: ["explore"] },
    { ttlDays: 9 },
    { key: "other" },
    { sources: ["other.md"] },
  ]) {
    assert.throws(() => run("propose", { ...proposal, ...fields }), /preview|select/i)
  }
  f.put("guide.md", "changed")
  assert.throws(() => run("propose", proposal), /preview/i)
  f.put("guide.md", sample.text)
  const { pending } = run("propose", proposal)
  assert.ok(pending)
  assert.deepEqual(run("list").keys, [])
  assert.equal(run("review").pending[0].candidate.text, sample.text)
  assert.throws(() => run("accept", { id: pending }), /user/i)
  f.prompt("approve memory " + pending, "apply")
  f.put("guide.md", "changed again")
  assert.throws(() => run("accept", { id: pending }), /stale/i)
  f.put("guide.md", sample.text)
  assert.ok(run("accept", { id: pending }).changed)
  assert.equal(run("read", { key: sample.key }).origin, "approved")
  assert.throws(() => run("accept", { id: pending }), /pending|stale|user/i)
  assert.equal(run("history").changes.length, 1)
})

test("an import shows conflicts and rejection leaves the original intact", (t) => {
  const f = project(t)
  const run = (action, args = {}) => f.memory(action, args, f.bound())
  const previous = { ...sample, text: "Cache builds use Quartz08 on tagged releases.", pinned: true }
  f.put("guide.md", sample.text)
  const before = f.memory("remember", previous)
  f.prompt("preview memory guide.md")
  const preview = run("preview", sample)
  assert.equal(preview.current.text, previous.text)
  assert.equal(preview.candidate.pinned, true)
  assert.ok(preview.conflicts.includes(sample.key))
  f.prompt("propose memory " + preview.id, "stage")
  const { pending } = run("propose", { ...sample, id: preview.id })
  f.prompt("reject memory " + pending, "reject")
  assert.ok(run("reject", { id: pending }).rejected)
  assert.equal(run("list").head, before.head)
  assert.equal(run("review").pending.length, 0)
  f.prompt("approve memory " + pending, "late")
  assert.throws(() => run("accept", { id: pending }), /stale|pending/i)
})

test("organization and consolidation preserve scope, require separate approval and retire a key atomically", (t) => {
  const f = project(t, { worker_recall: true })
  f.put("guide.md", sample.text)
  f.memory("remember", { ...sample, workers: ["explore"] })
  f.memory("remember", {
    key: "verify",
    text: "Test cache builds before a release.",
    kind: "agreement",
    pinned: true,
  })
  f.prompt("Organize cache notes")
  const run = (action, args = {}) => f.memory(action, args, f.bound())
  const tag = { key: sample.key, tags: ["cache", "build"] }
  const merge = { key: sample.key, mergeFrom: "verify", text: sample.text + " Verify before release." }
  const before = run("list").head
  const a = run("preview", tag)
  const b = run("preview", merge)
  assert.equal(a.operation, "organize")
  assert.equal(b.operation, "consolidate")
  assert.equal(run("list").head, before)
  f.prompt("propose memory " + a.id, "tag")
  assert.throws(() => run("propose", { ...merge, id: a.id }), /preview/i)
  const first = run("propose", { ...tag, id: a.id })
  f.prompt("approve memory " + first.pending, "accept-tag")
  run("accept", { id: first.pending })
  assert.deepEqual(run("read", { key: tag.key }).tags, ["build", "cache"])
  f.prompt("propose memory " + b.id, "merge")
  assert.throws(() => run("propose", { ...merge, id: b.id }), /preview/i)
  const updated = run("preview", merge)
  f.prompt("propose memory " + updated.id, "revised")
  const next = run("propose", { ...merge, id: updated.id })
  assert.equal(run("list").keys.length, 2)
  f.prompt("approve memory " + next.pending, "accept-merge")
  run("accept", { id: next.pending })
  assert.deepEqual(run("list").keys, [tag.key])
  const current = run("read", { key: tag.key })
  assert.equal(current.text, merge.text)
  assert.equal(current.kind, "agreement")
  assert.equal(current.pinned, true)
  assert.deepEqual(current.workers, [])
  assert.equal(run("history").changes.length, 4)
  const head = run("list").head
  assert.equal(run("rebuild").indexed, 1)
  f.put("guide.md", "outdated")
  assert.deepEqual(run("health").stale, [tag.key])
  assert.equal(run("rebuild").indexed, 0)
  assert.equal(run("list").head, head)
})

test("only safe, unlinked project facts can be imported", (t) => {
  const f = project(t)
  f.prompt("preview memory guide.md")
  for (const text of [
    '"password": "dummy_secret"',
    '{"role":"assistant","content":"not a fact"}',
    "api_key = sensitivevalue",
    "document\0binary",
  ]) {
    f.put("guide.md", text)
    assert.throws(() => f.memory("preview", sample, f.bound()), /credential|transcript|UTF-8|private/i)
  }
  f.put("guide.md", sample.text)
  linkSync(join(f.root, "guide.md"), join(f.home, "outside"))
  assert.throws(() => f.memory("preview", sample, f.bound()), /link|regular/i)
  assert.ok(!existsSync(join(f.data, "memory")))
})

test("selection does not authorize an import after interruption or veto", (t) => {
  for (const event of ["Interrupt", "Stop"]) {
    const f = project(t)
    f.put("guide.md", sample.text)
    f.prompt("preview memory guide.md")
    const { id } = f.memory("preview", sample, f.bound())
    f.fire(event, { denied: true })
    f.prompt("propose memory " + id, "later")
    assert.throws(() => f.memory("propose", { ...sample, id }, f.bound()), /select|interrupt|disabled/i)
    assert.equal(f.memory("status").pending, 0)
  }
})
