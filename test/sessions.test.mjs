import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { linkSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { fixture, plugin } from "./fixture.mjs"
import { write } from "../plugins/oh-my-codex/lib/storage.mjs"

const cli = join(plugin, "skills/coding-agent-sessions/scripts/sessions.mjs")
function store(t) {
  const { root, home } = fixture(t)
  const put = (name, records) =>
    write(home, name, records.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n"))
  const run = (...args) =>
    spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8", timeout: 5000 })
  const read = (source, mode, ...args) => {
    const { status, stderr, stdout } = run(mode, "--source", source, "--root", home, ...args)
    assert.equal(status, 0, stderr)
    return JSON.parse(stdout)
  }
  return { home, root, put, run, read }
}

test("session search only returns visible text from the chosen host and workspace", (t) => {
  const { home, root, put, read } = store(t)
  const meta = { type: "session_meta", payload: { id: "fixture-1", cwd: root } }
  const msg = (type, message) => ({ type: "event_msg", payload: { type, message } })
  put("2026/12/14/rollout.jsonl", [
    meta,
    msg("user_message", "Restore the handoff"),
    msg("agent_message", "I checked CLI output."),
    msg("other", "private field"),
    { type: "response_item", payload: { type: "message", text: "private field" } },
    msg("agent_message", "API_KEY=not-a-real-credential"),
    msg("user_message", "Last visible message"),
  ])
  put("other.jsonl", [
    { type: "session_meta", payload: { id: "fixture-2", cwd: home } },
    msg("user_message", "Restore unknown"),
  ])
  put("omo.jsonl", [{ type: "session", id: "fixture-3", cwd: root }])
  const file = "2026/12/14/rollout.jsonl"
  const list = read("codex", "list")
  assert.equal(list.results.length, 1)
  assert.equal(list.results[0].path, file)
  assert.equal(JSON.stringify(list).includes("Restore"), false)
  const hits = (query) => read("codex", "search", "--query", query).results
  assert.equal(hits("rEstOre")[0].snippet, "Restore the handoff")
  assert.equal(hits("unknown").length, 0)
  assert.equal(hits("private").length, 0)
  assert.equal(hits("credential").length, 0)
  const slice = (...args) => read("codex", "read", "--path", file, ...args)
  assert.equal(slice("--limit", "1").messages[0].index, 4)
  assert.equal(slice("--before", "4", "--limit", "1").messages[0].index, 2)
  assert.equal(slice("--after", "1", "--limit", "1").messages[0].text, "I checked CLI output.")
  assert.equal(slice().skipped, 1)
})

test("OMO sessions ignore tool output, hidden fields, malformed and oversized records", (t) => {
  const { put, read, root } = store(t)
  const msg = (role, content) => ({ type: "message", message: { role, content } })
  put("session.jsonl", [
    { type: "session", id: "omo-test", cwd: root },
    msg("user", "Check parser α"),
    msg("toolResult", "not returned"),
    msg("assistant", [
      { type: "text", text: "Found a gap." },
      { type: "thinking", text: "not returned" },
      { type: "toolCall", text: "not returned" },
    ]),
    "corrupt",
    msg("assistant", "x".repeat(2_200_000)),
    msg("assistant", "Last visible message 🙂"),
  ])
  const row = read("omo", "read", "--path", "session.jsonl")
  assert.equal(row.skipped, 2)
  assert.equal(row.messages.length, 3)
  assert.equal(row.messages[0].text, "Check parser α")
  assert.equal(row.messages[1].text, "Found a gap.")
  assert.equal(row.messages[2].text, "Last visible message 🙂")
  assert.equal(read("omo", "search", "--query", "not returned").results.length, 0)
})

test("session handoff requires an explicit source and directory and rejects links, traversal and foreign workspaces", (t) => {
  const { home, root, put, run } = store(t)
  const header = (cwd) => ({ type: "session", id: "demo", cwd })
  put("foreign.jsonl", [header(home)])
  put("mixed.jsonl", [header(root), header(home)])
  put("unrelated.json", [header(root)])
  put("session.jsonl", [header(root)])
  symlinkSync("session.jsonl", join(home, "sym.jsonl"))
  linkSync(join(home, "session.jsonl"), join(home, "link.jsonl"))
  const base = ["read", "--source", "omo", "--root", home]
  for (const path of [
    "../foreign.jsonl",
    "sym.jsonl",
    "link.jsonl",
    "unrelated.json",
    "mixed.jsonl",
    "foreign.jsonl",
    join(home, "session.jsonl"),
  ]) {
    const result = run(...base, "--path", path)
    assert.equal(result.status, 1, path)
    assert.equal(result.stdout, "")
  }
  for (const args of [
    ["list"],
    ["search", "--root", home],
    ["read", "--source", "omo"],
    ["list", "--source", "all", "--root", home],
  ]) {
    assert.equal(run(...args).status, 1)
  }
})
