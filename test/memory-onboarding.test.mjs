import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { sessionContext } from "../plugins/oh-my-codex/lib/storage.mjs"
import { cli } from "./fixture.mjs"
import { project, lesson } from "./memory-fixture.mjs"

function setup(t) {
  const f = project(t)
  const startup = (fields = {}) =>
    f.fire("SessionStart", { source: "startup", session_id: "fresh", ...fields }).hookSpecificOutput
      ?.additionalContext ?? ""
  let i = 0
  function choose(choice, session_id = f.ctx.session) {
    f.fire("UserPromptSubmit", { prompt: "onboarding " + choice, session_id, turn_id: "choice-" + ++i })
    return f.memory("onboard", { step: choice.split(" ")[0] }, sessionContext(f.data, session_id))
  }
  return { ...f, startup, choose }
}

test("opt in, resume across threads, skip, stop, complete and restart without opening the note store", (t) => {
  const f = setup(t)
  const hint = /optional project walkthrough is in progress/
  const state = () =>
    JSON.parse(
      execFileSync(process.execPath, [cli, "memory", '{"action":"onboarding"}'], {
        cwd: f.root,
        env: { HOME: f.home, PATH: process.env.PATH, PLUGIN_DATA: f.data },
      }),
    )
  assert.doesNotMatch(f.startup(), hint)
  assert.equal(state().status, "new")
  assert.equal(f.memory("readiness").ready, true)
  assert.ok(!existsSync(join(f.data, "memory")))
  assert.match(f.choose("start").guidance, /omo_status/)
  assert.match(f.startup(), hint)
  assert.doesNotMatch(f.startup({ source: "fork" }), hint)
  assert.doesNotMatch(f.startup({ source: "compact" }), hint)
  const privacy = f.choose("next workspace", "fresh")
  assert.equal(privacy.stage, "privacy")
  assert.deepEqual(privacy.privacy, { learning: "manual", recall: true, workerRecall: false })
  assert.throws(() => f.choose("next workspace"), /current stage/)
  const progress = f.choose("skip privacy")
  assert.equal(progress.steps[1].result, "skipped")
  assert.deepEqual(state(), progress)
  assert.equal(f.choose("stop").status, "stopped")
  assert.doesNotMatch(f.startup(), hint)
  assert.throws(() => f.choose("complete"), /current stage/)
  assert.equal(f.choose("resume").stage, "workflow")
  assert.equal(f.choose("next workflow").stage, "knowledge")
  assert.match(f.choose("skip knowledge").choices.join(), /onboarding complete/)
  assert.equal(f.choose("complete").status, "complete")
  assert.doesNotMatch(f.startup(), hint)
  assert.equal(f.choose("restart").stage, "workspace")
  assert.equal(f.choose("reset").status, "new")
  assert.ok(!existsSync(join(f.data, "memory", f.ctx.project + ".git")))
})

test("walkthrough answers do not select files, permit writes, reset notes or survive a clone replacement", (t) => {
  const f = setup(t)
  const init = () => execFileSync("git", ["init", "--template=", "--initial-branch=main"], { cwd: f.root })
  init()
  f.put("guide.md", lesson.text)
  f.choose("start")
  assert.throws(() => f.memory("preview", { ...lesson, sources: ["guide.md"] }, f.bound()), /select/i)
  assert.throws(() => f.memory("remember", lesson, f.bound()), /decision/)
  assert.throws(() => f.memory("onboard", { step: "stop" }, f.bound()), /direct/)
  renameSync(join(f.root, ".git"), join(f.temp, "old"))
  init()
  assert.equal(f.memory("onboarding").status, "new")
  f.memory("remember", lesson)
  const { pending } = f.memory("remember", { ...lesson, text: "Verify again." })
  f.choose("start")
  f.choose("reset")
  assert.equal(f.memory("review").pending[0].id, pending)
  assert.deepEqual(f.memory("list").keys, [lesson.key])
})

test("a private or interrupted turn, plan, worker, disabled skill and corrupt state cannot advance setup", (t) => {
  const f = setup(t)
  f.choose("start")
  const path = join(f.data, "memory", f.ctx.project + ".onboarding.json")
  const before = readFileSync(path, "utf8")
  const stop = (ctx = f.bound()) => f.memory("onboard", { step: "stop" }, ctx)
  f.prompt("onboarding stop", "paused")
  const bound = f.bound()
  assert.throws(() => stop({ ...bound, child: true }), /worker/i)
  assert.throws(() => stop({ ...bound, permission: "plan" }), /plan/i)
  f.fire("Interrupt", { turn_id: "paused" })
  assert.throws(() => stop(bound), /interrupt/i)
  f.prompt("Do not use memory for this request.", "private")
  assert.throws(() => stop(), /disabled/i)
  assert.throws(() => f.memory("onboarding", {}, f.bound()), /disabled/i)
  f.configure({ recall: false })
  assert.doesNotMatch(f.startup(), /optional project walkthrough/)
  f.configure({})
  f.put(".oh-my-codex/settings.jsonc", { disabled_skills: ["onboarding"] })
  assert.doesNotMatch(f.prompt("onboarding start", "off"), /action onboard|with step/)
  assert.doesNotMatch(f.memory("readiness").guidance, /onboarding start/)
  assert.throws(() => f.memory("onboarding"), /disabled/i)
  assert.throws(() => f.choose("stop"), /disabled/i)
  assert.equal(readFileSync(path, "utf8"), before)
  f.put(".oh-my-codex/settings.jsonc", {})
  writeFileSync(path, '{"version":1,"status":"active","answers":["injected"]}')
  assert.doesNotMatch(f.startup(), /injected|optional project walkthrough/)
  assert.throws(() => f.choose("reset"), /invalid onboarding/i)
  assert.match(readFileSync(path, "utf8"), /injected/)
})
