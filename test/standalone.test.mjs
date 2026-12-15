import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync } from "node:fs"
import { isBuiltin } from "node:module"
import { dirname, join, relative, resolve } from "node:path"
import { fixture, plugin, cli } from "./fixture.mjs"
import { digest, write } from "../plugins/oh-my-codex/lib/storage.mjs"

const model = "gpt-6.3-astra"
const isolated = ".oh-my-codex"
const profile = "oh-my-codex/settings.jsonc"

test("the distributable contains every runtime module, with no external host lookup in skills or code", () => {
  for (const name of readdirSync(plugin, { recursive: true })) {
    const file = join(plugin, name),
      info = lstatSync(file)
    assert.ok(!info.isSymbolicLink(), name)
    if (!info.isFile() || !/\.(?:mjs|js|ts|py|sh|ps1|md|json)$/.test(name)) continue
    const text = readFileSync(file, "utf8")
    assert.doesNotMatch(
      text,
      /\.omo\b|\bbinary-runtime\b|\b(?:OMO_|PI_SESSION_ID|omo-agent-toolkit|SENPI_HOME)/,
      name,
    )
    if (name.endsWith(".md")) {
      assert.doesNotMatch(
        text,
        /\b(?:omo\.jsonc?|omowright|bsk tab|load_skills|subagent_type|waitForAnswer|webfetch|show_html_page|ask_user_question)\b|system\/human\/|reference\/human-|`task\(category/,
        name,
      )
    }
    if (!/^(?:bin|lib)[\\/].+\.mjs$/.test(name)) continue
    for (const [, ref] of text.matchAll(/(?:\bfrom\s+|\b(?:import|require)\s*\(?\s*)["']([^"'\n]+)["']/g)) {
      if (isBuiltin(ref)) continue
      assert.match(ref, /^\.\.?\//, name + " imports " + ref)
      const target = resolve(dirname(file), ref)
      assert.ok(
        !relative(plugin, target).startsWith("..") && lstatSync(target).isFile(),
        name + " imports " + ref,
      )
    }
  }
})

test("a copied plugin without the checkout, a populated PATH or an upstream profile runs hooks, CLI and MCP", (t) => {
  const { root, home, data, input, temp } = fixture(t)
  const copy = join(temp, "plugin copy")
  cpSync(plugin, copy, { recursive: true })
  const empty = join(temp, "empty")
  mkdirSync(empty)
  const env = {
    HOME: home,
    USERPROFILE: home,
    PATH: empty,
    PLUGIN_ROOT: copy,
    PLUGIN_DATA: data,
    CODEX_HOME: join(home, "custom codex"),
    CODEX_THREAD_ID: input.session_id,
  }
  const run = (name, args, stdin) =>
    execFileSync(process.execPath, [join(copy, name), ...args], {
      input: stdin,
      encoding: "utf8",
      cwd: root,
      env,
      timeout: 10_000,
    })
  const cli = (tool, params = {}) => JSON.parse(run("bin/omc.mjs", [tool, JSON.stringify(params)]))
  const fire = (type, fields) =>
    JSON.parse(
      run(
        "bin/hook.mjs",
        [],
        JSON.stringify({
          ...input,
          hook_event_name: type,
          model,
          ...fields,
        }),
      ),
    ).hookSpecificOutput
  const doctor = cli("doctor")
  assert.equal(doctor.profileConfig, false)
  assert.equal(doctor.projectConfig, false)
  assert.deepEqual(doctor.settings.warnings, [])
  assert.equal(cli("role", { role: "explore" }).effort, "low")
  assert.match(fire("SessionStart", {}).additionalContext, /omo-native-preset/)
  assert.match(
    fire("UserPromptSubmit", { prompt: "ulw check the fixture" }).additionalContext,
    /<ultrawork-mode>/,
  )
  mkdirSync(env.CODEX_HOME)
  write(env.CODEX_HOME, profile, {
    agents: { explore: { reasoning: "xhigh", prompt_append: "Profile sentinel." } },
  })
  write(home, ".codex/" + profile, { agents: { explore: { disable: true } } })
  assert.equal(cli("doctor").profileConfig, true)
  assert.doesNotMatch(JSON.stringify(cli("doctor")), /sentinel/)
  const call = (name, args) =>
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args, _meta: { threadId: input.session_id } },
    })
  const answer = JSON.parse(run("bin/server.mjs", [], call("omo_role", { role: "explore" }) + "\n"))
  const role = JSON.parse(answer.result.content[0].text)
  assert.equal(role.effort, "xhigh")
  assert.match(role.instructions, /Profile sentinel/)
  const agent = fire("PreToolUse", {
    tool_name: "spawn_agent",
    tool_input: {
      task_name: "search",
      fork_turns: "none",
      message: "[omo:explore] Inspect the fixture",
    },
  }).updatedInput
  assert.equal(agent.reasoning_effort, "xhigh")
  assert.ok(agent.message.includes(role.instructions))
  run("skills/ulw-plan/scripts/scaffold-plan.mjs", ["example", "--clear"])
  assert.deepEqual(cli("status").plans, ["example"])
  assert.match(
    readFileSync(join(root, isolated, "drafts/example.md"), "utf8"),
    /\.oh-my-codex\/plans\/example\.md/,
  )
  for (const dir of [home, root]) assert.equal(existsSync(join(dir, ".omo")), false)
})

test("filtered environments can resolve the matching Codex store but never a mismatched root, id or relative home", (t) => {
  const { root, home } = fixture(t)
  const store = join(home, "other profile")
  const marketplace = "custom-marketplace"
  const rootDir = join(store, "plugins/cache", marketplace, "oh-my-codex", "1.0.0")
  const data = join(store, "plugins/data/agent-plugins", digest(marketplace + "\0oh-my-codex"))
  mkdirSync(rootDir, { recursive: true })
  mkdirSync(data, { recursive: true })
  const high = { agents: { explore: { reasoning: "high" } } }
  write(store, profile, high)
  write(root, "untrusted/" + profile, high)
  const grade = (fields) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, "role", '{"role":"explore"}'], {
        cwd: root,
        encoding: "utf8",
        env: { HOME: home, USERPROFILE: home, PLUGIN_ROOT: rootDir, PLUGIN_DATA: data, ...fields },
      }),
    ).effort
  assert.equal(grade({}), "high")
  assert.equal(grade({ PLUGIN_DATA: data.slice(0, -1) + "z" }), "low")
  assert.equal(grade({ PLUGIN_ROOT: join(store, "plugins/cache/other/oh-my-codex/1.0.0") }), "low")
  assert.equal(grade({ PLUGIN_ROOT: plugin, CODEX_HOME: "untrusted" }), "low")
  assert.equal(grade({ CODEX_HOME: join(home, "different") }), "low")
})

test("adding, updating and removing an OMO installation leaves actual lead and worker instructions identical", (t) => {
  const { root, home, data, call, fire, put } = fixture(t)
  write(home, ".codex/" + profile, {
    agents: { explore: { reasoning: "high", prompt_append: "Only from Codex." } },
  })
  put(isolated + "/settings.json", { categories: { deep: { reasoning: "xhigh" } } })
  const readContext = (phase) => {
    // Each run uses the same thread id and a clean, independent binding so the
    // complete messages can be compared byte for byte, including the parent id.
    const lead = fire("SessionStart", { model })
    const prompt = fire("UserPromptSubmit", { prompt: "ulw check the CLI" })
    const spawn = fire("PreToolUse", {
      tool_name: "spawn_agent",
      tool_input: {
        task_name: "scout",
        fork_turns: "none",
        message: "[omo:explore] Report entry points",
      },
    })
    const role = call("role", { role: "executor", category: "deep" }, { model })
    const status = call("status", {})
    renameSync(join(data, "threads"), join(data, "threads-" + phase))
    return { lead, prompt, spawn, role, status }
  }
  const expected = readContext("before")
  assert.equal(expected.role.effort, "xhigh")
  assert.match(expected.spawn.hookSpecificOutput.updatedInput.message, /Only from Codex/)
  assert.equal(expected.spawn.hookSpecificOutput.updatedInput.reasoning_effort, "high")
  assert.match(expected.prompt.hookSpecificOutput.additionalContext, /<ultrawork-mode>/)
  write(home, ".omo/omo.jsonc", {
    agents: { explore: { prompt: "Original outside profile", reasoning: "low" } },
  })
  put(".omo/omo.json", {
    oh_my_codex: { presets: false, keywords: false },
    categories: { deep: { reasoning: "low" } },
  })
  put(".omo/rules/always.md", "---\nalwaysApply: true\n---\nOutside rule")
  put(".omo/plans/unrelated.md", "# Foreign plan")
  put(".omo/codex/runs/work.json", "{bad")
  assert.deepEqual(readContext("present"), expected)
  write(home, ".omo/omo.jsonc", "{corrupt")
  put(".omo/omo.jsonc", { agents: { explore: { disable: true } }, memory: { enabled: false } })
  assert.deepEqual(readContext("updated"), expected)
  for (const dir of [home, root]) renameSync(join(dir, ".omo"), join(dir, "removed"))
  assert.deepEqual(readContext("removed"), expected)
  for (const dir of [home, root]) assert.equal(existsSync(join(dir, ".omo")), false)
})

test("a live workflow and a goal loop survive the removal of unrelated OMO directories", async (t) => {
  const { home, root, put, workflow, task, call, status } = fixture(t)
  write(home, ".omo/omo.jsonc", "{corrupt")
  put(".omo/boulder.json", "do not replace")
  put(".omo/ulw-loop/thread-1/goals.json", "{conflict")
  workflow("start", { nodes: [{ id: "a", prompt: "Verify" }] })
  task("claim")
  task("note", { id: "a", attempt: 1, evidence: "First observation" })
  const loop = await call("loop", { operation: "create-goals", brief: "- Preserve this goal" })
  assert.ok(loop.ok)
  assert.equal(loop.result.goalsPath, isolated + "/ulw-loop/thread-1/goals.json")
  assert.equal(readFileSync(join(root, ".omo/boulder.json"), "utf8"), "do not replace")
  assert.equal(readFileSync(join(root, ".omo/ulw-loop/thread-1/goals.json"), "utf8"), "{conflict")
  assert.deepEqual(readdirSync(join(root, ".omo")).sort(), ["boulder.json", "ulw-loop"])
  for (const dir of [home, root]) renameSync(join(dir, ".omo"), join(dir, "removed"))
  assert.equal(task("complete", { id: "a", attempt: 1, evidence: "Verified" }).status, "completed")
  assert.ok(status({ detail: "ledger" }).ledger.some((row) => row.text === "First observation"))
  const after = await call("loop", { operation: "status" })
  assert.equal(after.ok, true)
  assert.equal(after.result.plan.goals[0].id, loop.result.goals[0].id)
  assert.ok(existsSync(join(root, isolated, "runs/work.json")))
  for (const dir of [home, root]) assert.equal(existsSync(join(dir, ".omo")), false)
})
