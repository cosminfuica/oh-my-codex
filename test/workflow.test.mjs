import { test } from "node:test"
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"
import { fixture, cli } from "./fixture.mjs"

const node = (id, opts = {}) => ({ id, prompt: "Check " + id, ...opts })
const done = (id, attempt = 1) => ({ id, attempt, evidence: "Verified " + id })

test("run keys are idempotent and reject a different objective", (t) => {
  const { workflow, task } = fixture(t)
  const nodes = [node("a")]
  workflow("start", { nodes })
  task("claim")
  assert.equal(workflow("start", { nodes }).running.length, 1)
  assert.throws(() => workflow("start", { nodes: [node("other")] }), /already in use/)
  assert.throws(() => workflow("start", { nodes }, { session: "other" }), /already in use/)
  assert.equal(task("complete", done("a")).status, "completed")
  assert.throws(() => workflow("resume"), /ended/)
})

test("read the entire notepad after compaction even if new events arrive between pages", (t) => {
  const { workflow, task, status } = fixture(t)
  workflow("start", { nodes: [node("a")] })
  task("claim")
  const note = (evidence) => task("note", { id: "a", attempt: 1, evidence })
  for (let i = 1; i <= 56; i++) note("measurement " + i)
  const page = (args) => status({ detail: "ledger", ...args })
  const { ledgerPage, ledger } = page()
  assert.deepEqual(ledgerPage, { first: 9, last: 58, total: 58, nextBefore: 9 })
  assert.equal(ledger.length, 50)
  note("new event")
  const middle = page({ before: ledgerPage.nextBefore, limit: 5 })
  const first = page({ before: middle.ledgerPage.nextBefore })
  assert.equal(first.ledgerPage.nextBefore, null)
  assert.equal(first.ledgerPage.total, 59)
  const observations = [...first.ledger, ...middle.ledger, ...ledger].slice(2)
  assert.deepEqual(
    observations.map((e) => e.text),
    Array.from({ length: 56 }, (_, i) => "measurement " + (i + 1)),
  )
  assert.throws(() => page({ limit: 51 }), /limit/)
  assert.throws(() => page({ before: 61 }), /cursor/)
  assert.throws(() => status({ before: 3 }), /Pagination/)
})

test("reject broken graphs, unrecognized model options, unknown roles and unsafe scopes", (t) => {
  const { workflow, root } = fixture(t)
  for (const [nodes, error] of [
    [[node("a"), node("a")], /Duplicate/],
    [[node("a", { dependsOn: ["a"] })], /cycle/],
    [[node("a", { dependsOn: ["b"] })], /Unknown dependency/],
    [[node("a", { role: "explore", writes: ["code"] })], /read-only/],
    [[node("a", { role: "plan-reviewer" })], /reserved/],
    [[node("a", { role: "nobody" })], /Invalid/],
    [[node("a", { model: "external" })], /Unknown field/],
    [[node("a", { writes: ["../elsewhere"] })], /path segment/],
    [[node("a", { writes: ["src/**"] })], /concrete/],
    [[node("a", { criteria: [] })], /criterion/],
  ]) {
    assert.throws(() => workflow("start", { nodes }), error)
  }
  assert.throws(() => workflow("start", { nodes: [node("a")], key: "../bad" }), /Invalid key/)
  assert.ok(!existsSync(join(root, ".oh-my-codex/runs/work.json")))
})

test("only disjoint writers run together, deps unlock without a global barrier", (t) => {
  const { workflow, task, status, put } = fixture(t)
  put(".oh-my-codex/settings.jsonc", '{ "oh_my_codex": { "concurrency": 2 } }')
  const nodes = [
    node("a", { writes: ["src"] }),
    node("b", { writes: ["Src/file.ts"] }),
    node("c", { writes: ["src2"] }),
    node("d", { dependsOn: ["a", "c"] }),
  ]
  assert.deepEqual(workflow("start", { nodes }).ready, ["a", "c"])
  assert.deepEqual(
    task("claim", { limit: 32 }).assignments.map((n) => n.id),
    ["a", "c"],
  )
  assert.throws(() => task("claim"), /ready/)
  task("assign", { id: "c", attempt: 1, worker: "agent-91" })
  task("note", { id: "c", attempt: 1, evidence: "Checked the caller" })
  assert.equal(status({ id: "c" }).task.worker, "agent-91")
  assert.deepEqual(task("complete", done("a")).ready, ["b"])
  task("claim")
  assert.deepEqual(task("complete", done("c")).ready, ["d"])
  assert.match(task("claim").assignments[0].message, /Verified a/)
})

