import { test } from "node:test"
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"
import { fixture, cli, plugin } from "./fixture.mjs"
import { desktop } from "./worker-fixture.mjs"
import { sessionContext, write } from "../plugins/oh-my-codex/lib/storage.mjs"

const node = (id, opts = {}) => ({ id, prompt: "Check " + id, ...opts })
const done = (id, attempt = 1) => ({ id, attempt, evidence: "Verified " + id })

function retentionFixture(t) {
  const f = desktop(t)
  const path = ".oh-my-codex/evidence/work/a/1/"
  const old = (name, body = "log") => {
    f.put(path + name, body)
    utimesSync(join(f.root, path + name), 1, 1)
    return path + name
  }
  f.workflow("start", { nodes: [node("a")] })
  f.task("claim")
  const target = old("target.log")
  const retained = old("proof.txt")
  f.task("complete", { ...done("a"), artifacts: [retained] })
  const retention = (args = {}) => f.workflow("retention", args, f.bound())
  const reply = (prompt) => f.fire("UserPromptSubmit", { prompt, turn_id: "answer" })
  return { ...f, path, old, target, retained, retention, reply }
}

test("evidence age is strictly older than the selected horizon and a project can only extend it", (t) => {
  const f = retentionFixture(t)
  const settings = ".codex/oh-my-codex/settings.jsonc"
  const day = 86_400_000
  const timestamp = Math.floor(Date.now() / 1000) * 1000
  t.mock.method(Date, "now", () => timestamp)
  const age = (days) => utimesSync(join(f.root, f.target), 1, (timestamp - days * day) / 1000)
  age(30)
  assert.equal(f.retention().eligible.length, 0)
  age(31)
  assert.equal(f.retention().eligible[0].path, f.target)
  write(f.home, settings, { evidence: { retention_days: 45 } })
  f.put(".oh-my-codex/settings.jsonc", { evidence: { retention_days: 1 } })
  assert.equal(f.retention().days, 45)
  assert.equal(f.retention().eligible.length, 0)
  f.put(".oh-my-codex/settings.jsonc", { evidence: { retention_days: 60 } })
  assert.equal(f.retention().days, 60)
  age(61)
  const preview = f.retention()
  f.reply(preview.decision.approve)
  write(f.home, settings, { evidence: { retention_days: 0 } })
  assert.throws(() => f.retention({ remove: preview.revision }), /disabled/i)
  assert.equal(f.call("status", { detail: "controls" }).features.retention, false)
  assert.ok(existsSync(join(f.root, f.target)))
})

test("an unreadable or changed retention policy cannot remove a previously approved capture", (t) => {
  const f = retentionFixture(t)
  const settings = ".codex/oh-my-codex/settings.jsonc"
  const { revision, decision } = f.retention()
  f.reply(decision.approve)
  for (const policy of [
    "{",
    { evidence: null },
    { evidence: { retention_days: -1 } },
    { evidence: { retention_days: "0" } },
    { oh_my_codex: { profile: "missing" } },
  ]) {
    write(f.home, settings, policy)
    assert.throws(() => f.retention({ remove: revision }), /disabled|invalid|unreadable/i)
  }
  write(f.home, settings, { evidence: { retention_days: 10 } })
  assert.throws(() => f.retention({ remove: revision }), /changed|approval/i)
  assert.ok(existsSync(join(f.root, f.target)))
  assert.equal(f.retention().days, 10)
  assert.throws(() => f.workflow("retention", {}, { ...f.bound(), home: f.root }), /home/i)
})

test("retention previews mixed captures and removes only the approved expired set", (t) => {
  const f = retentionFixture(t)
  const file = (name) => join(f.root, f.path, name)
  const shared = f.old("shared/out.log")
  f.workflow("start", { key: "two", nodes: [node("b", { writes: [f.path.toUpperCase() + "SHARED"] })] })
  f.put(f.path + "fresh.log", "new")
  f.put("outside", "outside")
  symlinkSync(join(f.root, "outside"), file("link.log"))
  linkSync(join(f.root, "outside"), file("hard.log"))
  const linkedTarget = f.old("original.txt")
  symlinkSync("original.txt", file("alias.txt"))
  const unknown = f.old("unknown.bin")
  const log = f.old("notes.log")
  f.put(".oh-my-codex/notepads/two.md", "See [proof](../evidence/work/a/1/notes.log)")
  const preview = f.retention()
  assert.deepEqual(preview.eligible, [{ path: f.target, bytes: 3, reason: "expired" }])
  assert.equal(preview.bytes, 3)
  const reasons = Object.fromEntries(preview.protected.map((row) => [row.path, row.reason]))
  for (const path of [shared, f.retained, log, linkedTarget]) assert.equal(reasons[path], "referenced")
  assert.equal(reasons[unknown], "unknown capture")
  assert.equal(reasons[f.path + "fresh.log"], "recent")
  for (const name of ["link.log", "hard.log"]) assert.equal(reasons[f.path + name], "linked")
  const args = { remove: preview.revision }
  assert.throws(() => f.retention({ remove: preview.revision.slice(0, 8) }), /approval/i)
  assert.throws(() => f.retention(args), /approval/i)
  f.reply('quoted "' + preview.decision.approve + '"')
  assert.throws(() => f.retention(args), /approval/i)
  f.reply(preview.decision.approve)
  assert.throws(() => f.workflow("retention", args), /bound/i)
  assert.equal(f.retention().revision, preview.revision)
  assert.equal(readFileSync(file("target.log"), "utf8"), "log")
  assert.deepEqual(f.retention(args).removed, [f.target])
  assert.equal(existsSync(file("target.log")), false)
  for (const path of Object.keys(reasons)) assert.ok(existsSync(join(f.root, path)))
  assert.equal(readFileSync(join(f.root, "outside"), "utf8"), "outside")
  assert.throws(() => f.retention(args), /changed|approval/i)
})

for (const change of [
  "revoke",
  "interrupt",
  "new reference",
  "edited capture",
  "missing state",
  "corrupt state",
]) {
  test("retention preserves every file after " + change, (t) => {
    const f = retentionFixture(t)
    const first = f.old("first.log")
    const { revision, decision } = f.retention()
    f.reply(decision.approve)
    if (change === "revoke") f.reply(decision.deny)
    if (change === "interrupt") f.fire("Interrupt", { turn_id: "answer" })
    if (change === "new reference") {
      f.put(".oh-my-codex/ulw-loop/other/ledger.jsonl", JSON.stringify({ artifacts: [f.target] }))
    }
    if (change === "edited capture") f.old("target.log", "new")
    if (change === "missing state") unlinkSync(join(f.root, ".oh-my-codex/runs/work.json"))
    if (change === "corrupt state") f.put(".oh-my-codex/runs/other.json", "{bad")
    assert.throws(
      () => f.retention({ remove: revision }),
      /changed|approval|interrupt|bound|unknown run|invalid json/i,
    )
    for (const path of [first, f.target]) assert.ok(existsSync(join(f.root, path)))
    if (change === "new reference") {
      unlinkSync(join(f.root, ".oh-my-codex/ulw-loop/other/ledger.jsonl"))
      assert.throws(() => f.retention({ remove: revision }), /approval/i)
      f.put(".oh-my-codex/ulw-loop/other/ledger.jsonl", JSON.stringify({ artifacts: [f.target] }))
      assert.deepEqual(
        f.retention().eligible.map((row) => row.path),
        [first],
      )
    }
  })
}

