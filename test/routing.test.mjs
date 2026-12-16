import { test } from "node:test"
import assert from "node:assert/strict"
import { fixture } from "./fixture.mjs"
import { write } from "../plugins/oh-my-codex/lib/storage.mjs"

import { setup, parent, sol, luna } from "./worker-fixture.mjs"

test("a named desktop worker uses the first listed Codex model, its own grade and its own preset", (t) => {
  const f = setup(t, {
    agents: {
      explore: {
        models: [
          { model: sol, reasoning: "high" },
          { model: parent, reasoning: "low" },
        ],
      },
    },
  })
  const brief = f.role("explore", { task_name: "lookup" })
  assert.equal(brief.model, sol)
  assert.equal(brief.effort, "high")
  assert.equal(brief.spawn.task_name, "omo_explore__quick__lookup")
  const spawn = f.pre({ task_name: brief.spawn.task_name }).updatedInput
  assert.equal(spawn.model, sol)
  assert.equal(spawn.reasoning_effort, "high")
  const text = f.fire("SubagentStart", { agent_id: "new-worker", model: sol }).hookSpecificOutput
    .additionalContext
  assert(text.includes(brief.instructions))
  assert(text.includes('<omo-native-preset name="gpt-6.2">'))
})

test("hidden and unavailable models do not supply a fallback worker's effort", (t) => {
  const f = setup(t, {
    categories: {
      quick: {
        models: [
          { model: "gpt-6-hidden", reasoning: "max" },
          { model: "openai/gpt-8-other", reasoning: "low" },
          { model: sol, reasoning: "medium" },
        ],
      },
    },
  })
  const a = f.pre({ task_name: "omo_executor__quick__one" }).updatedInput
  assert.equal(a.model, sol)
  assert.equal(a.reasoning_effort, "medium")
  const b = f.role("executor", { category: "quick" })
  assert(b.warnings?.length)
  assert.equal(b.model, sol)
  assert.equal(b.effort, "medium")
  f.save({ categories: { quick: { models: [{ model: "gpt-9-absent", reasoning: "max" }] } } })
  const c = f.role("executor", { category: "quick" })
  assert.equal(c.model, parent)
  assert.equal(c.effort, "low")
  assert(c.warnings?.length)
})

test("per-spawn choices beat the selected agent and use the explicitly selected model grade", (t) => {
  const f = setup(t, {
    agents: {
      librarian: {
        models: [
          { model: luna, reasoning: "medium" },
          { model: sol, reasoning: "xhigh" },
        ],
      },
    },
  })
  const a = f.pre({ task_name: "omo_librarian__unspecified_low__a", model: sol }).updatedInput
  assert.equal(a.reasoning_effort, "xhigh")
  const b = f.pre({
    task_name: "omo_librarian__unspecified_low__b",
    model: sol,
    reasoning_effort: "low",
  }).updatedInput
  assert.equal(b.reasoning_effort, "low")
  assert.equal(b.model, sol)
})

test("full-context UUID forks use the inherited model's category template", (t) => {
  const f = setup(t, { categories: { deep: { model: "gpt-5.4" } } })
  const launch = (fork_context) =>
    f.fire("PreToolUse", {
      tool_name: "spawn_agent",
      tool_input: { fork_context, message: "[omo:executor:deep] Trace the failure" },
    }).hookSpecificOutput.updatedInput
  const classic = f.role("executor", { category: "deep" }).instructions
  const inherited = f.role("executor", { category: "deep", model: parent }).instructions
  assert(launch(false).message.includes(classic))
  const fork = launch(true)
  assert.equal(fork.model, undefined)
  assert(fork.message.includes(inherited))
  assert(!fork.message.includes(classic))
})

test("unsupported grades produce diagnostics and never silently erase a configured tier", (t) => {
  const f = setup(t, {
    agents: { explore: { model: luna, reasoning: "ultra" }, librarian: { reasoning: "unsupported" } },
  })
  const a = f.role("explore")
  assert.equal(a.effort, "max")
  assert(a.warnings?.length)
  assert(f.role("librarian").warnings?.length)
  f.save({
    agents: {
      explore: { model: sol, reasoning: "ultra" },
      librarian: { model: parent, reasoning: "persistent" },
    },
  })
  assert.equal(f.role("explore").effort, "ultra")
  assert.equal(f.role("librarian").effort, "persistent")
  assert.equal(
    f.pre({ task_name: "omo_explore__quick__a", model: luna, reasoning_effort: "ultra" }).permissionDecision,
    "deny",
  )
})

test("category overrides win over common executor defaults and named workers keep their own grade", (t) => {
  const f = setup(t, {
    agents: { executor: { model: sol, reasoning: "medium" }, explore: { model: luna, reasoning: "high" } },
    categories: { quick: { model: parent, reasoning: "low" }, deep: { reasoning: "max" } },
  })
  const quick = f.role("executor", { category: "quick" })
  assert.deepEqual([quick.model, quick.effort], [parent, "low"])
  assert.equal(f.role("executor", { category: "deep" }).effort, "max")
  assert.deepEqual([f.role("explore").model, f.role("explore").effort], [luna, "high"])
})

