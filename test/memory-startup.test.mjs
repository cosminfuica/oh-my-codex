import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, rmdirSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { setTimeout as wait } from "node:timers/promises"
import { sessionContext, write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { cli, plugin } from "./fixture.mjs"
import { desktop, model, sol } from "./worker-fixture.mjs"
import { project, lesson } from "./memory-fixture.mjs"

function setup(t, final = false) {
  const f = project(t, { worker_recall: true }, desktop)
  f.memory("remember", { ...lesson, workers: ["explore"], pinned: true })
  f.prompt("Check authentication")
  const env = { HOME: f.home, TMPDIR: f.temp, PATH: process.env.PATH }
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8", env }).trim()
  if (final) {
    execFileSync(real, ["--git-dir", join(f.data, "memory", f.ctx.project + ".git"), "pack-refs", "--all"], {
      env,
      timeout: 5000,
    })
  }
  writeFileSync(
    join(f.home, "git"),
    `#!/bin/sh
if test -e "$HOME/$START-batch"; then
  pause=true
else
  case " $* " in
    *" cat-file "*) touch "$HOME/$START-batch"; pause=${!final} ;;
  esac
fi
if test "$pause" = true; then
  "${real}" "$@" > "$HOME/batch-$$" || exit 1
  touch "$HOME/$START"
  i=0
  while [ ! -e "$HOME/release" ] && [ "$i" -lt 300 ]; do sleep 0.01; i=$((i+1)); done
  test -e "$HOME/release" || exit 1
  exec cat "$HOME/batch-$$"
fi
exec "${real}" "$@"
`,
    { mode: 0o700 },
  )
  return { ...f, env }
}

function launch(f, id, spawn) {
  const name = spawn.task_name
  const pre = f.pre(name, spawn)
  assert.equal(pre.result.permissionDecision, "allow")
  f.post(pre)
  const file = ".codex/sessions/rollout-" + id + ".jsonl"
  const payload = {
    id,
    session_id: f.ctx.session,
    parent_thread_id: f.ctx.session,
    agent_path: "/root/" + name,
  }
  write(f.home, file, JSON.stringify({ type: "session_meta", payload }) + "\n")
  return { hook_event_name: "SubagentStart", agent_id: id, model, transcript_path: join(f.home, file) }
}

// Stop after Git has returned the old bytes, before the hook or CLI can see them.
async function paused(f, inputs, during) {
  const jobs = inputs.map((input, i) => {
    const env = {
      ...f.env,
      CODEX_HOME: join(f.home, ".codex"),
      PLUGIN_DATA: f.data,
      PLUGIN_ROOT: plugin,
      PATH: f.home + delimiter + process.env.PATH,
      START: "started-" + i,
      CODEX_THREAD_ID: f.ctx.session,
    }
    const argv = input.action ? [cli, "memory", JSON.stringify(input)] : [join(plugin, "bin/hook.mjs")]
    const child = spawn(process.execPath, argv, { env, cwd: f.root, timeout: 5000 })
    let out = "",
      error = ""
    child.stdout.on("data", (data) => (out += data))
    child.stderr.on("data", (data) => (error += data))
    const done = once(child, "close").then(([code, signal]) => ({ code, signal, out, error }))
    child.stdin.end(input.action ? "" : JSON.stringify({ ...f.input, ...input }))
    return { child, done, marker: join(f.home, env.START) }
  })
  const end = performance.now() + 2400
  const done = Promise.all(jobs.map((j) => j.done))
  try {
    for (const job of jobs) {
      while (!existsSync(job.marker) && performance.now() < end) await wait(5)
      assert.ok(existsSync(job.marker), "all reads should reach Git concurrently")
    }
    await during(jobs[0].child)
  } finally {
    write(f.home, "release", "")
    await done
  }
  return done
}

test("four named starts read concurrently and receive only live revisions", async (t) => {
  const f = setup(t)
  const inputs = Array.from({ length: 4 }, (_, i) =>
    launch(f, "child-" + i, { task_name: "omo_explore__quick__paths_" + i }),
  )
  const results = await paused(f, inputs, () => {
    assert.ok(f.memory("remember", { key: "other", text: "A separate topic." }).changed)
  })
  for (const [i, { code, out }] of results.entries()) {
    assert.equal(code, 0)
    const job = f.bound().dispatches.find((j) => j.worker === inputs[i].agent_id)
    assert.ok(job.confirmed && out.includes("OMO worker receipt " + job.delivery))
    assert.ok(out.includes(lesson.text))
  }
})

for (const change of ["restrict", "cancel", "interrupt", "kill", "stop", "forget", "wrong header"]) {
  test("no premature confirmation or stale worker notes during " + change, async (t) => {
    const f = setup(t, change === "forget")
    f.workflow("start", { nodes: [{ id: "find", role: "explore", prompt: "trace files" }] }, f.bound())
    const { spawn } = f.task("claim", {}, f.bound()).assignments[0]
    const input = launch(f, "worker", spawn)
    const status = () => f.status({ id: "find" }).task.launch
    const [result] = await paused(f, [input], (child) => {
      assert.equal(status().confirmed, false)
      assert.ok(!f.bound().dispatches[0].delivery)
      if (change === "kill") child.kill("SIGKILL")
      if (change === "forget") assert.ok(f.memory("forget", { key: lesson.key }).changed)
      if (change === "wrong header") writeFileSync(input.transcript_path, "")
      if (change === "interrupt") {
        f.fire("Interrupt")
        f.fire("Interrupt")
      }
      if (change === "cancel") f.workflow("cancel", {}, f.bound())
      if (change === "stop") f.fire("SubagentStop", { agent_id: "worker", status: "denied" })
      if (change === "restrict") {
        const { pending } = f.memory("remember", { ...lesson, workers: [], pinned: true })
        assert.ok(pending)
        const session_id = "approver"
        f.fire("UserPromptSubmit", { session_id, prompt: "approve memory " + pending })
        assert.ok(f.memory("accept", { id: pending }, sessionContext(f.data, session_id)).changed)
      }
    })
    if (change === "kill") assert.equal(result.signal, "SIGKILL")
    else assert.equal(result.code, 0)
    assert.ok(!result.out.includes(lesson.text))
    const delivered = change === "restrict" || change === "forget"
    assert.equal(result.out.includes("OMO worker receipt"), delivered)
    assert.equal(status().confirmed, delivered)
    assert.equal(Boolean(f.bound().dispatches[0].confirmed), delivered)
    if (change === "stop") assert.equal(status().status, "denied")
  })
}

for (const [change, settings, delivered, shared] of [
  ["model restriction", { oh_my_codex: { allowed_models: [sol] } }, false, false],
  ["malformed settings", "{", false, false],
  ["disabled role", { agents: { explore: { disable: true } } }, false, false],
  ["changed instructions", { agents: { explore: { prompt_append: "New scope" } } }, false, false],
  ["recall opt-out", { memory: { worker_recall: false } }, true, false],
  ["unrelated role", { agents: { executor: { disable: true } } }, true, true],
]) {
  test("startup rechecks " + change + " after waiting for the run lock", async (t) => {
    const f = setup(t)
    f.workflow("start", { nodes: [{ id: "find", role: "explore", prompt: "trace files" }] }, f.bound())
    const input = launch(f, "worker", f.task("claim", {}, f.bound()).assignments[0].spawn)
    const lock = join(f.root, ".oh-my-codex/write.lock")
    const [result] = await paused(f, [input], async () => {
      mkdirSync(lock)
      try {
        write(f.home, "release", "")
        const binding = join(f.data, "children/worker.json")
        const end = performance.now() + 2000
        while (!existsSync(binding) && performance.now() < end) await wait(5)
        assert.ok(existsSync(binding), "worker must bind before the settings change")
        write(
          f.home,
          ".codex/oh-my-codex/settings.jsonc",
          typeof settings === "string" ? settings : { memory: { worker_recall: true }, ...settings },
        )
      } finally {
        rmdirSync(lock)
      }
    })
    assert.equal(result.code, 0)
    assert.equal(result.out.includes("OMO worker receipt"), delivered)
    assert.equal(result.out.includes(lesson.text), shared)
    if (!delivered) {
      assert.equal(JSON.parse(result.out).hookSpecificOutput?.additionalContext, undefined)
      assert.throws(() => sessionContext(f.data, "worker"), /no active OMO workspace binding/)
      assert.equal(f.edit("worker"), "deny")
    }
    assert.equal(f.status({ id: "find" }).task.launch.confirmed, delivered)
    assert.equal(Boolean(f.bound().dispatches[0].confirmed), delivered)
  })
}

for (const final of [false, true]) {
  test(
    "forget during " + (final ? "final Git check" : "batch read") + " removes old text and catalog entries",
    async (t) => {
      const f = setup(t, final)
      const results = await paused(
        f,
        [
          { hook_event_name: "UserPromptSubmit", prompt: "check authentication" },
          { action: "read", key: lesson.key },
          { action: "search", query: "login" },
          { action: "list" },
        ],
        () => assert.ok(f.memory("forget", { key: lesson.key }).changed),
      )
      const [lead, read, search, list] = results
      assert.equal(lead.code, 0)
      assert.doesNotMatch(lead.out, /session nonce/)
      assert.notEqual(read.code, 0)
      assert.match(read.error, /Unknown memory key/)
      assert.deepEqual(JSON.parse(search.out).matches, [])
      assert.deepEqual(JSON.parse(list.out).keys, [])
    },
  )
}
