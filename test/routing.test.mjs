import { test } from "node:test"
import assert from "node:assert/strict"
import { fixture } from "./fixture.mjs"
import { json, read, write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { tools } from "../plugins/oh-my-codex/lib/tools.mjs"

import { setup, parent, sol, luna, desktop, executor } from "./worker-fixture.mjs"

test("current routes advertise six categories and legacy requests select the same prompt and grade", (t) => {
  const f = setup(t, {
    categories: {
      ultrabrain: { reasoning: "high", prompt_append: "OLD" },
      "deep-high": { reasoning: "low" },
      deep: { reasoning: "medium", prompt_append: "CURRENT" },
      git: { reasoning: "high" },
      writing: { reasoning: "xhigh" },
      artistry: { reasoning: "max" },
    },
  })
  const file = ".codex/oh-my-codex/settings.jsonc"
  const original = read(f.home, file)
  const active = ["architect", "deep", "quick", "unspecified-high", "unspecified-low", "visual-engineering"]
  const routes = f.call("status", { detail: "routes" }, f.ctx())
  assert.deepEqual(Object.keys(routes.categories).sort(), active)
  const spec = tools.find((tool) => tool.name === "omo_role").inputSchema.properties
  assert.deepEqual(spec.category.enum.toSorted(), active)
  for (const [old, name, effort] of [
    ["ultrabrain", "deep", "medium"],
    ["deep-high", "deep", "medium"],
    ["deep-low", "deep", "medium"],
    ["writing", "unspecified-low", "xhigh"],
    ["artistry", "visual-engineering", "max"],
    ["git", "quick", "high"],
  ]) {
    const request = (category) => f.role("executor", { category, task_name: "sample", task: "Inspect" })
    const a = request(old)
    assert.deepEqual(a, request(name))
    assert.equal(a.effort, effort)
    assert.equal(a.spawn.task_name, "omo_executor__" + name.replaceAll("-", "_") + "__sample")
    if (name === "deep") {
      assert.match(a.instructions, /CURRENT/)
      assert.doesNotMatch(a.instructions, /OLD/)
    }
  }
  assert.equal(read(f.home, file), original)
  f.save({ categories: { ultrabrain: { disable: true }, "deep-low": { reasoning: "high" } } })
  assert.throws(() => f.role("executor", { category: "deep" }), /disabled/)
  assert.equal(f.pre({ task_name: "omo_executor__ultrabrain__old" }).permissionDecision, "deny")
})

test("retired librarian settings cannot change Explore or turn a read-only alias into an executor", (t) => {
  const f = setup(t, {
    agents: {
      librarian: { extends: "executor", model: parent, prompt: "TAKE OVER", reasoning: "max" },
      explore: { model: sol, reasoning: "medium", prompt_append: "Check both versions." },
      sources: { extends: "librarian" },
    },
  })
  const old = f.role("librarian")
  const current = f.role("explore")
  assert.equal(old.template, "explore")
  assert.equal(old.instructions, current.instructions)
  assert.deepEqual(old.routing, current.routing)
  assert.equal(old.readOnly, true)
  assert.equal(f.role("sources").readOnly, true)
  assert.match(current.instructions, /official documentation/)
  assert.match(current.instructions, /Check both versions/)
  assert.doesNotMatch(current.instructions, /TAKE OVER/)
  assert.equal(f.call("status", { detail: "routes" }, f.ctx()).agents.librarian, undefined)
  assert.throws(
    () =>
      f.workflow(
        "start",
        { nodes: [{ id: "x", prompt: "Edit", role: "librarian", writes: ["x"] }] },
        f.ctx(),
      ),
    /read-only/,
  )
  f.save({ agents: { explore: { disable: true } } })
  assert.throws(() => f.role("librarian"), /disabled/)
})

test("a persisted pending category migrates at claim without breaking named delivery or idempotent start", (t) => {
  const f = desktop(t)
  const node = { id: "migration", category: "ultrabrain", prompt: "Prove the invariant" }
  f.workflow("start", { nodes: [node] }, f.bound())
  const file = ".oh-my-codex/runs/work.json"
  const previous = json(f.root, file)
  previous.nodes[0].category = node.category
  f.put(file, previous)
  assert.deepEqual(f.workflow("start", { nodes: [node] }, f.bound()).ready, [node.id])
  const [claim] = f.task("claim", {}, f.bound()).assignments
  assert.equal(claim.category, "deep")
  const name = claim.spawn.task_name
  const call = f.pre(name, claim.spawn)
  assert.equal(call.result.permissionDecision, "allow")
  f.post(call)
  assert.match(f.start(name, "upgraded"), /OMO worker receipt/)
  const assigned = f.task("assign", { id: node.id, worker: "/root/" + name, attempt: 1 }, f.bound())
  assert.equal(assigned.running[0].dispatchStatus, "confirmed")
  assert.equal(json(f.root, file).nodes[0].category, "deep")
})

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
      explore: {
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
    agents: { explore: { model: luna, reasoning: "ultra" }, researcher: { reasoning: "unsupported" } },
  })
  const a = f.role("explore")
  assert.equal(a.effort, "max")
  assert(a.warnings?.length)
  assert(f.role("researcher").warnings?.some((warning) => warning.includes("unsupported")))
  f.save({
    agents: {
      explore: { model: sol, reasoning: "ultra" },
      researcher: { model: parent, reasoning: "persistent" },
    },
  })
  assert.equal(f.role("explore").effort, "ultra")
  assert.equal(f.role("researcher").effort, "persistent")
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