for (const timing of ["before preview", "after preview"]) {
  test("retention respects other evidence trees " + timing, (t) => {
    const f = retentionFixture(t)
    const direct = f.target
    const receipt = f.old("receipt-target.txt")
    const alias = f.old("folder/capture.txt")
    const reserved = f.old("protected.txt")
    const preview = timing === "after preview" && f.retention()
    const sibling = ".oh-my-codex/evidence/second"
    const loop = ".oh-my-codex/evidence/ulw/session"
    f.put(sibling + "/receipt.json", { artifact: receipt })
    mkdirSync(join(f.root, loop), { recursive: true })
    symlinkSync(join(f.root, direct), join(f.root, sibling, "link"))
    symlinkSync("../work/a/1/folder", join(f.root, sibling, "folder"))
    symlinkSync(join(f.root, reserved), join(f.root, loop, "copy"))
    if (preview) {
      f.reply(preview.decision.approve)
      assert.throws(() => f.retention({ remove: preview.revision }), /changed/i)
    }
    const result = f.retention()
    assert.deepEqual(result.eligible, [])
    assert.equal(result.decision, undefined)
    for (const path of [direct, receipt, alias, reserved]) {
      assert.equal(result.protected.find((row) => row.path === path)?.reason, "referenced")
      assert.equal(readFileSync(join(f.root, path), "utf8"), "log")
    }
  })
}

test("retention resolves local Markdown links and rechecks them before removal", (t) => {
  const f = retentionFixture(t)
  const remove = f.old("unused.txt")
  const { revision, decision } = f.retention()
  f.reply(decision.approve)
  f.put(f.path + "report.md", "[proof](target.log)")
  assert.throws(() => f.retention({ remove: revision }), /changed/i)
  const nested = f.old("folder/file.txt")
  const image = f.old("image.png")
  const escaped = f.old("another.txt")
  f.put(
    f.path + "report.md",
    '[proof](<TARGET%2elog#L2> "detail")\n[doc]: folder%2Ffile.txt\n![shot](image.png)\n[other](another\\.txt)',
  )
  const next = f.retention()
  assert.deepEqual(
    next.eligible.map((item) => item.path),
    [remove],
  )
  f.reply(next.decision.approve)
  assert.deepEqual(f.retention({ remove: next.revision }).removed, [remove])
  for (const path of [nested, image, escaped, f.target, f.retained]) {
    assert.equal(readFileSync(join(f.root, path), "utf8"), "log")
  }
})

test("retention refuses unknown scopes, unavailable state and unfinished attempts", (t) => {
  const f = desktop(t)
  const preview = (args = {}) => f.workflow("retention", args, f.bound())
  assert.throws(() => preview({ key: "ULW" }), /reserved/i)
  assert.throws(() => preview({ key: "../work" }), /invalid/i)
  assert.throws(() => preview(), /Unknown run/)
  f.workflow("start", { nodes: [node("a")] })
  assert.deepEqual(preview().eligible, [])
  f.task("claim")
  const path = ".oh-my-codex/evidence/work/a/1/out.log"
  f.put(path, "keep")
  utimesSync(join(f.root, path), 1, 1)
  for (const action of ["pause", "resume", "cancel"]) {
    f.workflow(action)
    const result = preview()
    assert.equal(result.eligible.length, 0)
    assert.equal(result.protected[0].reason, "active or unresolved")
    assert.equal(result.decision, undefined)
  }
  symlinkSync(f.home, join(f.root, ".oh-my-codex/ulw-loop"))
  assert.throws(() => preview(), /symlink/i)
})

test("retention protects uncertain references and refuses partial scans", (t) => {
  const f = retentionFixture(t)
  const note = f.path + "report.markdown"
  for (const ref of ["target%252elog", "target&#46;log"]) {
    f.put(note, "[proof](" + ref + ")")
    assert.deepEqual(f.retention().eligible, [])
  }
  f.put(note, "[ref](another.txt)\n".repeat(140_000))
  assert.throws(f.retention, /scan too large/i)
  assert.ok(existsSync(join(f.root, f.target)))
})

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
  const { workflow, task, status, call } = fixture(t)
  workflow("start", { nodes: [node("a")] })
  task("claim")
  const note = (evidence) => task("note", { id: "a", attempt: 1, evidence })
  for (let i = 1; i <= 56; i++) note("measurement " + i)
  const page = (args) => status({ detail: "ledger", ...args })
  const { ledgerPage, ledger } = page()
  assert.deepEqual(ledgerPage, { first: 9, last: 58, total: 58, nextBefore: 9 })
  assert.equal(ledger.length, 50)
  const notes = status({ detail: "notepad" })
  assert.equal(notes.ledgerPage.total, 56)
  assert(notes.ledger.every((entry) => entry.event === "note"))
  note("new event")
  const earlier = status({ detail: "notepad", before: notes.ledgerPage.nextBefore })
  assert.deepEqual(
    earlier.ledger.map((entry) => entry.text),
    Array.from({ length: 6 }, (_, i) => "measurement " + (i + 1)),
  )
  for (const ctx of [{ session: "unrelated" }, { child: true }]) {
    assert.throws(() => call("status", { key: "work", detail: "notepad" }, ctx), /owned|worker/i)
  }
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

test("configured graph limits count active and paused runs once, scoped to their lead", (t) => {
  const f = fixture(t)
  write(f.home, ".codex/oh-my-codex/settings.jsonc", {
    task: { dag: { max_nodes_per_run: 2, max_runs_per_session: 1, max_prompt_bytes: 8 } },
  })
  f.put(".oh-my-codex/settings.jsonc", { task: { dag: { max_nodes_per_run: 20, max_runs_per_session: 9 } } })
  const start = (key, nodes = [node("a")], session = f.ctx.session) =>
    f.workflow("start", { key, nodes }, { session })
  assert.throws(() => start("size", [node("a"), node("b"), node("c")]), /max_nodes_per_run/)
  assert.throws(() => start("bytes", [node("a", { prompt: "三三三" })]), /max_prompt_bytes/)
  const nodes = [node("a", { prompt: "éééé" }), node("b")]
  assert.equal(start("work", nodes).status, "active")
  assert.equal(start("work", nodes).status, "active")
  assert.throws(() => f.workflow("add", { nodes: [node("c")] }), /max_nodes_per_run/)
  assert.equal(f.status({ detail: "nodes" }).nodes.length, 2)
  assert.throws(() => start("other"), /max_runs_per_session/)
  f.workflow("pause")
  assert.throws(() => start("other"), /max_runs_per_session/)
  start("foreign", [node("f")], "other-thread")
  assert.throws(() => f.workflow("resume", {}, { session: "other-thread" }), /max_runs_per_session/)
  assert.equal(f.status().owned, true)
  f.workflow("cancel")
  start("other")
  f.task("claim", { key: "other" })
  f.task("complete", { key: "other", ...done("a") })
  start("last")
})

