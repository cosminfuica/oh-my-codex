// Runs in the disposable home and loopback model supplied by codex-smoke.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { digest } from "../plugins/oh-my-codex/lib/storage.mjs"
import { distribution } from "../plugins/oh-my-codex/lib/distribution.mjs"

export async function restartChecks({ call, turn, newThread, installed, goal }, reopen) {
  const patch = "*** Begin Patch\n*** Add File: .oh-my-codex/plans/reopen.md\n+# Reopen\n*** End Patch"
  await newThread("ulw-plan this fixture", [`text(await tools.apply_patch(${JSON.stringify(patch)}))`], {
    thread_unload_delay_secs: 1,
  })
  const consultant = () => call("omo_role", { role: "plan-consultant" })
  assert.equal((await consultant()).role, "plan-consultant")
  await turn()
  await turn("Keep this attempt for the resume check")
  assert.equal((await consultant()).role, "plan-consultant")
  const key = "resume-proof"
  const check = () => call("omo_status", { detail: "restart" })
  const before = await check()
  const workflow = (action, fields = {}) => call("omo_workflow", { action, key, ...fields })
  await workflow("start", { nodes: [{ id: "keep", prompt: "Retain the attempt" }] })
  await call("omo_task", { key, action: "claim" })
  await call("omo_task", { key, id: "keep", attempt: 1, action: "note", evidence: "Keep one claim" })
  await workflow("pause")
  const objective = "Keep the synthetic attempt paused for resume"
  const paused = await goal("set", { origin: "user", objective, status: "paused" })
  assert.equal(paused.goal.status, "paused")
  const file = join(installed, "NOTICE.md")
  const original = readFileSync(file, "utf8")
  try {
    writeFileSync(file, original + "\n")
    const changed = await check()
    assert.equal(changed.reason, "reopen_required")
    assert.equal(changed.restarted, false)
    await reopen()
    await turn("Inspect the existing attempt after reopening")
    assert.equal((await consultant()).role, "plan-consultant")
    const after = await check()
    assert.equal(after.thread, before.thread)
    const restored = await goal("get")
    assert.equal(restored.goal.objective, objective)
    assert.equal(restored.goal.status, "paused")
    assert.equal(restored.goal.threadId, before.thread)
    assert.equal((await goal("clear", { origin: "user" })).cleared, true)
    assert.equal((await goal("get")).goal, null)
    assert.equal(after.reason, "already_current")
    assert.equal(after.startup.digest, changed.plugin.digest)
    assert.notEqual(after.startup.digest, before.startup.digest)
    assert.equal((await call("omo_status", { key })).status, "paused")
    await workflow("resume")
    const run = await call("omo_status", { key, detail: "ledger" })
    assert.equal(run.ledger.filter((r) => r.event === "claimed").length, 1)
    assert.equal(run.ledger.find((r) => r.event === "note").text, "Keep one claim")
    assert.equal(run.running[0].attempt, 1)
    await workflow("cancel")
    process.stdout.write(
      "Verified Codex unload and resume with the same thread, new runtime, compacted plan, paused host goal and retained attempt\n",
    )
  } finally {
    writeFileSync(file, original)
  }
  await newThread("ulw-plan a separate fixture")
  await assert.rejects(consultant(), /no plan artifact/)
}