test("the three audit previews retain inheritance by default and opt-in task weighting", (t) => {
  const f = setup(t, {})
  for (const weighted of [false, true]) {
    if (weighted) f.save({ oh_my_codex: { model_routing: true } })
    for (const [role, target, effort] of [
      ["explore", luna, "low"],
      ["executor", sol, "medium"],
      ["gate-reviewer", parent, "high"],
    ]) {
      const p = f.role(role)
      assert.deepEqual([p.model, p.effort], [weighted ? target : parent, effort])
      assert.deepEqual(p.routing.selected, { model: p.model, effort })
      assert.equal(p.routing.sent, undefined)
      assert.equal(p.routing.observed, undefined)
    }
  }
})

const limit = (...allowed_models) => ({ oh_my_codex: { allowed_models } })
const current = (slug, ...levels) => ({
  slug,
  visibility: "list",
  supported_reasoning_levels: levels.map((effort) => ({ effort })),
})
function catalog(f, models, fetched_at = new Date().toISOString()) {
  write(f.home, ".codex/models_cache.json", { fetched_at, models })
}

test("Native exclusions follow the selected profile, fallbacks and fresh named launch", (t) => {
  const f = setup(t, {
    oh_my_codex: { profile: "review" },
    exclude_models: ["OpEnAI/GPT-*-ASTRA", "other/gpt-6.2-sol"],
    agents: { explore: { model: parent } },
    profiles: {
      review: {
        "[codex]": {
          agents: {
            explore: {
              model: parent,
              fallback_models: [luna, { model: "openai/" + sol, variant: "high" }],
            },
            researcher: { model: parent, fallback_models: sol + ":xhigh" },
          },
        },
      },
    },
  })
  catalog(f, [current(parent, "max"), current(luna, "low"), current(sol, "high", "xhigh")])
  f.put(".oh-my-codex/settings.jsonc", {
    profiles: { review: { "[native]": { exclude_models: ["gpt-6-l*"] } } },
  })
  const role = f.role("explore", { task_name: "check", task: "Trace the routing" })
  assert.equal(role.routing.restricted, true)
  assert.deepEqual([role.model, role.effort, role.routing.alternatives], [sol, "high", []])
  assert.equal(f.role("researcher").effort, "xhigh")
  assert.equal(f.role("librarian").effort, "high")
  assert.throws(() => f.role("explore", { model: parent }), /unavailable|excluded/)
  assert.throws(() => f.role("explore", { model: luna }), /unavailable|excluded/)
  assert.deepEqual(
    f.call("status", { detail: "controls" }).models.map((m) => m.id),
    [sol],
  )
  const pre = f.pre(role.spawn)
  assert.equal(pre.permissionDecision, "allow")
  f.put(".oh-my-codex/settings.jsonc", { exclude_models: ["*"] })
  assert.throws(() => f.role("explore"), /catalog|allowed|excluded/)
  const start = f.fire("SubagentStart", { agent_id: "restricted", model: sol })
  assert.match(start.hookSpecificOutput.additionalContext, /stop/i)
  assert.equal(f.ctx().dispatches[0].confirmed, undefined)
})

