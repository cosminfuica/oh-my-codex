import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { fixture } from "./fixture.mjs"
import { write } from "../plugins/oh-my-codex/lib/storage.mjs"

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