test("team limits and wait bounds stay effective in summaries, claims, polls and ledger pages", async (t) => {
  const f = fixture(t)
  f.put(".oh-my-codex/settings.jsonc", {
    task: {
      team: { max_parallel_members: 1 },
      wait: { min_ms: 3, default_ms: 7, max_ms: 12 },
      dag: { history_default_limit: 2, history_max_limit: 3 },
    },
  })
  assert.deepEqual(f.workflow("start", { nodes: [node("a"), node("b")] }).ready, ["a"])
  assert.equal(f.task("claim", { limit: 32 }).assignments.length, 1)
  const args = { id: "a", attempt: 1 }
  for (const note of ["one", "two", "three", "four"]) f.task("note", { ...args, evidence: note })
  for (const detail of ["notepad", "ledger"]) {
    const page = f.status({ detail })
    assert.equal(page.ledger.length, 2)
    assert.equal(f.status({ detail, limit: 3 }).ledger.length, 3)
    assert.throws(() => f.status({ detail, limit: 4 }), /limit/i)
  }
  const wait = (opts = {}) => f.status({ detail: "wait", id: "a", ...opts })
  assert.equal((await wait()).timeoutMs, 7)
  assert.equal((await wait({ timeoutMs: 1 })).timeoutMs, 3)
  assert.equal((await wait({ timeoutMs: 1200 })).timeoutMs, 12)
  assert.equal((await wait({ timeoutMs: 0 })).timeoutMs, 0)
  assert.equal((await wait()).timedOut, true)
  assert.deepEqual(f.task("complete", done("a")).ready, ["b"])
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

test("pool keeps one attempt per key, releases a diamond and stays open until close", (t) => {
  const { workflow, task, status, put } = fixture(t)
  const nodes = [
    node("source"),
    node("left", { dependsOn: ["source"], writes: ["src"] }),
    node("right", { dependsOn: ["source"], writes: ["src/log"] }),
    node("merge", { dependsOn: ["left", "right"] }),
  ]
  const options = { pool: true, capacity: 1, nodes }
  assert.deepEqual(workflow("start", options).ready, ["source"])
  assert.throws(() => workflow("start", { nodes }), /already in use/)
  assert.throws(() => workflow("add", { nodes: [node("left")] }), /Duplicate/)
  assert.throws(() => workflow("close", {}, { session: "other" }), /another thread/)
  assert.throws(() => task("claim", { capacity: 0 }), /capacity/)
  const claim = (id, capacity) => {
    const args = { limit: 32, ...(capacity && { capacity }) }
    assert.deepEqual(
      task("claim", args).assignments.map((n) => n.id),
      [id],
    )
  }
  claim("source", 1)
  task("complete", { ...done("source"), decision: "adjust", unresolved: "caveat" })
  const first = status({ detail: "yield", limit: 1 })
  assert.equal(first.items[0].id, "source")
  assert.equal(first.items[0].attempt, 1)
  assert.equal(first.items[0].sha256, status({ detail: "result", id: "source", attempt: 1 }).sha256)
  claim("left", 2)
  assert.throws(() => task("claim"), /ready/)
  for (let i = 0; i < 2; i++) {
    workflow("pause")
    assert.throws(() => task("claim"), /active run/)
    assert.equal(workflow("resume").running[0].attempt, 1)
  }
  task("complete", done("left"))
  claim("right")
  task("complete", done("right"))
  claim("merge")
  assert.equal(task("complete", done("merge")).status, "active")
  put(".oh-my-codex/settings.jsonc", { oh_my_codex: { concurrency: 1 } })
  workflow("add", { nodes: [node("retry"), node("last")] })
  claim("retry")
  task("fail", done("retry"))
  workflow("retry", { id: "retry", reason: "New evidence" })
  claim("retry")
  assert.throws(() => task("complete", done("retry")), /Stale/)
  task("complete", done("retry", 2))
  assert.throws(() => status({ detail: "result", id: "retry", attempt: 1 }), /stale|attempt/i)
  workflow("close")
  assert.throws(() => workflow("add", { nodes: [node("late")] }), /closed/)
  claim("last")
  assert.equal(task("complete", done("last")).status, "completed")
  const page = status({ detail: "yield", cursor: first.total, limit: 4 })
  assert.deepEqual(page, status({ detail: "yield", cursor: first.total, limit: 4 }))
  assert.deepEqual(
    page.items.map((row) => [row.id, row.attempt, row.status]),
    [
      ["left", 1, "completed"],
      ["right", 1, "completed"],
      ["merge", 1, "completed"],
      ["retry", 1, "failed"],
    ],
  )
  assert.deepEqual(
    status({ detail: "yield", cursor: page.nextCursor }).items.map((row) => [row.id, row.attempt]),
    [
      ["retry", 2],
      ["last", 1],
    ],
  )
})

test("pool pages bound bytes as well as result count and reject invalid cursors", (t) => {
  const { workflow, task, status } = fixture(t)
  const nodes = Array.from("abcdef", (id) => node(id))
  workflow("start", { pool: true, nodes })
  for (const { id } of nodes) {
    task("claim", { id })
    task("complete", { id, attempt: 1, evidence: "\u0001".repeat(4096) })
  }
  assert.equal(workflow("close").status, "completed")
  assert.throws(() => status({ detail: "pool", limit: 51 }), /limit/)
  assert.throws(() => status({ detail: "yield", cursor: 7 }), /cursor/)
  const seen = []
  let cursor = 0
  do {
    const page = status({ detail: "yield", cursor })
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 50_000)
    seen.push(...page.items.map((row) => row.id))
    cursor = page.nextCursor
  } while (cursor !== null)
  assert.deepEqual(seen, Array.from("abcdef"))
})

function activePool(t) {
  const f = desktop(t)
  f.workflow("start", { pool: true, capacity: 1, nodes: [node("one"), node("two")] }, f.bound())
  const { spawn } = f.task("claim", {}, f.bound()).assignments[0]
  const launch = f.pre(spawn.task_name, spawn)
  f.post(launch)
  f.start(spawn.task_name, "child")
  const worker = "/root/" + spawn.task_name
  const args = { id: "one", attempt: 1, worker }
  f.task("assign", args, f.bound())
  const update = (opts = {}) => f.task("update", { ...args, message: "PRIVATE_UPDATE", ...opts }, f.bound())
  return { ...f, update, worker }
}

test("cancel separates pending keys, unknown host termination and confirmed stop", (t) => {
  const f = activePool(t)
  f.update()
  assert.deepEqual(f.workflow("cancel", {}, f.bound()).workersToStop, [f.worker])
  assert.throws(() => f.task("claim"), /active run/)
  const inspect = () => f.status({ detail: "pool" }).items
  assert.deepEqual(
    inspect().map((row) => [row.status, row.termination]),
    [
      ["stopping", "unknown"],
      ["cancelled", "not-started"],
    ],
  )
  f.fire("PostToolUse", {
    tool_name: "collaborationinterrupt_agent",
    tool_input: { target: f.worker },
    tool_response: { timed_out: true },
  })
  assert.equal(inspect()[0].termination, "unknown")
  assert.equal(inspect()[0].status, "stopping")
  f.fire("SubagentStop", { agent_id: "child", status: "interrupted" })
  assert.equal(inspect()[0].termination, "stopped")
  assert.equal(inspect()[0].status, "cancelled")
  assert.equal(f.status({ detail: "updates" }).items[0].status, "undelivered")
  assert.deepEqual(f.status().workersToStop, [])
})

test("addressed updates require a matching send, successful host response and target acknowledgment", (t) => {
  const f = activePool(t)
  assert.throws(() => f.update({ worker: "other" }), /undelivered/i)
  assert.throws(() => f.update({ attempt: 2 }), /stale/i)
  const sent = []
  for (const [i, response] of [
    null,
    { ok: true, timed_out: true },
    { ok: true, interrupted: true },
    { ok: true },
  ].entries()) {
    const { send, update } = f.update()
    assert.equal(send.target, f.worker)
    assert.equal(update.delivered, false)
    const event = { tool_name: "collaborationsend_message", tool_use_id: "send-" + i, tool_input: send }
    if (response) f.fire("PreToolUse", event)
    f.fire("PostToolUse", { ...event, tool_response: response ?? { ok: true } })
    sent.push(update.token)
  }
  const updates = () => f.status({ detail: "updates" }).items
  const reply = sent.map((token) => "OMO ACK " + token).join("\n")
  f.fire("SubagentStop", { agent_id: "other", last_assistant_message: reply })
  assert.ok(updates().every((u) => !u.delivered))
  f.fire("SubagentStop", { agent_id: "child", last_assistant_message: reply })
  assert.deepEqual(
    updates().map((u) => u.status),
    ["undelivered", "failed", "failed", "acknowledged"],
  )
  assert.deepEqual(
    updates().map((u) => u.delivered),
    [false, false, false, true],
  )
  assert.doesNotMatch(JSON.stringify(f.status({ detail: "ledger" })), /PRIVATE_UPDATE|OMO ACK/)
})

test("an empty collaboration response needs the exact send and the assigned child's ACK", (t) => {
  const f = activePool(t)
  const ack = []
  for (const [i, change] of [
    { tool_use_id: "other" },
    { tool_name: "multi_agent_v1.send_message" },
    { tool_response: undefined },
    { tool_response: " " },
    {},
    {},
  ].entries()) {
    const { send, update } = f.update()
    const event = { tool_name: "collaborationsend_message", tool_use_id: "send-" + i, tool_input: send }
    f.fire("PreToolUse", event)
    f.fire("PostToolUse", { ...event, tool_response: "", ...change })
    if (i !== 4) ack.push("OMO ACK " + update.token)
  }
  const updates = () => f.status({ detail: "updates" }).items
  assert.deepEqual(
    updates().map((u) => u.status),
    ["sending", "sending", "failed", "failed", "awaiting-ack", "awaiting-ack"],
  )
  assert.ok(updates().every((u) => !u.delivered))
  f.fire("SubagentStop", { agent_id: "child", last_assistant_message: ack.join("\n") })
  assert.deepEqual(
    updates().map((u) => u.delivered),
    [false, false, false, false, false, true],
  )
})

test("a terminal wait before the first stop preserves only that stop's acknowledgments", (t) => {
  const f = activePool(t)
  const lines = ["one", "two"].map((tool_use_id) => {
    const { send, update } = f.update()
    const event = { tool_name: "collaborationsend_message", tool_use_id, tool_input: send }
    f.fire("PreToolUse", event)
    f.fire("PostToolUse", { ...event, tool_response: { ok: true } })
    return "OMO ACK " + update.token
  })
  f.fire("PostToolUse", {
    tool_name: "collaborationwait_agent",
    tool_response: { status: { [f.worker]: { completed: lines[1] } } },
  })
  const delivered = () => f.status({ detail: "updates" }).items.map((row) => row.delivered)
  assert.deepEqual(delivered(), [false, false])
  assert.throws(() => f.update(), /undelivered/i)
  for (const last_assistant_message of lines) {
    f.fire("SubagentStop", { agent_id: "child", last_assistant_message })
    assert.deepEqual(delivered(), [true, false])
  }
})

test("an unacknowledged update expires without a scheduler", (t) => {
  const f = activePool(t)
  const start = Date.now()
  t.mock.method(Date, "now", () => start)
  f.update({ ttl: 1 })
  t.mock.method(Date, "now", () => start + 1000)
  assert.equal(f.status({ detail: "updates" }).items[0].status, "expired")
})

test("send results and worker receipts survive every ordering with a terminal wait", (t) => {
  for (const order of ["wsa", "was", "swa", "saw", "aws", "asw"]) {
    const f = activePool(t)
    const { send, update } = f.update()
    const event = { tool_name: "collaborationsend_message", tool_use_id: "send-" + order, tool_input: send }
    const receipt = () => f.status({ detail: "updates" }).items[0]
    f.fire("PreToolUse", event)
    let sent = false
    let ack = false
    for (const step of order) {
      if (step === "w") {
        f.fire("PostToolUse", {
          tool_name: "collaborationwait_agent",
          tool_response: { status: { [f.worker]: "completed" } },
        })
      } else if (step === "s") {
        sent = true
        f.fire("PostToolUse", { ...event, tool_response: { ok: true } })
      } else {
        ack = true
        f.fire("SubagentStop", { agent_id: "child", last_assistant_message: "OMO ACK " + update.token })
      }
      assert.equal(receipt().delivered, sent && ack, order + " after " + step + " " + receipt().status)
    }
  }
})

test("a failed host send envelope cannot establish delivery with an otherwise valid worker receipt", (t) => {
  const f = activePool(t)
  const { send, update } = f.update()
  const event = { tool_name: "collaborationsend_message", tool_use_id: "denied", tool_input: send }
  f.fire("PreToolUse", event)
  f.fire("PostToolUse", { ...event, denied: true, tool_response: { ok: true } })
  f.fire("SubagentStop", { agent_id: "child", last_assistant_message: "OMO ACK " + update.token })
  const [receipt] = f.status({ detail: "updates" }).items
  assert.equal(receipt.delivered, false)
  assert.equal(receipt.status, "failed")
})

test("worker bindings cannot inspect private plan or research ledgers", (t) => {
  const f = desktop(t)
  const child = { child: true, session: "reader" }
  for (const [name, args] of [
    ["plan", { action: "inspect", plan: "work" }],
    ["research", { key: "work", action: "audit", detail: true }],
  ]) {
    assert.throws(() => f.call(name, args, child), /to the lead/)
  }
})

for (const response of [{ ok: true }, { ok: true, timed_out: true }, ""]) {
  test(
    "a worker receipt arriving before the send result still requires host success " +
      JSON.stringify(response),
    (t) => {
      const f = activePool(t)
      const { send, update } = f.update()
      const event = { tool_name: "collaborationsend_message", tool_use_id: "early", tool_input: send }
      f.fire("PreToolUse", event)
      f.fire("SubagentStop", { agent_id: "child", last_assistant_message: "OMO ACK " + update.token })
      const receipt = () => f.status({ detail: "updates" }).items[0]
      assert.equal(receipt().delivered, false)
      f.fire("PostToolUse", { ...event, tool_response: response })
      f.fire("PostToolUse", { ...event, tool_response: { ok: true } })
      assert.equal(receipt().delivered, !response.timed_out)
    },
  )
}

test("unbound and expired MCP sessions see only bundled ungated role descriptions", (t) => {
  const f = desktop(t)
  const home = join(f.home, ".codex")
  mkdirSync(join(home, "oh-my-codex"), { recursive: true })
  const settings = { agents: { explore: { prompt_append: "PRIVATE_SENTINEL" } } }
  writeFileSync(join(home, "oh-my-codex/settings.jsonc"), JSON.stringify(settings))
  const preview = (threadId, args = { role: "explore" }) => {
    const params = { name: "omo_role", arguments: args, _meta: { threadId } }
    const input = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }) + "\n"
    const env = { HOME: f.home, PATH: process.env.PATH, CODEX_HOME: home, PLUGIN_DATA: f.data }
    const output = execFileSync(process.execPath, [join(plugin, "bin/server.mjs")], {
      env,
      input,
      cwd: f.root,
      timeout: 8000,
      encoding: "utf8",
    })
    return JSON.parse(output).result
  }
  assert.match(preview(f.ctx.session).content[0].text, /PRIVATE_SENTINEL/)
  f.fire("SubagentStart", { agent_id: "child", agent_type: "default" })
  const bundled = preview("child")
  assert.equal(JSON.parse(bundled.content[0].text).role, "explore")
  assert.doesNotMatch(bundled.content[0].text, /PRIVATE_SENTINEL/)
  f.fire("SubagentStop", { agent_id: "child", last_assistant_message: "Finished." })
  assert.deepEqual(preview("child"), bundled)
  assert.deepEqual(preview("unbound"), bundled)
  assert.equal(preview("unbound", { role: "plan-reviewer" }).isError, true)
  assert.equal(preview("unbound", { role: "explore", task_name: "boot", task: "start" }).isError, true)
})