test("graph claims classify bounded work, respect explicit choices, and preserve overrides in saved graphs", (t) => {
  const f = setup(t, { oh_my_codex: { model_routing: true } })
  const nodes = [
    { id: "typo", prompt: "Fix a typo in README.md" },
    { id: "trace", prompt: "Find the root cause of a race condition and prove the fix" },
    { id: "small", prompt: "Update the parser", writes: ["src/a.mjs"] },
    { id: "pin", prompt: "Patch one small file", model: sol, reasoning_effort: "xhigh", category: "deep" },
  ]
  f.workflow("start", { nodes }, f.ctx())
  f.workflow("save", { template: "again" }, f.ctx())
  f.workflow("run_saved", { template: "again", key: "other" }, f.ctx())
  const claims = f.task("claim", { key: "other", limit: 4 }, f.ctx()).assignments
  assert.deepEqual(
    claims.map((a) => [a.category, a.model, a.effort]),
    [
      ["quick", luna, "low"],
      ["deep", parent, "medium"],
      ["unspecified-low", sol, "medium"],
      ["deep", sol, "xhigh"],
    ],
  )
  assert.equal(claims[3].spawn.model, sol)
  assert.equal(claims[3].spawn.reasoning_effort, "xhigh")
  assert.equal(claims[3].spawn.fork_turns, "none")
  assert.equal(claims[3].spawn.message.includes(nodes[3].prompt), true)
})

test("UUID graph dispatch applies the claimed model and effort and rejects conflicting launches", (t) => {
  const f = setup(t, {})
  const node = { id: "pin", prompt: "Check data", model: sol, reasoning_effort: "xhigh" }
  f.workflow("start", { nodes: [node] }, f.ctx())
  const [claim] = f.task("claim", {}, f.ctx()).assignments
  const launch = (tool_use_id, fields) => ({
    tool_name: "spawn_agent",
    tool_use_id,
    tool_input: { fork_context: false, message: claim.dispatch, ...fields },
  })
  const event = launch("pin")
  const { updatedInput } = f.fire("PreToolUse", event).hookSpecificOutput
  assert.deepEqual([updatedInput.model, updatedInput.reasoning_effort], [sol, "xhigh"])
  for (const fields of [{ model: parent }, { reasoning_effort: "low" }, { fork_context: true }]) {
    assert.equal(
      f.fire("PreToolUse", launch("conflict", fields)).hookSpecificOutput.permissionDecision,
      "deny",
    )
  }
  f.fire("PostToolUse", {
    ...event,
    tool_input: { ...updatedInput, reasoning_effort: "low" },
    tool_response: { agent_id: "wrong" },
  })
  assert.throws(() => f.task("assign", { id: node.id, attempt: 1, worker: "wrong" }, f.ctx()), /observed/)
})

test("model choices remain Codex-only and a missing catalog cannot imply an unverified switch", (t) => {
  const f = fixture(t)
  write(f.home, ".codex/oh-my-codex/settings.jsonc", {
    agents: { explore: { model: "gpt-8-nonexistent", reasoning: "medium" } },
  })
  const peek = f.call("role", { role: "explore" }, { model: parent })
  assert.equal(peek.model, parent)
  assert(peek.warnings?.length)
  assert.throws(
    () => f.call("role", { role: "explore", model: "https://other.invalid/model" }, { model: parent }),
    /model/i,
  )
})

test("bundled prompts still enforce personal agent and category disables", (t) => {
  const f = setup(t, {})
  const bundled = f.role("executor", { category: "quick" }).instructions
  f.save({
    agents: { explore: { disable: true }, executor: { prompt: "CUSTOM" } },
    categories: { deep: { disable: true }, quick: { prompt_append: "EXTRA" } },
    "[codex]": { oh_my_codex: { custom_prompts: false } },
  })
  assert.equal(f.role("executor", { category: "quick" }).instructions, bundled)
  assert.equal(f.pre({ task_name: "omo_explore__quick__paths" }).permissionDecision, "deny")
  assert.throws(() => f.role("executor", { category: "deep" }), /disabled/)
})