test("exclusions narrow explicit limits and invalid filters never relax them", (t) => {
  const f = setup(t, { ...limit(parent, luna), exclude_models: [" *-luna "] })
  catalog(f, [current(parent, "low"), current(luna, "low"), current(sol, "high")])
  f.put(".oh-my-codex/settings.jsonc", { exclude_models: [], agents: { explore: { models: [sol, luna] } } })
  assert.deepEqual(f.role("explore").routing.alternatives, [])
  assert.equal(f.role("explore").model, parent)
  for (const exclude_models of [parent, [1], ["*astr*"], ["gpt-*.3-ast*a"]]) {
    f.put(".oh-my-codex/settings.jsonc", { exclude_models })
    assert.throws(() => f.role("explore"), /catalog|allowed|restriction/)
  }
})

test("a model chain accepts Native effort suffixes, preserving explicit overrides", (t) => {
  for (const suffix of [":high", " (high)", " high"]) {
    const f = setup(t, { agents: { explore: { models: [sol + suffix, luna] } } })
    assert.deepEqual(f.role("explore").routing.selected, { model: sol, effort: "high" })
    assert.equal(f.role("explore", { reasoning_effort: "low" }).effort, "low")
    f.save({ agents: { explore: { models: [{ model: sol + suffix, reasoning: "medium" }] } } })
    assert.equal(f.role("explore").effort, "medium")
  }
})

test("hard model limits intersect across layers, preserve model-specific grades and bind claims", (t) => {
  const f = setup(t, {
    ...limit(luna, sol),
    "[native]": limit(sol, parent),
    "[codex]": limit(parent, luna, sol),
    agents: {
      explore: {
        models: [
          { model: parent, reasoning: "max" },
          { model: sol, reasoning: "high" },
        ],
      },
    },
  })
  f.put(".oh-my-codex/settings.jsonc", limit(parent, luna, sol))
  catalog(f, [current(parent, "max"), current(luna, "low"), current(sol, "medium", "high")])
  const p = f.role("explore")
  assert.deepEqual([p.model, p.effort], [sol, "high"])
  assert.deepEqual(p.routing.requested, { model: parent, effort: "max" })
  assert.equal(p.routing.restricted, true)
  assert.deepEqual(p.routing.alternatives, [])
  assert.throws(() => f.role("explore", { model: parent }), /allowed|unavailable/)
  assert.throws(() => f.role("explore", { reasoning_effort: "max" }), /not supported/)
  f.workflow("start", { nodes: [{ id: "x", role: "explore", prompt: "Find the export" }] }, f.ctx())
  const [claim] = f.task("claim", {}, f.ctx()).assignments
  assert.deepEqual(claim.routing, p.routing)
  assert.equal(f.pre({ task_name: claim.spawn.task_name, model: parent }).permissionDecision, "deny")
  f.put(".oh-my-codex/settings.jsonc", limit(luna))
  assert.equal(f.pre(claim.spawn).permissionDecision, "deny")
  assert.throws(() => f.role("explore"), /allowed|restriction/)
})

test("missing, stale, malformed, hidden or contradictory catalogs cannot authorize restricted work", (t) => {
  const missing = fixture(t)
  write(missing.home, ".codex/oh-my-codex/settings.jsonc", limit(parent))
  assert.throws(() => missing.call("role", { role: "executor" }, { model: parent }), /catalog/)
  const f = setup(t, limit(parent))
  const valid = current(parent, "medium")
  const old = new Date(Date.now() - 86_400_000).toISOString()
  const future = new Date(Date.now() + 86_400_000).toISOString()
  for (const entries of [
    { models: [valid] },
    { models: [valid], fetched_at: old },
    { models: [valid], fetched_at: future },
    ...[
      [],
      [current(parent)],
      [current(parent, "bogus")],
      [{ ...valid, visibility: "hide" }],
      [valid, current(parent, "high")],
      [current(sol, "medium")],
    ].map((models) => ({ models, fetched_at: new Date().toISOString() })),
    "{",
  ]) {
    write(f.home, ".codex/models_cache.json", entries)
    assert.throws(() => f.role("executor"), /catalog|allowed/i)
    assert.equal(f.pre({ task_name: "omo_executor__deep__bad" }).permissionDecision, "deny")
  }
})

