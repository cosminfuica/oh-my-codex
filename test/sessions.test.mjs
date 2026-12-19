import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { linkSync, symlinkSync, truncateSync } from "node:fs"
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

test("a single authorized session digest distinguishes visible outcomes from progress and omitted turns", (t) => {
  const { home, root, put, run, read } = store(t)
  const msg = (type, message, phase) => ({ type: "event_msg", payload: { type, message, phase } })
  const records = [
    { type: "session_meta", payload: { cwd: root, id: "preview" } },
    msg("user_message", "Check the report"),
    msg("agent_message", "Reading it now", "commentary"),
    msg("agent_message", "A".repeat(1400), "final_answer"),
    { type: "response_item", payload: { type: "function_call", name: "hidden" } },
  ]
  const digest = () => read("codex", "digest", "--path", "example.jsonl")
  put("example.jsonl", records)
  const first = digest()
  assert.equal(first.firstRequest.text, "Check the report")
  assert.equal(first.outcome.index, 3)
  assert.equal(first.outcome.text.length, 1000)
  assert.equal(first.partial, true)
  assert.doesNotMatch(JSON.stringify(first), /Reading it now|hidden/)
  put("example.jsonl", [
    ...records,
    msg("user_message", "Another request"),
    msg("agent_message", "in progress", "commentary"),
  ])
  assert.equal(digest().outcome, null)
  put("example.jsonl", [...records, msg("agent_message", "password=redaction-needed")])
  assert.equal(digest().outcome, null)
  assert.equal(digest().skipped, 1)
  put("example.jsonl", [...records, { type: "turn_context", payload: { cwd: home } }])
  for (const opts of [[], ["--path", "example.jsonl"], ["--path", "example.jsonl", "--after", "1"]]) {
    const result = run("digest", "--source", "codex", "--root", home, ...opts)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, "")
  }
  put("omo.jsonl", [
    { type: "session", cwd: root, id: "src" },
    { type: "message", message: { role: "user", content: "Analyze the rules" } },
    {
      type: "message",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "Complete" },
          { type: "thinking", text: "hidden" },
        ],
      },
    },
  ])
  const other = read("omo", "digest", "--path", "omo.jsonl")
  assert.equal(other.outcome.text, "Complete")
  assert.equal(other.partial, false)
})

test("session projections and file or stdin searches keep redaction and scope checks", (t) => {
  const { home, root, put, run, read } = store(t)
  put("sample.jsonl", [
    { type: "session", cwd: root, id: "sample" },
    { type: "message", message: { role: "user", content: "Remember the marker" } },
    { type: "message", message: { role: "user", content: "password=omitted" } },
  ])
  write(root, "match.txt", "marker\n")
  const hits = read("omo", "search", "--query-file", "match.txt", "--pick", "id, role")
  assert.deepEqual(hits.results, [{ id: "sample", role: "user" }])
  const row = read("omo", "read", "--path", "sample.jsonl", "--pick", "index")
  assert.deepEqual(row, { messages: [{ index: 1 }], visibleCount: 2, skipped: 1, partial: true })
  const args = ["search", "--source", "omo", "--root", home, "--query-file"]
  const stdin = (input) =>
    spawnSync(process.execPath, [cli, ...args, "-", "--pick", "id"], { cwd: root, input, encoding: "utf8" })
  assert.deepEqual(JSON.parse(stdin("marker").stdout).results, [{ id: "sample" }])
  assert.deepEqual(JSON.parse(stdin("omitted").stdout).results, [])
  assert.equal(stdin("x".repeat(1025)).status, 1)
  for (const extra of [
    [".env"],
    ["../match.txt"],
    ["match.txt", "--query", "marker"],
    ["match.txt", "--pick", "constructor"],
  ]) {
    const result = run(...args, ...extra)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, "")
  }
  write(root, ".oh-my-codex/settings.jsonc", { enabled_skills: [] })
  assert.match(run(...args, "match.txt").stderr, /disabled/)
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
      { type: "text", text: "not returned", channel: "analysis" },
      { type: "toolCall", text: "not returned" },
    ]),
    "corrupt",
    msg("assistant", "x".repeat(2_200_000)),
    msg("assistant", "Last visible message 🙂"),
  ])
  const row = read("omo", "read", "--path", "session.jsonl")
  assert.equal(row.skipped, 2)
  assert.equal(row.partial, true)
  assert.equal(row.messages.length, 3)
  assert.equal(row.messages[0].text, "Check parser α")
  assert.equal(row.messages[1].text, "Found a gap.")
  assert.equal(row.messages[2].text, "Last visible message 🙂")
  assert.equal(read("omo", "search", "--query", "not returned").results.length, 0)
})

