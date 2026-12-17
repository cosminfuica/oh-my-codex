import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, linkSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { digest } from "../plugins/oh-my-codex/lib/storage.mjs"
import { plugin } from "./fixture.mjs"
import { project, lesson } from "./memory-fixture.mjs"

const key = lesson.key
const sources = ["docs/session.md", "test/session.js"]

function workspace(t) {
  const f = project(t, { worker_recall: true })
  for (const path of sources) f.put(path, lesson.text)
  const run = (action, args = {}) => f.memory(action, args, f.bound())
  const mcp = (action, args = {}) => {
    const params = { _meta: { threadId: f.ctx.session }, name: "omo_memory", arguments: { action, ...args } }
    const { result } = JSON.parse(
      execFileSync(process.execPath, [join(plugin, "bin/server.mjs")], {
        env: {
          HOME: f.home,
          CODEX_HOME: join(f.home, ".codex"),
          PATH: process.env.PATH,
          PLUGIN_DATA: f.data,
        },
        cwd: f.home,
        input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }) + "\n",
      }),
    )
    assert.ok(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  return { ...f, run, mcp }
}

function exported(t) {
  const f = workspace(t)
  f.memory("remember", { ...lesson, sources, ttlDays: 60, pinned: true, workers: ["*"] })
  f.prompt("export memory " + key)
  return f.mcp("export", { key })
}

test("stdio transfer between isolated projects stays pending until an exact, durable decision", (t) => {
  const { bundle, checksum, selection } = exported(t)
  assert.equal(checksum, digest(bundle))
  assert.doesNotMatch(bundle, /workers|pinned|origin|project dir|revision/)
  const f = workspace(t)
  f.prompt(selection)
  const preview = f.mcp("preview", { bundle })
  assert.equal(preview.operation, "transfer")
  assert.equal(preview.changed, false)
  assert.deepEqual(preview.recipients.workers, [])
  assert.equal(preview.candidate.pinned, false)
  assert.ok(!existsSync(join(f.data, "memory")))
  assert.throws(() => f.run("remember", { ...lesson, sources }), /decision/i)
  f.prompt("propose memory " + preview.id, "queue")
  const { pending } = f.mcp("propose", { bundle, id: preview.id })
  assert.deepEqual(f.mcp("browse").pending, [{ id: pending, key, stale: false }])
  assert.deepEqual(f.run("list").keys, [])
  assert.deepEqual(f.run("search", { query: "authentication" }).matches, [])
  assert.doesNotMatch(f.prompt("authentication", "recall"), /session nonce/)
  assert.equal(f.mcp("review", { id: pending }).pending[0].candidate.text, lesson.text)
  f.prompt("Quote approve memory " + pending, "quoted")
  assert.throws(() => f.run("accept", { id: pending }), /decision/i)
  f.prompt("approve memory " + pending, "decision")
  assert.equal(f.mcp("accept", { id: pending }).changed, true)
  const note = f.mcp("read", { key })
  assert.equal(note.origin, "approved")
  assert.equal(note.updated, JSON.parse(bundle).updated)
  assert.deepEqual(note.workers, [])
  assert.match(f.prompt("authentication", "later"), /session nonce/)
  f.memory("remember", { key: "usage", text: "Check usage." })
  const index = f.mcp("browse")
  assert.deepEqual(index.approved, [key])
  assert.deepEqual(index.manual, ["usage"])
  assert.deepEqual(index.pending, [])
  assert.equal(index.recent.length, 2)
  f.put(sources[0], "New behavior.")
  assert.deepEqual(f.mcp("browse", { key }).stale, [key])
  f.memory("forget", { key })
  const history = f.mcp("browse", { key })
  assert.deepEqual(history.approved, [])
  assert.match(history.recent[0], /forget session-rotation/)
  assert.deepEqual(history.recent, f.run("history", { key }).changes)
  assert.doesNotMatch(JSON.stringify(history), /usage|session nonce/)
})

