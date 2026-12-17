import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs"
import { isBuiltin } from "node:module"
import { dirname, join, relative, resolve } from "node:path"
import { fixture, plugin, cli } from "./fixture.mjs"
import { digest, write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { tools } from "../plugins/oh-my-codex/lib/tools.mjs"
import { compare, inspect } from "../scripts/verify-installed.mjs"

const model = "gpt-6.3-astra"
const isolated = ".oh-my-codex"
const profile = "oh-my-codex/settings.jsonc"

test("release identity covers paths and bytes independently of version, location and thread", (t) => {
  const { temp } = fixture(t)
  const copy = join(temp, "installed copy")
  cpSync(plugin, copy, { recursive: true })
  const { identity, mismatches, unexpected } = compare(copy)
  assert.deepEqual(mismatches, [])
  assert.deepEqual(unexpected, [])
  assert.deepEqual(identity.checkout, identity.cache)
  assert.match(identity.checkout.digest, /^[0-9a-f]{64}$/)
  assert.equal(
    identity.checkout.version,
    JSON.parse(readFileSync(join(plugin, "plugin.json"), "utf8")).version,
  )
  assert.equal(identity.activeThread, "unknown")
  assert.match(identity.warning, /stale.*fresh thread/)
  const file = join(copy, "NOTICE.md")
  const bytes = readFileSync(file)
  bytes[0] ^= 1
  writeFileSync(file, bytes)
  const changed = compare(copy)
  assert.deepEqual(changed.mismatches, ["NOTICE.md"])
  assert.equal(changed.identity.cache.version, identity.checkout.version)
  assert.notEqual(changed.identity.cache.digest, identity.checkout.digest)
  renameSync(file, join(copy, "moved.md"))
  const moved = compare(copy)
  assert.deepEqual(moved.mismatches, ["NOTICE.md"])
  assert.deepEqual(moved.unexpected, ["moved.md"])
  assert.notEqual(moved.identity.cache.digest, changed.identity.cache.digest)
  writeFileSync(join(copy, "plugin.json"), "{")
  const corrupt = compare(copy)
  assert.equal(corrupt.identity.cache.version, null)
  assert.deepEqual(corrupt.mismatches, ["NOTICE.md", "plugin.json"])
})

test("installed catalogs require one enabled copy from the same profile and release", async (t) => {
  const { home } = fixture(t)
  const name = "oh-my-codex"
  const pluginId = name + "@" + name
  const json = (file) => JSON.parse(readFileSync(join(plugin, file), "utf8"))
  const { version } = json("plugin.json")
  const cache = join(home, "plugins/cache", name, name, version)
  cpSync(plugin, cache, { recursive: true })
  write(home, profile, { oh_my_codex: { ast: false, remote: false } })
  const summary = {
    id: pluginId,
    installed: true,
    enabled: true,
    localVersion: version,
    source: { type: "local", path: plugin },
  }
  const mcpServers = Object.keys(json("mcp.json").mcpServers)
  const skills = readdirSync(join(cache, "skills"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name: s }) => ({
      name: name + ":" + s,
      pluginId,
      enabled: true,
      path: join(cache, "skills", s, "SKILL.md"),
    }))
  const hooks = Object.keys(json("hooks/hooks.json").hooks).map((event) => ({
    eventName: event[0].toLowerCase() + event.slice(1),
    pluginId,
    enabled: true,
    sourcePath: join(cache, "hooks/hooks.json"),
    trustStatus: "trusted",
  }))
  const server = {
    name: "oh_my_codex",
    pluginId,
    runtimeStatus: null,
    serverInfo: { name, version },
    serverCapabilities: { tools: {} },
    tools: Object.fromEntries(tools.map((tool) => [tool.name, tool])),
  }
  const check = (changes = {}) =>
    inspect(
      { codexHome: home },
      (method) =>
        ({
          "plugin/read": { plugin: { summary, mcpServers } },
          "skills/list": { data: [{ skills }] },
          "hooks/list": { data: [{ hooks }] },
          "mcpServerStatus/list": { data: [server] },
          ...changes,
        })[method],
      true,
    )
  const good = await check()
  assert.ok(good.complete && good.trusted)
  assert.equal(good.runtime.filter((s) => s.disabled).length, 3)
  assert.ok(good.runtime.find((s) => s.serverName === server.name).matched)
  const registered = (fields) =>
    check({ "plugin/read": { plugin: { summary: { ...summary, ...fields }, mcpServers } } })
  await assert.rejects(registered({ enabled: false }), /enable the plugin/)
  assert.equal((await registered({ localVersion: "stale" })).complete, false)
  assert.equal((await registered({ source: { type: "local", path: cache } })).complete, false)
  for (const data of [
    [server, server],
    [],
    [{ ...server, pluginId: "other" }],
    [{ ...server, serverInfo: { name, version: "stale" } }],
  ]) {
    const report = await check({ "mcpServerStatus/list": { data } })
    assert.equal(report.runtime.find((s) => s.serverName === server.name).matched, false)
  }
  for (const rows of [
    skills.slice(1),
    [...skills, { ...skills[0], enabled: false }],
    [{ ...skills[0], path: join(plugin, "skills", "ast-grep", "SKILL.md") }, ...skills.slice(1)],
  ]) {
    assert.equal((await check({ "skills/list": { data: [{ skills: rows }] } })).complete, false)
  }
  hooks[0].enabled = false
  assert.equal((await check()).trusted, false)
  hooks[0].enabled = true
  hooks[1].sourcePath = join(plugin, "hooks/hooks.json")
  assert.equal((await check()).complete, false)
  hooks[0].sourcePath = hooks[1].sourcePath
  await assert.rejects(check(), /hook source path/)
})