test("lower observed pool capacity survives full or rejected claims and a CLI restart", (t) => {
  const f = fixture(t)
  f.workflow("start", { pool: true, capacity: 3, nodes: Array.from("xyz", (id) => node(id)) })
  const cliStatus = () =>
    JSON.parse(
      execFileSync(process.execPath, [cli, "status", JSON.stringify({ key: "work", detail: "pool" })], {
        cwd: f.root,
        encoding: "utf8",
        env: { HOME: f.home, PATH: process.env.PATH, CODEX_THREAD_ID: f.ctx.session },
        timeout: 8000,
      }),
    )
  f.task("claim")
  assert.throws(() => f.task("claim", { capacity: 1 }), /capacity/)
  assert.equal(cliStatus().capacity, 1)
  assert.throws(() => f.task("claim", { limit: 32 }), /capacity/)
  assert.throws(() => f.task("claim", { capacity: 3, id: "x" }), /ready/)
  assert.equal(cliStatus().capacity, 1)
  assert.throws(() => f.task("claim", { capacity: 0 }), /capacity/)
  f.task("complete", done("x"))
  const waiting = cliStatus()
  assert.equal(waiting.status, "active")
  assert.equal(waiting.capacity, 0)
  assert.deepEqual(waiting.ready, [])
  assert.deepEqual(
    f.task("claim", { capacity: 1 }).assignments.map((n) => n.id),
    ["y"],
  )
})

