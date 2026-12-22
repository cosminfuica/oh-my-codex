import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { cli, fixture } from "./fixture.mjs"
import { sessionContext, write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { withLaunchProfile } from "../plugins/oh-my-codex/lib/model-profiles.mjs"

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

test("doctor --models and the lead's routes report match worker selection without prompts", (t) => {
  const f = fixture(t)
  catalog(f)
  write(f.home, user, {
    agents: {
      explore: { models: ["gpt-6-luna", "gpt-6.3-astra"], prompt_append: "PRIVATE WORDS" },
      librarian: { disable: true },
    },
    categories: { quick: { model: "gpt-6-luna:high" } },
  })
  const report = f.call("status", { detail: "routes" })
  assert.equal(report.parent, null)
  assert.deepEqual(report.agents.explore, f.call("role", { role: "explore" }).routing)
  assert.match(report.agents.librarian.unavailable, /disabled/)
  assert.deepEqual(report.categories.quick, f.call("role", { role: "executor", category: "quick" }).routing)
  const result = local(f, "local", "doctor", "--models")
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), report)
  assert.doesNotMatch(result.stdout, /PRIVATE WORDS|instructions/)
  assert.deepEqual(JSON.parse(local(f, "local", "--list-models", "LuNa").stdout), [
    { id: "gpt-6-luna", efforts: ["low", "high"] },
  ])
  write(f.home, user, { enabled_skills: ["git-master"], exclude_models: ["*luna"] })
  assert.deepEqual(JSON.parse(local(f, "local", "--list-models", "gpt").stdout), [
    { id: "gpt-6.3-astra", efforts: ["low", "high"] },
  ])
  assert.deepEqual(
    JSON.parse(local(f, "local", "--list-tips", "").stdout).map((tip) => tip.id),
    ["git"],
  )
  assert.throws(() => f.call("status", { detail: "routes" }, { child: true }), /worker/i)
  assert.throws(() => f.status({ detail: "routes" }), /Unexpected/)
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

const lead = (f) => f.call("status", { detail: "routes" }).lead
const selectLead = (f, modelProfile, revision, ctx) =>
  f.call(
    "workflow",
    {
      action: "configure",
      configuration: { modelProfile, ...(revision ? { apply: true, revision } : null) },
    },
    ctx,
  )

test("lead profiles keep settings overlays, project choices and worker routing independent", (t) => {
  const f = fixture(t)
  catalog(f)
  write(f.home, user, {
    oh_my_codex: { profile: "engineering" },
    model_profile: "geeky-heavy",
    profiles: {
      engineering: {
        model_profiles: { light: { models: ["gpt-9:low", { model: "openai/gpt-6-luna", variant: "low" }] } },
      },
    },
  })
  assert.equal(lead(f).selected.model, "gpt-6.3-astra")
  const choice = selectLead(f, "light")
  assert.equal(choice.applied, false)
  assert.equal(choice.target.command, "/model gpt-6-luna --reasoning=low")
  const command = local(f, "local", "--model-profile", "light")
  assert.equal(command.status, 0, command.stderr)
  assert.deepEqual(JSON.parse(command.stdout), choice.target)
  const child = local(f, "local", "launch", "light")
  assert.equal(child.status, 1)
  assert.match(child.stderr, /outside Codex/)
  assert.equal(existsSync(join(f.root, project)), false)
  assert.throws(() => selectLead(f, "geeky-heavy", choice.revision), /stale/)
  assert.throws(() => selectLead(f, "light", choice.revision, { permission: "read-only" }), /read-only/)
  assert.throws(() => selectLead(f, "light", choice.revision, { child: true }), /Workers/)
  assert.equal(selectLead(f, "light", choice.revision).effective, "light")
  assert.equal(lead(f).selected.model, "gpt-6-luna")
  assert.equal(controls(f).profile, "engineering")
  assert.equal(controls(f).routing, "inherit")
  const request = () => f.call("role", { role: "explore" }, { model: "gpt-6.3-astra" })
  assert.equal(request().model, "gpt-6.3-astra")
  choose(f, "weighted", choose(f, "weighted").revision)
  assert.equal(request().model, "gpt-6-luna")
  assert.equal(lead(f).selected.id, "light")
  assert.equal(lead(f).project, "light")
  const pin = selectLead(f, "codex/gpt-6.3-astra:high")
  assert.equal(pin.target.source, "pin")
  assert.equal(pin.target.command, "/model gpt-6.3-astra --reasoning=high")
  selectLead(f, "reset", selectLead(f, "reset").revision)
  assert.equal(lead(f).project, null)
  assert.equal(lead(f).selected.id, "geeky-heavy")
  assert.equal(controls(f).routing, "weighted")
  assert.throws(() => selectLead(f, "reset", choice.revision), /stale/)
})

test("the interactive launcher uses a temporary Codex profile and preserves changed or replaced files", (t) => {
  const f = fixture(t)
  catalog(f)
  const target = selectLead(f, "geeky-heavy").target
  const home = join(f.home, ".codex")
  for (const effect of ["normal", "error", "replaced", "edited"]) {
    let path
    const launch = () =>
      withLaunchProfile(home, target, (args) => {
        assert.deepEqual(args.slice(0, -1), ["--model", target.model, "--no-daemon", "--profile"])
        assert.match(args.at(-1), /^omc-launch-[a-f0-9-]+$/)
        path = join(home, args.at(-1) + ".config.toml")
        const contents = readFileSync(path, "utf8")
        assert.equal(contents, 'model_reasoning_effort = "high"\n')
        if (effect === "error") throw new Error("Launch failed")
        if (effect === "replaced") {
          renameSync(path, path + ".previous")
          writeFileSync(path, contents)
        }
        if (effect === "edited") writeFileSync(path, 'model_reasoning_effort = "xhigh"\n')
        return 7
      })
    if (effect === "error") assert.throws(launch, /Launch failed/)
    else assert.equal(launch(), 7)
    assert.equal(existsSync(path), ["replaced", "edited"].includes(effect))
  }
  const pin = selectLead(f, "openai/gpt-6-luna").target
  assert.deepEqual(
    withLaunchProfile(home, pin, (args) => args),
    ["--model", "gpt-6-luna"],
  )
})

test("lead profiles reject ambiguity, hidden or stale choices, unknown providers and changed catalogs", (t) => {
  const f = fixture(t)
  const models = ["gpt-6.2-sol", "gpt-6.3-astra", "gpt-6.10-astra", "gpt-6.9-astra"].map((slug) => ({
    slug,
    visibility: "list",
    supported_reasoning_levels: [{ effort: "medium" }, { effort: "high" }],
  }))
  const putModels = (items) =>
    write(f.home, ".codex/models_cache.json", { models: items, fetched_at: new Date().toISOString() })
  putModels(models)
  assert.equal(lead(f).selected.id, "daily-normal")
  assert.equal(lead(f).selected.model, "gpt-6.2-sol")
  const initial = selectLead(f, "geeky-heavy")
  assert.equal(initial.target.model, "gpt-6.10-astra")
  putModels(models.slice(0, 2))
  assert.throws(() => selectLead(f, "geeky-heavy", initial.revision), /stale/)
  assert.equal(existsSync(join(f.root, project)), false)
  assert.throws(
    () =>
      f.call("workflow", {
        action: "configure",
        configuration: { routing: "reset", modelProfile: "geeky-heavy" },
      }),
    /exactly one/,
  )
  const pin = "openai/gpt-6.3-astra"
  write(f.home, user, {
    model_profile: "geeky-heavy",
    model_profiles: {
      "geeky-heavy": { display_name: "NO SILENT FALLBACK" },
      unsupported: { models: ["gpt-6.2-sol:ultra"] },
      external: { models: ["other/gpt-6.2-sol"] },
    },
    exclude_models: ["*astra"],
  })
  assert.equal(lead(f).selected.kind, "empty")
  for (const id of [
    "unknown",
    pin,
    "other/gpt-6.2-sol",
    "geeky-heavy",
    "unsupported",
    "external",
    "__proto__",
  ]) {
    assert.throws(() => selectLead(f, id), /profile/i, id)
  }
  write(f.home, user, { oh_my_codex: { profiles: false } })
  assert.throws(() => selectLead(f, "geeky-heavy"), /disabled/)
  assert.equal(lead(f).selected.kind, "disabled")
  write(f.home, user, { model_profile: pin, exclude_models: ["*luna"] })
  assert.equal(lead(f).selected.source, "pin")
  putModels([...models, models[1]])
  assert.throws(() => selectLead(f, pin), /unavailable/)
  putModels([{ ...models[1], visibility: "hide" }])
  assert.throws(() => selectLead(f, pin), /unavailable/)
  write(f.home, ".codex/models_cache.json", { models, fetched_at: new Date(0).toISOString() })
  assert.throws(() => selectLead(f, pin), /unavailable/)
  assert.equal(selectLead(f, "reset").applied, false)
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
test("a routing preview survives compaction but expires on same-turn steering", (t) => {
  const f = fixture(t)
  const live = () => sessionContext(f.data, f.ctx.session)
  f.fire("UserPromptSubmit", { prompt: "Configure routing" })
  const { revision } = choose(f, "weighted", undefined, live())
  f.fire("SessionStart", { source: "compact" })
  assert.equal(choose(f, "weighted", undefined, live()).revision, revision)
  f.fire("UserPromptSubmit", { prompt: "Only review the choice." })
  assert.throws(() => choose(f, "weighted", revision, live()), /stale/)
  assert.equal(existsSync(join(f.root, project)), false)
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
