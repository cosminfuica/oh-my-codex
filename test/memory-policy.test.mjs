import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { desktop, reader } from "./worker-fixture.mjs"
import { project, lesson } from "./memory-fixture.mjs"

test("Native reflection, search and per-agent recall opt-outs apply even to tagged notes", (t) => {
  const f = project(t, { learning: "auto", worker_recall: true }, desktop)
  f.memory("remember", { ...lesson, workers: ["*"] })
  f.put(".oh-my-codex/settings.jsonc", {
    memory: {
      reflection: { enabled: false },
      search: { enabled: false },
      agents: { explore: { recall: { enabled: false } } },
    },
  })
  assert.equal(f.memory("status").learning, "manual")
  assert.throws(() => f.memory("search", { query: "login" }), /search.*disabled/i)
  assert.match(f.prompt("authentication"), /session nonce/)
  f.pre(reader)
  assert.doesNotMatch(f.start(reader, "worker-70"), /session nonce/)
  f.editFile()
  f.verify()
  assert.deepEqual(f.stop(), {})
  f.put(".oh-my-codex/settings.jsonc", {})
  f.configure({ worker_recall: true })
  const name = "omo_explore__quick__round"
  f.pre(name)
  f.configure({ worker_recall: true, agents: { explore: { enabled: false } } })
  assert.doesNotMatch(f.start(name, "worker-71"), /session nonce/)
})

test("a project may reduce learning to review and cannot reinstate personal opt-outs", (t) => {
  const f = project(t, { learning: "auto" })
  f.put(".oh-my-codex/settings.jsonc", { memory: { reflection: { merge: "integration" } } })
  assert.equal(f.memory("status").learning, "review")
  write(f.home, join(".codex", "oh-my-codex", "settings.jsonc"), {
    memory: { learning: "auto", reflection: { enabled: false } },
    "[codex]": { memory: { learning: "auto" } },
  })
  f.put(".oh-my-codex/settings.jsonc", {
    memory: { worker_recall: true, auto_identity: "git", reflection: { enabled: true } },
  })
  const status = f.memory("status")
  assert.equal(status.learning, "manual")
  assert.equal(status.workerRecall, false)
  assert.equal(status.autoIdentity, "path")
})

test("source removal needs review and a direct decision gives the lead an exact tool instruction", (t) => {
  const f = project(t)
  f.put("run.js", "export const x=1")
  f.memory("remember", { ...lesson, sources: ["run.js"] })
  const changed = f.memory("remember", lesson)
  assert.ok(changed.pending)
  assert.ok(f.memory("read", { key: lesson.key }).sources.length)
  const text = f.prompt("approve memory " + changed.pending)
  assert.match(text, /omo_memory/)
  assert.ok(text.includes(changed.pending) && text.includes("accept"))
  assert.ok(f.memory("accept", { id: changed.pending }, f.bound()).changed)
  assert.deepEqual(f.memory("read", { key: lesson.key }).sources, [])
})

test("rejected raw logs, credentials and quoted private material cannot enter automatic or pending notes", (t) => {
  const f = project(t, { learning: "auto" })
  const prompt = "Investigate the unexpected behavior in the disposable login fixture."
  f.prompt(prompt)
  f.editFile()
  f.verify()
  for (const text of [
    prompt,
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "npm_abcdefghijklmnopqrstuvwxyz1234567890",
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signed_key_555",
    "Authorization: Basic VXNlcjpwYXNzd29yZA==",
    "ℹ tests 3",
    "tool output: npm test has passed",
  ]) {
    assert.throws(
      () => f.memory("reflect", { ...lesson, text }, f.bound()),
      /credentials|prompt|logs|transcript/i,
    )
  }
  assert.equal(f.memory("status").pending, 0)
  assert.equal(f.memory("status").active, 0)
})

test("batch review of stale, unrelated and related notes does not change active commits", (t) => {
  const f = project(t)
  f.memory("remember", { key: "verify", text: "Use pnpm for repository checks." })
  f.memory("remember", { key: "verify-old", text: "Use npm for repository checks." })
  f.memory("remember", lesson)
  const head = f.memory("list").head
  assert.deepEqual(
    f.memory("audit").related.map((pair) => new Set(pair)),
    [new Set(["verify", "verify-old"])],
  )
  assert.equal(f.memory("list").head, head)
})
