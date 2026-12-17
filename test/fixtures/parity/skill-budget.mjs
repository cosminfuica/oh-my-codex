import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fixture, plugin } from "../../fixture.mjs"
import { digest } from "../../../plugins/oh-my-codex/lib/storage.mjs"
import { resolveSkills } from "../../../plugins/oh-my-codex/lib/skills.mjs"
import { profile } from "../../../plugins/oh-my-codex/lib/roles.mjs"

const names = [
  "frontend",
  "ulw-plan",
  "ast-grep",
  "ulw-research",
  "debugging",
  "programming",
  "ultrawork",
  "browser",
  "git",
  "github",
  "ulw-loop",
  "refactor",
  "memory",
  "visual-qa",
  "visualize",
  "onboarding",
]

test("a full assignment keeps all constraints and role rules while deferring whole skill bodies", (t) => {
  const f = fixture(t)
  const model = "gpt-6.3-astra"
  f.fire("SessionStart", { model })
  const task =
    "TASK: inspect the parser\nSCOPE  lib/parser\nFOLLOW-UP  No writes.\nVERIFY  Keep all 16 inputs."
  for (const role of ["executor", "gate-reviewer", "qa-executor"]) {
    const {
      updatedInput: { message },
    } = f.fire("PreToolUse", {
      tool_name: "spawn_agent",
      tool_input: {
        task_name: role.replace("-", "_"),
        fork_turns: "none",
        message: "[omo:" + role + "] [skills:" + names.join(",") + "] " + task,
      },
    }).hookSpecificOutput
    assert.ok(message.length < 48_000, "oversize assignment: " + message.length)
    assert.equal(message.split(task).length, 2)
    assert.equal(message.split(profile(role, undefined, undefined, model).instructions).length, 2)
    for (const name of names) {
      const file = join(plugin, "skills", name, "SKILL.md")
      assert.ok(message.includes(file), name)
      assert.ok(message.includes(digest(readFileSync(file))), name)
    }
    const first = message.split("</skill>")[0]
    assert.match(first, /Body omitted.*Read .*in full/)
    assert.doesNotMatch(first, /designpowers/)
    assert.match(message, /Debug with discriminating observations/)
    const index = first.match(/references sha256: ([a-f0-9]{64})/)[1]
    const args = [join(plugin, "lib/skills.mjs"), "frontend", index]
    assert.ok(first.includes(JSON.stringify(args)))
    const files = JSON.parse(execFileSync(process.execPath, args, { encoding: "utf8", timeout: 5000 }))
    const ref = "references/design/framer.md"
    assert.equal(files[ref], digest(readFileSync(join(plugin, "skills/frontend", ref))))
  }
})

test("the skill index ignores Finder metadata but rejects a changed reference", (t) => {
  const { temp } = fixture(t)
  const copy = join(temp, "copy")
  cpSync(plugin, copy, { recursive: true })
  const { source } = resolveSkills(["frontend"]).loaded[0]
  const hash = source.match(/references sha256: ([a-f0-9]{64})/)[1]
  const index = () =>
    execFileSync(process.execPath, [join(copy, "lib/skills.mjs"), "frontend", hash], {
      stdio: "pipe",
      timeout: 5000,
    })
  const dir = join(copy, "skills/frontend/references/design")
  writeFileSync(join(dir, ".DS_Store"), "fixture")
  assert.ok(JSON.parse(index())["references/design/framer.md"])
  writeFileSync(join(dir, "framer.md"), "substitute")
  assert.throws(index, /Skill references changed/)
})
