import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { createInterface } from "node:readline"
import { createHash } from "node:crypto"
import { test } from "node:test"
import { runInNewContext } from "node:vm"
import { cli, fixture } from "./fixture.mjs"
import { json, read } from "../plugins/oh-my-codex/lib/storage.mjs"

const path = ".oh-my-codex/runs/work.json"
const prompt = "PRIVATE</script><img src=x>"

function watch(f, session = f.ctx.session, key = "work") {
  return spawn(process.execPath, [cli, "dashboard", key, "--watch"], {
    cwd: f.root,
    env: { HOME: f.home, PLUGIN_DATA: f.data, CODEX_THREAD_ID: session },
    timeout: 10_000,
  })
}

test("live dashboard follows dependencies, shows public task IDs and stops at completion", async (t) => {
  const f = fixture(t)
  f.workflow("start", {
    name: prompt,
    nodes: [
      { id: "build", prompt },
      { id: "review", prompt, dependsOn: ["build"] },
    ],
  })
  const child = watch(f)
  t.after(() => child.kill())
  const closed = once(child, "close")
  const lines = []
  for await (const line of createInterface({ input: child.stdout })) {
    lines.push(line)
    if (lines.length === 1) f.task("claim", { id: "build" })
    if (lines.length === 2) f.task("complete", { id: "build", attempt: 1, evidence: prompt })
    if (lines.length === 3) {
      f.task("claim", { id: "review" })
      f.task("complete", { id: "review", attempt: 1, evidence: prompt })
    }
  }
  assert.deepEqual(await closed, [0, null])
  assert.match(lines[0], /0\/2 complete.*1 ready.*build/)
  assert.match(lines[1], /1 running.*build/)
  assert.match(lines[2], /1\/2 complete.*1 ready.*review/)
  assert.match(lines.at(-1), /completed.*2\/2 complete/)
  assert.doesNotMatch(lines.join("\n"), /PRIVATE|thread-1|<img/)
})

test("watch requires an owned run and exits on a live thread interruption", async (t) => {
  const f = fixture(t)
  f.workflow("start", { nodes: [{ id: "check", prompt }] })
  f.fire("UserPromptSubmit", { prompt: "Track" })
  f.fire("SubagentStart", { agent_id: "helper", agent_type: "default" })
  for (const [session, key] of [
    ["helper", "work"],
    ["elsewhere", "work"],
    [f.ctx.session, ""],
  ]) {
    const child = watch(f, session, key)
    let output = ""
    child.stdout.on("data", (chunk) => {
      output += chunk
    })
    assert.deepEqual(await once(child, "close"), [1, null])
    assert.equal(output, "")
  }
  const before = read(f.root, path)
  const child = watch(f)
  t.after(() => child.kill())
  const closed = once(child, "close")
  const lines = []
  for await (const line of createInterface({ input: child.stdout })) {
    lines.push(line)
    if (lines.length === 1) f.fire("Interrupt")
  }
  assert.deepEqual(await closed, [0, null])
  assert.match(lines.at(-1), /interrupted/)
  assert.equal(read(f.root, path), before)
})

function render(f, key, session = f.ctx.session, error) {
  const { status, stderr, stdout } = spawnSync(
    process.execPath,
    [cli, "dashboard", ...(key ? [key] : []), "--html"],
    {
      cwd: f.root,
      env: { HOME: f.home, PLUGIN_DATA: f.data, CODEX_THREAD_ID: session },
      encoding: "utf8",
    },
  )
  if (error) {
    assert.equal(status, 1)
    assert.equal(stdout, "")
    assert.match(stderr, error)
    return
  }
  assert.equal(status, 0, stderr)
  assert.match(stdout, /^<!doctype html>/)
  assert.doesNotMatch(stdout, /PRIVATE|thread-1|<img|<script src|https?:|innerHTML/)
  return stdout
}

test("reset restores rows before the browser updates the filter inputs", async (t) => {
  const f = fixture(t)
  f.workflow("start", { nodes: [{ id: "build", prompt }] })
  const page = render(f, "work")
  const script = page.match(/<script>([\s\S]*?)<\/script>/)[1]
  const handlers = {}
  const elements = { query: { value: "" }, state: { value: "" } }
  const form = {
    elements,
    addEventListener: (name, fn) => {
      handlers[name] = fn
    },
  }
  const output = {}
  const rows = ["build", "verify"].map((id) => ({
    cells: [{ textContent: id }],
    dataset: { state: "ready" },
  }))
  const document = { querySelector: (q) => ({ form, output })[q], querySelectorAll: () => rows }
  runInNewContext(script, { document, queueMicrotask }, { timeout: 1000 })
  elements.query.value = "missing"
  handlers.input()
  assert(rows.every((row) => row.hidden))
  handlers.reset()
  await Promise.resolve()
  assert(rows.every((row) => !row.hidden))
  assert.equal(output.textContent, "2 of 2")
})

