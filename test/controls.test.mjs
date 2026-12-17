import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { cli, fixture } from "./fixture.mjs"
import { sessionContext, write } from "../plugins/oh-my-codex/lib/storage.mjs"

const project = ".oh-my-codex/routing.json"
const user = ".codex/oh-my-codex/settings.jsonc"
const local = (f, session, command, args) =>
  spawnSync(process.execPath, [cli, command, typeof args === "string" ? args : JSON.stringify(args)], {
    cwd: f.root,
    env: { HOME: f.home, PATH: "", CODEX_THREAD_ID: session, PLUGIN_DATA: f.data },
    encoding: "utf8",
    timeout: 5000,
  })
const controls = (f) => f.call("status", { detail: "controls" })
const choose = (f, routing, revision, ctx) =>
  f.call(
    "workflow",
    {
      action: "configure",
      configuration: { routing, ...(revision ? { apply: true, revision } : null) },
    },
    ctx,
  )
const catalog = (f) =>
  write(f.home, ".codex/models_cache.json", {
    fetched_at: new Date().toISOString(),
    models: ["gpt-6.3-astra", "gpt-6-luna"].map((slug) => ({
      slug,
      visibility: "list",
      supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
    })),
  })

test("project routing preview has no side effects and takes effect on the next role request", (t) => {
  const f = fixture(t)
  catalog(f)
  const ctx = { model: "gpt-6.3-astra" }
  const role = () => f.call("role", { role: "explore" }, ctx).model
  assert.equal(role(), ctx.model)
  const before = choose(f, "weighted")
  assert.equal(before.current, "inherit")
  assert.equal(before.proposed, "weighted")
  assert.equal(existsSync(join(f.root, ".oh-my-codex")), false)
  assert.throws(() => choose(f, "inherit", before.revision), /revision|stale/i)
  const result = choose(f, "weighted", before.revision)
  assert.equal(result.applied, true)
  assert.equal(role(), "gpt-6-luna")
  assert.throws(() => choose(f, "weighted", before.revision), /revision|stale/i)
  const view = controls(f)
  assert.equal(view.routing, "weighted")
  assert.equal(view.projectRouting, "weighted")
  assert.equal(view.models.length, 2)
  const reset = choose(f, "reset")
  choose(f, "reset", reset.revision)
  assert.equal(role(), ctx.model)
  assert.equal(controls(f).projectRouting, null)
})

test("profile changes respect route restrictions, pinning and manually edited JSONC", (t) => {
  const f = fixture(t)
  catalog(f)
  write(f.home, user, {
    oh_my_codex: { allowed_models: ["gpt-6.3-astra"] },
    agents: { explore: { prompt_append: "PRIVATE WORDS" } },
  })
  const a = choose(f, "weighted")
  const text =
    '// preserve\n{"oh_my_codex":{"model_routing":false,},"agents":{"explore":{"model":"gpt-6.3-astra"}}}'
  f.put(".oh-my-codex/settings.jsonc", text)
  assert.throws(() => choose(f, "weighted", a.revision), /revision|stale/i)
  const b = choose(f, "weighted")
  choose(f, "weighted", b.revision)
  assert.equal(f.call("role", { role: "explore" }, { model: "gpt-6.3-astra" }).model, "gpt-6.3-astra")
  assert.throws(() => f.call("role", { role: "explore", model: "gpt-6-luna" }), /unavailable/)
  assert.equal(readFileSync(join(f.root, ".oh-my-codex/settings.jsonc"), "utf8"), text)
  assert.doesNotMatch(JSON.stringify(controls(f)), /PRIVATE WORDS/)
})