test("no path or first match escapes a later change of workspace or host", (t) => {
  const { root, home, put, read, run } = store(t)
  const codex = { type: "session_meta", payload: { id: "local", cwd: root } }
  const omo = { type: "session", cwd: root, id: "local" }
  const user = { type: "event_msg", payload: { type: "user_message", message: "Match" } }
  const text = { type: "message", message: { role: "user", content: "Match" } }
  const foreign = { type: "turn_context", payload: { cwd: home } }
  put("mixed.jsonl", [codex, user, foreign])
  put("large.jsonl", [codex, user, { ...foreign, padding: "x".repeat(2_200_000) }])
  put("overflow.jsonl", [codex, user, { type: "response_item", padding: "x".repeat(4_200_000) }])
  put("thread.jsonl", [codex, user, { ...user, thread_id: "different" }])
  put("damaged.jsonl", [codex, user, '{"type":"session_meta"'])
  put("child.jsonl", [{ ...codex, payload: { ...codex.payload, source: { subagent: {} } } }, user])
  put("header.jsonl", [omo, text, { ...omo, cwd: home }])
  put("host.jsonl", [omo, text, user])
  for (const source of ["codex", "omo"]) {
    assert.deepEqual(read(source, "list"), { results: [], partial: true })
    assert.deepEqual(read(source, "search", "--query", "Match"), { results: [], partial: true })
  }
  for (const file of ["mixed", "large", "overflow", "thread", "damaged", "child"]) {
    const result = run("read", "--source", "codex", "--root", home, "--path", file + ".jsonl")
    assert.equal(result.status, 1, file)
    assert.equal(result.stdout, "")
  }
})

test("handoff excludes embedded secrets, private context and hidden text before matching or clipping", (t) => {
  const { root, put, read } = store(t)
  const message = (message, extra) => ({
    type: "event_msg",
    payload: { type: "user_message", message, ...extra },
  })
  put("chosen.jsonl", [
    { type: "session_meta", payload: { id: "local", cwd: root } },
    { type: "turn_context", payload: { cwd: root } },
    message("Keep the pagination fix."),
    message("omitted " + "x".repeat(2200) + " https://user:dummy@example.invalid"),
    message("See https://omitted@example.invalid/"),
    message("-----BEGIN TEST_V2 PRIVATE KEY----- omitted"),
    message('Example "api_key" = "omitted"'),
    message("<environment_context>omitted</environment_context>"),
    message("/Users/omitted/project"),
    message("omitted", { hidden: true }),
    message("omitted", { visible: "false" }),
    message("omitted", { channel: "analysis" }),
    message("omitted", { visibility: "private" }),
    message("omitted", { message: ["omitted"] }),
    message("omitted", { role: "developer" }),
    { ...message("omitted"), role: "system" },
  ])
  const row = read("codex", "read", "--path", "chosen.jsonl")
  assert.deepEqual(
    row.messages.map((m) => m.text),
    ["Keep the pagination fix."],
  )
  assert.deepEqual(read("codex", "search", "--query", "omitted"), { results: [], partial: true })
})

test("a chosen file cannot be redirected, and oversized input is reported without a prefix match", (t) => {
  const { home, put, read, run, root } = store(t)
  put("chosen/session.jsonl", [{ type: "session", cwd: root, id: "demo" }])
  symlinkSync(home, join(root, "alias"))
  const args = ["read", "--source", "omo", "--path", "session.jsonl", "--root"]
  const chosen = join(home, "chosen")
  const alias = join(root, "alias", "chosen")
  for (const extra of [[alias], [home, "--root", chosen], [chosen, "--path", "session.jsonl"]]) {
    const result = run(...args, ...extra)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, "")
    assert.ok(!result.stderr.includes(home))
  }
  truncateSync(join(chosen, "session.jsonl"), 128 * 1024 * 1024 + 1)
  assert.deepEqual(read("omo", "list"), { results: [], partial: true })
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
