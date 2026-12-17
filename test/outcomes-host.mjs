// Runs in the disposable home and loopback model supplied by codex-smoke.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { digest } from "../plugins/oh-my-codex/lib/storage.mjs"
import { distribution } from "../plugins/oh-my-codex/lib/distribution.mjs"

export async function outcomeChecks({ home, cwd, call, newThread, turn }, archive) {
  writeFileSync(join(home, "oh-my-codex/settings.jsonc"), JSON.stringify({ oh_my_codex: { activity: true } }))
  const key = "desk-proof"
  const status = (detail, params = {}) => call("omo_status", { key, detail, ...params })
  const request = {
    key,
    action: "start",
    pool: true,
    nodes: [
      { id: "one", prompt: "Begin" },
      { id: "two", prompt: "Inspect", dependsOn: ["one"] },
    ],
  }
  const [first, second] = await newThread("/tasks", [
    "text((await tools.mcp__oh_my_codex__omo_workflow(" + JSON.stringify(request) + ")).content)",
  ])
  assert.match(first, /detail overview and team/)
  assert.match(second, /OMO progress.*desk-proof/)
  const runtime = await call("omo_status", { detail: "runtime" })
  const observation = await call("omo_feedback", {
    component: "instructions",
    expected: "consistent-guidance",
    actual: "conflict",
    impact: "friction",
    confidence: "medium",
    workaround: "manual",
    steps: ["start", "prompt"],
  })
  const store = join(home, "plugins/data/agent-plugins", digest("oh-my-codex\0oh-my-codex"))
  const reports = JSON.parse(readFileSync(join(store, "feedback/inbox.json"), "utf8"))
  assert.equal(reports.find((r) => r.id === observation.id)?.actual, "conflict")
  assert.equal(observation.localOnly, true)
  process.stdout.write("Verified default local feedback in the disposable Codex profile\n")
  assert.equal(runtime.stale, false)
  assert.equal(runtime.startup.digest, distribution().digest)
  assert.equal(runtime.skills, 30)
  const { results } = await call("omo_read", {
    files: [
      { path: "fresh.txt", limit: 1 },
      { path: "library.ts" },
      { path: ".oh-my-codex/runs/desk-proof.json" },
    ],
  })
  assert.equal(results[0].text, "ReadCobalt71\n")
  assert.equal(results[1].text, readFileSync(join(cwd, "library.ts"), "utf8"))
  assert.match(results[2].error, /private/i)
  const { revision, nextOffset: offset } = results[0]
  assert.match(
    (await call("omo_read", { files: [{ path: "fresh.txt", offset, revision }] })).results[0].text,
    /ReadSlate82/,
  )
  const start = await status("dag")
  assert.deepEqual(start.items[1].dependsOn, ["one"])
  const idle = await status("wait", { timeoutMs: 0 })
  assert(idle.idle && !idle.timedOut)
  const task = (action, extra = {}) => call("omo_task", { action, key, id: "one", ...extra })
  await task("claim")
  const working = await status("team")
  assert.equal(working.items[0].status, "running")
  assert.equal((await status("wait", { after: working.position, timeoutMs: 0 })).timedOut, true)
  await task("complete", { attempt: 1, evidence: "Checked the local fixture" })
  assert.equal((await status("wait", { id: "two", after: working.position })).timedOut, false)
  const cancelled = await call("omo_workflow", {
    key,
    action: "cancel_task",
    id: "two",
    attempt: 0,
    reason: "Stop the pending fixture",
  })
  assert.equal(cancelled.cancellation.status, "cancelled")
  await call("omo_workflow", { key, action: "close" })
  assert((await call("omo_workflow", { key, action: "retire" })).retiredAt)
  const config = { action: "configure", configuration: { routing: "weighted" } }
  const preview = await call("omo_workflow", config)
  assert.equal(preview.applied, false)
  const apply = {
    action: "configure",
    configuration: { routing: "weighted", revision: preview.revision, apply: true },
  }
  assert.equal((await call("omo_workflow", apply)).effective, "weighted")
  await assert.rejects(call("omo_workflow", apply), /stale/)
  const controls = await call("omo_status", { detail: "controls" })
  assert.equal(controls.routing, "weighted")
  assert.equal(controls.features.activity, true)
  process.stdout.write(
    "Verified active runtime " +
      runtime.digest +
      " batch ranges, progress, team, idle, cancellation, retirement and routing\n",
  )
  const note = (action, extra = {}) => call("omo_memory", { action, ...extra })
  await turn("onboarding start")
  assert.equal((await note("onboard", { step: "start" })).status, "active")
  await turn("onboarding stop")
  assert.equal((await note("onboard", { step: "stop" })).status, "stopped")
  await turn("Inspect the local project topics")
  assert.equal((await note("onboarding")).status, "stopped")
  assert(Array.isArray((await note("browse")).pending))
  const activity = (await call("omo_status", { detail: "overview" })).activity
  assert(activity.events.PostModelRequest >= 5 && activity.events.PostToolUse >= 1)
  assert.equal(activity.usageReports, activity.models.completed)
  assert.equal(activity.tokens.total_tokens, 65 * activity.usageReports)
  const id = await archive()
  const file = join(store, "threads", id + ".json")
  const state = () => JSON.parse(readFileSync(file, "utf8"))
  for (let i = 0; i < 80 && !state().ended; i++) await delay(50)
  assert(state().ended && state().interrupted)
  assert.equal(state().activity.events.SessionEnd, 1)
  process.stdout.write(
    "Verified onboarding hold, browse, opt-in request counts and one real SessionEnd on archive\n",
  )
}
