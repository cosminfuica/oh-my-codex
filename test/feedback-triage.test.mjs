import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { fixture } from "./fixture.mjs"
import { write } from "../plugins/oh-my-codex/lib/storage.mjs"

const script = resolve(import.meta.dirname, "../scripts/feedback.mjs")
const report = {
  component: "workers",
  expected: "result",
  actual: "missing-result",
  impact: "delay",
  workaround: "manual",
  confidence: "low",
  steps: ["dispatch", "wait", "stop"],
}

function setup(t) {
  const f = fixture(t)
  const invoke = (...args) => {
    const child = spawnSync(process.execPath, [script, ...args], {
      cwd: f.root,
      encoding: "utf8",
      timeout: 10_000,
      env: { PATH: f.home, CODEX_HOME: f.home, PLUGIN_DATA: f.data },
    })
    assert.ifError(child.error)
    if (child.status) throw new Error(child.stderr)
    return JSON.parse(child.stdout)
  }
  const record = (fields = {}) => f.call("feedback", { ...report, ...fields }).id
  const get = () => invoke("list")[0]
  const review = (verdict) => {
    const { id, revision } = get()
    return invoke("review", id, revision, verdict)
  }
  return { ...f, invoke, record, get, review }
}

// The provider keeps real issue state between CLI processes and can lose the create response.
function provider(f, fail = false) {
  writeFileSync(
    join(f.home, "gh"),
    `#!${process.execPath}
const fs = require("node:fs")
const file = __dirname + "/issue.json"
const nameWithOwner = "cosminfuica/oh-my-codex"
const url = "https://github.com/" + nameWithOwner
const [command,action,...args] = process.argv.slice(2)
const issue = fs.existsSync(file) && JSON.parse(fs.readFileSync(file))
if (command === "repo") console.log(JSON.stringify({nameWithOwner,url}))
else if (action === "list") console.log(JSON.stringify(issue ? [issue] : []))
else if (action === "create") {
  const number=issue ? issue.number + 1 : 7
  const next={number,url:url+"/issues/"+number,body:fs.readFileSync(0,"utf8"),labels:[{name:args[args.indexOf("--label")+1]}]}
  fs.writeFileSync(file,JSON.stringify(next))
  if (${fail}) process.exit(1)
  console.log(next.url)
} else if (action === "view") console.log(JSON.stringify(issue))
else process.exit(1)
`,
    { mode: 0o700 },
  )
}

test("single low-confidence events stay local, repeated events become actionable, stale judgments fail", (t) => {
  const f = setup(t)
  const id = f.record()
  const first = f.get()
  assert.deepEqual(f.invoke("due"), { cases: [] })
  assert.throws(() => f.invoke("draft", id), /eligible/)
  f.record()
  assert.throws(() => f.invoke("review", id, first.revision, "reproduced"), /revision/)
  const { cases, assignment } = f.invoke("due")
  assert.equal(cases.length, 1)
  assert.equal(cases[0].id, id)
  assert.ok(assignment.includes(id))
  assert.ok(f.review("unconfirmed").eligible)
  assert.equal(f.invoke("draft", id).label, "needs-triage")
  f.record()
  assert.deepEqual(f.invoke("due"), { cases: [] })
  assert.throws(() => f.invoke("draft", id), /eligible/)
  const saved = "feedback/reviews/" + id + ".json"
  write(f.data, saved, { ...f.get().review, reviewed: "2000-01-01" })
  assert.equal(f.invoke("due").cases[0].count, 3)
  assert.equal(f.review("unrelated").eligible, false)
  assert.throws(() => f.invoke("draft", id), /eligible/)
  assert.deepEqual(f.invoke("due"), { cases: [] })
})

test("critical reports lead the queue, unconfirmed singletons and unrelated events cannot publish", (t) => {
  const f = setup(t)
  const normal = f.record({ confidence: "high" })
  const urgent = f.record({ impact: "critical", actual: "data-loss" })
  assert.deepEqual(
    f.invoke("due").cases.map((r) => r.id),
    [urgent, normal],
  )
  f.review("unconfirmed")
  assert.throws(() => f.invoke("publish", normal, "yes"), /eligible/)
  f.review("unrelated")
  assert.throws(() => f.invoke("publish", normal, "yes"), /eligible/)
})

test("only an exact reviewed draft can post, and its verified issue receives later occurrences locally", (t) => {
  const f = setup(t)
  provider(f)
  const id = f.record({ confidence: "high" })
  f.review("reproduced")
  const draft = f.invoke("draft", id)
  assert.equal(draft.label, "ready-for-agent")
  const file = join(f.home, "issue.json")
  assert.throws(() => f.invoke("publish", id, "yes"), /authorize/)
  assert.ok(!existsSync(file))
  f.record()
  f.review("reproduced")
  assert.throws(() => f.invoke("publish", id, draft.approval), /authorize/)
  assert.ok(!existsSync(file))
  const next = f.invoke("draft", id)
  const receipt = f.invoke("publish", id, next.approval)
  assert.equal(receipt.number, 7)
  const issue = JSON.parse(readFileSync(file))
  assert.equal(issue.body, next.body)
  assert.equal(issue.labels[0].name, "ready-for-agent")
  assert.throws(() => f.invoke("publish", id, next.approval))
  f.record()
  assert.deepEqual(f.invoke("due"), { cases: [] })
  assert.equal(f.get().review.number, 7)
  const related = f.record({ steps: ["dispatch", "stop"] })
  const row = f.invoke("list").find((r) => r.id === related)
  f.invoke("review", related, row.revision, "unconfirmed")
  assert.equal(f.invoke("link", related, "7").created, false)
  assert.equal(f.invoke("list").find((r) => r.id === related).review.number, 7)
  assert.deepEqual(JSON.parse(readFileSync(file)), issue)
})

test("a lost response permits reconciliation across restarts without repeating creation", (t) => {
  const f = setup(t)
  provider(f, true)
  const id = f.record()
  f.record()
  f.review("unconfirmed")
  const draft = f.invoke("draft", id)
  assert.throws(() => f.invoke("publish", id, draft.approval), /create failed/)
  assert.equal(f.get().review.pending, true)
  assert.throws(() => f.invoke("publish", id, draft.approval), /eligible/)
  assert.equal(f.invoke("reconcile", id).number, 7)
  assert.equal(f.get().review.number, 7)
  assert.equal(JSON.parse(readFileSync(join(f.home, "issue.json"))).number, 7)
})

test("an edited inbox cannot inject content into an investigator prompt or an approved draft", (t) => {
  const f = setup(t)
  const id = f.record({ impact: "critical" })
  f.review("reproduced")
  const { approval } = f.invoke("draft", id)
  const file = "feedback/inbox.json"
  const [clean] = JSON.parse(readFileSync(join(f.data, file)))
  for (const patch of [
    { expected: "PRIVATE" },
    { model: "PRIVATE" },
    { body: "PRIVATE" },
    { steps: ["PRIVATE"] },
  ]) {
    write(f.data, file, [{ ...clean, ...patch }])
    for (const args of [["due"], ["draft", id], ["publish", id, approval]]) {
      assert.throws(() => f.invoke(...args), /^Error: Invalid feedback inbox\s*$/)
    }
  }
})
