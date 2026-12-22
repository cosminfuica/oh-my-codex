import { test } from "node:test"
import assert from "node:assert/strict"
import { symlinkSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import "./fixtures/parity/loop-policy.mjs"
import "./fixtures/parity/skill-budget.mjs"
import { fingerprint, expected } from "./fixtures/parity/prompts.mjs"
import { desktop, reviewer } from "./worker-fixture.mjs"
import { fixture, plugin } from "./fixture.mjs"
import { json, sessionContext, sessionFile, write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { calibration, presetFor } from "../plugins/oh-my-codex/lib/prompts.mjs"
import { profile } from "../plugins/oh-my-codex/lib/roles.mjs"
import { observe, unsupported } from "../plugins/oh-my-codex/lib/receipts.mjs"
import { graphCheck, taskUsage } from "../plugins/oh-my-codex/lib/handoffs.mjs"

const details = (r) => r.hookSpecificOutput?.additionalContext ?? ""
const pre = (f, name, input) =>
  f.fire("PreToolUse", { tool_name: name, tool_input: input }).hookSpecificOutput

test("skill loading prepends package-owned bodies once per assignment and never reads a project substitute", (t) => {
  const f = fixture(t)
  f.put(".agents/skills/debugging/SKILL.md", "workspace-substitute")
  const start = (request) =>
    pre(f, "spawn_agent", {
      task_name: "run",
      fork_turns: "none",
      message: "[omo:executor:quick] " + request,
    })
  const { message } = start("[skills:debugging,debugging,host-skill] TASK: trace the parser").updatedInput
  assert.equal(message.split('<skill name="debugging"').length, 2)
  assert.match(message, /Debug with discriminating observations/)
  assert.match(message, /References are relative to .*\/skills\/debugging\./)
  assert.match(message, /Host skills requested: host-skill/)
  assert.doesNotMatch(message, /workspace-substitute|description: "Run OMO/)
  assert.ok(message.indexOf("</skill>") < message.indexOf("TASK: trace"))
  assert.ok(message.indexOf("TASK: trace") < message.indexOf("<Category_Context"))
  const programming = readFileSync(join(plugin, "skills/programming/SKILL.md"), "utf8")
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .trim()
  const assigned = start("[skills:programming] TASK: check the implementation").updatedInput.message
  assert.equal(assigned.split(programming).length, 2, "Deliver the complete programming skill exactly once")
  for (const bad of [
    "[skills:../x] TASK: nope",
    "[skills:debugging]",
    "[skills:] blank",
    "[skills:debugging",
  ]) {
    assert.equal(start(bad).permissionDecision, "deny")
  }
})
const bound = (f) => sessionContext(f.data, f.ctx.session)
const model = "gpt-6.3-astra"

test("the lead receives the task usage reminder once, even if its model only arrives on submit", (t) => {
  const f = fixture(t)
  assert.ok(!details(f.fire("SessionStart", {})).includes(taskUsage))
  assert.ok(details(f.fire("UserPromptSubmit", { model, prompt: "Start" })).includes(taskUsage))
  assert.ok(!details(f.fire("SessionStart", { model, source: "compact" })).includes(taskUsage))
  assert.ok(!details(f.fire("UserPromptSubmit", { model, prompt: "More" })).includes(taskUsage))
  const child = fixture(t)
  assert.ok(!details(child.fire("SessionStart", { model, agent_id: "child" })).includes(taskUsage))
  assert.ok(
    !details(child.fire("SubagentStart", { model, agent_id: "child", agent_type: "omo-explore" })).includes(
      taskUsage,
    ),
  )
})

test("graph assignments, waits and successful terminals use the pinned verification branch", (t) => {
  const f = fixture(t)
  const model = "gpt-6.2-astra"
  f.fire("UserPromptSubmit", { model, prompt: "mass ulw fix" })
  const ctx = bound(f)
  f.workflow("start", { mode: "graph", nodes: [{ id: "a", prompt: "Read it" }] }, ctx)
  f.task("claim", {}, ctx)
  const wait = (tool_response) =>
    details(f.fire("PostToolUse", { tool_name: "collaborationwait_agent", tool_response }))
  assert.equal(wait({}), "")
  const assign = () => f.task("assign", { id: "a", attempt: 1, worker: "reader" }, bound(f))
  assert.throws(assign, /observed|delivery/i)
  const launch = {
    tool_name: "spawn_agent",
    tool_use_id: "claim_read",
    tool_input: { message: "[omo:executor:unspecified-low] Read it", fork_context: false },
  }
  const rewritten = f.fire("PreToolUse", launch).hookSpecificOutput.updatedInput
  f.fire("PostToolUse", { ...launch, tool_input: rewritten, tool_response: { agent_id: "reader" } })
  const assigned = assign()
  assert.match(assigned.verification, /A CLAIM UNTIL ITS EVIDENCE CHECKS OUT/)
  assert.equal(wait({ timed_out: true }), "")
  assert.ok(wait({}).includes(assigned.verification))
  const done = f.task("complete", { id: "a", attempt: 1, evidence: "Read it." }, ctx)
  assert.match(done.verification, /DAG RUN COMPLETION/)
  assert.equal(wait({}), "")
  assert.equal(graphCheck("openai/gpt-6-astra-fast:high", "run"), done.verification)
  for (const id of ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-5.5", undefined]) {
    assert.match(graphCheck(id, "run"), /TREAT AS FALSE UNTIL YOU PROVE IT/)
  }
})

test("reviewers can save evidence but may not edit the implementation or delegate it", (t) => {
  const f = fixture(t)
  const evidence = ".oh-my-codex/evidence/ulw/session/goal/a1/review.md"
  f.put(".oh-my-codex/evidence/readme.md", "Test evidence")
  symlinkSync(f.home, join(f.root, ".oh-my-codex/evidence/link"), "dir")
  for (const agent_type of ["omo-native-code-reviewer", "omo-senpi-gate-reviewer", "omo_qa_executor"]) {
    const child = (tool_name, tool_input) =>
      f.fire("PreToolUse", { agent_type, agent_id: "review", tool_name, tool_input }).hookSpecificOutput
        ?.permissionDecision
    assert.equal(child("Write", { file_path: evidence }), undefined)
    assert.equal(
      child("apply_patch", { input: "*** Add File: " + evidence + "\n*** Update File: index.mjs" }),
      "deny",
    )
    for (const file of [
      "index.mjs",
      ".oh-my-codex/evidence/../../index.mjs",
      ".oh-my-codex/evidence/.gitignore",
      ".oh-my-codex/evidence/link/report.md",
    ]) {
      assert.equal(child("Write", { file_path: file }), "deny")
    }
    assert.equal(child("mcp___ast_grep__rewrite", { apply: true }), "deny")
    assert.equal(child("mcp__oh_my_codex__lsp_rename", { apply: false }), undefined)
    assert.equal(child("collaborationspawn_agent", { message: "fix it" }), "deny")
  }
})

test("active child bindings support project reads, isolate the ledger and expire at stop or interrupt", (t) => {
  const f = fixture(t)
  f.fire("UserPromptSubmit", { prompt: "ulw inspect", model })
  const bind = (agent_id) => f.fire("SubagentStart", { agent_id, agent_type: "default", model })
  const worker = () => sessionContext(f.data, "child-id")
  assert.throws(worker, /no OMO workspace/)
  bind("child-id")
  assert.equal(f.call("status", {}, worker()).workspace, f.root)
  assert.equal(worker().permission, "read-only")
  assert.throws(() => f.call("memory", { action: "list" }, worker()), /private notes/)
  assert.throws(
    () => f.workflow("start", { nodes: [{ id: "child", prompt: "start" }] }, worker()),
    /to the lead/,
  )
  assert.throws(() => f.call("loop", { operation: "create-goals", brief: "- work" }, worker()), /to the lead/)
  f.fire("SubagentStop", { agent_id: "child-id", last_assistant_message: "Done" })
  assert.ok(worker().child)
  f.fire("SubagentStop", { agent_id: "child-id", last_assistant_message: "Checked the source." })
  assert.throws(worker, /no active/)
  bind("child-id")
  f.fire("Interrupt")
  assert.throws(worker, /no active/)
  f.fire("UserPromptSubmit", { prompt: "another task" })
  assert.throws(worker, /no active/)
  assert.equal(bound(f).session, f.ctx.session)
})

test("named spawns join both callback orders without guessing identities in mixed batches", (t) => {
  const { fire } = fixture(t)
  fire("UserPromptSubmit", { prompt: "check a change", model })
  const launch = (name, role) => {
    const call = {
      tool_name: "collaborationspawn_agent",
      tool_use_id: "c-" + name,
      tool_input: {
        task_name: name,
        fork_turns: "none",
        message: role ? "[omo:" + role + "] inspect" : "ordinary request",
      },
    }
    fire("PreToolUse", call)
    return (ok = true) =>
      fire("PostToolUse", {
        ...call,
        tool_response: ok ? JSON.stringify({ task_name: "/root/" + name }) : { isError: true },
      })
  }
  const start = (agent_id) => fire("SubagentStart", { agent_id, agent_type: "default" })
  const writeAs = (agent_id, path = "source.ts") =>
    fire("PreToolUse", { agent_type: "default", agent_id, tool_name: "Write", tool_input: { path } })
      .hookSpecificOutput?.permissionDecision
  const report = ".oh-my-codex/evidence/qa.md"
  const a = launch("a", "librarian")
  start("one")
  a()
  assert.equal(writeAs("one", report), "deny")
  launch("b", "qa-executor")()
  start("two")
  assert.equal(writeAs("two"), "deny")
  assert.equal(writeAs("two", report), undefined)
  const c = launch("c", "explore"),
    d = launch("d", "librarian")
  d()
  start("four")
  c()
  start("three")
  assert.equal(writeAs("four"), "deny")
  assert.equal(writeAs("three"), "deny")
  const e = launch("e", "librarian"),
    f = launch("f")
  e()
  start("six")
  start("five")
  f()
  assert.equal(writeAs("six"), undefined)
  assert.equal(writeAs("five"), undefined)
  launch("notstarted", "librarian")(false)
  launch("g", "executor")()
  start("seven")
  assert.equal(writeAs("seven"), undefined)
  assert.equal(writeAs("one"), "deny")
})

test("the entire installed prompt set matches the pinned adaptations without access to upstream", () => {
  const read = (path) => readFileSync(join(plugin, path), "utf8").trim()
  assert.equal(Object.keys(expected.models).length, 9)
  const files = new Map([
    ["skills/ultrawork/references/gpt.md", expected.directive],
    ["prompts/caller.md", expected.caller],
  ])
  const variants = new Set()
  for (const [id, { preset, lead, advisory, reviewer }] of Object.entries(expected.models)) {
    assert.equal(presetFor(id), preset)
    for (const [kind, name] of Object.entries({ lead, category: lead, advisory, reviewer })) {
      variants.add(name)
      const core = read("prompts/presets/" + name + ".md")
      assert.equal(calibration(id, kind).split(core).length, 2, id + " " + kind)
    }
  }
  assert.deepEqual(variants, new Set(Object.keys(expected.presets)))
  for (const group of ["agents", "categories", "presets"]) {
    const digests = expected[group]
    assert.equal(Object.keys(digests).length, { presets: 17, agents: 11, categories: 8 }[group])
    for (const [name, hash] of Object.entries(digests)) {
      files.set("prompts/" + group + "/" + name + ".md", hash)
    }
  }
  for (const path of readdirSync(join(plugin, "prompts"), { recursive: true })) {
    if (path.endsWith(".md")) assert.ok(files.has("prompts/" + path.replaceAll("\\", "/")), path)
  }
  for (const [path, hash] of files) assert.equal(fingerprint(read(path)), hash, path)
})

test("route the Native OpenAI model families, including minor versions and fast variants", () => {
  for (const [slug, name, file = name] of [
    [model, "gpt-6.3"],
    ["openai/gpt-6.3-astra-fast", "gpt-6.3"],
    ["gpt-6.2-sol", "gpt-6.2"],
    ["gpt-6.2-luna", "gpt-6-astra"],
    ["gpt-6.1-sol", "gpt-6-astra"],
    ["gpt-6-luna", "gpt-6-astra"],
    ["gpt-6-astra", "gpt-6-astra", "gpt-6.2"],
    ["openai/gpt-6-astra-fast", "gpt-6-astra", "gpt-6.2"],
    ["gpt-5.6-sol", "gpt-5.6"],
    ["gpt-5.5", "gpt-5.5"],
    ["gpt-5.4-mini", "gpt-5.4"],
    ["gpt-5.3-codex", "gpt-5.3-codex"],
    ["gpt-5.2-codex", "gpt-5.2"],
  ]) {
    assert.equal(presetFor(slug), name)
    const core = readFileSync(join(plugin, "prompts/presets/" + file + ".md"), "utf8").trim()
    assert.ok(calibration(slug).includes(core))
    assert.doesNotMatch(core, /<workstation>|\/Users\/|\/home\//)
  }
  assert.equal(calibration("unlisted"), "")
})

test("unknown models and disabled presets keep the task and one complete reviewer role", (t) => {
  for (const id of ["unlisted", model]) {
    const f = fixture(t)
    if (id === model) f.put(".oh-my-codex/settings.json", { oh_my_codex: { presets: false } })
    assert.doesNotMatch(details(f.fire("SessionStart", { model: id })), /<omo-native-preset /)
    const { message } = pre(f, "spawn_agent", {
      task_name: "gate",
      fork_turns: "none",
      message: "[omo:gate-reviewer] Inspect only.",
    }).updatedInput
    assert.doesNotMatch(message, /<omo-native-preset /)
    assert.equal(message.split(profile("gate-reviewer").instructions).length, 2)
    assert.equal(message.split("Inspect only.").length, 2)
  }
})

test("model switches, rementions, and compaction deliver one copy of each policy", (t) => {
  const { fire, put } = fixture(t)
  assert.ok(details(fire("SessionStart", { model })).includes(calibration(model)))
  const submit = (prompt) => details(fire("UserPromptSubmit", { prompt, model }))
  const first = submit("ulw fix")
  assert.equal(first.split("<ultrawork-mode>").length, 2)
  assert.ok(!first.includes(calibration(model)))
  assert.match(submit("ulw also verify"), /<omo-ultrawork-reminder>/)
  const compact = details(fire("SessionStart", { model, source: "compact" }))
  assert.ok(compact.includes(calibration(model)))
  assert.match(compact, /<ultrawork-mode>/)
  const changed = details(fire("UserPromptSubmit", { prompt: "continue", model: "gpt-5.6" }))
  assert.ok(changed.includes(calibration("gpt-5.6")))
  const luna = details(fire("UserPromptSubmit", { prompt: "continue", model: "gpt-6-luna" }))
  assert.ok(luna.includes(calibration("gpt-6-luna")))
  const astra = details(fire("UserPromptSubmit", { prompt: "continue", model: "gpt-6-astra" }))
  assert.ok(astra.includes(calibration("gpt-6-astra")), "same preset name, different core")
  assert.doesNotMatch(submit("[someone via lead -> teammate] ulw do work"), /<ultrawork-mode>/)
  put(".oh-my-codex/settings.json", { "[codex]": { oh_my_codex: { presets: false } } })
  assert.equal(details(fire("SessionStart", { model })), "")
})

test("a native named role keeps its persona and an executor gets the matching category appendix", () => {
  for (const [role, effort] of Object.entries({
    explore: "low",
    librarian: "low",
    "plan-reviewer": "xhigh",
    "plan-consultant": "xhigh",
    "gate-reviewer": "high",
  })) {
    assert.equal(profile(role).effort, effort)
  }
  assert.equal(profile("librarian", "deep", { agents: { explore: "high", librarian: "max" } }).effort, "high")
  assert.equal(profile("librarian").instructions, profile("explore").instructions)
  assert.equal(profile("explore", "deep").instructions, profile("explore", "quick").instructions)
  const current = profile("executor", "deep", undefined, model)
  const classic = profile("executor", "deep", undefined, "gpt-5.4")
  assert.notEqual(current.instructions, classic.instructions)
  assert.equal(profile("executor", "deep", undefined, "openai/gpt-5-6").instructions, current.instructions)
  assert.equal(profile("executor", "deep", undefined, "gpt-5.7").instructions, classic.instructions)
  assert.equal(profile("executor", "deep").instructions, classic.instructions)
  assert.equal(
    profile("executor", "deep", undefined, "gpt-6-gateway/gpt-5-4").instructions,
    classic.instructions,
  )
  assert.equal(profile("executor", "deep-low", undefined, model).instructions, current.instructions)
  assert.equal(profile("qa").instructions, profile("qa-executor").instructions)
  assert.ok(profile("architect").readOnly)
  assert.ok(profile("plan-reviewer").instructions.length > 5000)
})

test("only explicit OMO agent markers rewrite dispatch. All original arguments survive", (t) => {
  const f = fixture(t)
  const input = { task_name: "a", fork_turns: "none", message: "[omo:explore] Find every caller" }
  const decision = pre(f, "spawn_agent", input)
  assert.equal(decision.updatedInput.task_name, "a")
  assert.equal(decision.updatedInput.reasoning_effort, "low")
  assert.ok(decision.updatedInput.message.includes(profile("explore").instructions))
  assert.equal(decision.updatedInput.model, undefined)
  assert.equal(
    pre(f, "spawn_agent", { ...input, fork_turns: "all" }).updatedInput.reasoning_effort,
    undefined,
  )
  assert.equal(
    pre(f, "spawn_agent", { ...input, reasoning_effort: "high" }).updatedInput.reasoning_effort,
    "high",
  )
  assert.equal(pre(f, "spawn_agent", { message: "Other [omo:explore]" }), undefined)
  assert.equal(pre(f, "Bash", { command: input.message }), undefined)
  assert.equal(pre(f, "spawn_agent", { message: "[omo:fake] Find" }).permissionDecision, "deny")
})

test("UUID dispatch supports structured messages and correlates concurrent workers without task names", (t) => {
  const f = fixture(t)
  f.fire("SessionStart", { source: "startup", model: "gpt-5.4" })
  f.fire("UserPromptSubmit", { prompt: "ulw check the fixture" })
  const spawn = (id, fields) => {
    const event = { tool_name: "spawn_agent", tool_use_id: id, tool_input: fields }
    const { updatedInput } = f.fire("PreToolUse", event).hookSpecificOutput
    return { ...event, tool_input: updatedInput }
  }
  const finish = (event, id) =>
    f.fire("PostToolUse", { ...event, tool_response: JSON.stringify({ agent_id: id }) })
  const file = { type: "local_image", path: "example.png" }
  const a = spawn("call_a", { items: [file, { type: "text", text: "[omo:explore] Inspect" }] })
  const b = spawn("call_b", { fork_context: false, message: "[omo:gate-reviewer] Verify" })
  const c = spawn("call_c", { fork_context: true, message: "[omo:qa-executor] Observe" })
  assert.deepEqual(a.tool_input.items[0], file)
  assert.match(a.tool_input.items[1].text, /<omo-native-preset name="gpt-5.4">/)
  assert.equal(a.tool_input.reasoning_effort, undefined)
  assert.equal(a.tool_input.message, undefined)
  assert.equal(b.tool_input.reasoning_effort, undefined)
  assert.match(b.tool_input.message, /worker in Codex "omo-native-gate-reviewer"/)
  assert.equal(c.tool_input.reasoning_effort, undefined)
  assert.doesNotMatch(c.tool_input.message, /omo-native-preset/)
  finish(b, "reviewer")
  finish(c, "shared")
  finish(a, "reader")
  assert.deepEqual(
    bound(f).verifierSpawns.map((v) => v.worker),
    ["reviewer"],
  )
  const edit = (agent_id) =>
    f.fire("PreToolUse", {
      agent_id,
      agent_type: "default",
      tool_name: "apply_patch",
      tool_input: { command: "*** Begin Patch\n*** Add File: a.ts\n+a\n*** End Patch" },
    })
  assert.equal(edit("reader").hookSpecificOutput.permissionDecision, "deny")
  assert.deepEqual(edit("unrelated"), {})
  const known = spawn("call_d", { fork_context: false, model: "gpt-5.5", message: "[omo:explore] Inspect" })
  assert.equal(known.tool_input.reasoning_effort, "low")
})

test("only a user planning request plus plan access unlocks review until execution", (t) => {
  const f = fixture(t)
  const path = ".oh-my-codex/plans/payment.md"
  f.put(path, "# Payment\n## TODOs\n- [ ] 1. Test")
  const review = () => f.call("role", { role: "plan-reviewer" }, bound(f))
  const spawn = () => pre(f, "spawn_agent", { message: "[omo:plan-reviewer] Review " + path })
  f.fire("UserPromptSubmit", { prompt: "ulw solve this" })
  assert.throws(review, /explicitly requests/)
  f.fire("UserPromptSubmit", { prompt: "ulw-plan this" })
  assert.throws(review, /no plan artifact/)
  assert.equal(spawn().permissionDecision, "deny")
  const patch = (path) =>
    pre(f, "apply_patch", { command: "*** Begin Patch\n*** Update File: " + path + "\n+line\n*** End Patch" })
  assert.equal(patch("lib/code.ts").permissionDecision, "deny")
  assert.equal(patch(".oh-my-codex/plans/../../lib/code.ts").permissionDecision, "deny")
  assert.equal(patch(path), undefined)
  f.fire("PostToolUse", {
    tool_name: "Bash",
    tool_input: { command: "cat " + path },
    tool_response: { exit_code: 0 },
  })
  assert.equal(review().role, "plan-reviewer")
  assert.equal(spawn().permissionDecision, "allow")
  const named = pre(f, "spawn_agent", { task_name: "omo-plan-reviewer", message: "Review " + path })
  assert.equal(named.permissionDecision, "allow")
  assert.equal(named.updatedInput.fork_turns, "none")
  f.fire("UserPromptSubmit", { prompt: "ulw-execute payment" })
  assert.equal(patch("lib/code.ts"), undefined)
  assert.throws(review, /already invoked/)
  assert.equal(spawn().permissionDecision, "deny")
})

test("the planning boundary covers structured edits, moved files and linked document directories", (t) => {
  const f = fixture(t)
  f.fire("UserPromptSubmit", { prompt: "ulw-plan demo" })
  f.put(".oh-my-codex/plans/a.md", "# Example")
  symlinkSync(f.home, join(f.root, ".oh-my-codex/drafts"))
  assert.equal(pre(f, "Edit", { filePath: ".oh-my-codex/plans/a.md" }), undefined)
  assert.equal(pre(f, "Write", { path: ".oh-my-codex/drafts/b.md" }).permissionDecision, "deny")
  assert.equal(pre(f, "Edit", { file_path: "src/start.ts" }).permissionDecision, "deny")
  assert.equal(
    pre(f, "Edit", { file_path: ".oh-my-codex/plans/a.md", path: "other.md" }).permissionDecision,
    "deny",
  )
  const command =
    "*** Begin Patch\n*** Update File: .oh-my-codex/plans/a.md\n*** Move to: product.md\n*** End Patch"
  assert.equal(pre(f, "apply_patch", { command }).permissionDecision, "deny")
})

test("the plan gate distinguishes real document reads from mentions and failed shell results", (t) => {
  const f = fixture(t),
    path = ".oh-my-codex/plans/demo.md"
  f.put(path, "# Demo")
  const shell = (command, tool_response = "# Demo", extra = {}) =>
    f.fire("PostToolUse", {
      tool_name: "Bash",
      tool_input: { command },
      tool_response,
      ...extra,
    })
  const review = () => f.call("role", { role: "plan-reviewer" }, bound(f))
  f.fire("UserPromptSubmit", { prompt: "ulw-plan this" })
  for (const command of [
    'echo "cat ' + path + '"',
    "cat anything # " + path,
    "rg '" + path + "' src",
    "cat <<'EOT'\ncat " + path + "\nEOT",
    "cat /different/root/" + path,
    "node scaffold-plan.mjs demo --draft-only",
    'echo "cat skills/ulw-execute/SKILL.md"',
  ]) {
    shell(command)
  }
  for (const failed of [
    { exitCode: 1 },
    { metadata: { exit_code: 3 } },
    { isError: true },
    "",
    "cat: " + path + ": No such file or directory",
    "sandbox-exec: sandbox_apply: Operation not permitted",
  ]) {
    shell("cat " + path, failed)
  }
  shell("cat " + path, "# Demo", { agent_id: "worker" })
  assert.throws(review, /no plan artifact/)
  shell('sed -n "1,20p" "' + join(f.root, path) + '"')
  assert.equal(review().role, "plan-reviewer")
  shell('cat "/tmp/plugin copy/skills/ulw-execute/SKILL.md"')
  assert.throws(review, /already invoked/)
})

test("the native guard records a scaffold before the planning prompt but cannot self-authorize", (t) => {
  const f = fixture(t)
  f.put(".oh-my-codex/plans/demo.md", "# Demo")
  f.fire("PostToolUse", {
    tool_name: "Bash",
    tool_input: { command: 'node "plugin/scripts/scaffold-plan.mjs" demo --clear' },
    tool_response: { exit_code: 0 },
  })
  const role = () => f.call("role", { role: "plan-consultant" }, bound(f))
  assert.throws(role, /explicitly requests/)
  f.fire("UserPromptSubmit", { prompt: "Create a work plan for demo" })
  assert.equal(role().role, "plan-consultant")
})

test("question and fan-out reminders and bounded empty handoff recovery", (t) => {
  const f = fixture(t)
  const ask = { questions: [{ options: ["Approve release", "Wait"] }] }
  assert.ok(pre(f, "request_user_input_async", ask).additionalContext)
  f.fire("UserPromptSubmit", { prompt: "ulw fix" })
  assert.ok(pre(f, "request_user_input_async", ask).additionalContext)
  const event = { tool_name: "update_plan", tool_input: { plan: [{ step: "Size" }] } }
  assert.equal(details(f.fire("PostToolUse", { ...event, tool_response: { isError: true } })), "")
  assert.ok(details(f.fire("PostToolUse", event)))
  assert.equal(details(f.fire("PostToolUse", event)), "")
  f.fire("SessionStart", { source: "compact" })
  assert.ok(details(f.fire("PostToolUse", event)))
  assert.equal(details(f.fire("PostToolUse", event)), "")
  const end = (details) =>
    f.fire("SubagentStop", { agent_id: "one", last_assistant_message: "Done.", ...details })
  assert.deepEqual(end({ stop_hook_active: true }), {})
  assert.equal(end().decision, "block")
  assert.deepEqual(end(), {})
})

test("the Native default records unsupported claims privately and only a personal opt-in surfaces the nudge", (t) => {
  const f = fixture(t)
  f.put(".oh-my-codex/settings.json", { oh_my_codex: { claim_receipt_nudge: true } })
  f.fire("UserPromptSubmit", { prompt: "ulw verify" })
  const message = { last_assistant_message: "Tests passed. Private sentence." }
  assert.deepEqual(f.fire("Stop", message), {})
  const state = json(f.data, sessionFile(f.ctx.session))
  assert.equal(state.claimReceipts[0].reason, "no-check")
  assert.doesNotMatch(JSON.stringify(state), /Tests passed|Private sentence/)
  const review = () =>
    pre(f, "spawn_agent", {
      task_name: "check",
      fork_turns: "none",
      message: "[omo:gate-reviewer] Tests passed. Verify it.",
    })
  assert.doesNotMatch(review().updatedInput.message, /<claim-receipt-flags>/)
  write(f.home, ".codex/oh-my-codex/settings.json", { oh_my_codex: { claim_receipt_nudge: true } })
  assert.match(review().updatedInput.message, /<claim-receipt-flags>/)
  assert.match(f.fire("Stop", message).reason, /<claim-receipt>/)
  assert.deepEqual(f.fire("Stop", message), {})
})

test("Native bare commands, the Git alias, disable lists and CLI reminder preference apply to matching inputs", (t) => {
  const f = fixture(t)
  const submit = (prompt) => details(f.fire("UserPromptSubmit", { prompt }))
  assert.match(submit("/debugging investigate"), /skills\/debugging\/SKILL.md/)
  assert.match(submit("/skill:git-master inspect"), /skills\/git\/SKILL.md/)
  assert.match(submit("$oh-my-codex:github inspect"), /skills\/github\/SKILL.md/)
  assert.equal(submit("Example /debugging investigate"), "")
  assert.equal(submit("/debugging/secret"), "")
  const spawn = () =>
    pre(f, "spawn_agent", {
      task_name: "search",
      message: "[omo:executor] [skills:git-master,git] Inspect changes.",
    })
  assert.equal(spawn().updatedInput.message.split('<skill name="git"').length, 2)
  f.put(".oh-my-codex/settings.json", {
    disabled_skills: ["git-master", "ulw-plan"],
    github_cli_reminder: { enabled: false },
  })
  assert.match(submit("/git inspect"), /disabled/)
  assert.match(submit("/ulw-plan fix"), /disabled/)
  assert.equal(spawn().permissionDecision, "deny")
  assert.equal(
    details(f.fire("PostToolUse", { tool_name: "Bash", tool_input: { command: "gh repo view" } })),
    "",
  )
})

test("native receipt rules distinguish lookup, failed checks, admitted gaps and stale results", () => {
  const state = {}
  const command = (command, exit_code, output) =>
    observe({}, state, { tool_name: "Bash", tool_input: { command }, tool_response: { exit_code, output } })
  command('echo "npm test"', 0, "npm test")
  command("rg test", 0, "test")
  assert.match(unsupported(state, "Tests passed."), /no check ran/)
  command("npm test", 0, "FAIL bad case")
  assert.match(unsupported(state, "All tests passed."), /failed/)
  command("npm test", 0, "Tests: 8 passed")
  assert.equal(unsupported(state, "All tests passed."), "")
  observe({}, state, {}, ["notes.md"])
  assert.equal(unsupported(state, "All tests passed."), "")
  observe({}, state, {}, ["lib/a.ts"])
  assert.match(unsupported(state, "Tests passed."), /edited after/)
  assert.equal(unsupported(state, "I did not run tests."), "")
  assert.doesNotMatch(JSON.stringify(state), /npm test|bad case/)
})

test("LSP receipts read the diagnostic severities even on exit 0 and preserve no transcript", () => {
  const state = {}
  const command = 'node "/path with spaces/lsp.mjs" diagnostics index.ts'
  const run = (tool_response, cmd = command) => {
    observe({}, state, { tool_name: "Bash", tool_input: { command: cmd }, tool_response })
    return state.timeline.checks.at(-1)?.outcome
  }
  const report = (result) => JSON.stringify({ action: "diagnostics", file: "index.ts", result })
  assert.equal(run("diagnostics", "echo '" + command + "'"), undefined)
  assert.equal(
    run({ exit_code: 0, output: report([{ severity: 1, message: "my project problem" }]) }),
    "failed",
  )
  assert.equal(run(report([{ severity: 2 }])), "passed")
  assert.equal(run(report([])), "passed")
  assert.equal(run({ exit_code: 0, output: "incomplete" }), "unknown")
  assert.equal(run(report([{ message: "no severity" }])), "unknown")
  assert.equal(run({ exit_code: 1, output: report([]) }), "failed")
  assert.equal(state.timeline.checks.at(-1).kind, "lsp")
  assert.doesNotMatch(JSON.stringify(state), /index\.ts|my project problem|no severity/)
})

test("ultrawork requires real artifacts, cleanup, review and one-way tier upgrades", (t) => {
  const f = fixture(t)
  const start = {
    mode: "ulw",
    objective: "Run exports",
    tier: "heavy",
    tierReason: "New layer",
    nodes: [{ id: "cmd", prompt: "run", criteria: ["Valid file"] }],
  }
  assert.throws(() => f.workflow("start", start), /three|3/)
  f.workflow("start", { ...start, tier: "light" })
  f.task("claim")
  const args = { id: "cmd", attempt: 1, evidence: "CLI returned a CSV" }
  assert.throws(() => f.task("complete", args), /artifact/)
  f.put("log", "a,b\n")
  const proof = { ...args, surface: "CLI", invocation: "node export", artifacts: ["log"] }
  assert.throws(() => f.task("complete", proof), /cleanup/)
  proof.cleanup = "Exited"
  assert.throws(() => f.task("complete", proof), /review/)
  f.workflow("upgrade", {
    tierReason: "new domain",
    independentReview: true,
    nodes: [{ id: "more", prompt: "verify", criteria: ["unicode", "empty file"], dependsOn: ["cmd"] }],
  })
  assert.throws(() => f.workflow("upgrade"), /Only light/)
  f.task("complete", proof)
  f.task("claim")
  for (const criterion of [1, 2]) f.task("evidence", { ...proof, id: "more", criterion })
  const complete = { ...args, id: "more", review: "Checked", verdict: "confirmed" }
  assert.throws(() => f.task("complete", { ...complete, reviewer: "self" }), /independent/)
  assert.equal(f.task("complete", { ...complete, reviewer: "worker-5" }).status, "completed")
})

test("directory changes invalidate captured evidence, including nested files", (t) => {
  const f = fixture(t)
  f.put("src/lib/format.ts", "code")
  f.workflow("start", { nodes: [{ id: "format", writes: ["src"], prompt: "work" }] })
  f.task("claim")
  const data = { id: "format", attempt: 1, evidence: "Passed" }
  f.task("evidence", data)
  f.put("src/lib/format.ts", "new code")
  assert.throws(() => f.task("complete", data), /Stale/)
})

test("Native ULW Loop binds its session, enforces final review and persists real checkpoints", async (t) => {
  const f = desktop(t)
  f.fire("UserPromptSubmit", { prompt: "ulw-loop test CLI" })
  const call = (operation, rest = {}) => f.call("loop", { operation, ...rest }, bound(f))
  const start = await call("create-goals", { brief: "- Test CLI" })
  assert.equal(start.ok, true)
  const goalId = start.result.goals[0].id
  assert.ok(start.result.goalsPath.startsWith(".oh-my-codex/ulw-loop/" + f.ctx.session + "/"))
  const stop = { last_assistant_message: "Task complete." }
  assert.equal(f.fire("Stop", stop).decision, "block")
  await call("complete-goals")
  const checkpoint = (attrs) =>
    call("checkpoint", { goalId, status: "complete", evidence: "Output captured", ...attrs })
  assert.equal((await checkpoint()).ok, false)
  const template = (await call("checkpoint", { printTemplate: true, goalId })).result
  const path = template.attemptDir + "/out.txt"
  f.put(path, "example CLI output")
  const { criteria } = (await call("criteria", { goalId })).result
  assert.equal(criteria.length, 3)
  for (const { id } of criteria) {
    const revised = await call("steer", {
      kind: "revise_criterion",
      source: "finding",
      goalId,
      criterionId: id,
      scenario: "Run fixture " + id,
      expectedEvidence: "CLI output " + id,
      evidence: "Observed fixture",
      rationale: "Specify invocation",
    })
    assert.ok(revised.ok, JSON.stringify(revised.error))
    const result = await call("record-evidence", {
      goalId,
      criterionId: id,
      status: "pass",
      evidence: "Expected output " + id,
      artifacts: [path],
    })
    assert.ok(result.ok, JSON.stringify(result.error))
  }
  assert.equal((await checkpoint()).ok, false)
  const gate = template.qualityGateTemplate
  assert.equal(gate.gateReview.by, "category:deep")
  const full = {
    manualQa: {
      by: "main-session",
      status: "passed",
      evidence: "Captured CLI",
      surfaceEvidence: criteria.map(({ id }) => ({
        id,
        criterionRef: id,
        surface: "cli",
        invocation: "node cli " + id,
        verdict: "passed",
        artifactRefs: ["out"],
      })),
      adversarialCases: [
        {
          id: "negative",
          criterionRef: "C002",
          scenario: "Malformed",
          expectedBehavior: "Rejected",
          verdict: "passed",
          artifactRefs: ["out"],
        },
      ],
      artifactRefs: [{ id: "out", kind: "cli-transcript", description: "Fixture", path }],
    },
    gateReview: { ...gate.gateReview, evidence: "Verified" },
    iteration: { ...gate.iteration, rerunCommands: ["node cli"], evidence: "Output" },
    criteriaCoverage: {
      totalCriteria: 3,
      passCount: 3,
      originalIntent: "Run CLI",
      desiredOutcome: "Output",
      userOutcomeReview: "Matches",
      adversarialClassesCovered: ["malformed"],
    },
  }
  const checkGate = () => checkpoint({ qualityGateJson: JSON.stringify(full) })
  assert.equal((await checkGate()).ok, false)
  f.put(full.gateReview.reportPath, "Reviewed fixture")
  full.gateReview.by = "main-session"
  assert.equal((await checkGate()).ok, false)
  full.gateReview.by = "category:deep"
  assert.equal((await checkGate()).ok, false)
  const verify = (worker, reply) => {
    const name = reviewer.replace("audit", "verify_loop_" + worker)
    const launch = f.pre(name)
    f.post(launch)
    f.start(name, worker)
    f.fire("SubagentStop", { agent_id: worker, last_assistant_message: reply })
    full.gateReview.reviewer = "/root/" + name
  }
  verify("rejected", "REJECT")
  assert.equal((await checkGate()).ok, false)
  verify("before", "APPROVE")
  f.put(full.gateReview.reportPath, "Updated review")
  assert.equal((await checkGate()).ok, false)
  verify("after", "APPROVE")
  f.put(path, "different capture")
  assert.equal((await checkGate()).ok, false)
  f.put(path, "example CLI output")
  for (const [worker, report] of [
    ["negative", "REJECT\nBroken."],
    ["structured", '{"verdict":"REJECT"}'],
    ["markdown", "**Verdict:** BLOCKED"],
    ["heading", "# Gate review\n\n**Recommendation:** **REJECT**"],
    ["yaml", "---\nrecommendation: changes_requested\n---"],
    ["status", "Checked all inputs.\nStatus: FAILED"],
    ["standalone", "# Gate review\n\nREJECT\nMissing proof."],
  ]) {
    f.put(full.gateReview.reportPath, report)
    verify(worker, "APPROVE")
    const result = await checkGate()
    assert.equal(result.ok, false)
    assert.match(result.error.message, /report/i)
    assert.equal((await call("status")).result.summary.complete, 0)
  }
  f.put(
    full.gateReview.reportPath,
    "Rejected an invalid upload in the negative test.\nReviewed the REJECT case.",
  )
  verify("denied", "APPROVE")
  f.fire("Stop", { denied: true })
  assert.equal((await checkGate()).ok, false)
  f.fire("UserPromptSubmit", { turn_id: "further", prompt: "ulw-loop verify the goal again" })
  assert.equal((await checkGate()).ok, false)
  assert.equal((await call("status")).result.summary.complete, 0)
  verify("fresh", "APPROVE")
  full.gateReview.by = "category:unspecified-high"
  assert.equal((await checkGate()).ok, false)
  full.gateReview.by = "category:deep"
  const complete = await checkGate()
  assert.ok(complete.ok, JSON.stringify(complete.error))
  assert.equal(complete.result.ledgerEntry.verification.reviewerSource, "codex-spawn")
  assert.equal((await call("complete-goals")).result.done, true)
  assert.equal((await call("status")).result.summary.complete, 1)
  assert.equal(f.fire("Stop", stop).decision, undefined)
})

test("loop accepts inline JSON only, isolates threads and rejects linked state", async (t) => {
  const f = fixture(t)
  const call = (operation, rest = {}, overrides) => f.call("loop", { operation, ...rest }, overrides)
  await assert.rejects(
    call("checkpoint", { goalId: "x", status: "complete", evidence: "OK", qualityGateJson: "../secret" }),
    /inline JSON/,
  )
  await assert.rejects(
    call("checkpoint", {
      goalId: "x",
      status: "complete",
      evidence: "OK",
      qualityGateJson: JSON.stringify({ qualityGate: { gateReview: { reportPath: "../escaped.md" } } }),
    }),
    /Invalid path/,
  )
  await assert.rejects(call("create-goals", { brief: "Hi" }, { permission: "plan" }), /Plan mode/)
  assert.equal((await call("create-goals", { brief: "Hi" })).ok, true)
  assert.equal((await call("status", {}, { session: "unrelated" })).ok, false)
  symlinkSync(f.temp, join(f.root, ".oh-my-codex/ulw-loop/other"))
  await assert.rejects(call("status", {}, { session: "other" }), /symlink/)
})

test("a host veto also stops a non-final loop checkpoint without a quality gate", async (t) => {
  const f = desktop(t)
  const call = (operation, args = {}) => f.call("loop", { operation, ...args }, f.bound())
  const { goals } = (await call("create-goals", { brief: "- Check input\n- Check output" })).result
  assert.equal(goals.length, 2)
  const goalId = goals[0].id
  assert.ok((await call("complete-goals")).ok)
  f.put("observed.log", "checked")
  for (const { id } of goals[0].successCriteria) {
    const base = { goalId, criterionId: id }
    const revised = await call("steer", {
      ...base,
      kind: "revise_criterion",
      source: "finding",
      scenario: "Inspect " + id,
      expectedEvidence: "Observed " + id,
      evidence: "Observed",
      rationale: "Clarify",
    })
    assert.ok(revised.ok, JSON.stringify(revised.error))
    const result = await call("record-evidence", {
      ...base,
      status: "pass",
      evidence: "Observed",
      artifacts: ["observed.log"],
    })
    assert.ok(result.ok, JSON.stringify(result.error))
  }
  const complete = () => call("checkpoint", { goalId, status: "complete", evidence: "Input checked" })
  f.fire("Stop", { denied: true })
  const denied = await complete()
  assert.equal(denied.ok, false)
  assert.match(denied.error.message, /veto/i)
  assert.equal((await call("status")).result.summary.complete, 0)
  f.fire("UserPromptSubmit", { turn_id: "next", prompt: "Resume local checks." })
  const accepted = await complete()
  assert.ok(accepted.ok, JSON.stringify(accepted.error))
  assert.equal((await call("status")).result.summary.complete, 1)
})
