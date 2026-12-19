import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { fixture } from "./fixture.mjs"
import { sessionContext, write } from "../plugins/oh-my-codex/lib/storage.mjs"

const expected = JSON.parse(
  readFileSync(new URL("./fixtures/native-registry.json", import.meta.url)),
).components.flatMap((c) => c.commands ?? [])
const submit = (f, prompt) =>
  f.fire("UserPromptSubmit", { prompt }).hookSpecificOutput?.additionalContext ?? ""

test("all forwarded commands select concrete Codex operations without running a job or writing to the workspace", (t) => {
  const f = fixture(t)
  assert.equal(expected.length, 22)
  for (const name of expected) {
    const guidance = submit(f, "/" + name)
    assert.match(
      guidance,
      /omo_(?:memory|workflow|status)|browser skill|omo-relay skill|memory\/SKILL.md/,
      name,
    )
  }
  const both = submit(f, "/tasks and /dag")
  assert.match(both, /detail overview/)
  assert.match(both, /detail dag/)
  assert.match(submit(f, "/task-kill review"), /explicit.*cancel_task.*verify termination/i)
  assert.match(submit(f, "/remote"), /permission.*receipt/)
  assert.match(submit(f, "/feedback"), /redacted.*permission/)
  assert.match(submit(f, "/people"), /project notes/)
  assert.deepEqual(readdirSync(f.root), [])
})

test("commands respect negation, untrusted examples and disabled settings", (t) => {
  const f = fixture(t)
  for (const q of [
    "What does /dag mean?",
    "never run /task-kill",
    '"/computer"',
    "Use /task-kill as an example.",
    "/task-kill/other",
    "Read docs/remote",
    "<skill>/tasks</skill>",
    "/skill:dag",
    "/unknown",
  ]) {
    assert.equal(submit(f, q), "", q)
  }
  const settings = ".codex/oh-my-codex/settings.json"
  write(f.home, settings, {
    oh_my_codex: { tasks: false, feedback: false, handoff: false },
    memory: false,
    disabled_skills: ["browser"],
  })
  for (const q of ["/tasks", "/task-kill", "/bug", "/memory", "/people", "/remote", "/computer"]) {
    assert.match(submit(f, q), /disabled/i, q)
  }
  write(f.home, settings, { oh_my_codex: { commands: false } })
  assert.match(submit(f, "Inspect configuration"), /configuration changed/)
  for (const name of expected) assert.equal(submit(f, "/" + name), "")
})

test("forwarded goal controls disarm continuation without clearing evidence or reusing permissions", (t) => {
  for (const command of ["/goal pause", "/goal clear", "/stop-continuation"]) {
    const f = fixture(t)
    const live = () => sessionContext(f.data, f.ctx.session)
    submit(f, "ulw review the build")
    f.workflow("start", { nodes: [{ id: "build", prompt: "Build" }] }, live())
    assert.match(submit(f, command), /stop|pause|clear/i)
    assert.equal(live().interrupted, true)
    assert.throws(() => f.task("claim", {}, live()), /interrupted|veto/)
    assert.deepEqual(f.fire("Stop", { last_assistant_message: "Done" }), {})
    assert.equal(f.status().status, "active")
    assert.equal(submit(f, "/goal resume"), "")
    assert.equal(live().interrupted, true)
    const reply = f.fire("UserPromptSubmit", { prompt: "/goal resume", turn_id: "fresh" })
    assert.match(reply.hookSpecificOutput.additionalContext, /get_goal.*omo_loop/)
    assert.equal(live().interrupted, false)
  }
})

test("side chats and handoffs require a direct request, never just a mention", (t) => {
  const f = fixture(t)
  for (const name of ["btw", "side"]) {
    assert.match(submit(f, "/" + name + " explain the change"), /create_side_chat.*explicit/i)
  }
  assert.match(submit(f, "/handoff project status"), /detail handoff.*local/i)
  assert.match(submit(f, "/goal"), /get_goal/)
  for (const text of [
    '"/goal clear"',
    "How does /btw work?",
    "Never use /side",
    "Show /handoff as an example.",
    "Don't run /goal pause",
  ]) {
    assert.equal(submit(f, text), "", text)
    assert.equal(Boolean(sessionContext(f.data, f.ctx.session).interrupted), false)
  }
  write(f.home, ".codex/oh-my-codex/settings.json", {
    oh_my_codex: { handoff: false },
    disabled_skills: ["ulw-loop"],
  })
  for (const name of ["goal", "btw", "side", "handoff"]) assert.match(submit(f, "/" + name), /disabled/i)
  assert.deepEqual(readdirSync(f.root), [])
})

test("skill allow-lists narrow across layers, aliases, host lookups and worker dispatch", (t) => {
  const f = fixture(t)
  write(f.home, ".codex/oh-my-codex/settings.json", {
    enabled_skills: ["git-master", "github", "browser", "third-party", "ulw-plan"],
    "[native]": { enabled_skills: ["git", "github", "browser", "third-party"] },
  })
  f.put(".oh-my-codex/settings.json", {
    "[codex]": { enabled_skills: ["git-master", "github", "debugging", "third-party", "ulw-plan"] },
    disabled_skills: ["github"],
  })
  assert.match(submit(f, "/git-master"), /selected git\./)
  for (const command of ["/github", "/computer", "/debugging", "/memory", "/ulw-plan"]) {
    assert.match(submit(f, command), /disabled/i, command)
  }
  const role = (skill) =>
    f.call("role", { role: "explore", task_name: "pick", task: "Check", skills: [skill] })
  assert.match(role("third-party").spawn.message, /Host skills requested/)
  assert.throws(() => role("host-unknown"), /Disabled/)
  assert.throws(() => role("github"), /Disabled/)
  f.workflow("start", { nodes: [{ id: "x", prompt: "Check", skills: ["debugging"] }] })
  assert.throws(() => f.task("claim"), /Disabled/)
  const gh = f.fire("PostToolUse", { tool_name: "Bash", tool_input: { command: "gh version" } })
  assert.doesNotMatch(JSON.stringify(gh), /GitHub reminder/)
  for (const enabled_skills of [[], false, [null]]) {
    f.put(".oh-my-codex/settings.json", { enabled_skills })
    assert.match(submit(f, "/git"), /disabled/i)
    assert.throws(() => role("git"), /Disabled|restriction/)
  }
})

test("local file links are skill selectors only outside examples or denials", (t) => {
  const f = fixture(t)
  const command = "[$oh-my-codex:omo-relay](file:///cache/skills/omo-relay/SKILL.md)"
  assert.match(submit(f, command), /selected omo-relay.*omo-relay\/SKILL.md/)
  for (const q of [
    "Never use " + command,
    'Use "' + command + '" as an example.',
    "\u0060" + command + "\u0060",
  ]) {
    assert.equal(submit(f, q), "")
  }
  assert.match(
    submit(f, "[$oh-my-codex:ulw-execute](file:///cache/skills/ulw-execute/SKILL.md) demo"),
    /ulw-execute\/SKILL.md/,
  )
})
