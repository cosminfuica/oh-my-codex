import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { deliverIssue } from "../scripts/feedback-github.mjs"
import { fixture } from "./fixture.mjs"

const repo = "github.com/cosminfuica/oh-my-codex"
const target = { nameWithOwner: "cosminfuica/oh-my-codex", url: `https://${repo}` }
const id = "0123456789abcdef01234567"
const body = `Report\n\n<!-- omo-feedback:${id} -->`
const label = "needs-triage"
const input = { id, title: "Test report", body, label, beforeCreate: () => true }
const url = `${target.url}/issues/42`
const issue = { number: 42, url, body, labels: [{ name: label }] }

function fakeGh(t, responses) {
  const { root } = fixture(t)
  const path = process.env.PATH
  t.after(() => {
    process.env.PATH = path
  })
  process.env.PATH = root
  const log = join(root, "calls.json")
  writeFileSync(log, "[]")
  writeFileSync(
    join(root, "gh"),
    `#!${process.execPath}
const fs = require("node:fs")
const file = __dirname + "/calls.json"
const calls = JSON.parse(fs.readFileSync(file))
const response = ${JSON.stringify(responses)}[calls.length]
const args = process.argv.slice(2)
calls.push({ args, body: fs.readFileSync(0, "utf8") })
fs.writeFileSync(file, JSON.stringify(calls))
if (process.env.GH_HOST !== "github.com" || process.env.GH_PROMPT_DISABLED !== "1") process.exit(2)
if (response === undefined) {
  console.error("private diagnostic")
  process.exit(1)
}
console.log(typeof response === "string" ? response : JSON.stringify(response))
`,
    { mode: 0o700 },
  )
  return () => JSON.parse(readFileSync(log, "utf8"))
}

test("delivery verifies the repository, scans all states, posts via stdin and reads the issue back", (t) => {
  const calls = fakeGh(t, [target, [], url, issue])
  assert.deepEqual(deliverIssue(input), { number: 42, url, created: true })
  const [check, list, create, view] = calls()
  assert.deepEqual(check.args, ["repo", "view", repo, "--json", "nameWithOwner,url"])
  assert.deepEqual(list.args.slice(0, 6), ["issue", "list", "--repo", repo, "--state", "all"])
  assert.deepEqual(create, {
    args: ["issue", "create", "--repo", repo, "--title", input.title, "--label", label, "--body-file", "-"],
    body,
  })
  assert.deepEqual(view.args, ["issue", "view", "--repo", repo, "42", "--json", "number,url,body,labels"])
})

test("a matching closed issue is reused even after the label changes", (t) => {
  const closed = { ...issue, state: "CLOSED", labels: [] }
  const calls = fakeGh(t, [target, [closed], closed])
  assert.deepEqual(deliverIssue(input), { number: 42, url, created: false })
  assert.deepEqual(
    calls().map(({ args }) => args[1]),
    ["view", "list", "view"],
  )
})

test("an explicit association verifies the issue without posting or requiring an existing marker", (t) => {
  const calls = fakeGh(t, [target, { ...issue, body: "Existing issue" }])
  assert.deepEqual(deliverIssue({ ...input, known: 42 }), { number: 42, url, created: false })
  assert.deepEqual(
    calls().map(({ args }) => args[1]),
    ["view", "view"],
  )
})

test("reconciliation cannot create an issue", (t) => {
  const calls = fakeGh(t, [target, []])
  assert.throws(() => deliverIssue({ id }), /No matching/)
  assert.equal(calls().length, 2)
})

for (const [name, responses, error] of [
  ["wrong host", [{ ...target, url: "https://example.org/cosminfuica/oh-my-codex" }], /repository/],
  ["wrong owner", [{ ...target, nameWithOwner: "other/oh-my-codex" }], /repository/],
  ["invalid list", [target, "private diagnostic"], /^Error: Invalid gh issue list response$/],
  [
    "ambiguous marker",
    [target, [issue, { ...issue, number: 43, url: `${target.url}/issues/43` }]],
    /Multiple/,
  ],
  ["mismatched creation URL", [target, [], "https://example.org/issues/42"], /URL/],
  ["missing label", [target, [], url, { ...issue, labels: [] }], /verification/],
  ["missing marker", [target, [], url, { ...issue, body: "" }], /verification/],
  ["stale match", [target, [issue], { ...issue, body: "" }], /verification/],
  [
    "wrong readback URL",
    [target, [issue], { ...issue, url: `${target.url}/pull/42` }],
    /Invalid GitHub issue/,
  ],
]) {
  test(`delivery stops on ${name}`, (t) => {
    const calls = fakeGh(t, responses)
    assert.throws(() => deliverIssue(input), error)
    assert.equal(calls().length, responses.length)
  })
}

test("a failed create never retries or discloses gh diagnostics", (t) => {
  const calls = fakeGh(t, [target, []])
  assert.throws(() => deliverIssue(input), /^Error: gh issue create failed$/)
  assert.deepEqual(
    calls().map(({ args }) => args[1]),
    ["view", "list", "create"],
  )
})