export async function outcomeChecks({ home, cwd, call, newThread, turn, installed }, archive) {
  const bin = join(cwd, "offline")
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, "gh"), "#!/bin/sh\necho LocalShellResult\n", { mode: 0o700 })
  const shell = await newThread(
    "Check the offline command fixture",
    ["pr view 42", "auth setup-git", "pr view 42"].map(
      (args) => `text(await tools.exec_command({cmd:"./offline/gh ${args}"}))`,
    ),
  )
  assert.deepEqual(
    shell.map((request) => request.match(/OMO GitHub reminder for gh pr view\./g)?.length ?? 0),
    [0, 1, 1, 2],
  )
  assert.match(shell.at(-1), /LocalShellResult/)
  process.stdout.write("Verified repeated GitHub guidance and CLI exclusions on real Codex shell results\n")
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
  const restart = await call("omo_status", { detail: "restart" })
  assert.equal(restart.reason, "already_current")
  assert.equal(restart.plugin.digest, runtime.digest)
  assert.equal(restart.restarted, false)
  assert.equal(runtime.startup.digest, distribution().digest)
  assert.equal(runtime.skills, 30)
  const rules = join(cwd, ".github/instructions")
  mkdirSync(rules, { recursive: true })
  writeFileSync(join(rules, "types.instructions.md"), '---\napplyTo: "**/*.{ts,tsx}"\n---\nScopeTulip84')
  const { results, projectContext } = await call("omo_read", {
    files: [
      { path: "fresh.txt", limit: 1 },
      { path: "library.ts" },
      { path: ".oh-my-codex/runs/desk-proof.json" },
    ],
  })
  assert.match(projectContext, /ScopeTulip84/)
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
  const routes = await call("omo_status", { detail: "routes" })
  assert.deepEqual(routes.agents.explore, (await call("omo_role", { role: "explore" })).routing)
  const profile = { modelProfile: "daily-normal" }
  const choice = await call("omo_workflow", { action: "configure", configuration: profile })
  assert.equal(choice.applied, false)
  assert.equal(choice.target.model, "gpt-6.2-sol")
  assert.equal(choice.target.effort, "medium")
  const saved = await call("omo_workflow", {
    action: "configure",
    configuration: { ...profile, apply: true, revision: choice.revision },
  })
  assert.equal(saved.effective, "daily-normal")
  assert.equal((await call("omo_status", { detail: "controls" })).routing, "weighted")
  assert.equal((await call("omo_status", { detail: "routes" })).parent, "gpt-6.3-astra")
  const target = JSON.parse(
    execFileSync(process.execPath, [join(installed, "bin/omc.mjs"), "--model-profile"], {
      env: { HOME: home, CODEX_HOME: home },
      cwd,
      encoding: "utf8",
      timeout: 5000,
    }),
  )
  assert.deepEqual(target, choice.target)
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
  const retry = await turn("/bug retry " + observation.id)
  assert.ok(retry.includes("Saved local report " + observation.id))
  assert.match(retry, /previous receipt before any resend/)
  const afterRetry = JSON.parse(readFileSync(join(store, "feedback/inbox.json"), "utf8"))
  assert.deepEqual(
    afterRetry.find((r) => r.id === observation.id),
    reports.find((r) => r.id === observation.id),
  )
  process.stdout.write("Verified private feedback retry preview without a second observation\n")
  const activity = (await call("omo_status", { detail: "overview" })).activity
  assert(activity.events.PostModelRequest >= 5 && activity.events.PostToolUse >= 1)
  assert.equal(activity.usageReports, activity.models.completed)
  assert.equal(activity.tokens.total_tokens, 65 * activity.usageReports)
  const id = await archive()
  assert.equal(restart.thread, id)
  const file = join(store, "threads", id + ".json")
  const state = () => JSON.parse(readFileSync(file, "utf8"))
  for (let i = 0; i < 80 && !state().ended; i++) await delay(50)
  assert(state().ended && state().interrupted)
  assert.equal(state().activity.events.SessionEnd, 1)
  const [next] = await newThread(
    "Inspect the selected model",
    [],
    { model_reasoning_effort: target.effort },
    target.model,
  )
  assert.equal(JSON.parse(next).model, target.model)
  assert.equal(JSON.parse(next).reasoning.effort, target.effort)
  const active = await call("omo_status", { detail: "routes" })
  assert.equal(active.parent, target.model)
  assert.deepEqual(active.lead.selected, target)
  process.stdout.write(
    "Verified new lead profile and actual next-thread model and effort " + target.command + "\n",
  )
  process.stdout.write(
    "Verified onboarding hold, browse, opt-in request counts and one real SessionEnd on archive\n",
  )
}
