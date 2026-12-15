import assert from "node:assert/strict"
import { fixture } from "./fixture.mjs"
import { sessionContext } from "../plugins/oh-my-codex/lib/storage.mjs"

const path = ".oh-my-codex/plans/demo.md"
const plan = [
  "## TL;DR (For humans)",
  "Fix a rounding problem.",
  "## Todos",
  "- [ ] 1. Fixed point",
  "  What to do / Must NOT do: Reproduce the defect.",
  "  Closes: GAP-1",
  "  Writes: lib/fixed.ts, test/fixed.ts",
  "  Depends on: none",
  "  Skills: programming, debugging",
  "  References (executor has NO interview context): lib/fixed.ts:13",
  "  Acceptance criteria (agent-executable): run tests",
  "  QA scenarios (name the exact tool + invocation): run CLI on a fixture",
  "- [ ] 2. Add the option",
  "  Parallelization: Wave 2 | Blocked by: 1 | Blocks: none",
  "## Final verification wave",
  "- [ ] F1. Plan",
  "- [ ] F2. Diff",
  "- [ ] F3. Real QA",
  "- [ ] F4. Fidelity",
  "",
].join("\n")

function prepare(t) {
  const f = fixture(t)
  const bound = () => sessionContext(f.data, f.ctx.session)
  const review = (action, opts = {}, overrides = {}) =>
    f.call("plan", { plan: "demo", action, ...opts }, { ...bound(), ...overrides })
  f.fire("UserPromptSubmit", { prompt: "ulw-plan this" })
  f.put(path, plan)
  assert.throws(() => review("init"), /no plan artifact/)
  f.fire("PostToolUse", { tool_name: "Bash", tool_input: { command: "cat " + path } })
  const begin = () => {
    const { revision, current } = review("inspect")
    const { round } = review("init", { revision, ...(current ? { round: current.round } : null) }).current
    const { launch } = review("launch", { round, revision }).current
    return { round, revision, launch }
  }
  const dispatch = (worker) => {
    const tool_name = "collaborationspawn_agent"
    const tool_input = { message: "[omo:plan-reviewer] " + path, task_name: worker, fork_turns: "none" }
    const { updatedInput } = f.fire("PreToolUse", { tool_name, tool_input }).hookSpecificOutput
    assert.ok(updatedInput)
    f.fire("PostToolUse", { tool_name, tool_input: updatedInput, tool_response: { agent_id: worker } })
  }
  return { ...f, review, bound, begin, dispatch }
}

export { prepare, plan, path }