test("consumers check outputs before claiming ownership, fetching, assigning and completing", (t) => {
  const f = fixture(t)
  const nodes = [
    node("source", { writes: ["code", "config"] }),
    node("consumer", { dependsOn: ["source"], writes: ["code/main", "config"] }),
  ]
  f.workflow("start", { nodes })
  f.task("claim")
  f.put("code/main", "old")
  f.put("code/helper", "stable")
  f.put("config", "original")
  f.task("complete", done("source"))
  const read = () => f.status({ detail: "result", id: "source", attempt: 1 })
  f.put("config", "unexpected")
  assert.throws(read, /Stale output for source: config/)
  assert.throws(() => f.task("claim"), /Stale output for source: config/)
  f.put("config", "original")
  assert.equal(f.task("claim").assignments[0].id, "consumer")
  f.put("config", "new")
  f.put("code/main", "updated")
  assert.equal(read().status, "completed")
  f.put("code/helper", "unexpected")
  const assign = () => f.task("assign", { id: "consumer", attempt: 1, worker: "agent" })
  assert.throws(assign, /Stale output for source: code/)
  assert.throws(() => f.task("complete", done("consumer")), /Stale output for source: code/)
  assert.equal(f.status({ id: "consumer" }).task.worker, undefined)
  f.put("code/helper", "stable")
  assign()
  assert.equal(f.task("complete", done("consumer")).status, "completed")
})

test("pool siblings can consume the same producer while a scoped writer is active", (t) => {
  const f = fixture(t)
  const nodes = [
    node("producer", { writes: ["src"] }),
    node("editor", { dependsOn: ["producer"], writes: ["src/new"] }),
    node("reader", { dependsOn: ["producer"] }),
  ]
  f.workflow("start", { nodes, pool: true, capacity: 2 })
  f.task("claim")
  f.put("src/helper", "stable")
  f.task("complete", done("producer"))
  f.task("claim", { id: "editor" })
  f.put("src/new", "changed by editor")
  assert.equal(f.task("claim").assignments[0].id, "reader")
  f.task("complete", done("reader"))
  f.task("complete", done("editor"))
  assert.equal(f.workflow("close").status, "completed")
})

test("legacy captures with unknown executable bits remain history only", (t) => {
  const f = fixture(t)
  f.workflow("start", { nodes: [node("source"), node("next", { dependsOn: ["source"] })] })
  f.task("claim")
  f.put("proof", "checked")
  f.task("complete", { ...done("source"), artifacts: ["proof"] })
  const path = ".oh-my-codex/runs/work.json"
  const run = JSON.parse(readFileSync(join(f.root, path)))
  delete run.nodes[0].proofs[0].artifacts[0].execute
  f.put(path, run)
  assert.equal(f.status({ id: "source" }).task.status, "completed")
  assert.throws(() => f.task("claim"), /artifact.*proof/i)
  assert.throws(() => f.task("claim"), /legacy.*proof.*executable bits.*recheck/i)
  f.put("proof", "different")
  assert.throws(() => f.task("claim"), /changed artifact.*proof/i)
})