test("controls refuse a worker, stale turn, mixed arguments, planning, symlinks and damaged profiles", (t) => {
  const f = fixture(t)
  f.fire("UserPromptSubmit", { prompt: "Configure project routing" })
  const ctx = sessionContext(f.data, f.ctx.session)
  const token = choose(f, "weighted").revision
  assert.throws(() => choose(f, "weighted", token, { child: true }), /workers/i)
  assert.throws(() => f.call("status", { detail: "controls" }, { child: true }), /worker/i)
  assert.throws(() => choose(f, "weighted", token, { permission: "plan" }), /plan/i)
  assert.throws(
    () => f.call("workflow", { action: "configure", configuration: { routing: "weighted", apply: true } }),
    /preview|revision/i,
  )
  assert.throws(() => f.workflow("configure", { configuration: { routing: "weighted" } }), /unexpected/i)
  assert.throws(
    () => f.workflow("start", { nodes: [{ id: "x", prompt: "X" }], configuration: { routing: "inherit" } }),
    /configure/i,
  )
  f.fire("Interrupt")
  assert.throws(() => choose(f, "weighted", token, ctx), /interrupt|veto/)
  assert(!existsSync(join(f.root, project)))
  f.put(project, "not json")
  assert.equal(controls(f).invalid, true)
  assert.throws(() => choose(f, "weighted"), /invalid|repair/i)
  assert.equal(readFileSync(join(f.root, project), "utf8"), "not json")
  const g = fixture(t)
  g.put("untouched.txt", "original")
  g.put(".oh-my-codex/demo.txt", "ok")
  symlinkSync(join(g.root, "untouched.txt"), join(g.root, project))
  assert.throws(() => choose(g, "weighted"), /repair|invalid|symlink/i)
  assert.equal(readFileSync(join(g.root, "untouched.txt"), "utf8"), "original")
})

test("personal feature opt-outs survive a checkout request to enable them, including after reload", (t) => {
  const f = fixture(t)
  f.workflow("start", { nodes: [{ id: "a", prompt: "A" }] })
  const flags = [
    "tasks",
    "skills",
    "feedback",
    "retention",
    "fallback",
    "progress",
    "commands",
    "activity",
    "reminders",
  ]
  const section = (value) => ({ oh_my_codex: Object.fromEntries(flags.map((x) => [x, value])) })
  write(f.home, user, section(false))
  f.put(".oh-my-codex/settings.json", section(true))
  const state = controls(f)
  for (const key of flags) assert.equal(state.features[key], false, key)
  assert.throws(() => f.task("claim", { id: "a" }), /disabled/i)
  assert.throws(() => f.status({ detail: "feedback" }), /disabled/i)
  assert.throws(() => f.workflow("retention"), /disabled/i)
  assert.throws(() => f.call("role", { role: "executor", task_name: "unit", task: "Write." }), /disabled/i)
  assert.equal(f.workflow("pause").status, "paused")
  assert.equal(f.status().status, "paused")
  write(f.home, user, {})
  assert.equal(controls(f).features.tasks, true)
  assert.equal(controls(f).features.activity, false)
  assert.equal(f.workflow("resume").status, "active")
})