test("Unicode-equivalent write scopes serialize without changing stored paths", (t) => {
  const { workflow, task, status } = fixture(t)
  const alias = "cafe\u0301.js"
  workflow("start", {
    nodes: [
      node("a", { writes: ["caf\u00e9.js"] }),
      node("b", { writes: [alias] }),
      node("c", { writes: [alias + "/child"] }),
    ],
  })
  assert.deepEqual(
    task("claim", { limit: 3 }).assignments.map((n) => n.id),
    ["a"],
  )
  assert.deepEqual(status({ id: "b" }).task.writes, [alias])
  assert.deepEqual(task("complete", done("a")).ready, ["b"])
})

test("dense acyclic graphs settle in linear traversal", (t) => {
  const { workflow } = fixture(t)
  const nodes = []
  for (let i = 0; i < 80; i++) nodes.push(node("n" + i, { dependsOn: nodes.map((n) => n.id) }))
  assert.deepEqual(workflow("start", { nodes }).ready, ["n0"])
})

test("loop chains goals, keeps amendments and preserves a retry ledger", (t) => {
  const { workflow, task, status } = fixture(t)
  assert.deepEqual(workflow("start", { mode: "loop", nodes: [node("a"), node("b")] }).ready, ["a"])
  workflow("add", { nodes: [node("c")] })
  workflow("amend", { id: "b", reason: "also check Unicode" })
  task("claim")
  assert.equal(task("fail", done("a")).status, "blocked")
  workflow("retry", { id: "a", reason: "repair fixture" })
  const retry = task("claim").assignments[0]
  assert.equal(retry.attempt, 2)
  assert.throws(() => task("complete", done("a")), /Stale/)
  task("complete", done("a", 2))
  assert.match(task("claim").assignments[0].message, /also check Unicode/)
  assert.deepEqual(task("complete", done("b")).ready, ["c"])
  assert.ok(status({ id: "a" }).history.some((e) => e.event === "fail"))
})

test("repeated failure blocks a loop and retry re-opens dependents", (t) => {
  const { workflow, task } = fixture(t)
  workflow("start", { mode: "loop", nodes: [node("a"), node("b")] })
  task("claim")
  task("fail", done("a"))
  workflow("retry", { id: "a", reason: "recheck" })
  task("claim")
  const blocked = task("fail", done("a", 2))
  assert.equal(blocked.counts.blocked, 2)
  assert.throws(() => workflow("retry", { id: "b", reason: "skip" }), /dependency/)
  assert.deepEqual(workflow("retry", { id: "a", reason: "dependency restored" }).counts, { pending: 2 })
})

test("checkpoint rejects missing, failing, stale and outside evidence", (t) => {
  const { workflow, task, status, put, root, temp } = fixture(t)
  put("out", "original")
  workflow("start", { nodes: [node("a", { criteria: ["first", "second"], writes: ["out"] })] })
  task("claim")
  const first = done("a")
  const second = { ...first, criterion: 2, artifacts: ["report"] }
  symlinkSync(temp, join(root, "ref"))
  assert.throws(() => task("evidence", { ...first, artifacts: ["ref/secret"] }), /symlink/)
  assert.throws(() => task("evidence", { ...first, artifacts: ["../secret"] }), /path segment/)
  assert.throws(() => task("evidence", second), /Missing/)
  put("report", "proof")
  task("evidence", { ...first, result: "fail" })
  task("evidence", second)
  assert.throws(() => task("complete", first), /criterion 1/)
  task("evidence", first)
  put("report", "changed")
  assert.throws(() => task("complete", first), /Stale evidence for criterion 2/)
  put("out", "modified since check")
  assert.throws(() => task("complete", first), /Stale evidence for criterion 1/)
  task("evidence", first)
  task("evidence", second)
  assert.equal(task("complete", first).status, "completed")
  assert.equal(status({ id: "a" }).task.proofs[1].artifacts[0].sha256.length, 64)
})

for (const change of ["file becomes an empty directory", "file loses execute permission"]) {
  test(`checkpoint rejects stale output when a ${change}`, (t) => {
    const { workflow, task, put, root } = fixture(t)
    const file = join(root, "out")
    put("out", "[]")
    chmodSync(file, 0o755)
    workflow("start", { nodes: [node("a", { writes: ["out"] })] })
    task("claim")
    task("evidence", done("a"))
    if (change === "file becomes an empty directory") {
      unlinkSync(file)
      mkdirSync(file)
    } else chmodSync(file, 0o644)
    assert.throws(() => task("complete", done("a")), /Stale evidence for criterion 1/)
  })
}