test("conflicts, rejection, edited files, changed tree and interruption cannot publish a transfer", (t) => {
  const { bundle, selection } = exported(t)
  const f = workspace(t)
  const head = f.memory("remember", {
    key,
    kind: "agreement",
    pinned: true,
    text: "Keep the old nonce.",
  }).head
  function select(turn) {
    f.prompt(selection, "select-" + turn)
    const preview = f.run("preview", { bundle })
    assert.deepEqual(preview.conflicts, [key])
    assert.equal(preview.candidate.kind, "agreement")
    assert.equal(preview.candidate.pinned, true)
    assert.equal(preview.current.text, "Keep the old nonce.")
    return preview.id
  }
  const interrupted = select(1)
  f.fire("Interrupt", { turn_id: "select-1" })
  f.prompt("propose memory " + interrupted, "interrupted")
  assert.throws(() => f.run("propose", { bundle, id: interrupted }), /select|interrupt|disabled/i)
  const id = select(2)
  f.prompt("propose memory " + id, "propose")
  f.put(sources[0], "different content")
  assert.throws(() => f.run("propose", { bundle, id }), /stale/i)
  f.put(sources[0], lesson.text)
  const { pending } = f.run("propose", { bundle, id })
  f.prompt("approve memory " + pending, "reject-stale")
  f.put(sources[1], "different content")
  assert.throws(() => f.run("accept", { id: pending }), /stale/i)
  assert.ok(f.run("browse").pending[0].stale)
  f.prompt("reject memory " + pending, "reject")
  assert.ok(f.run("reject", { id: pending }).rejected)
  assert.equal(f.run("list").head, head)
  f.put(sources[1], lesson.text)
  const next = select(3)
  f.prompt("propose memory " + next, "again")
  const queued = f.run("propose", { bundle, id: next })
  f.memory("remember", { key: "other", text: "Another topic." })
  f.prompt("approve memory " + queued.pending, "changed")
  assert.throws(() => f.run("accept", { id: queued.pending }), /stale/i)
  assert.equal(f.run("read", { key }).text, "Keep the old nonce.")
})

test("export requires one selected safe, current topic and honors opt-outs and worker restrictions", (t) => {
  const f = workspace(t)
  f.memory("remember", { ...lesson, sources })
  f.prompt("Please quote export memory " + key)
  assert.throws(() => f.run("export", { key }), /select/i)
  f.prompt("export memory " + key, "export")
  assert.throws(() => f.run("export", { key: "other" }), /select/i)
  assert.throws(() => f.memory("export", { key }), /lead/i)
  assert.throws(() => f.memory("browse", {}, { ...f.bound(), child: true }), /worker/i)
  f.put(sources[0], "changed")
  assert.throws(() => f.run("export", { key }), /current/i)
  f.put(sources[0], "user: private conversation")
  assert.throws(() => f.run("export", { key }), /private/i)
  f.prompt("Do not use memory for this request", "private")
  for (const action of ["browse", "export", "preview"]) {
    assert.throws(() => f.run(action, { key }), /disabled/i)
  }
  assert.doesNotMatch(
    readFileSync(join(f.data, "threads", f.ctx.session + ".json"), "utf8"),
    /private conversation/,
  )
})

test("untrusted bundles cannot add grants, select other sources, carry private text or extend expiry", (t) => {
  const { bundle, selection } = exported(t)
  const f = workspace(t)
  f.prompt(selection)
  const data = JSON.parse(bundle)
  const changed = JSON.stringify({ ...data, text: "Wrong text." })
  assert.throws(() => f.run("preview", { bundle: changed }), /select/i)
  assert.throws(() => f.run("preview", { bundle, workers: ["*"] }), /unexpected/i)
  assert.throws(() => f.run("remember", { bundle, ...lesson }), /preview/i)
  for (const [changes, error] of [
    [{ workers: ["*"] }, /invalid/i],
    [{ pinned: true }, /invalid/i],
    [{ text: "user: Private text" }, /transcript/i],
    [{ tags: ["someone@example.com"] }, /public/i],
    [{ text: "token = syntheticValue" }, /credential/i],
    [{ updated: "2001-01-01T00:00:00.000Z" }, /current/i],
    [{ updated: "2999-01-01T00:00:00.000Z" }, /lifetime/i],
    [{ sources: [{ path: ".env" }] }, /private/i],
  ]) {
    const sample = Object.assign({}, data, changes)
    const altered = JSON.stringify(sample)
    const paths = JSON.stringify(sample.sources.map((s) => s.path))
    f.prompt("preview transfer " + digest(altered) + " " + paths, digest(altered))
    assert.throws(() => f.run("preview", { bundle: altered }), error)
  }
  f.prompt(selection, "linked")
  linkSync(join(f.root, sources[0]), join(f.home, "linked"))
  assert.throws(() => f.run("preview", { bundle }), /regular/i)
  assert.ok(!existsSync(join(f.data, "memory")))
})
