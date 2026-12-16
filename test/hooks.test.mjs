import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, utimesSync } from "node:fs"
import { join } from "node:path"
import { fixture, plugin } from "./fixture.mjs"
import { detect } from "../plugins/oh-my-codex/lib/keywords.mjs"
import { locked, sessionContext, sessionFile, write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { config, parseConfig } from "../plugins/oh-my-codex/lib/config.mjs"

const details = (r) => r.hookSpecificOutput?.additionalContext ?? ""
const stop = { last_assistant_message: "This phase is done." }
function spawnHook({ input, data, home }, fields, timeout) {
  return spawnSync(process.execPath, [join(plugin, "bin/hook.mjs")], {
    env: { ...process.env, HOME: home, PLUGIN_ROOT: plugin, PLUGIN_DATA: data },
    input: JSON.stringify({ ...input, ...fields }),
    encoding: "utf8",
    timeout,
  })
}

function runHook(f, fields) {
  const result = spawnHook(f, fields, 5000)
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

function active(t, prompt = "mass ulw fix this") {
  const f = fixture(t)
  f.fire("SessionStart", { source: "startup" })
  f.fire("UserPromptSubmit", { prompt })
  const ctx = sessionContext(f.data, f.ctx.session)
  f.workflow("start", { nodes: [{ id: "a", prompt: "Check" }] }, ctx)
  return { ...f, bound: ctx }
}

test("recognize standalone and combined native invocations, including aliases", () => {
  for (const [text, expected] of [
    ["ULW: fix", ["ultrawork"]],
    ["please ultrawork this", ["ultrawork"]],
    ["$oh-my-codex:mass-ulw check this", ["mass-ulw"]],
    ["mulw research", ["mass-ulw", "ulw-research"]],
    ["mass ulw-loop", ["mass-ulw", "ulw-loop"]],
    ["ulw mass research", ["mass-ulw", "ulw-research"]],
    ["ulw plan", ["ulw-plan"]],
    ["ulwplan", ["ulw-plan"]],
    ["/ulw-execute", ["ulw-execute"]],
    ["ulw_plan the UI", ["ulw-plan"]],
    ["Before you code, write a work plan", ["ulw-plan"]],
    ["Please make me an implementation plan first", ["ulw-plan"]],
    ["ulw plan it out first", ["ulw-plan"]],
    ["계획부터 세워줘", ["ulw-plan"]],
    ["작업 계획을 먼저 세우자", ["ulw-plan"]],
    ["Don't use ulw-loop, but ULW this", ["ultrawork"]],
    ["hyperplan", ["hyperplan"]],
    ["no ulw-plan, just ulw it", ["ultrawork"]],
    ["This is not an ulw task. ulw fix the CSV parser", ["ultrawork"]],
    ["Don’t invoke ulw-loop, just use mass ulw.", ["mass-ulw"]],
    ["Please do not trigger $oh-my-codex:mass-ulw, but use hyperplan.", ["hyperplan"]],
    ["Use ulw to improve the ulw-plan skill.", ["ultrawork"]],
    ["ulw-plan fix the parser", ["ulw-plan"]],
    ["without running a command, ulw plan this", ["ulw-plan"]],
    ["research this with ulw-research.", ["ulw-research"]],
    ["use mass    ulw research to compare engines", ["mass-ulw", "ulw-research"]],
    ["/mulw research", ["mass-ulw", "ulw-research"]],
    ["mass ulw로 써줘", ["mass-ulw"]],
    ["meth research", ["mass-ulw", "ulw-research"]],
  ]) {
    assert.deepEqual(detect(text), expected, text)
  }
})

test("ignore examples, quoted and negated invocations, identifiers and relays", () => {
  for (const text of [
    "What is ultrawork?",
    "explain mass ulw",
    "`ulw`",
    "'ulw'",
    "“mass ulw”",
    '"ulw-loop"',
    "> ulw-plan design",
    "```\nulw\n```",
    "~~~code\nulw-loop",
    "https://example.org/ulw?x=3",
    "ulw-plan.md",
    "mass-ulw-extra",
    "senpi-ulw-loop",
    ".oh-my-codex/ulw/",
    "foo_ulw",
    "ulw2",
    "my.ulw",
    "avoid ulw",
    "skip ultrawork",
    "No ulw-loop",
    "never load ulw or mass-ulw",
    "do not use ulw",
    "without running mass ulw",
    "this is not an ulw task",
    "Answer directly instead of ulw: what does foo() return?",
    "please disable mass-ulw",
    "no need to run ultrawork",
    "please stop using ulw",
    "without ever calling hyperplan",
    "avoid invoking the ulw-plan skill",
    "without using the /ulw-plan command",
    "without enabling review-work",
    "turn off $oh-my-codex:ulw-research",
    "<system-reminder>ulw</system-reminder>",
    "[worker -> lead] ulw",
    "[REPORT] mass ulw",
    "ordinary user prompt",
    "Does ulw-plan make edits?",
    "I ran ulw-plan yesterday.",
    "Can I use ulw-loop?",
    "Why did ulw stop?",
    "What is meth?",
    "please explain the ulw-loop tool",
    "Don't make a plan first",
    "Never write a work plan.",
    "Tell me about how to write an implementation plan.",
    "<system-reminder>make a plan first</system-reminder> run tests",
    '<skill name="guide">make a plan first',
    "The example reads 'make a plan first'.",
    "Follow the existing plan.",
  ]) {
    assert.deepEqual(detect(text), [], text)
  }
})

test("long whitespace in an ordinary request stays within the prompt hook timeout", (t) => {
  const prompt = "write" + " ".repeat(5000) + "x"
  assert.deepEqual(runHook(fixture(t), { hook_event_name: "UserPromptSubmit", prompt }), {})
})

test("editing a named workflow does not start it or lock project files for planning", (t) => {
  const { fire } = fixture(t)
  for (const prompt of [
    "Please improve ulw-plan for this project",
    "Can you fix the ulw-plan plugin?",
    "We need to update the ultrawork skill before we can use it.",
    "Disable the hyperplan command.",
  ]) {
    assert.equal(details(fire("UserPromptSubmit", { prompt })), "", prompt)
    const result = fire("PreToolUse", { tool_name: "Edit", tool_input: { file_path: "src/handler.ts" } })
    assert.notEqual(result.hookSpecificOutput?.permissionDecision, "deny", prompt)
  }
})

test("a plain request to plan before coding opens the plan gate only after a real read", (t) => {
  const { fire, put } = fixture(t)
  const path = ".oh-my-codex/plans/demo.md"
  put(path, "# Demo")
  const ask = () =>
    fire("PreToolUse", {
      tool_name: "spawn_agent",
      tool_input: { message: "[omo:plan-consultant] Review " + path },
    }).hookSpecificOutput
  assert.match(details(fire("UserPromptSubmit", { prompt: "Plan this before coding" })), /Planning only/)
  assert.equal(ask().permissionDecision, "deny")
  fire("PostToolUse", {
    tool_name: "Bash",
    tool_input: { command: "cat " + path },
    tool_response: { exit_code: 0 },
  })
  assert.equal(ask().permissionDecision, "allow")
})

test("positive native invocations bind a workflow while a question cannot force it", (t) => {
  const { fire } = fixture(t)
  const dispatch = (prompt) => details(fire("UserPromptSubmit", { prompt }))
  const combined = dispatch("run mass ulw research on local code")
  assert.match(combined, /explicitly invoked mass-ulw and ulw-research/)
  assert.match(combined, /browser\/SKILL.md/)
  assert.match(combined, /mass-ulw\/references\/planning.md/)
  assert.match(dispatch("$oh-my-codex:mass-ulw inspect"), /explicitly invoked mass-ulw/)
  assert.doesNotMatch(dispatch("Use mass ulw. Is that the right choice?"), /explicitly invoked/)
  assert.doesNotMatch(dispatch("the report mentioned mass ulw"), /explicitly invoked/)
})

test("the named workflow owns registration, and incidental prefixes cannot revive a planning turn", (t) => {
  const f = fixture(t)
  for (const prompt of ["ulw-loop", "ulw-research", "ulw-execute", "mass ulw", "ulw-plan"]) {
    const text = details(f.fire("UserPromptSubmit", { prompt }))
    assert.match(text, /Do not start a duplicate/)
  }
  assert.equal(details(f.fire("UserPromptSubmit", { prompt: "Yesterday we added tests. Fix them now." })), "")
  assert.equal(sessionContext(f.data, f.ctx.session).planOnly, undefined)
})

test("compact re-arms context, resume restores only the thread's own run", (t) => {
  const { fire, root, data, ctx } = active(t)
  const compact = details(fire("SessionStart", { source: "compact" }))
  assert.match(compact, /mass-ulw\/SKILL.md/)
  assert.match(compact, /run work is active/)
  assert.doesNotMatch(details(fire("SessionStart", { source: "resume" })), /mass-ulw\/SKILL.md/)
  assert.equal(details(fire("SessionStart", { session_id: "other", source: "fork" })), "")
  assert.equal(sessionContext(data, ctx.session).root, root)
  assert.throws(() => sessionContext(data, "unbound"), /binding/)
  assert.throws(() => sessionContext(data, "../escape"), /Invalid/)
  assert.equal(details(fire("UserPromptSubmit", { prompt: "ordinary message" })), "")
  assert.deepEqual(fire("Stop", stop), {})
})

test("only lead starts and prompts can move a thread's planning guard to another workspace", (t) => {
  const { fire, home, root, data, ctx } = fixture(t)
  const edit = () => fire("PreToolUse", { tool_name: "Edit", tool_input: { file_path: "src/a.ts" } })
  fire("UserPromptSubmit", { prompt: "ulw-plan this" })
  assert.equal(edit().hookSpecificOutput?.permissionDecision, "deny")
  fire("Stop", { cwd: home, turn_id: "old", ...stop })
  assert.equal(edit().hookSpecificOutput?.permissionDecision, "deny")
  for (const type of ["SessionStart", "UserPromptSubmit"]) {
    fire(type, { cwd: home, agent_id: "worker", prompt: "hello" })
    assert.equal(sessionContext(data, ctx.session).root, root)
    fire(type, { cwd: home, prompt: "hello" })
    assert.equal(sessionContext(data, ctx.session).root, home)
    fire("UserPromptSubmit", { prompt: "ulw-plan this" })
  }
})

for (const [format, question] of [
  ["emphasis", "**Which target?**"],
  ["choices", "Which target?\n\n- Linux\n- macOS"],
]) {
  test(`a final question with ${format} leaves the continuation available`, (t) => {
    const { fire } = active(t)
    assert.deepEqual(fire("Stop", { last_assistant_message: question }), {})
    assert.equal(fire("Stop", stop).decision, "block")
    assert.deepEqual(fire("Stop", stop), {})
  })
}

test("only one continuation per active turn, never for a different thread or a new turn", (t) => {
  const { fire } = active(t)
  for (const fields of [
    { session_id: "other" },
    { turn_id: "stale" },
    { stop_hook_active: true },
    { last_assistant_message: "I need your input." },
    { last_assistant_message: "Which target?" },
    { last_assistant_message: "Blocked on the final step." },
  ]) {
    assert.deepEqual(fire("Stop", { ...stop, ...fields }), {})
  }
  const action = fire("Stop", stop)
  assert.equal(action.decision, "block")
  assert.equal(fire("Stop", stop).decision, undefined)
  fire("UserPromptSubmit", { prompt: action.reason, turn_id: "next" })
  assert.deepEqual(fire("Stop", { ...stop, turn_id: "next" }), {})
})

test("a contended interrupt stops continuation until the next genuine user turn", (t) => {
  const f = active(t)
  const result = locked(f.data, sessionFile(f.ctx.session) + ".lock", () =>
    spawnHook(f, { hook_event_name: "Interrupt" }, 2000),
  )
  f.task("claim", {}, f.bound)
  assert.deepEqual(f.fire("Stop", stop), {})
  assert.ifError(result.error)
  assert.deepEqual(JSON.parse(result.stdout), {})
  f.fire("UserPromptSubmit", { turn_id: "next", prompt: "Continue the task" })
  const next = sessionContext(f.data, f.ctx.session)
  f.workflow("pause", {}, next)
  f.workflow("resume", {}, next)
  f.fire("Interrupt", { turn_id: "turn-1" })
  assert.equal(f.fire("Stop", { ...stop, turn_id: "next" }).decision, "block")
})

test("interrupt, pause, cancellation, completion, disabled hooks and plan mode stand down", (t) => {
  for (const action of ["interrupt", "pause", "cancel", "complete", "disable", "stop"]) {
    const { fire, workflow, bound, task, put } = active(t)
    if (action === "interrupt") fire("Interrupt")
    if (action === "pause" || action === "cancel") workflow(action, {}, bound)
    if (action === "complete") {
      task("claim", {}, bound)
      task("complete", { id: "a", attempt: 1, evidence: "confirmed" }, bound)
    }
    if (action === "disable") put(".oh-my-codex/settings.json", { oh_my_codex: { continuation: false } })
    if (action === "stop") fire("UserPromptSubmit", { prompt: "stop-continuation" })
    assert.deepEqual(fire("Stop", stop), {}, action)
  }
  const { workflow, fire, root } = fixture(t)
  assert.match(details(fire("UserPromptSubmit", { prompt: "ulw-plan this" })), /Planning only/)
  assert.throws(() => workflow("start", { nodes: [] }, { permission: "plan" }), /Plan mode/)
  assert.ok(!existsSync(join(root, ".oh-my-codex")))
})

test("a dead lock owner does not strand the next hook", (t) => {
  const { data, ctx, fire } = fixture(t)
  const script = `import { locked } from "./plugins/oh-my-codex/lib/storage.mjs"
    locked(process.argv[1], process.argv[2], () => process.exit(17))`
  const child = spawnSync(process.execPath, [
    "--input-type=module",
    "-e",
    script,
    data,
    sessionFile(ctx.session) + ".lock",
  ])
  assert.equal(child.status, 17)
  fire("UserPromptSubmit", { prompt: "hello" })
  assert.equal(sessionContext(data, ctx.session).turn, "turn-1")
})

test("a live lock owner remains protected even on an old directory", (t) => {
  const { root } = fixture(t)
  locked(root, "busy", () => {
    utimesSync(join(root, "busy"), 1, 1)
    assert.throws(() => locked(root, "busy", () => {}), /Busy/)
  })
})

test("only stale ownerless lock directories are recoverable", (t) => {
  const { root } = fixture(t)
  const path = join(root, "empty")
  mkdirSync(path)
  assert.throws(() => locked(root, "empty", () => {}), /Busy/)
  utimesSync(path, 1, 1)
  assert.equal(
    locked(root, "empty", () => "acquired"),
    "acquired",
  )
})

test("the glob budget covers all files and rules without losing early matches", (t) => {
  const f = fixture(t)
  f.put(".oh-my-codex/rules/0.md", "---\nglobs: [**/*.ts]\n---\nEarly")
  const globs = Array(32)
    .fill("?".repeat(199) + "z")
    .join(",")
  for (let i = 1; i < 25; i++) {
    f.put(`.oh-my-codex/rules/${i}.md`, `---\nglobs: [${globs}]\n---\nOther`)
  }
  const paths = Array.from({ length: 32 }, (_, i) => ("a".repeat(170) + "/").repeat(5) + i + ".ts")
  const edit = { hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { paths } }
  assert.match(details(runHook(f, edit)), /Early/)
})

test("rules match relevant patches once per session, reappear on compaction and warn on questionable edits", (t) => {
  const { fire, put } = fixture(t)
  put("CONTEXT.md", "global text")
  put("src/CONTEXT.md", "subtree guidance")
  put(".oh-my-codex/rules/ts.md", '---\npaths:\n  - "src/**/*.ts"\n---\nUse strict types')
  put(".oh-my-codex/rules/all.md", "---\nalwaysApply: true\n---\nEverywhere")
  put(".oh-my-codex/rules/py.mdc", '---\nglobs: ["**/*.py"]\n---\nPython only')
  const intro = details(fire("SessionStart"))
  assert.match(intro, /global text/)
  assert.match(intro, /Everywhere/)
  assert.doesNotMatch(intro, /strict|Python/)
  fire("UserPromptSubmit", { prompt: "ulw" })
  const edit = {
    tool_name: "apply_patch",
    tool_input: { command: "*** Begin Patch\n*** Update File: src/a.ts\n+// @ts-ignore\n*** End Patch" },
  }
  const first = details(fire("PostToolUse", edit))
  assert.match(first, /strict types/)
  assert.match(first, /subtree guidance/)
  assert.match(first, /suppressions/)
  assert.doesNotMatch(first, /Python/)
  assert.doesNotMatch(details(fire("PostToolUse", edit)), /strict types/)
  fire("SessionStart", { source: "compact" })
  assert.match(details(fire("PostToolUse", edit)), /strict types/)
})

test("unreadable rules cannot hide an edit from verification receipts", (t) => {
  const f = fixture(t)
  write(f.home, ".codex/oh-my-codex/settings.json", { oh_my_codex: { claim_receipt_nudge: true } })
  f.fire("UserPromptSubmit", { prompt: "ulw verify" })
  f.fire("PostToolUse", {
    tool_name: "Bash",
    tool_input: { command: "npm test" },
    tool_response: { exit_code: 0 },
  })
  f.put(".oh-my-codex/rules", "not a directory")
  const edit = runHook(f, {
    hook_event_name: "PostToolUse",
    tool_name: "Edit",
    tool_input: { file_path: "src/a.ts" },
  })
  assert.equal(
    f.fire("Stop", { last_assistant_message: "Tests passed." }).decision,
    "block",
    edit.systemMessage,
  )
})

test("successful checks count after an edit, unrelated Bash outcomes do not", (t) => {
  for (const [command, code, blocked, turn_id = "turn-1"] of [
    ["npm test", 0, false],
    ["npm test", 0, true, "previous"],
    ["npm test", 1, true],
    ["pwd", 0, true],
  ]) {
    const { fire, home } = fixture(t)
    write(home, ".codex/oh-my-codex/settings.json", { oh_my_codex: { claim_receipt_nudge: true } })
    fire("UserPromptSubmit", { prompt: "run tests", turn_id: "previous" })
    fire("UserPromptSubmit", { prompt: "ulw verify" })
    fire("PostToolUse", { tool_name: "apply_patch", tool_input: { command: "*** Add File: a.ts\n+42" } })
    fire("PostToolUse", {
      tool_name: "Bash",
      turn_id,
      tool_input: { command },
      tool_response: { exit_code: code },
    })
    assert.equal(
      fire("Stop", { last_assistant_message: "Tests passed." }).decision === "block",
      blocked,
      turn_id,
    )
  }
})

test("Codex Node summaries can clear a prior failure. A worker's tests cannot verify the lead's result", (t) => {
  for (const [agent_id, blocked] of [
    [undefined, false],
    ["worker", true],
  ]) {
    const { fire, home } = fixture(t)
    write(home, ".codex/oh-my-codex/settings.json", { oh_my_codex: { claim_receipt_nudge: true } })
    fire("UserPromptSubmit", { prompt: "ulw verify" })
    fire("PostToolUse", { tool_name: "apply_patch", tool_input: { command: "*** Add File: a.mjs\n+42" } })
    const tool = { tool_name: "Bash", tool_input: { command: "node --test" } }
    fire("PostToolUse", { ...tool, tool_response: "# tests 10\n# pass 9\n# fail 1" })
    fire("PostToolUse", { ...tool, agent_id, tool_response: "ℹ tests 10\nℹ pass 10\nℹ fail 0" })
    assert.equal(fire("Stop", { last_assistant_message: "Tests passed." }).decision === "block", blocked)
  }
})

test("GitHub routing reminders detect real invocations once per prompt", (t) => {
  const { fire } = fixture(t)
  const run = (command) => details(fire("PostToolUse", { tool_name: "Bash", tool_input: { command } }))
  fire("UserPromptSubmit", { prompt: "ulw review" })
  assert.equal(run("echo gh pr list"), "")
  assert.match(run("env GH_PAGER=cat gh pr list"), /GitHub reminder/)
  assert.equal(run("gh repo view"), "")
  fire("UserPromptSubmit", { prompt: "ulw review" })
  assert.match(run("true && gh pr view"), /GitHub reminder/)
})

test("nested directory globs respond to deletions, moves and structured edits", (t) => {
  const { fire, put } = fixture(t)
  put(".oh-my-codex/rules/nested.md", "---\npaths: [src/**/file?.ts]\n---\nNested")
  put(".oh-my-codex/rules/del.md", "---\nglobs: [*.js]\n---\nDeleted")
  put(".oh-my-codex/rules/py.md", "---\nglobs: [foo/*.py]\n---\nPython")
  const patch = (command) =>
    details(fire("PostToolUse", { tool_name: "apply_patch", tool_input: { command } }))
  assert.equal(patch("*** Add File: src/nofilex.ts"), "")
  assert.match(patch("*** Move to: src/one/two/file2.ts"), /Nested/)
  assert.match(patch("*** Delete File: index.js"), /Deleted/)
  assert.match(
    details(fire("PostToolUse", { tool_name: "Edit", tool_input: { file_path: "foo/a.py" } })),
    /Python/,
  )
})

test("inline user persona overlays apply once, never from workspace prompts or file references", (t) => {
  const { call, home, put } = fixture(t)
  const agents = {
    explore: { prompt: "User-owned persona", prompt_append: "Extra instruction" },
    librarian: { prompt_append: "file:///private.txt" },
    skeptic: { disable: true },
  }
  const native = { agents, categories: { quick: { prompt_append: "Mechanical only" } } }
  write(home, ".codex/oh-my-codex/settings.jsonc", { "[native]": native })
  put(".oh-my-codex/settings.json", { "[codex]": { agents: { explore: { prompt: "Local override" } } } })
  const get = (role) => call("role", { role, category: "quick" }).instructions
  assert.match(get("explore"), /^User-owned persona\nExtra instruction/)
  assert.doesNotMatch(get("explore"), /Local override|Mechanical only/)
  assert.match(get("executor"), /Mechanical only/)
  assert.doesNotMatch(get("librarian"), /private.txt/)
  assert.throws(() => get("skeptic"), /disabled/)
  write(home, ".codex/oh-my-codex/settings.jsonc", {
    "[native]": native,
    oh_my_codex: { custom_prompts: false },
  })
  assert.doesNotMatch(get("explore"), /User-owned|Local override/)
})

test("native JSONC effort settings ignore other runtimes and providers, respect opt-outs, reload on change", (t) => {
  const { home, root, call, fire, put, workflow, task } = fixture(t)
  const sample = String.raw`{
    // live config with URLs, slashes, quotes and trailing commas
    "label":"https://example.com/\"/*", /* kept out of prompts */
    "[opencode]":{"categories":{"writing":{"reasoning":"xhigh"}}},
    "[native]":{"agents":{"explore":{"models":[{"model":"proxy/gpt-test","reasoning":"high"}]},
      "librarian":{"models":[{"model":"other/irrelevant","reasoning":"high"}]}},
      "categories":{"architect":{"model":"irrelevant","reasoning":"max"},"deep-low":{"reasoning":"low"}},},
    "memory":{"enabled":false},
  }`
  assert.ok(parseConfig(sample).label.startsWith("https:"))
  write(home, ".codex/oh-my-codex/settings.jsonc", sample)
  put(".oh-my-codex/settings.json", {
    "[codex]": { categories: { "deep-low": { reasoning: "medium" } } },
    memory: { enabled: true },
  })
  const opts = config(root, home)
  assert.equal(opts.memory, false)
  assert.equal(opts.efforts.categories.architect, "max")
  const response = (model) => call("role", { role: "executor", category: "architect" }, { model })
  assert.equal(response("gpt-6.3-astra").effort, "max")
  assert.equal(response("gpt-5.5").effort, "xhigh")
  assert.equal(opts.efforts.categories.writing, undefined)
  assert.doesNotMatch(JSON.stringify(opts), /proxy|irrelevant/)
  assert.equal(call("role", { role: "explore" }).effort, "high")
  assert.equal(call("role", { role: "librarian" }).effort, "low")
  workflow("start", { nodes: [{ id: "x", category: "deep-low", prompt: "check" }] })
  assert.equal(task("claim").assignments[0].effort, "medium")
  put(".oh-my-codex/settings.json", { keyword_detector: { disabled_keywords: ["ultrawork"] } })
  assert.equal(details(fire("UserPromptSubmit", { prompt: "ulw" })), "")
  put(".oh-my-codex/settings.jsonc", '{"secret":"never reflect this", bad}')
  const broken = config(root, home)
  assert.equal(broken.continuation, false)
  assert.doesNotMatch(broken.warnings.join(""), /never reflect/)
})

test("the two retired deep names share Native routing, config precedence, guard and effort", (t) => {
  const { home, call, put } = fixture(t)
  const route = (category) => call("role", { role: "executor", category }, { model: "gpt-6.3-astra" })
  for (const alias of ["deep-high", "deep-low"]) {
    assert.deepEqual(route(alias), route("deep"))
    assert.equal(route(alias).effort, "medium")
  }
  const save = (categories) => write(home, ".codex/oh-my-codex/settings.jsonc", { categories })
  save({
    "deep-high": { reasoning: "high", prompt_append: "Inspect this." },
    "deep-low": { reasoning: "low" },
  })
  assert.equal(route("deep").effort, "high")
  assert.match(route("deep-low").instructions, /Inspect this\./)
  save({ "deep-high": { disable: true }, deep: { reasoning: "xhigh" } })
  assert.equal(route("deep-high").effort, "xhigh")
  put(".oh-my-codex/settings.json", { categories: { "deep-low": { reasoning: "low" } } })
  assert.equal(route("deep-high").effort, "low")
  save({ deep: { disable: true } })
  assert.throws(() => route("deep-high"), /disabled/)
})

test("the selected OpenAI model's canonical effort outranks the defaults without changing models", (t) => {
  const { home, fire, call } = fixture(t)
  const route = {
    reasoning: "low",
    models: [
      { model: "fixture/gpt-6.2-sol", reasoning: "medium" },
      { model: "fixture/gpt-6.3-astra", reasoning: "max" },
    ],
  }
  write(home, ".codex/oh-my-codex/settings.json", { "[native]": { categories: { deep: route } } })
  const model = "gpt-6.3-astra"
  fire("SessionStart", { source: "startup", model })
  const { updatedInput } = fire("PreToolUse", {
    tool_name: "collaborationspawn_agent",
    tool_input: {
      task_name: "inspect",
      fork_turns: "none",
      message: "[omo:executor:deep] Test the fixture.",
    },
  }).hookSpecificOutput
  assert.equal(updatedInput.reasoning_effort, "max")
  assert.equal(updatedInput.model, undefined)
  assert.equal(
    call("role", { role: "executor", category: "deep" }, { model: "gpt-6.2-sol" }).effort,
    "medium",
  )
  assert.equal(call("role", { role: "executor", category: "deep" }, { model }).effort, "max")
})

test("hook binary returns valid non-blocking JSON for malformed input", () => {
  const result = spawnSync(process.execPath, [join(plugin, "bin/hook.mjs")], { input: "{", encoding: "utf8" })
  assert.equal(result.status, 0)
  assert.equal(JSON.parse(result.stdout).decision, undefined)
})