for (const change of ["missing", "changed"]) {
  test(`final Ultrawork review rejects a ${change} earlier capture`, (t) => {
    const { workflow, task, put, root } = fixture(t)
    workflow("start", {
      mode: "ulw",
      tier: "light",
      tierReason: "Two CLI checks",
      objective: "Verify both steps",
      nodes: [node("a", { writes: ["out"] }), node("b", { dependsOn: ["a"] })],
    })
    const complete = (id) =>
      task("complete", {
        ...done(id),
        artifacts: [id + ".log"],
        surface: "CLI",
        invocation: "node " + id,
        cleanup: "Exited",
        review: "Checked both steps",
      })
    task("claim")
    put("a.log", "first")
    complete("a")
    task("claim")
    put("out", "integrated")
    put("b.log", "second")
    if (change === "missing") unlinkSync(join(root, "a.log"))
    else put("a.log", "replacement")
    assert.throws(() => complete("b"), /artifact.*a\.log/i)
    put("a.log", "first")
    assert.throws(() => complete("b"), /Stale output for a: out/)
    unlinkSync(join(root, "out"))
    assert.equal(complete("b").status, "completed")
  })
}

test("evidence follows tree contents across commits", (t) => {
  const { workflow, task, put, root } = fixture(t)
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=t@localhost",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { cwd: root },
    )
  git("init", "-q")
  put("a.txt", "a")
  git("add", "a.txt")
  git("commit", "-qm", "before")
  workflow("start", { nodes: [node("a")] })
  task("claim")
  task("evidence", done("a"))
  put("a.txt", "b")
  git("commit", "-qam", "new tree")
  assert.throws(() => task("complete", done("a")), /Stale evidence/)
  task("evidence", done("a"))
  git("commit", "--allow-empty", "-qm", "same tree")
  assert.equal(task("complete", done("a")).status, "completed")
})

test("saved definitions omit progress and resume transfers ownership safely", (t) => {
  const { workflow, task, call, status } = fixture(t)
  const other = { session: "thread-2" }
  workflow("start", { nodes: [node("a")] })
  task("claim")
  assert.throws(() => workflow("resume", {}, other), /another thread/)
  assert.throws(() => task("complete", done("a"), other), /owned/)
  workflow("pause")
  assert.throws(() => task("complete", done("a")), /active run/)
  assert.deepEqual(workflow("resume", {}, other).ready, ["a"])
  task("claim", {}, other)
  task("complete", done("a", 2), other)
  assert.equal(status().owned, false)
  workflow("save", { template: "saved" })
  assert.throws(() => workflow("save", { template: "saved" }), /already exists/)
  assert.deepEqual(call("status", {}).saved, ["saved"])
  assert.deepEqual(workflow("run_saved", { key: "new", template: "saved" }).ready, ["a"])
  assert.equal(workflow("cancel", { key: "new" }).status, "cancelled")
})

test("concurrent processes cannot double-claim or lose evidence", async (t) => {
  const { workflow, root, status } = fixture(t)
  workflow("start", { nodes: Array.from("abcd", (id) => node(id)) })
  const run = async (args) =>
    JSON.parse(
      (
        await promisify(execFile)("node", [cli, "task", JSON.stringify({ key: "work", ...args })], {
          cwd: root,
          env: {
            HOME: root,
            CODEX_HOME: join(root, ".codex"),
            PATH: process.env.PATH,
            CODEX_THREAD_ID: "thread-1",
          },
        })
      ).stdout,
    )
  const claims = await Promise.all(Array.from({ length: 4 }, () => run({ action: "claim" })))
  /** @type {string[]} */
  const ids = claims.map((r) => r.assignments[0].id)
  assert.deepEqual(ids.sort(), Array.from("abcd"))
  await Promise.all(Array.from("abcd", (id) => run({ action: "complete", ...done(id) })))
  assert.equal(status().status, "completed")
  assert.equal(status({ detail: "ledger" }).ledger.filter((e) => e.event === "complete").length, 4)
})

test("never follow a linked .oh-my-codex or replace corrupt state", (t) => {
  const { workflow, root, temp } = fixture(t)
  symlinkSync(temp, join(root, ".oh-my-codex"))
  assert.throws(() => workflow("start", { nodes: [node("a")] }), /symlink/)
  assert.ok(!existsSync(join(temp, "runs")))
  const second = fixture(t)
  second.put(".oh-my-codex/runs/work.json", "{broken")
  assert.throws(() => second.workflow("start", { nodes: [node("a")] }), /Invalid JSON/)
  assert.equal(readFileSync(join(second.root, ".oh-my-codex/runs/work.json"), "utf8"), "{broken")
})