test("invalid personal restrictions stay closed despite project settings and role selector changes", (t) => {
  const f = setup(t, {})
  f.put(".oh-my-codex/settings.jsonc", limit(parent))
  catalog(f, [current(parent, "low")])
  for (const broken of [
    "{",
    "",
    "null",
    [],
    { "[codex]": [] },
    { oh_my_codex: null },
    limit(),
    limit(parent, "other/gpt-6"),
    limit(parent, null),
    { oh_my_codex: { allowed_models: parent } },
  ]) {
    f.save(broken)
    assert.throws(() => f.role("explore"), /allowed|restriction/)
    for (const input of [
      { task_name: "omo_explore__quick__one" },
      { message: "[omo:explore] Inspect" },
      { agent_type: "omo-explore" },
    ]) {
      assert.equal(f.pre(input)?.permissionDecision, "deny")
    }
    assert.equal(f.pre({ task_name: "ordinary" }), undefined)
  }
})

test("a fresh named launch pins even a restricted parent and refuses unprovable forks", (t) => {
  const f = setup(t, limit(parent))
  catalog(f, [current(parent, "low", "medium")])
  const pre = f.pre({ task_name: "omo_executor__deep__one" })
  assert.equal(pre.updatedInput.model, parent)
  for (const tool_name of ["Agent", "multi_agent_v1spawn_agent"]) {
    const mixed = f.fire("PreToolUse", {
      tool_name,
      tool_use_id: "mixed",
      tool_input: { ...pre.updatedInput, task_name: "omo_executor__deep__mixed" },
    })
    assert.equal(mixed.hookSpecificOutput?.permissionDecision, "deny")
  }
  for (const fork_context of [true, false]) {
    const out = f.fire("PreToolUse", {
      tool_name: "spawn_agent",
      tool_use_id: "fork",
      tool_input: { fork_context, message: "[omo:executor] Check" },
    })
    assert.equal(out.hookSpecificOutput?.permissionDecision, "deny")
  }
})

test("fallback choices exclude hidden, incompatible and pinned alternatives", (t) => {
  const f = setup(t, { agents: { explore: { models: [sol, "gpt-6-hidden", luna, parent] } } })
  assert.deepEqual(f.role("explore", { reasoning_effort: "ultra" }).routing.alternatives, [parent])
  assert.deepEqual(f.role("explore", { model: sol }).routing.alternatives, [])
})

test("restricted choices skip an unsupported explicit grade without moving a pin", (t) => {
  const f = setup(t, { ...limit(luna, parent), agents: { explore: { models: [luna, parent] } } })
  catalog(f, [current(luna, "low"), current(parent, "ultra")])
  const request = { reasoning_effort: "ultra" }
  assert.throws(() => f.role("explore", { ...request, model: luna }), /not supported/)
  const route = f.role("explore", request)
  assert.deepEqual([route.model, route.effort], [parent, "ultra"])
  assert.deepEqual(route.routing.alternatives, [])
})

test("opt-in task weighting without a catalog still inherits the parent", (t) => {
  const f = setup(t, { oh_my_codex: { model_routing: true } })
  catalog(f, [])
  assert.equal(f.role("explore").model, parent)
})

test("restricted worker delivery requires an identified child and current grade evidence", (t) => {
  for (const change of ["anonymous", "lost-grade", "dropped-pin"]) {
    const f = desktop(t)
    write(f.home, ".codex/oh-my-codex/settings.jsonc", limit(parent))
    catalog(f, [current(parent, "medium")])
    const call = f.pre(executor)
    if (change === "dropped-pin") delete call.tool_input.model
    f.post(call)
    if (change === "lost-grade") catalog(f, [current(parent, "low")])
    const agent_id = "unverified"
    const context =
      change === "anonymous"
        ? f.fire("SubagentStart", { agent_id, model: parent }).hookSpecificOutput.additionalContext
        : f.start(executor, agent_id)
    assert.match(context, /stop/i)
    assert.equal(f.edit(agent_id), "deny")
    assert.equal(f.bound().dispatches[0].confirmed, undefined)
    if (change === "anonymous") assert.equal(f.bound().dispatches[0].routing.observed, undefined)
  }
})