function parses(source) {
  const result = spawnSync(process.execPath, ["--check", "--input-type=module"], {
    input: source,
    timeout: 5000,
  })
  if (result.error) throw result.error
  return result.status === 0
}

function checkDistribution(root) {
  for (const name of readdirSync(root, { recursive: true })) {
    const file = join(root, name),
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
    const references = /\b(?:from\s*|(?:import|require)\s*\(?\s*)(?=["']([^"'\n]+)["'])/g
    for (const match of text.matchAll(references)) {
      const ref = match[1]
      if (isBuiltin(ref)) continue
      try {
        assert.match(ref, /^\.\.?\//, name + " imports " + ref)
        const target = resolve(dirname(file), ref)
        assert.ok(
          !relative(root, target).startsWith("..") && lstatSync(target).isFile(),
          name + " imports " + ref,
        )
      } catch (error) {
        // An invalid token before a real reference breaks parsing. In prose or comments it is inert.
        const probe = text.slice(0, match.index) + "@@" + text.slice(match.index)
        if (!parses(text) || !parses(probe)) throw error
      }
    }
  }
}

test("the distributable contains every runtime module, with no external host lookup in skills or code", () => {
  checkDistribution(plugin)
})

test("the package check distinguishes module references from quoted examples and labels", (t) => {
  const { root, put } = fixture(t)
  put("lib/local.mjs", "export const local = true")
  put(
    "lib/example.mjs",
    `import"./local.mjs"
    const action = true ? "import" : "organize"
    const example = 'import "example" or load from "somewhere"'
    // require("example")
    /* import("./missing.mjs") */
  `,
  )
  checkDistribution(root)
  writeFileSync(join(root, "..", "outside.mjs"), "")
  for (const source of [
    'import"external"',
    "import {\n value\n} from 'external'",
    'export * from "external"',
    'await import("external")',
    'const quote = /"/; await import("external")',
    'const quote = /"/; require("external")',
    `const quotes = /["']/; import "external"`,
    `const quotes = /["']/; export * from 'external'`,
    String.raw`if (/\//.test(path)) require("external")`,
    'import "../../outside.mjs"',
    'const quote = /"/; import "../../outside.mjs"',
  ]) {
    put("lib/example.mjs", source)
    assert.throws(() => checkDistribution(root), /imports (external|\.\.\/\.\.\/outside\.mjs)/, source)
  }
  put("lib/example.mjs", 'import "./missing.mjs"')
  assert.throws(() => checkDistribution(root), { code: "ENOENT" })
  put("lib/example.mjs", 'const quote = /"/; import "./missing.mjs"')
  assert.throws(() => checkDistribution(root), { code: "ENOENT" })
})

test("offline prompt edits reach the worker without provenance data and broken variants fail closed", (t) => {
  const { temp, root, input, home, data } = fixture(t)
  const copy = join(temp, "edited plugin")
  cpSync(plugin, copy, { recursive: true })
  const env = { HOME: home, PATH: "", CODEX_HOME: home, PLUGIN_DATA: data, PLUGIN_ROOT: copy }
  const fire = (hook_event_name, extra = {}) =>
    JSON.parse(
      execFileSync(process.execPath, [join(copy, "bin/hook.mjs")], {
        cwd: root,
        env,
        encoding: "utf8",
        timeout: 5000,
        input: JSON.stringify({ ...input, hook_event_name, model, ...extra }),
      }),
    )
  renameSync(join(copy, "prompts/source-fingerprints.json"), join(temp, "archive.json"))
  const file = join(copy, "prompts/presets/advisory/gpt-6.3.md")
  writeFileSync(file, readFileSync(file, "utf8") + "\nLocal prompt edit.\n")
  assert.match(fire("SessionStart").hookSpecificOutput.additionalContext, /omo-native-preset/)
  const spawn = () =>
    fire("PreToolUse", {
      tool_name: "spawn_agent",
      tool_input: { message: "[omo:explore] Inspect", task_name: "lookup", fork_turns: "none" },
    }).hookSpecificOutput
  assert.equal(spawn().updatedInput.message.split("Local prompt edit.").length, 2)
  const named = () =>
    fire("PreToolUse", {
      tool_name: "spawn_agent",
      tool_use_id: "try",
      tool_input: { message: "Inspect", task_name: "omo_explore__quick__lookup", fork_turns: "none" },
    }).hookSpecificOutput
  const deny = () => {
    for (const result of [spawn(), named()]) {
      assert.equal(result.permissionDecision, "deny")
      assert.match(result.permissionDecisionReason, /Missing or empty Codex prompt.*advisory/)
    }
  }
  writeFileSync(file, "   ")
  deny()
  renameSync(file, join(temp, "broken.md"))
  deny()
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