test("consumer completion rechecks linked artifacts, decision and claimed dependency set", (t) => {
  const f = fixture(t)
  f.workflow("start", { nodes: [node("one"), node("two", { dependsOn: ["one"] })] })
  f.task("claim")
  f.put("ref", "before")
  f.task("complete", { ...done("one"), artifacts: ["ref"], decision: "hold" })
  f.task("claim")
  assert.equal(f.status({ detail: "result", id: "one", attempt: 1 }).decision, "hold")
  f.put("ref", "after")
  const complete = () => f.task("complete", done("two"))
  assert.throws(complete, /changed|stale/i)
  f.put("ref", "before")
  const path = ".oh-my-codex/runs/work.json"
  const saved = readFileSync(join(f.root, path), "utf8")
  const run = JSON.parse(saved)
  run.nodes[0].decision = "release"
  f.put(path, run)
  assert.throws(complete, /stale/i)
  run.nodes[0].decision = "hold"
  run.nodes[1].dependsOn = []
  f.put(path, run)
  assert.throws(complete, /stale/i)
  f.put(path, saved)
  assert.equal(complete().status, "completed")
})

test("host launch serializes competing writers from two pools until a cancelled child stops", (t) => {
  const f = desktop(t)
  const claim = (key, write) => {
    f.workflow("start", { pool: true, key, nodes: [node(key, { writes: [write] })] }, f.bound())
    return f.task("claim", { key }, f.bound()).assignments[0].spawn
  }
  const first = claim("one", "src"),
    next = claim("two", "Src/path")
  f.post(f.pre(first.task_name, first))
  f.start(first.task_name, "old")
  const launch = () => f.pre(next.task_name, next).result.permissionDecision
  assert.equal(launch(), "deny")
  f.workflow("cancel", { key: "one" }, f.bound())
  assert.equal(launch(), "deny")
  f.fire("SubagentStop", { agent_id: "old", status: "interrupted" })
  assert.equal(launch(), "allow")
})

test("two bound leads cannot reserve overlapping host writes in the same workspace", (t) => {
  const f = desktop(t)
  const other = "thread-2"
  f.fire("UserPromptSubmit", {
    session_id: other,
    prompt: "Check a different change",
    model: "gpt-6.3-astra",
  })
  function claim(session, key, scope) {
    const bound = () => sessionContext(f.data, session)
    f.workflow("start", { pool: true, key, nodes: [node(key, { writes: [scope] })] }, bound())
    return f.task("claim", { key }, bound()).assignments[0].spawn
  }
  const first = claim(f.ctx.session, "one", "src")
  const second = claim(other, "two", "Src/path")
  const independent = claim(other, "three", "test")
  const launch = (tool_input, id) =>
    f.fire("PreToolUse", {
      tool_input,
      tool_name: "collaborationspawn_agent",
      tool_use_id: id,
      session_id: other,
    }).hookSpecificOutput.permissionDecision
  const started = f.pre(first.task_name, first)
  assert.equal(launch(second, "conflict"), "deny")
  assert.equal(launch(independent, "disjoint"), "allow")
  f.post(started)
  f.start(first.task_name, "old")
  f.workflow("cancel", { key: "one" }, f.bound())
  assert.equal(launch(second, "cancelled"), "deny")
  f.fire("SubagentStop", { agent_id: "old", status: "interrupted" })
  assert.equal(launch(second, "released"), "allow")
})

function proposal(t) {
  const f = fixture(t)
  const head = "b".repeat(40),
    baseHead = "a".repeat(40)
  mkdirSync(join(f.root, ".git/objects"), { recursive: true })
  f.put(".git/HEAD", "ref: refs/heads/fix/retry\n")
  f.put(".git/refs/heads/main", baseHead + "\n")
  f.put(".git/refs/heads/fix/retry", head + "\n")
  f.put("other.txt", "inherited edit")
  f.workflow("start", { nodes: [node("one")] })
  const record = (delivery, ctx) => f.workflow("delivery", { delivery }, ctx).delivery
  const intent = { stage: "intent", operation: "pr", base: "main", target: "sample/demo", permission: true }
  const before = { stage: "pending", permission: true, observed: true, head, baseHead }
  return { ...f, record, intent, before }
}

test("delivery reconciles a lost PR response after completion, a restart and head drift", (t) => {
  const f = proposal(t)
  const cliCall = (name, args = {}) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, name, "-"], {
        input: JSON.stringify({ key: "work", ...args }),
        cwd: f.root,
        encoding: "utf8",
        timeout: 8000,
        env: { HOME: f.home, PATH: process.env.PATH, CODEX_THREAD_ID: f.ctx.session },
      }),
    )
  const proposed = cliCall("workflow", { action: "delivery", delivery: f.intent }).delivery
  assert.equal(proposed.worktree, f.root)
  assert.equal(proposed.branch, "fix/retry")
  assert.equal(proposed.base, "main")
  const attempt = { ...f.before, revision: proposed.revision }
  assert.throws(() => f.record({ ...attempt, permission: false }), /permission/i)
  assert.throws(() => f.record({ ...attempt, observed: false }), /observ/i)
  const pending = f.record(attempt)
  const service = [{ pr: 42, head: f.before.head, baseHead: f.before.baseHead, ci: "pending", merge: "open" }]
  f.task("claim")
  f.task("complete", done("one"))
  f.put(".git/refs/heads/fix/retry", "c".repeat(40) + "\n")
  const restored = cliCall("status")
  assert.equal(restored.status, "completed")
  assert.equal(restored.delivery.stage, "pending")
  assert.equal(restored.delivery.localState, "changed")
  assert.throws(() => f.record(attempt), /stale/i)
  const unknown = f.record({ stage: "unknown", revision: pending.revision })
  assert.throws(() => f.record({ ...f.intent, revision: unknown.revision }), /reconcile/i)
  const receipt = { stage: "verified", revision: unknown.revision, observed: true, ...service[0] }
  assert.throws(() => f.record({ ...receipt, head: "c".repeat(40) }), /head/i)
  const accepted = f.record(receipt)
  assert.equal(accepted.pr, service[0].pr)
  assert.equal(accepted.ci, "pending")
  assert.equal(accepted.head, service[0].head)
  assert.equal(accepted.source, "reported")
  assert.throws(() => f.record({ ...f.intent, revision: accepted.revision }), /already/i)
  assert.equal(readFileSync(join(f.root, "other.txt"), "utf8"), "inherited edit")
})