test("bound CLI respects worker, lost child and interrupted lead status without changing standalone use", (t) => {
  const f = fixture(t)
  const command = { action: "configure", configuration: { routing: "weighted" } }
  f.fire("UserPromptSubmit", { prompt: "Configure routing" })
  const live = sessionContext(f.data, f.ctx.session)
  f.workflow("start", { nodes: [{ id: "check", prompt: "check" }] }, live)
  const preview = choose(f, "weighted", undefined, live)
  const apply = {
    action: "configure",
    configuration: { ...command.configuration, apply: true, revision: preview.revision },
  }
  f.fire("SubagentStart", { agent_id: "helper", agent_type: "default" })
  assert(sessionContext(f.data, "helper").child)
  for (const [name, args] of [
    ["status", { detail: "controls" }],
    ["status", { detail: "overview" }],
    ["dashboard", "work"],
    ["workflow", command],
    ["workflow", apply],
  ]) {
    const result = local(f, "helper", name, args)
    assert.equal(result.status, 1, name)
    assert.match(result.stderr, /worker|lead/i)
  }
  f.fire("SubagentStop", { agent_id: "helper" })
  assert.equal(local(f, "helper", "status", { detail: "controls" }).status, 1)
  f.fire("SessionEnd", { turn_id: undefined })
  const run = local(f, f.ctx.session, "status", { detail: "overview" })
  assert.equal(JSON.parse(run.stdout).runs[0].next.hold, "interrupted")
  assert.match(local(f, f.ctx.session, "dashboard", "work").stdout, /interrupted/)
  const blocked = local(f, f.ctx.session, "workflow", apply)
  assert.equal(blocked.status, 1)
  assert.match(blocked.stderr, /interrupt|veto/)
  assert.equal(existsSync(join(f.root, project)), false)
  f.fire("UserPromptSubmit", { prompt: "Apply this choice", turn_id: "next" })
  assert.equal(local(f, f.ctx.session, "workflow", apply).status, 1)
  const current = JSON.parse(local(f, f.ctx.session, "workflow", command).stdout)
  const result = local(f, f.ctx.session, "workflow", {
    ...apply,
    configuration: { ...apply.configuration, revision: current.revision },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(controls(f).routing, "weighted")
})
test("delayed prompts cannot revive an earlier routing transaction through CLI or the bound lead", (t) => {
  const f = fixture(t)
  write(f.home, user, { oh_my_codex: { activity: true } })
  const live = () => sessionContext(f.data, f.ctx.session)
  const prompt = (turn_id) => f.fire("UserPromptSubmit", { prompt: "Configure routing", turn_id })
  prompt("first")
  const { revision } = choose(f, "weighted", undefined, live())
  f.fire("SessionEnd", { turn_id: "first" })
  prompt("current")
  prompt("first")
  assert.equal(live().turn, "current")
  assert.throws(() => choose(f, "weighted", revision, live()), /stale/)
  f.fire("SessionEnd", { turn_id: "current" })
  f.fire("SessionStart", { source: "resume", turn_id: undefined })
  prompt("first")
  assert(live().interrupted)
  assert.throws(() => choose(f, "weighted", revision, live()), /interrupt/i)
  const denied = local(f, f.ctx.session, "workflow", {
    action: "configure",
    configuration: { routing: "weighted", apply: true, revision },
  })
  assert.equal(denied.status, 1)
  assert.match(denied.stderr, /interrupt/i)
  assert(!existsSync(join(f.root, project)))
  f.fire("SessionEnd", { turn_id: "first" })
  const { events } = f.call("status", { detail: "overview" }).activity
  assert.equal(events.SessionEnd, 2)
  assert.equal(events.UserPromptSubmit, 2)
  prompt("new")
  const fresh = choose(f, "weighted", undefined, live())
  assert(choose(f, "weighted", fresh.revision, live()).applied)
})

test("resuming in another directory preserves the hold and rejects a delayed prompt from the old root", (t) => {
  for (const reason of ["SessionEnd", "Interrupt", "Stop"]) {
    const f = fixture(t)
    const live = () => sessionContext(f.data, f.ctx.session)
    const prompt = { prompt: "Configure routing" }
    f.fire("UserPromptSubmit", prompt)
    const { revision } = choose(f, "weighted", undefined, live())
    f.fire(reason, { denied: true })
    f.fire("SessionStart", { source: "resume", turn_id: undefined, cwd: f.home })
    assert.equal(live().root, f.home)
    assert(live().interrupted || live().hostVeto)
    f.fire("SessionStart", { source: "resume", turn_id: undefined })
    f.fire("UserPromptSubmit", prompt)
    assert.throws(() => choose(f, "weighted", revision, live()), /interrupt|veto/)
    f.fire("UserPromptSubmit", { ...prompt, turn_id: "new", cwd: f.home })
    f.fire("UserPromptSubmit", prompt)
    assert.equal(live().root, f.home)
    assert.equal(live().turn, "new")
    assert(!live().interrupted && !live().hostVeto)
    assert(!existsSync(join(f.root, project)))
    assert(!existsSync(join(f.home, project)))
  }
})

test("startup and same-turn edits cannot loosen a restricted turn, including after a directory change", (t) => {
  for (const mode of ["read-only", "plan"]) {
    const f = fixture(t)
    const live = () => sessionContext(f.data, f.ctx.session)
    const resume = (turn_id, extra) => f.fire("SessionStart", { source: "resume", turn_id, ...extra })
    const prompt = (turn_id, permission_mode) =>
      f.fire("UserPromptSubmit", { prompt: "Also check progress", turn_id, permission_mode })
    resume("one", { permission_mode: mode })
    prompt(undefined, undefined)
    assert.equal(live().permission, mode)
    prompt("one", "default")
    assert.equal(live().permission, mode)
    prompt("two", undefined)
    assert.equal(live().permission, mode)
    const { revision } = mode === "plan" ? choose(f, "weighted") : choose(f, "weighted", undefined, live())
    for (const id of ["one", undefined, "two"]) {
      resume(id)
      prompt(id, undefined)
      prompt(id, "default")
      assert.equal(live().permission, mode)
      assert.throws(() => choose(f, "weighted", revision, live()), /plan|read-only/i)
    }
    resume("one", { cwd: f.home })
    assert.equal(live().root, f.root)
    prompt("next", "default")
    assert.throws(() => choose(f, "weighted", revision, live()), /stale/)
    const current = choose(f, "weighted", undefined, live())
    assert(choose(f, "weighted", current.revision, live()).applied)
  }
})

test("a startup-only id cannot return as user input after another turn closed", (t) => {
  const f = fixture(t)
  const live = () => sessionContext(f.data, f.ctx.session)
  f.fire("SessionStart", { source: "resume", turn_id: "one" })
  const before = choose(f, "weighted", undefined, live())
  assert.throws(() => choose(f, "weighted", before.revision, live()), /turn|prompt/)
  f.fire("UserPromptSubmit", { prompt: "Inspect only", turn_id: "two", permission_mode: "read-only" })
  f.fire("SessionEnd", { turn_id: "two" })
  f.fire("UserPromptSubmit", { prompt: "Apply", turn_id: "one" })
  assert.equal(live().turn, "two")
  assert(live().interrupted)
  assert(!existsSync(join(f.root, project)))
})

test("a read-only lead cannot change the routing file", (t) => {
  const f = fixture(t)
  const token = choose(f, "weighted").revision
  assert.throws(() => choose(f, "weighted", token, { permission: "read-only" }), /read-only/i)
  assert.equal(existsSync(join(f.root, project)), false)
})

test("the CLI retains known session restrictions on other tools without acquiring new host rights", async (t) => {
  const f = fixture(t)
  const start = { action: "start", key: "new-run", nodes: [{ id: "check", prompt: "Inspect" }] }
  const loop = { operation: "create-goals", brief: "- Check output" }
  f.fire("UserPromptSubmit", { prompt: "Only inspect", permission_mode: "read-only" })
  const live = () => sessionContext(f.data, f.ctx.session)
  assert.throws(() => f.call("workflow", start, live()), /read-only/i)
  await assert.rejects(f.call("loop", loop, live()), /read-only/i)
  assert.match(local(f, f.ctx.session, "workflow", start).stderr, /read-only/i)
  f.fire("UserPromptSubmit", { turn_id: "edit", prompt: "Inspect" })
  f.fire("SubagentStart", { agent_id: "helper", agent_type: "default", turn_id: "edit" })
  assert.match(local(f, "helper", "workflow", start).stderr, /worker/i)
  assert.match(local(f, "helper", "status", { detail: "workers" }).stderr, /worker/i)
  f.fire("SessionEnd", { turn_id: "edit" })
  assert.match(local(f, f.ctx.session, "workflow", start).stderr, /interrupt|veto/)
  assert(!existsSync(join(f.root, ".oh-my-codex/runs/new-run.json")))
  assert(!existsSync(join(f.root, ".oh-my-codex/ulw-loop/thread-1/goals.json")))
})
