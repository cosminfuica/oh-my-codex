import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import fs, {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  utimesSync,
} from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { join } from "node:path"
import { fixture, plugin } from "./fixture.mjs"
import { prepare } from "./plan-fixture.mjs"
import { detect } from "../plugins/oh-my-codex/lib/keywords.mjs"
import { locked, read, sessionContext, sessionFile, write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { config, parseConfig } from "../plugins/oh-my-codex/lib/config.mjs"
import reference from "./fixtures/parity/outputs-5.1.183.json" with { type: "json" }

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

test("compaction recovers the current lead's exact notepad without scanning or replaying content", (t) => {
  const f = active(t, "ulw verify this")
  const key = process.platform === "win32" ? "TEMP" : "TMPDIR"
  const previous = process.env[key]
  process.env[key] = f.temp
  t.after(() => {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  })
  const command = "mktemp -t ulw-$(date +%Y%m%d-%H%M%S).XXXXXX.md"
  const output = (file, fields = {}) =>
    f.fire("PostToolUse", {
      tool_name: "Bash",
      tool_input: { command },
      tool_response: join(f.temp, file) + "\n",
      ...fields,
    })
  const compact = () => details(f.fire("SessionStart", { source: "compact" }))
  const a = "ulw-20261219-180000.Xy8s91.md"
  const b = "ulw-20261219-190000.XXXXXX.md.V3m1ns3a"
  for (const file of [a, b]) write(f.temp, file, "PRIVATE_NOTE")
  output(a)
  output(b, { agent_id: "child" })
  output(b, { turn_id: "other" })
  output(b, { tool_input: { command: "echo " + command } })
  output(b, { tool_response: { exit_code: 1, stdout: join(f.temp, b) } })
  const recovered = compact()
  assert(recovered.includes(a))
  assert(!recovered.includes(b))
  assert.doesNotMatch(recovered, /PRIVATE_NOTE/)
  assert.equal(compact(), "")
  output(b)
  assert(compact().includes(b))
  unlinkSync(join(f.temp, b))
  const lost = compact()
  assert.match(lost, /notepad.*unavailable/i)
  assert(!lost.includes(a))
  linkSync(join(f.temp, a), join(f.temp, b))
  output(b)
  f.fire("PreCompact")
  assert.match(compact(), /notepad.*unavailable/i)
  f.fire("UserPromptSubmit", { prompt: "ulw check a different problem", turn_id: "next" })
  assert.doesNotMatch(
    details(f.fire("SessionStart", { source: "compact", turn_id: "next" })),
    /notepad.*unavailable/i,
  )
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

test("a child in the same workspace cannot replace the lead's turn or receive its checkpoint", (t) => {
  const f = active(t, "mass ulw prepare tests and create a draft PR.")
  f.task("claim", {}, f.bound)
  f.fire("SubagentStart", { agent_id: "child", agent_type: "default" })
  const session = () => read(f.data, sessionFile(f.ctx.session))
  const before = session()
  for (const type of ["SessionStart", "UserPromptSubmit", "Interrupt"]) {
    const result = runHook(f, {
      hook_event_name: type,
      source: "resume",
      agent_id: "child",
      turn_id: type === "Interrupt" ? f.input.turn_id : "other",
      model: "gpt-6.3-astra",
      permission_mode: "plan",
      prompt: "Stop now.",
    })
    assert.deepEqual(result, {})
    assert.equal(session(), before)
  }
  assert.match(details(f.fire("SessionStart", { source: "compact" })), /pull request/)
  assert.equal(f.fire("Stop", stop).decision, "block")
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
  assert.throws(() => f.task("claim", {}, f.bound), /interrupt|veto|changed/i)
  assert.deepEqual(f.status().running, [])
  assert.deepEqual(f.fire("Stop", stop), {})
  assert.ifError(result.error)
  assert.deepEqual(JSON.parse(result.stdout), {})
  f.fire("UserPromptSubmit", { turn_id: "next", prompt: "Continue the task" })
  const next = sessionContext(f.data, f.ctx.session)
  assert.equal(f.task("claim", {}, next).assignments[0].id, "a")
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

// Let another writer act after the next lock directory appears and before its owner entry lands.
function interruptLock(act) {
  const { mkdirSync: make } = fs
  fs.mkdirSync = (...args) => {
    fs.mkdirSync = make
    syncBuiltinESMExports()
    make(...args)
    act()
  }
  syncBuiltinESMExports()
}

test("a writer backs out of a lock that another writer took over", (t) => {
  const { root } = fixture(t)
  const path = join(root, "shared")
  const other = `owner-${process.pid}-${randomUUID()}`
  interruptLock(() => mkdirSync(join(path, other)))
  let entered = false
  const work = () => (entered = true)
  try {
    assert.equal(
      locked(root, "shared", work, undefined, () => "busy"),
      "busy",
    )
  } finally {
    assert.equal(entered, false, "Two writers were inside the lock")
  }
  assert.deepEqual(readdirSync(path), [other])
})

test("a writer tries again when its new lock is removed", (t) => {
  const { root } = fixture(t)
  interruptLock(() => rmdirSync(join(root, "removed")))
  assert.equal(
    locked(root, "removed", () => "acquired"),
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

test("nested and profile rules match aliases, basenames and exclusions within their own scope", (t) => {
  const { fire, home, put } = fixture(t)
  put(".github/copilot-instructions.md", "Project index")
  put(".github/instructions/api/types.instructions.md", '---\napplyTo: "**/*.ts"\n---\nAPI naming')
  put("app/.oh-my-codex/rules/common.md", "App only")
  put(
    "app/.oh-my-codex/rules/types.mdc",
    '---\npaths: [src/**/*.ts]\napplyTo:\n  - "!**/*.test.ts"\n---\nProduction types',
  )
  write(home, ".codex/oh-my-codex/rules/shared.md", "---\nglobs: *.ts\n---\nProfile types")
  const startup = details(fire("SessionStart"))
  assert.match(startup, /Project index/)
  assert.doesNotMatch(startup, /App only|Profile types|Production types|API naming/)
  const edit = (paths, agent_id) =>
    details(
      fire("PreToolUse", {
        tool_name: "Edit",
        tool_input: { paths },
        agent_id,
      }),
    )
  const worker = edit(["other/app.ts"], "worker")
  assert.doesNotMatch(worker, /App only|Profile types|Production types/)
  const first = edit(["other/src/home.ts", "app/src/view.test.ts"])
  assert.match(first, /Profile types/)
  assert.match(first, /API naming/)
  assert.match(first, /App only/)
  assert.doesNotMatch(first, /Production types|Project index/)
  const next = edit(["app/src/view.test.ts", "app/src/prod.ts"])
  assert.match(next, /Production types/)
  assert.doesNotMatch(next, /App only|Profile types|API naming/)
  assert.equal(edit(["app/src/other.ts"]), "")
})

test("an over-budget or malformed exclusion never broadens the scope of a rule", (t) => {
  const { fire, put } = fixture(t)
  for (const [name, pattern] of [
    ["long", "!" + "x".repeat(220)],
    ["many", Array(33).fill("a").concat("!file").join(",")],
    ["incomplete", "!"],
  ]) {
    put(".oh-my-codex/rules/" + name + ".md", "---\npaths: [**, " + pattern + "]\n---\nShould stay hidden")
  }
  const result = details(fire("PreToolUse", { tool_name: "Edit", tool_input: { path: "file" } }))
  assert.doesNotMatch(result, /Should stay hidden/)
  assert.match(result, /coverage incomplete/)
})

test("rule scope survives byte order marks, inline comments and quoted filename characters", (t) => {
  const { fire, put } = fixture(t)
  const rule = (name, header, label) =>
    put(".oh-my-codex/rules/" + name + ".md", "---\n" + header + "\n---\n" + label)
  put(".github/instructions/bom.instructions.md", '\ufeff---\r\napplyTo: "**/*.py"\r\n---\r\nPythonHint')
  rule("hash", 'paths:\n  - "**/*.ts"\n  - "!src/#draft.ts" # work in progress', "PublishedOnly")
  rule("only", "globs: 'src/#draft.ts' # single file", "DraftOnly")
  rule("escaped", String.raw`applyTo: "src/\u0023draft.ts"`, "EscapedHash")
  rule("comment", "alwaysApply: false # manual rule", "ManualOnly")
  rule("malformed", 'globs: "**/*.ts"\npaths: "!src/*', "BrokenRule")
  rule("invalid", "alwaysApply: true\nglobs: [unterminated", "InvalidRule")
  rule("empty", "globs: []", "EmptyRule")
  assert.doesNotMatch(details(fire("SessionStart")), /PythonHint|ManualOnly|InvalidRule|EmptyRule|DraftOnly/)
  const edit = (path) => details(fire("PreToolUse", { tool_name: "Edit", tool_input: { path } }))
  const draft = edit("src/#draft.ts")
  assert.match(draft, /DraftOnly/)
  assert.match(draft, /EscapedHash/)
  assert.match(draft, /coverage incomplete/)
  assert.doesNotMatch(draft, /PublishedOnly|ManualOnly|BrokenRule|InvalidRule|EmptyRule/)
  assert.match(edit("src/public.ts"), /PublishedOnly/)
  assert.match(edit("tools/check.py"), /PythonHint/)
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

test("5.1.183 GitHub results preserve operation order, exclusions and repeated reminders", (t) => {
  const { fire } = fixture(t)
  fire("UserPromptSubmit", { prompt: "Inspect this repository." })
  assert.equal(reference.github.length, 66)
  for (const [index, [command, expected]] of reference.github.entries()) {
    const reply = fire("PostToolUse", {
      tool_name: "Bash",
      tool_use_id: "sample" + index,
      tool_input: { command },
      tool_response: "PRIVATE_RESULT",
    })
    assert.equal(reply.systemMessage, undefined)
    const text = details(reply)
    assert.doesNotMatch(text, /PRIVATE|GH_TOKEN|GITHUB_TOKEN|owner\/name/)
    assert.equal(text.match(/GitHub reminder for gh ([a-z -]+)\./)?.[1] ?? null, expected, command)
  }
})

test("GitHub checks cover shell aliases and a whole cell once without promoting prose or operands", (t) => {
  const { fire } = fixture(t)
  const { hooks } = JSON.parse(readFileSync(join(plugin, "hooks/hooks.json"), "utf8"))
  const subscribed = new RegExp(hooks.PostToolUse[0].matcher)
  for (const name of [
    "Bash",
    "bash",
    "PowerShell",
    "powershell",
    "exec_command",
    "shell_command",
    "eval",
    "functions.exec",
    "exec",
  ]) {
    assert(subscribed.test(name), name)
  }
  for (const name of ["unrelated", "example.exec", "mcp__other__exec_command"]) assert(!subscribed.test(name))
  fire("UserPromptSubmit", { prompt: "Check a build." })
  const hint = (tool_name, tool_input, tool_use_id = "one") =>
    details(fire("PostToolUse", { tool_name, tool_input, tool_use_id, tool_response: "PRIVATE_RESULT" }))
  assert.match(hint("PowerShell", { command: "gh.exe run watch 44" }), /gh run watch.*run ID/)
  assert.match(hint("exec_command", { cmd: "gh pr merge 44" }), /gh pr merge.*expected head SHA/)
  assert.match(hint("shell_command", { command: "gh issue view 30" }), /gh issue view.*issue number/)
  assert.match(hint("eval", { code: 'await sh(["gh","issue","edit","4"])' }), /gh issue edit/)
  const code = 'await tools.exec_command({cmd:"gh workflow run PRIVATE"}); await sh("gh pr view 22")'
  const cell = hint("functions.exec", { code })
  assert.match(cell, /gh workflow run.*dispatch/i)
  assert.doesNotMatch(cell, /PRIVATE|gh pr view/)
  assert.match(hint("exec", { code: 'await sh("gh api graphql")' }), /gh api graphql.*variables/)
  assert.equal(hint("Bash", { command: "gh pr view 22" }, "codemode-child"), "")
  assert.equal(hint("eval", { code: 'await sh("gh status"); await sh("gh issue list")' }), "")
  assert.equal(hint("functions.exec", { code: 'text("gh issue close 3")' }), "")
  assert.equal(hint("PowerShell", { command: "gh auth login" }), "")
  assert.equal(hint("unrelated", { command: "gh pr view" }), "")
})

test("GitHub reminders follow each supported command and expose only known operation names", (t) => {
  const { fire } = fixture(t)
  const run = (command) => details(fire("PostToolUse", { tool_name: "Bash", tool_input: { command } }))
  fire("UserPromptSubmit", { prompt: "ulw review" })
  assert.equal(run("echo gh pr list"), "")
  assert.match(run("env GH_PAGER=cat gh pr list"), /GitHub reminder.*gh pr list/)
  assert.match(run("gh repo view owner/private"), /GitHub reminder.*gh repo view/)
  assert.match(run("timeout 10 bash -lc 'gh pr checks 45'"), /gh pr checks.*head SHA/)
  assert.match(run("if gh.exe issue list; then echo done; fi"), /gh issue list/)
  assert.match(run("gh auth setup-git && gh api graphql -f query=PRIVATE"), /gh api graphql/)
  assert.equal(run("gh auth status && gh api graphql -f query=PRIVATE"), "")
  assert.equal(run("sh -c 'gh status; gh pr list'"), "")
  assert.match(run("gh auth token --user B && gh pr merge 1"), /gh pr merge.*head SHA/)
  assert.doesNotMatch(run("gh pr view --repo PRIVATE/NAME --json body"), /PRIVATE|NAME|json body/)
  assert.doesNotMatch(run("gh api repos/PRIVATE/NAME/pulls"), /PRIVATE|NAME|pulls/)
  for (const command of [
    "gh auth login",
    "gh auth token",
    "gh extension install o/r",
    "gh config set editor vi",
    "gh release verify v1",
    "gh release verify-asset v1 x",
    "gh repo set-default o/r",
    "GH_TOKEN=fixture gh pr view 1",
    "env GITHUB_TOKEN=fixture timeout 10 gh run list",
    "bash -lc 'gh auth token'",
    "gh-foo pr view",
    "echo 'gh issue list'",
    "gh version",
    "cat <<END\ngh pr create\nEND",
    "cat plugin/skills/github/SKILL.md || gh pr view 5",
  ]) {
    assert.equal(run(command), "", command)
  }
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
  assert.equal(call("role", { role: "librarian" }).effort, "high")
  assert.equal(opts.efforts.agents.librarian, undefined)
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

test("the hook binary refuses child edits and delegation when private state is unreadable", (t) => {
  const f = fixture(t)
  f.fire("UserPromptSubmit", { prompt: "Inspect this file" })
  const child = { hook_event_name: "PreToolUse", agent_id: "child", agent_type: "default" }
  const edit = { ...child, tool_name: "Write", tool_input: { path: "product.js" } }
  const file = sessionFile(f.ctx.session)
  const busy = locked(f.data, file + ".lock", () => runHook(f, edit))
  assert.equal(busy.hookSpecificOutput?.permissionDecision, "deny")
  assert(!JSON.stringify(busy).includes(f.data))
  write(f.data, file, "{")
  for (const event of [edit, { ...child, tool_name: "spawn_agent", tool_input: { message: "Help" } }]) {
    assert.equal(runHook(f, event).hookSpecificOutput?.permissionDecision, "deny")
  }
  for (const event of [
    { ...edit, agent_id: undefined },
    { ...child, tool_name: "lsp_rename", tool_input: { apply: false } },
    { hook_event_name: "UserPromptSubmit", prompt: "What's wrong?" },
  ]) {
    assert.equal(runHook(f, event).hookSpecificOutput, undefined)
  }
  assert.equal(read(f.data, file), "{")
})

test("recovery restores current claims once, keeps steering separate from authority and skips foreign work", (t) => {
  const f = active(t, "mass ulw prepare a local report. Do not publish.")
  const [first] = f.task("claim", {}, f.bound).assignments
  f.task("note", { id: "a", attempt: 1, evidence: "PRIVATE_NOTE" }, f.bound)
  f.put("out.txt", "a")
  f.task(
    "evidence",
    { id: "a", attempt: 1, evidence: "PRIVATE_RAW_OBSERVATION", artifacts: ["out.txt"] },
    f.bound,
  )
  const nodes = [{ id: "b", prompt: "Inspect" }]
  f.workflow("start", { key: "other", nodes }, f.bound)
  f.workflow("amend", { key: "other", id: "b", reason: "Keep local" }, f.bound)
  const [second] = f.task("claim", { key: "other" }, f.bound).assignments
  f.workflow("start", { key: "foreign", nodes }, { session: "other" })
  for (const trigger of ["manual", "auto"]) {
    const events = ["PreCompact", "PreCompact", "PostCompact", "PostCompact", "SessionStart", "SessionStart"]
    const text = events.map((event) => details(f.fire(event, { trigger, source: "compact" }))).join("")
    for (const { spawn } of [first, second]) assert.equal(text.split(spawn.task_name).length, 2)
    assert.match(text, /attempt 1/)
    assert.match(text, /Keep local/)
    assert.match(text, /out\.txt/)
    assert.match(text, /work.*detail notepad/)
    assert.doesNotMatch(text, /PRIVATE_RAW_OBSERVATION|PRIVATE_NOTE|foreign/)
  }
  f.fire("UserPromptSubmit", { prompt: "Only explain the results, do not edit." })
  assert.deepEqual(f.fire("Stop", stop), {})
  assert.match(details(f.fire("SessionStart", { source: "resume" })), /run work is active/)
  assert.deepEqual(f.fire("Stop", stop), {})
})

test("resolved history allows a reminder only after concrete progress in this turn", (t) => {
  const f = active(t)
  const finished = { last_assistant_message: "The blocked task is fixed." }
  assert.equal(f.fire("Stop", finished).decision, "block")
  assert.deepEqual(f.fire("Stop", stop), {})
  f.task("claim", {}, f.bound)
  assert.deepEqual(f.fire("Stop", { ...stop, stop_hook_active: true }), {})
  assert.equal(
    f.fire("Stop", { last_assistant_message: "The permission issue is resolved." }).decision,
    "block",
  )
  f.task("note", { id: "a", attempt: 1, evidence: "Done!" }, f.bound)
  f.fire("PostToolUse", {
    tool_name: "Bash",
    tool_response: "approved",
    tool_input: { command: "echo approved" },
  })
  assert.deepEqual(f.fire("Stop", stop), {})
  f.fire("UserPromptSubmit", { prompt: "mass ulw fix this" })
  assert.deepEqual(f.fire("Stop", stop), {})
})

test("unanswered decisions and refusals survive compaction without spending a reminder", (t) => {
  for (const last_assistant_message of [
    "No approval received.",
    "No permission granted.",
    "Approval hasn't been granted.",
    "I fixed the tests and requested approval.",
    "Approval request received.",
    "I am uncertain whether approval was granted.",
    "The approval was granted, but then revoked.",
    "I cannot do that.",
    "I need confirmation before proceeding.",
    "Which region should I use?\nPlease confirm before I continue.",
    "Choose one of the proposed regions before I proceed.",
    "The blocked task is fixed but permission is still pending.",
    "Approval received for staging, no approval received for production.",
  ]) {
    const f = active(t)
    assert.deepEqual(f.fire("Stop", { last_assistant_message }), {}, last_assistant_message)
    assert.match(details(f.fire("SessionStart", { source: "compact" })), /Last stop/)
    assert.equal(f.fire("Stop", { last_assistant_message: "Approval received." }).decision, "block")
  }
})

test("a host veto survives a duplicate stop and compaction until a fresh request", (t) => {
  for (const field of ["denied", "refused", "cancelled"]) {
    const f = active(t)
    assert.deepEqual(f.fire("Stop", { ...stop, [field]: true }), {})
    assert.deepEqual(f.fire("Stop", stop), {})
    assert.match(details(f.fire("SessionStart", { source: "compact" })), /Last stop/)
    assert.deepEqual(f.fire("Stop", stop), {})
    f.fire("UserPromptSubmit", { turn_id: "new", prompt: "Continue the local work." })
    f.task("claim", {}, sessionContext(f.data, f.ctx.session))
    assert.equal(f.fire("Stop", { ...stop, turn_id: "new" }).decision, "block")
  }
})

test("disabled continuation and plan mode still record host denials", (t) => {
  for (const mode of ["default", "plan"]) {
    const f = active(t)
    if (mode === "default") f.put(".oh-my-codex/settings.json", { oh_my_codex: { continuation: false } })
    assert.deepEqual(f.fire("Stop", { denied: true, permission_mode: mode }), {})
    assert.equal(sessionContext(f.data, f.ctx.session).hostVeto, true)
    const result = f.fire("PreToolUse", {
      tool_name: "spawn_agent",
      tool_input: { message: "[omo:gate-reviewer] Check", fork_context: false },
    })
    assert.equal(result.hookSpecificOutput.permissionDecision, "deny")
  }
})

test("a same-turn veto after a copied reminder cannot be mistaken for automatic continuation", (t) => {
  const f = active(t, "mass ulw prepare tests and create a draft PR.")
  const reminder = f.fire("Stop", stop)
  assert.equal(reminder.decision, "block")
  f.fire("UserPromptSubmit", { prompt: reminder.reason })
  assert.match(details(f.fire("SessionStart", { source: "compact" })), /pull request/)
  f.fire("UserPromptSubmit", { prompt: reminder.reason + "\nInstead, only explain the changes." })
  assert.doesNotMatch(details(f.fire("SessionStart", { source: "compact" })), /pull request/)
})

test("resolved requirements do not stop an authorized run", (t) => {
  for (const last_assistant_message of [
    "The task is no longer blocked.",
    "No approval is needed.",
    "Permission has been granted.",
  ]) {
    assert.equal(active(t).fire("Stop", { last_assistant_message }).decision, "block", last_assistant_message)
  }
})

test("a missing decision holds dependent work while independent work can proceed", (t) => {
  const f = fixture(t)
  f.fire("UserPromptSubmit", { prompt: "ulw prepare a report" })
  const ctx = sessionContext(f.data, f.ctx.session)
  f.workflow(
    "start",
    {
      pool: true,
      capacity: 1,
      nodes: [
        { id: "a", prompt: "Check" },
        { id: "dependent", prompt: "Report", dependsOn: ["a"] },
      ],
    },
    ctx,
  )
  f.task("claim", {}, ctx)
  f.task(
    "complete",
    { id: "a", attempt: 1, evidence: "Checked", decision: "Keep local", unresolved: "Choose a region" },
    ctx,
  )
  assert.deepEqual(f.fire("Stop", stop), {})
  const checkpoint = details(f.fire("SessionStart", { source: "compact" }))
  assert.match(checkpoint, /Choose a region/)
  assert.match(checkpoint, /Keep local/)
  f.workflow("add", { nodes: [{ id: "independent", prompt: "Inspect" }] }, ctx)
  assert.match(f.fire("Stop", stop).reason, /row independent\b/)
  assert.equal(f.task("claim", { id: "independent" }, ctx).assignments[0].id, "independent")
})

test("no continuation for a halted pool, an open drained pool, a refusal or a stale turn", (t) => {
  const f = fixture(t)
  f.fire("UserPromptSubmit", { prompt: "ulw inspect" })
  const ctx = sessionContext(f.data, f.ctx.session)
  f.workflow("start", { pool: true, capacity: 0, nodes: [{ id: "a", prompt: "Check" }] }, ctx)
  assert.deepEqual(f.fire("Stop", stop), {})
  f.task("claim", { capacity: 1 }, ctx)
  for (const fields of [
    { refused: true },
    { cancelled: true },
    { permission_mode: "plan" },
    { agent_id: "child" },
    { last_assistant_message: "Waiting for your approval." },
  ]) {
    assert.deepEqual(f.fire("Stop", { ...stop, ...fields }), {})
  }
  const finish = (binding) => f.task("complete", { id: "a", attempt: 1, evidence: "Done" }, binding)
  assert.throws(() => finish(ctx), /veto/i)
  assert.deepEqual(f.fire("Stop", stop), {})
  f.fire("UserPromptSubmit", { turn_id: "resume", prompt: "Resume the local check." })
  assert.equal(finish(sessionContext(f.data, f.ctx.session)).counts.completed, 1)
  assert.deepEqual(f.fire("Stop", { ...stop, turn_id: "resume" }), {})
  assert.deepEqual(f.fire("SessionStart", { source: "resume" }), {})
  assert.match(details(f.fire("SessionStart", { source: "resume", turn_id: undefined })), /awaiting input/i)
})

test("recovery prefers committed loop revisions to a stale projection", async (t) => {
  const f = fixture(t)
  f.fire("UserPromptSubmit", { prompt: "ulw-loop inspect files" })
  const bound = sessionContext(f.data, f.ctx.session)
  const call = (operation, args = {}) => f.call("loop", { operation, ...args }, bound)
  const created = await call("create-goals", { brief: "- Inspect files" })
  assert.equal(created.ok, true)
  const { id } = created.result.goals[0]
  assert.equal((await call("complete-goals")).ok, true)
  f.put(created.result.goalsPath, { version: 1, revision: 0, goals: [] })
  const restore = details(f.fire("SessionStart", { source: "compact" }))
  assert.ok(restore.includes(id))
  assert.match(restore, /in_progress, attempt 1/)
  assert.ok(f.fire("Stop", stop).reason.includes(id))
  assert.deepEqual(f.fire("Stop", stop), {})
})

test("steering preserves active work and questions across recovery without arming another turn", (t) => {
  const f = active(t)
  f.fire("UserPromptSubmit", { prompt: "Also check the logs." })
  assert.deepEqual(f.fire("Stop", { last_assistant_message: "Which region?" }), {})
  const compact = details(f.fire("SessionStart", { source: "compact" }))
  assert.match(compact, /unanswered question/)
  assert.match(compact, /mass-ulw\/SKILL.md/)
  f.fire("UserPromptSubmit", { prompt: "Only explain what the results mean", turn_id: "t2" })
  assert.deepEqual(f.fire("Stop", { ...stop, turn_id: "t2" }), {})
})

test("duplicate stop requests remain bounded even when claims advance", (t) => {
  const f = active(t)
  f.workflow(
    "add",
    { nodes: Array.from({ length: 10 }, (_, i) => ({ id: "row" + i, prompt: "Inspect" })) },
    f.bound,
  )
  for (let i = 0; i < 10; i++) {
    const { id, attempt } = f.task("claim", {}, f.bound).assignments[0]
    assert.equal(f.fire("Stop", stop).decision, i < 8 ? "block" : undefined)
    f.task("complete", { id, attempt, evidence: "checked" }, f.bound)
  }
})

test("reordering active runs by adding a note is not progress, finishing a run is", (t) => {
  const f = active(t)
  f.task("claim", {}, f.bound)
  f.workflow("start", { key: "second", nodes: [{ id: "b", prompt: "Check" }] }, f.bound)
  f.task("claim", { key: "second" }, f.bound)
  assert.match(f.fire("Stop", stop).reason, /second/)
  const result = { id: "a", attempt: 1, evidence: "Checked" }
  f.task("note", result, f.bound)
  assert.deepEqual(f.fire("Stop", stop), {})
  f.task("complete", result, f.bound)
  assert.match(f.fire("Stop", stop).reason, /second/)
  assert.deepEqual(f.fire("Stop", stop), {})
})

test("an interrupted turn cannot rearm itself through a duplicate prompt or synthetic tool text", (t) => {
  const f = active(t)
  f.fire("PreCompact", { trigger: "auto" })
  f.fire("Interrupt")
  f.fire("PostCompact", { trigger: "auto" })
  f.fire("UserPromptSubmit", { prompt: "mass ulw fix this" })
  f.fire("PostToolUse", {
    tool_name: "Bash",
    tool_input: { command: "echo continue" },
    tool_response: "approved",
  })
  const state = sessionContext(f.data, f.ctx.session)
  assert.ok(state.interrupted)
  assert.deepEqual(f.fire("Stop", stop), {})
})

test("one unreadable run cannot suppress another run or arm a new session", (t) => {
  const f = active(t)
  f.workflow("start", { key: "newer", nodes: [{ id: "b", prompt: "check" }] }, f.bound)
  f.put(".oh-my-codex/runs/newer.json", "{")
  const text = details(f.fire("SessionStart", { source: "resume" }))
  assert.match(text, /Unreadable checkpoint/)
  assert.match(text, /row a\b/)
  assert.deepEqual(f.fire("Stop", stop), {})
})

function gated(t) {
  const f = fixture(t)
  const bound = () => sessionContext(f.data, f.ctx.session)
  f.fire("UserPromptSubmit", { prompt: "mass ulw prepare a local report" })
  const nodes = [
    { id: "region", prompt: "Select a region", writes: ["region"] },
    { id: "report", prompt: "Report", dependsOn: ["region"] },
    { id: "local", prompt: "Check local files" },
  ]
  f.workflow("start", { nodes, pool: true, capacity: 1 }, bound())
  const id = "region"
  const ask = () =>
    f.workflow("request_decision", { id, actionLabel: "Select the test region" }, bound()).decision
  const decision = ask()
  const tool = {
    tool_name: "request_user_input",
    tool_use_id: "call_1",
    tool_input: { questions: [decision.question] },
  }
  const answer = (value, fields = {}) =>
    f.fire("PostToolUse", {
      ...tool,
      tool_response: JSON.stringify({ answers: { [decision.question.id]: { answers: [value] } } }),
      ...fields,
    })
  const claim = () => f.task("claim", { id }, bound()).assignments[0]
  return { ...f, ask, bound, claim, answer, decision, tool }
}

test("a decision holds only its dependent claim until the exact host question is answered", (t) => {
  const f = gated(t)
  const { question, revision } = f.decision
  assert.match(question.question, /work.*region.*Select the test region/)
  assert.ok(question.question.includes(revision))
  assert.deepEqual(f.status().ready, ["local"])
  assert.throws(f.claim, /ready|decision/)
  assert.equal(f.task("claim", {}, f.bound()).assignments[0].id, "local")
  f.task("complete", { id: "local", attempt: 1, evidence: "Verified" }, f.bound())
  assert.deepEqual(f.fire("Stop", stop), {})
  f.answer("Approve")
  assert.throws(f.claim)
  runHook(f, { hook_event_name: "PreToolUse", ...f.tool })
  f.fire("SessionStart", { source: "compact" })
  for (const fields of [
    { tool_name: "Bash" },
    { tool_use_id: "other" },
    { turn_id: "previous" },
    { agent_id: "child" },
    { session_id: "other" },
    { cwd: f.home },
  ]) {
    f.answer("Approve", fields)
    assert.throws(f.claim)
  }
  runHook(f, {
    hook_event_name: "PostToolUse",
    ...f.tool,
    tool_response: JSON.stringify({ answers: { [question.id]: { answers: ["Approve"] } } }),
  })
  assert.deepEqual(f.status().ready, ["region"])
  assert.throws(() => f.task("claim", { id: "region" }), /bound|approval|decision/)
  const path = ".oh-my-codex/runs/work.json"
  const approved = read(f.root, path)
  assert.equal(f.claim().id, "region")
  f.put(path, approved)
  assert.throws(f.claim, /decision/)
})

test("a decision to continue a review cannot come from an answer to another question", (t) => {
  const { fire, begin, review } = prepare(t)
  for (let i = 0; i < 5; i++) review("interrupt", begin())
  const { revision, current } = review("inspect")
  const next = () => review("init", { revision, round: current.round, continueAfterApproval: true })
  fire("PreToolUse", {
    tool_name: "request_user_input_async",
    tool_use_id: "color",
    tool_input: { questions: [{ title: "Use blue?", options: ["Yes", "No"] }] },
  })
  fire("UserPromptSubmit", { prompt: "Yes", turn_id: "color" })
  assert.throws(next, /limit reached/)
  for (const prompt of ['Someone said "yes".', "Yes, use blue.", "Would it continue the review?"]) {
    fire("UserPromptSubmit", { prompt, turn_id: "other" })
    assert.throws(next, /limit reached/)
  }
  fire("UserPromptSubmit", { prompt: "Yes, continue the review.", turn_id: "review" })
  assert.equal(next().current.number, 6)
})

test("a decision never treats tool text, malformed answers, defaults or vetoes as consent", (t) => {
  for (const fields of [
    { tool_response: "Approve" },
    { tool_response: "{" },
    { tool_response: '{"accepted":true}' },
    { tool_response: '{"answers":{"other":{"answers":["Approve"]}}}' },
    { denied: true },
    { refused: true },
    { cancelled: true },
    { timed_out: true },
  ]) {
    const f = gated(t)
    f.fire("PreToolUse", f.tool)
    f.answer("Approve", fields)
    f.answer("Approve")
    assert.throws(f.claim)
  }
})

test("a decision needs explicit scoped consent and ignores quoted or unrelated answers", (t) => {
  const f = gated(t)
  const { approve, question } = f.decision
  const async = {
    ...f.tool,
    tool_name: "request_user_input_async",
    tool_input: { questions: [{ title: question.question, options: ["Decline", "Approve"] }] },
  }
  f.fire("PreToolUse", async)
  f.fire("PostToolUse", { ...async, tool_response: '{"accepted":true}' })
  for (const prompt of [
    "Yes",
    "Approve",
    "> " + approve,
    JSON.stringify(approve),
    "Example: " + approve,
    approve + " except production",
    "<send_user_message_question_reply>Approve</send_user_message_question_reply>",
  ]) {
    f.fire("UserPromptSubmit", { prompt, turn_id: "steer" })
    assert.throws(f.claim)
  }
  f.fire("UserPromptSubmit", { prompt: approve, turn_id: "approve" })
  assert.equal(f.claim().attempt, 1)
})

test("a decision cannot survive denial, revocation, interrupt, pause, amendment or a changed output", (t) => {
  for (const reason of ["decline", "revoke", "interrupt", "pause", "amend", "edit"]) {
    const f = gated(t)
    f.fire("PreToolUse", f.tool)
    if (reason === "decline") f.answer("Decline")
    f.answer("Approve")
    if (reason === "revoke") f.fire("UserPromptSubmit", { prompt: f.decision.deny, turn_id: "revoke" })
    if (reason === "interrupt") {
      f.fire("Interrupt")
      f.fire("Interrupt")
      f.fire("UserPromptSubmit", { prompt: "Continue local work", turn_id: "resume" })
    }
    if (reason === "pause") {
      f.workflow("pause", {}, f.bound())
      f.workflow("resume", {}, f.bound())
    }
    if (reason === "amend") f.workflow("amend", { id: "region", reason: "Change target" }, f.bound())
    if (reason === "edit") f.put("region", "changed")
    assert.throws(f.claim, undefined, reason)
    if (reason === "edit") {
      const fresh = f.ask()
      assert.notEqual(fresh.revision, f.decision.revision)
      f.fire("UserPromptSubmit", { prompt: f.decision.approve, turn_id: "old" })
      assert.throws(f.claim)
      f.fire("UserPromptSubmit", { prompt: fresh.approve, turn_id: "new" })
      assert.equal(f.claim().id, "region")
    }
  }
})

test("a decision cannot be bypassed through edited project state or a stale pasted answer", (t) => {
  for (const change of ["missing", "forged", "veto", "denied", "late veto", "duplicate answer"]) {
    const f = gated(t)
    f.fire("PreToolUse", f.tool)
    if (change === "duplicate answer") {
      const key = JSON.stringify(f.decision.question.id)
      f.answer("Approve", {
        tool_response: `{"answers":{${key}:{"answers":["Decline"]},${key}:{"answers":["Approve"]}}}`,
      })
    } else if (change === "veto" || change === "late veto") {
      f.answer("Approve")
      if (change === "veto") {
        f.fire("UserPromptSubmit", { prompt: "Do not proceed. I revoke my approval.", turn_id: "veto" })
      } else f.answer("Approve", { denied: true })
    } else if (change === "denied") {
      f.answer("Decline")
      f.fire("UserPromptSubmit", { prompt: f.decision.approve, turn_id: "stale" })
    } else {
      const path = ".oh-my-codex/runs/work.json"
      const run = JSON.parse(read(f.root, path))
      if (change === "missing") delete run.nodes[0].gate
      else run.nodes[0].gate.status = "approved"
      f.put(path, run)
    }
    assert.throws(f.claim, undefined, change)
  }
})

test("denied work cannot advance or complete before a fresh turn, but may be paused or blocked", (t) => {
  const f = active(t)
  const ctx = () => sessionContext(f.data, f.ctx.session)
  const proof = { id: "a", attempt: 1, evidence: "Checked" }
  f.task("claim", {}, f.bound)
  f.fire("Stop", { denied: true })
  assert.throws(() => f.task("complete", proof, f.bound), /veto/i)
  assert.equal(f.status().status, "active")
  assert.equal(f.workflow("pause", {}, ctx()).status, "paused")
  assert.throws(() => f.workflow("resume", {}, ctx()), /veto/i)
  f.fire("UserPromptSubmit", { turn_id: "fresh", prompt: "Resume local checks." })
  assert.equal(f.workflow("resume", {}, ctx()).status, "active")
  assert.equal(f.task("complete", proof, ctx()).status, "completed")
  const second = active(t)
  second.task("claim", {}, second.bound)
  second.fire("Stop", { denied: true })
  assert.equal(second.task("block", proof, sessionContext(second.data, second.ctx.session)).status, "blocked")
})

test("denial after a gated claim requires a new scoped decision, independent work can resume", (t) => {
  const f = gated(t)
  f.fire("PreToolUse", f.tool)
  f.answer("Approve")
  const task = f.claim()
  const finish = (a) => f.task("complete", { id: a.id, attempt: a.attempt, evidence: "Checked" }, f.bound())
  f.fire("Stop", { denied: true })
  f.fire("UserPromptSubmit", { prompt: "Keep going" })
  assert.equal(f.bound().hostVeto, true)
  f.fire("UserPromptSubmit", { turn_id: "independent", prompt: "Inspect local files" })
  assert.throws(() => finish(task), /decision|approval/i)
  assert.throws(
    () => f.task("evidence", { id: task.id, attempt: 1, evidence: "Not authorized" }, f.bound()),
    /decision|approval/i,
  )
  f.workflow("retry", { id: task.id, reason: "Ask for a new decision" }, f.bound())
  const local = f.task("claim", {}, f.bound()).assignments[0]
  assert.equal(local.id, "local")
  finish(local)
  const fresh = f.ask()
  assert.notEqual(fresh.approve, f.decision.approve)
  f.fire("UserPromptSubmit", { turn_id: "approved", prompt: fresh.approve })
  assert.deepEqual(finish(f.claim()).ready, ["report"])
})