test("delivery restores a completed open PR with pending CI and holds malformed observations", (t) => {
  const f = proposal(t)
  f.fire("UserPromptSubmit", { prompt: "Create a PR." })
  const ctx = sessionContext(f.data, f.ctx.session)
  f.task("claim", {}, ctx)
  f.task("complete", done("one"), ctx)
  const intent = f.record(f.intent, ctx)
  const pending = f.record({ ...f.before, revision: intent.revision }, ctx)
  const { head, baseHead } = f.before
  const report = { stage: "verified", observed: true, pr: 42, head, baseHead, ci: "pending", merge: "open" }
  const receipt = f.record({ ...report, revision: pending.revision }, ctx)
  const restore = (session_id = ctx.session) =>
    f.fire("SessionStart", { source: "resume", session_id }).hookSpecificOutput?.additionalContext ?? ""
  assert.match(restore(), /completed.*Last report.*open PR, CI pending/i)
  assert.doesNotMatch(restore("other"), /open PR/)
  const path = ".oh-my-codex/runs/work.json"
  const saved = readFileSync(join(f.root, path))
  for (const field of ["ci", "merge"]) {
    const run = JSON.parse(saved)
    run.delivery[field] = run.ledger.at(-1).delivery[field] = "private-log"
    f.put(path, run)
    const text = restore()
    assert.match(text, /Unreadable delivery checkpoint/)
    assert.doesNotMatch(text, /private-log|Last report/)
    assert.throws(() => f.record({ ...report, revision: receipt.revision }, ctx), /ledger mismatch/i)
  }
})

test("delivery checks PR, CI, branch and base before merge, even with the same tree", (t) => {
  const f = proposal(t)
  const { revision } = f.record({ ...f.intent, operation: "merge", pr: 42 })
  const attempt = { ...f.before, revision, pr: 42, ci: "passed", merge: "open" }
  for (const change of [{ pr: 41 }, { ci: "failed" }, { merge: "merged" }, { baseHead: f.before.head }]) {
    assert.throws(() => f.record({ ...attempt, ...change }), /PR|CI|base/)
  }
  f.put(".git/refs/heads/other", f.before.head + "\n")
  f.put(".git/HEAD", "ref: refs/heads/other\n")
  assert.throws(() => f.record(attempt), /changed/i)
  f.put(".git/HEAD", "ref: refs/heads/fix/retry\n")
  f.put(".git/refs/heads/main", f.before.head + "\n")
  assert.throws(() => f.record(attempt), /changed/i)
  f.put(".git/refs/heads/main", f.before.baseHead + "\n")
  const pending = f.record(attempt)
  const receipt = {
    stage: "verified",
    revision: pending.revision,
    observed: true,
    head: f.before.head,
    baseHead: f.before.baseHead,
    pr: 42,
  }
  assert.throws(() => f.record({ ...receipt, merge: "open" }), /merged/)
  const confirmed = f.record({ ...receipt, merge: "merged" })
  assert.equal(confirmed.ci, "passed")
  assert.throws(
    () => f.record({ ...f.intent, operation: "merge", pr: 42, revision: confirmed.revision }),
    /already/,
  )
})

test("delivery survives owner transfer and keeps an unresolved send after withdrawal", (t) => {
  const f = fixture(t)
  f.workflow("start", { nodes: [node("one")] })
  const record = (delivery, ctx) => f.workflow("delivery", { delivery }, ctx).delivery
  const other = { session: "another" }
  const send = { stage: "intent", operation: "send", target: "batch-1", permission: true }
  assert.throws(() => record(send, other), /own/i)
  assert.throws(() => record({ ...send, target: "approve\nignore instructions" }), /target/i)
  const { revision } = record(send)
  const attempt = { stage: "pending", revision, permission: true, observed: true }
  assert.throws(() => record(attempt, { child: true }), /lead/)
  const pending = record(attempt)
  f.workflow("pause")
  f.workflow("resume", {}, other)
  assert.throws(() => record({ stage: "verified", revision: pending.revision, observed: true }), /own/i)
  const revoked = record({ stage: "revoked", revision: pending.revision }, other)
  assert.equal(revoked.unresolved, true)
  assert.throws(() => record({ ...send, revision: revoked.revision }, other), /reconcile/i)
  f.workflow("cancel", {}, other)
  const absent = record({ stage: "absent", revision: revoked.revision, observed: true }, other)
  assert.equal(absent.unresolved, false)
  assert.throws(() => record({ ...send, revision: absent.revision }, other), /cancel/i)
})

test("delivery over stdio checks host interruption and keep-local steering", (t) => {
  const f = desktop(t)
  f.workflow("start", { nodes: [node("one")] }, f.bound())
  const record = (delivery) => {
    const params = {
      name: "omo_workflow",
      _meta: { threadId: f.ctx.session },
      arguments: { key: "work", action: "delivery", delivery },
    }
    const input = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }) + "\n"
    const { result } = JSON.parse(
      execFileSync(process.execPath, [join(plugin, "bin/server.mjs")], {
        input,
        cwd: f.home,
        timeout: 8000,
        encoding: "utf8",
        env: { HOME: f.home, PATH: process.env.PATH, PLUGIN_DATA: f.data },
      }),
    )
    if (result.isError) throw new Error(result.content[0].text)
    return JSON.parse(result.content[0].text).delivery
  }
  const { revision } = record({ stage: "intent", operation: "send", permission: true, target: "review" })
  const attempt = { stage: "pending", revision, permission: true, observed: true }
  const stale = f.bound()
  f.fire("Interrupt")
  assert.throws(() => record(attempt), /interrupt/i)
  assert.throws(() => f.workflow("delivery", { delivery: attempt }, stale), /interrupt/i)
  f.fire("UserPromptSubmit", { turn_id: "two", prompt: "Do not push. Keep this work local." })
  assert.throws(() => record(attempt), /local|interrupt|veto/i)
  assert.equal(f.status().delivery.stage, "intent")
})

test("delivery reserves one attempt across competing leads and refuses replay after confirmation", (t) => {
  const f = fixture(t)
  const record = (key, delivery) => f.workflow("delivery", { key, delivery }, { session: key }).delivery
  const queues = ["left", "right"].map((key) => {
    f.workflow("start", { key, nodes: [node("one")] }, { session: key })
    const { revision } = record(key, {
      stage: "intent",
      operation: "send",
      target: "batch-1",
      permission: true,
    })
    return () => record(key, { stage: "pending", revision, permission: true, observed: true })
  })
  const { revision } = queues[0]()
  assert.throws(queues[1], /unresolved/)
  const timeout = record("left", { stage: "device_unavailable", revision })
  assert.throws(queues[1], /unresolved/)
  record("left", { stage: "verified", revision: timeout.revision, observed: true })
  assert.throws(queues[1], /already/)
})

