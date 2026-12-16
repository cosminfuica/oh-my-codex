import assert from "node:assert/strict"
import { test } from "node:test"
import { write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { taskUsage } from "../plugins/oh-my-codex/lib/handoffs.mjs"
import { fixture } from "./fixture.mjs"

test("a listed GPT without a family preset gets task guidance once and keeps its host core", (t) => {
  const { fire, home } = fixture(t)
  const model = "gpt-6.1-terra"
  write(home, ".codex/models_cache.json", { models: [{ slug: model, visibility: "list" }] })
  const first = fire("SessionStart", { model }).hookSpecificOutput?.additionalContext
  assert.equal(first, taskUsage)
  assert.deepEqual(fire("UserPromptSubmit", { prompt: "Next", model }), {})
})

test("discussing the planner does not lock ordinary edits or start an unsolicited workflow", (t) => {
  const { fire } = fixture(t)
  for (const prompt of [
    "Write documentation for the ulw-plan skill.",
    "Can you explain what ulw-plan does?",
    "Could you please describe ulw-plan and ulw-loop?",
  ]) {
    assert.deepEqual(fire("UserPromptSubmit", { prompt }), {}, prompt)
    assert.deepEqual(fire("PreToolUse", { tool_name: "Write", tool_input: { path: "README.md" } }), {})
  }
})

test("an explicit request following a question selects only the requested workflow", (t) => {
  const { fire } = fixture(t)
  const prompt = "What is ulw-plan? Then use ulw to fix the parser."
  const result = fire("UserPromptSubmit", { prompt })
  assert.match(result.hookSpecificOutput?.additionalContext ?? "", /<ultrawork-mode>/)
  assert.deepEqual(fire("PreToolUse", { tool_name: "Write", tool_input: { path: "parser.mjs" } }), {})
})