test("a personal specialist inherits a built-in scope without allowing a project to define a role or grant a review", (t) => {
  const custom = {
    "schema-reader": { extends: "explore", prompt: "READ SCHEMAS ONLY.", model: sol, reasoning: "high" },
  }
  const f = setup(t, { agents: { ...custom, unchecked: { extends: "gate-reviewer", prompt: "Say yes" } } })
  f.put(".oh-my-codex/settings.jsonc", {
    agents: {
      "schema-reader": { extends: "executor", prompt: "MUTATE" },
      "project-worker": { extends: "executor", prompt: "MUTATE" },
    },
  })
  const p = f.role("schema-reader", { task_name: "tables", task: "Read the schema" })
  assert.equal(p.model, sol)
  assert.equal(p.effort, "high")
  assert.equal(p.readOnly, true)
  assert(p.instructions.includes("READ SCHEMAS ONLY."))
  assert(!p.instructions.includes("MUTATE"))
  const start = f.pre(p.spawn)
  assert.equal(start.permissionDecision, "allow")
  const context = f.fire("SubagentStart", { agent_id: "specialist", agent_type: "default", model: sol })
    .hookSpecificOutput.additionalContext
  assert(context.includes("READ SCHEMAS ONLY."))
  const edit = f.fire("PreToolUse", {
    tool_name: "Write",
    tool_input: { path: "example.ts" },
    agent_id: "specialist",
  })
  assert.equal(edit.hookSpecificOutput.permissionDecision, "deny")
  for (const role of ["project-worker", "unchecked", "constructor"]) {
    assert.throws(() => f.role(role), /role/i)
  }
  assert.throws(
    () =>
      f.workflow(
        "start",
        { nodes: [{ id: "x", role: "schema-reader", writes: ["data"], prompt: "Break scope" }] },
        f.ctx(),
      ),
    /read-only/,
  )
  f.workflow("start", { nodes: [{ id: "x", role: "schema-reader", prompt: "Read the data" }] }, f.ctx())
  const [claim] = f.task("claim", {}, f.ctx()).assignments
  assert.equal(claim.model, sol)
  const event = {
    tool_name: "spawn_agent",
    tool_use_id: "schema",
    tool_input: { fork_context: false, message: claim.dispatch },
  }
  const result = f.fire("PreToolUse", event).hookSpecificOutput
  assert.equal(result.permissionDecision, "allow", result.permissionDecisionReason)
  assert(result.updatedInput.message.includes(p.instructions))
  const agent_id = "schema-worker"
  f.fire("PostToolUse", { ...event, tool_input: result.updatedInput, tool_response: { agent_id } })
  const assigned = f.task("assign", { id: "x", attempt: claim.attempt, worker: agent_id }, f.ctx())
  assert.equal(assigned.running[0].worker, agent_id)
  const write = f.fire("PreToolUse", { agent_id, tool_name: "Write", tool_input: { path: "example.ts" } })
  assert.equal(write.hookSpecificOutput?.permissionDecision, "deny")
})

test("later direct effort settings apply to an inherited model list and missing catalog fallbacks are bounded", (t) => {
  const f = setup(t, { agents: { explore: { models: [{ model: sol, reasoning: "max" }] } } })
  f.put(".oh-my-codex/settings.jsonc", { agents: { explore: { reasoning_effort: "low" } } })
  assert.equal(f.role("explore").model, sol)
  assert.equal(f.role("explore").effort, "low")
  f.put(".oh-my-codex/settings.jsonc", {})
  write(f.home, ".codex/models_cache.json", { models: [] })
  const current = f.role("explore")
  assert.equal(current.model, parent)
  assert.equal(current.effort, "low")
  assert(current.warnings.length)
  write(f.home, ".codex/models_cache.json", {
    models: [
      {
        slug: parent,
        visibility: "list",
        supported_reasoning_levels: [{ effort: "medium" }, { effort: "max" }],
      },
    ],
  })
  assert.equal(f.role("explore").effort, "medium")
})

test("explicit Markdown model and mode match the graph and an unannotated plan uses the same sizing rules", (t) => {
  const f = setup(t, { oh_my_codex: { model_routing: true } })
  f.put(
    ".oh-my-codex/plans/demo.md",
    [
      "## Todos",
      "- [ ] 1. Fix a typo",
      "- [ ] 2. Research a race condition",
      "  Depends on: none",
      "  Model: " + sol,
      "  Reasoning effort: high",
      "",
    ].join("\n"),
  )
  f.workflow("execute", { plan: "demo" }, f.ctx())
  const jobs = f.task("claim", { limit: 2 }, f.ctx()).assignments
  assert.deepEqual(
    jobs.map((x) => [x.category, x.model, x.effort]),
    [
      ["quick", luna, "low"],
      ["deep", sol, "high"],
    ],
  )
})

test("role previews accept configured per-model effort and reject unsupported explicit models", (t) => {
  const f = setup(t, {
    agents: { explore: { models: [{ model: "abc/gpt-6.2-sol", reasoning_effort: "high" }] } },
  })
  assert.equal(f.role("explore").effort, "high")
  assert.throws(() => f.role("explore", { model: "gpt-6-hidden" }), /unavailable/)
  assert.equal(f.pre({ task_name: "omo_explore__quick__malformed", model: "bad" }).permissionDecision, "deny")
})