test("offline dashboard pages through owned runs and withholds worker access", (t) => {
  const f = fixture(t)
  assert.match(render(f), /No runs owned/)
  const nodes = [{ id: "check", prompt }]
  f.workflow("start", { key: "elsewhere", nodes }, { session: "other" })
  for (let i = 0; i < 21; i++) f.workflow("start", { key: "run" + i, nodes })
  f.put(".oh-my-codex/runs/damaged.json", "{")
  const page = render(f)
  assert.equal(page.match(/<tr data-state=/g).length, 21)
  assert.match(page, /Unreadable run records omitted · 1/)
  assert.doesNotMatch(page, /elsewhere|damaged/)
  render(f, "elsewhere", f.ctx.session, /owned/)
  f.fire("UserPromptSubmit", { prompt: "Check my dashboard" })
  f.fire("SubagentStart", { agent_id: "helper", agent_type: "default" })
  render(f, "run1", "helper", /lead/)
  f.fire("Interrupt")
  assert.match(render(f, "run1"), /interrupted/)
})

test("named snapshots show progress and dependencies without exporting untrusted content or changing the run", (t) => {
  const f = fixture(t)
  f.workflow("start", {
    name: "PRIVATE",
    nodes: [
      { id: "build", prompt, writes: ["PRIVATE"] },
      { id: "check", prompt, dependsOn: ["build"] },
      { id: "review", prompt, dependsOn: ["check"] },
    ],
  })
  f.task("claim", { id: "build" })
  f.task("complete", { id: "build", attempt: 1, evidence: prompt })
  const page = render(f, "work")
  assert.match(page, /1 of 3 tasks complete/)
  assert.match(page, /Check readiness for check/)
  assert.deepEqual(JSON.parse(page.match(/data-edges='([^']+)'/)[1]), [[], [0], [1]])
  assert.match(page, /data-index="1"/)
  assert.match(page, /data-state="ready"><th scope="row">check.+>build<\/td>/)
  const [script] = page.match(/<script>[\s\S]*?<\/script>/g)
  const hash = createHash("sha256").update(script.slice(8, -9)).digest("base64")
  assert.ok(page.includes("default-src 'none'; script-src 'sha256-" + hash + "'"))
  f.task("claim", { id: "check" })
  f.task("block", { id: "check", attempt: 1, evidence: prompt })
  const before = read(f.root, path)
  const blocked = render(f, "work")
  assert.match(blocked, /Inspect blocked or failed tasks/)
  assert.match(blocked, /blocked \(2\)/)
  assert.equal(read(f.root, path), before)
})

test("project data cannot insert markup into an HTML dashboard", (t) => {
  const f = fixture(t)
  f.workflow("start", {
    nodes: [
      { id: "first", prompt },
      { id: "second", prompt },
    ],
  })
  const run = json(f.root, path)
  for (const field of ["status", "attempt", "id"]) {
    const bad = structuredClone(run)
    bad.nodes[1][field] = prompt
    f.put(path, bad)
    render(f, "work", f.ctx.session, /Invalid|owned/)
  }
})

test("multi-page DAG snapshots count split dependency rows once and cap the preview", (t) => {
  const f = fixture(t)
  const ids = Array.from({ length: 600 }, (_, i) => "task" + String(i).padStart(76, "0"))
  f.workflow("start", {
    nodes: [{ id: "join", dependsOn: ids, prompt }, ...ids.map((id) => ({ id, prompt }))],
  })
  const page = render(f, "work")
  assert.equal(page.match(/<tr data-state=/g).length, 601)
  assert.match(page, /and 592 more/)
  const [parents] = JSON.parse(page.match(/data-edges='([^']+)'/)[1])
  assert.deepEqual(
    parents,
    ids.map((_, index) => index + 1),
  )
  assert.ok(page.includes(ids.at(-1)))
  assert.ok(page.length < 200_000)
})

test("the dependency explorer never shows a partial graph as complete", (t) => {
  const f = fixture(t)
  const nodes = []
  for (let i = 0; i < 130; i++) nodes.push({ id: "n" + i, prompt, dependsOn: nodes.map((n) => n.id) })
  f.workflow("start", { nodes })
  const page = render(f, "work")
  assert.doesNotMatch(page, /data-edges='/)
  assert.match(page, /8,192 dependencies/)
  assert.equal(page.match(/<tr data-state=/g).length, 130)
})