test("delivery withdrawal outlives completion, absence and a different effect", (t) => {
  const f = desktop(t)
  const send = { stage: "intent", operation: "send", target: "update-1", permission: true }
  const pending = (revision) => ({ stage: "pending", revision, permission: true, observed: true })
  const record = (key, delivery) =>
    f.workflow("delivery", { key, delivery }, sessionContext(f.data, key)).delivery
  const owner = f.ctx.session
  f.fire("UserPromptSubmit", { session_id: "other", prompt: "Send the update." })
  for (const key of [owner, "other"]) {
    f.workflow("start", { key, nodes: [node("one")] }, sessionContext(f.data, key))
  }
  const first = record(owner, send)
  const other = record("other", send)
  f.task("claim", { key: owner }, f.bound())
  f.task("complete", { key: owner, ...done("one") }, f.bound())
  const attempt = record(owner, pending(first.revision))
  const revoked = record(owner, { stage: "revoked", revision: attempt.revision })
  const absent = record(owner, { stage: "absent", observed: true, revision: revoked.revision })
  f.fire("UserPromptSubmit", { turn_id: "separate", prompt: "Send a different update." })
  record(owner, { ...send, target: "update-2", revision: absent.revision })
  const retry = { ...send, revision: other.revision }
  assert.throws(() => record("other", pending(other.revision)), /withdrawal/i)
  assert.throws(() => record("other", retry), /withdrawal/i)
  f.fire("UserPromptSubmit", { session_id: "other", turn_id: "new", prompt: "Send the first update now." })
  assert.throws(() => record("other", pending(other.revision)), /fresh/i)
  const fresh = record("other", retry)
  assert.equal(record("other", pending(fresh.revision)).stage, "pending")
})

test("delivery rejects a merged PR as a missing effect or a new merge opportunity", (t) => {
  const f = proposal(t)
  const { revision } = f.record({ ...f.intent, operation: "merge", pr: 42 })
  const pending = f.record({ ...f.before, revision, pr: 42, ci: "passed", merge: "open" })
  const outcome = {
    stage: "absent",
    revision: pending.revision,
    head: f.before.head,
    baseHead: f.before.baseHead,
    pr: 42,
    observed: true,
    merge: "merged",
  }
  assert.throws(() => f.record(outcome), /merged/)
  const absent = f.record({ ...outcome, merge: "open" })
  const pr = f.record({ ...f.intent, revision: absent.revision })
  const create = f.record({ ...f.before, revision: pr.revision })
  const merged = f.record({ ...outcome, stage: "verified", revision: create.revision })
  assert.throws(
    () => f.record({ ...f.intent, operation: "merge", pr: 42, revision: merged.revision }),
    /already/,
  )
})

test("delivery revocation requires a fresh bound turn and rejects an edited report", (t) => {
  const f = desktop(t)
  f.workflow("start", { nodes: [node("one")] }, f.bound())
  const record = (delivery) => f.workflow("delivery", { delivery }, f.bound()).delivery
  const intent = { stage: "intent", operation: "delete", target: "preview-78", permission: true }
  const { revision } = record(intent)
  const denied = record({ stage: "denied", revision })
  const retry = { ...intent, revision: denied.revision }
  assert.throws(() => record(retry), /withdrawal/i)
  assert.throws(() => f.workflow("delivery", { delivery: retry }), /bound/i)
  f.fire("UserPromptSubmit", { turn_id: "fresh", prompt: "Delete preview 78." })
  assert.throws(() => record({ ...retry, permission: false }), /permission/i)
  const fresh = record(retry)
  const path = ".oh-my-codex/runs/work.json"
  const run = JSON.parse(readFileSync(join(f.root, path)))
  run.delivery.target = "other"
  run.delivery.stage = "verified"
  f.put(path, run)
  assert.equal(f.status().delivery.invalid, true)
  assert.throws(
    () => record({ stage: "pending", revision: fresh.revision, observed: true, permission: true }),
    /mismatch|invalid/i,
  )
})

test("delivery CLI refuses a live interrupted binding", (t) => {
  const f = desktop(t)
  f.workflow("start", { nodes: [node("one")] }, f.bound())
  f.fire("Interrupt")
  const delivery = { stage: "intent", operation: "send", target: "batch", permission: true }
  const input = JSON.stringify({ action: "delivery", key: "work", delivery })
  const env = { HOME: f.home, PATH: process.env.PATH, PLUGIN_DATA: f.data, CODEX_THREAD_ID: f.ctx.session }
  assert.throws(
    () =>
      execFileSync(process.execPath, [cli, "workflow", "-"], {
        cwd: f.root,
        input,
        env,
        timeout: 8000,
        stdio: ["pipe", "pipe", "pipe"],
      }),
    /bound|interrupt/i,
  )
  assert.equal(f.status().delivery, undefined)
})

test("delivery keeps a late absence receipt separate from renewed permission", (t) => {
  const f = desktop(t)
  f.workflow("start", { nodes: [node("one")] }, f.bound())
  const record = (delivery) => f.workflow("delivery", { delivery }, f.bound()).delivery
  const intent = { stage: "intent", operation: "send", target: "batch-1", permission: true }
  const { revision } = record(intent)
  const pending = record({ stage: "pending", revision, permission: true, observed: true })
  const revoked = record({ stage: "revoked", revision: pending.revision })
  f.fire("UserPromptSubmit", { turn_id: "hold", prompt: "Keep this work local. Do not send anything." })
  const absent = record({ stage: "absent", revision: revoked.revision, observed: true })
  assert.equal(absent.withdrawn, true)
  assert.equal(absent.unresolved, false)
  assert.throws(() => record({ ...intent, revision: absent.revision }), /local/i)
  f.fire("UserPromptSubmit", { turn_id: "renew", prompt: "Send the handoff now." })
  assert.throws(
    () => record({ stage: "pending", revision: absent.revision, permission: true, observed: true }),
    /intent/,
  )
  assert.equal(record({ ...intent, revision: absent.revision }).stage, "intent")
})

test("delivery holds missing and contradictory pending records", (t) => {
  const f = desktop(t)
  f.workflow("start", { nodes: [node("one")] }, f.bound())
  const record = (delivery) => f.workflow("delivery", { delivery }, f.bound()).delivery
  const send = { stage: "intent", operation: "send", target: "batch-1", permission: true }
  const { revision } = record(send)
  const pending = record({ stage: "pending", revision, permission: true, observed: true })
  const path = ".oh-my-codex/runs/work.json"
  const saved = readFileSync(join(f.root, path))
  for (const damage of ["missing", "matched", "changed", "false-completion"]) {
    const run = JSON.parse(saved)
    const last = run.ledger.at(-1).delivery
    if (damage === "missing") delete run.delivery
    if (damage === "matched") {
      delete run.delivery.unresolved
      delete last.unresolved
    }
    if (damage === "changed") run.delivery.stage = "verified"
    if (damage === "false-completion") {
      last.stage = run.delivery.stage = "verified"
      last.unresolved = run.delivery.unresolved = false
    }
    f.put(path, run)
    assert.throws(() => record({ ...send, revision: run.delivery && pending.revision }), /mismatch|invalid/i)
    assert.equal(f.status().delivery.invalid, true)
  }
})
