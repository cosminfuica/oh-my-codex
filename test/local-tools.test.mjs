import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fixture, plugin, cli } from "./fixture.mjs"
import { context, json } from "../plugins/oh-my-codex/lib/storage.mjs"

test("versioned memory stays project-local and only committed relevant text is recalled", (t) => {
  const { call, fire, root, data, temp, ctx } = fixture(t)
  const memory = (action, opts = {}, env) => call("memory", { action, ...opts }, env)
  assert.deepEqual(memory("list").keys, [])
  assert.ok(!existsSync(join(data, "memory")))
  const note = { key: "lint", text: "Lint ✨ runs via pnpm." }
  const created = memory("remember", note)
  assert.ok(created.changed)
  assert.equal(memory("remember", note).changed, false)
  assert.equal(memory("read", { key: "lint" }).text, note.text)
  memory("remember", { key: "tests", text: "Test with node." })
  assert.equal(memory("search", { query: "test" }).matches[0].key, "tests")
  const output = fire("UserPromptSubmit", { prompt: "pnpm lint" }).hookSpecificOutput.additionalContext
  assert.match(output, /Lint ✨ runs via pnpm/)
  assert.doesNotMatch(output, /Test with node/)
  assert.ok(!existsSync(join(root, ".git")))
  assert.ok(!existsSync(join(root, ".oh-my-codex")))
  const other = join(temp, "other")
  mkdirSync(other)
  assert.deepEqual(memory("list", {}, context(other, ctx.session, data)).keys, [])
  memory("forget", { key: "lint" })
  assert.deepEqual(memory("list").keys, ["tests"])
  assert.equal(memory("history").changes.length, 3)
  assert.deepEqual(fire("UserPromptSubmit", { prompt: "pnpm lint" }), {})
})

test("memory rejects likely credentials, disabled writes and unsafe keys", (t) => {
  const { call, put } = fixture(t)
  const save = (key, text) => call("memory", { action: "remember", key, text })
  assert.throws(() => save("../outside", "no"), /Invalid/)
  assert.throws(() => save("n", "password = example_password"), /credentials/)
  put(".oh-my-codex/settings.json", { "[native]": { memory: { enabled: false } } })
  assert.throws(() => save("key", "text"), /disabled/)
})

test("research separates provenance groups, reopens disputed claims and enforces higher-risk checks", (t) => {
  const { call } = fixture(t)
  const research = (action, opts = {}) => call("research", { action, key: "study", id: "c", ...opts })
  const observe = (source, group, opts = {}) =>
    research("observe", {
      source,
      group,
      evidence: "measured on fixture",
      anchor: "section 3",
      stance: "supports",
      ...opts,
    })
  research("claim", { statement: "Statement", highRisk: true })
  observe("report", "team")
  observe("syndication", "team")
  assert.throws(() => observe("report", "different"), /second independent/)
  const review = { counterSearch: "Compared with previous release", exception: "single source" }
  assert.equal(research("review", review).ready, false)
  assert.equal(observe("survey", "external").ready, false)
  assert.equal(observe("filing", "original", { primary: true }).ready, true)
  assert.equal(observe("correction", "original", { stance: "contradicts" }).ready, false)
  assert.equal(
    research("review", { ...review, resolution: "Correction concerns a different year." }).ready,
    true,
  )
  assert.equal(observe("correction-2", "original", { stance: "contradicts" }).ready, false)
  research("review", { counterSearch: "Newer conflicting results", withdrawn: true })
  const result = research("audit", { detail: true })
  assert.equal(result.claims[0].eligible, false)
  assert.equal(result.book.observations.length, 6)
  assert.equal(result.sources, 6)
})

test("project inventory measures source files and only writes on an explicit snapshot", (t) => {
  const { root, put } = fixture(t)
  const script = join(plugin, "skills/init-deep/scripts/inventory.mjs")
  put("AGENTS.md", "old")
  put("lib/index.ts", "export const value = 1\n")
  put("build/generated.ts", "ignored")
  execFileSync("git", ["init", "-q"], { cwd: root })
  execFileSync("git", ["add", "."], { cwd: root })
  const run = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8", stdio: "pipe" }),
    )
  const inventory = run()
  assert.deepEqual(inventory.existing, ["AGENTS.md"])
  assert.equal(inventory.loc, 1)
  assert.equal(inventory.fileCount, 3)
  assert.equal(inventory.estimatedChunks, 1)
  assert.ok(!existsSync(join(root, ".oh-my-codex")))
  assert.equal(inventory.commitSha, null)
  assert.throws(() => run("--snapshot", "local"), /without a commit/)
  assert.ok(!existsSync(join(root, ".oh-my-codex")))
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=local@example.test",
      "-c",
      "commit.gpgSign=false",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "-qm",
      "fixture",
    ],
    { cwd: root },
  )
  run("--snapshot", "local")
  assert.equal(json(root, ".oh-my-codex/init-deep.json").mode, "local")
  assert.equal(readFileSync(join(root, "AGENTS.md"), "utf8"), "old")
})

test("stdio server negotiates MCP, returns tool errors, and never accepts a caller-selected root", (t) => {
  const { fire, root, data, ctx, home } = fixture(t)
  fire("UserPromptSubmit", { prompt: "ulw-loop" })
  const requests = [
    ["server/discover"],
    ["initialize", { protocolVersion: "2025-11-25" }],
    ["notifications/initialized"],
    ["tools/list"],
    ["tools/call", { name: "omo_status" }],
    ["tools/call", { name: "omo_status", _meta: { threadId: ctx.session } }],
    ["tools/call", { name: "omo_status", _meta: { threadId: ctx.session }, arguments: { cwd: "/tmp" } }],
    ["resources/list"],
    ["ping"],
    ["unknown"],
  ]
  const input =
    requests
      .map(([method, params], id) =>
        JSON.stringify({
          jsonrpc: "2.0",
          id: method.startsWith("notifications/") ? undefined : id,
          method,
          params,
        }),
      )
      .join("\n") + "\n{\n"
  const stdout = execFileSync(process.execPath, [join(plugin, "bin/server.mjs")], {
    input,
    cwd: home,
    encoding: "utf8",
    env: { HOME: home, CODEX_HOME: join(home, ".codex"), PLUGIN_DATA: data, PATH: process.env.PATH },
  })
  const result = Object.fromEntries(
    stdout
      .trim()
      .split("\n")
      .map((row) => {
        const reply = JSON.parse(row)
        return [reply.id, reply.result ?? reply.error]
      }),
  )
  assert.equal(result[0].code, -32_601)
  assert.equal(result[1].protocolVersion, "2025-11-25")
  assert.equal(result[2], undefined)
  assert.deepEqual(result[3].tools.map((t) => t.name).sort(), [
    "lsp_diagnostics",
    "lsp_find_references",
    "lsp_goto_definition",
    "lsp_prepare_rename",
    "lsp_rename",
    "lsp_symbols",
    "omo_loop",
    "omo_memory",
    "omo_plan",
    "omo_read",
    "omo_research",
    "omo_role",
    "omo_status",
    "omo_task",
    "omo_workflow",
  ])
  assert.ok(result[4].isError)
  assert.equal(JSON.parse(result[5].content[0].text).workspace, root)
  assert.ok(result[6].isError)
  assert.deepEqual(result[7].resources, [])
  assert.deepEqual(result[8], {})
  assert.equal(result[9].code, -32_601)
  assert.equal(result.null.code, -32_700)
})

test("CLI handles piped JSON, reports bad inputs, and doctor performs no project writes", (t) => {
  const { root, home } = fixture(t)
  const cmd = (args, input) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd: root,
      encoding: "utf8",
      input,
      env: { HOME: home, CODEX_HOME: join(home, ".codex"), PATH: process.env.PATH },
    })
  assert.equal(JSON.parse(cmd(["doctor"]).stdout).workspace, root)
  assert.equal(JSON.parse(cmd(["role", "-"], '{"role":"librarian"}').stdout).role, "librarian")
  assert.equal(cmd(["workflow", "bad"]).status, 1)
  assert.deepEqual(readdirSync(root), [])
})

test("manifest assets, hooks, reference paths and skill names resolve in the installed tree", () => {
  const manifest = json(plugin, "plugin.json")
  const extension = manifest.extensions["com.openai"]
  for (const file of [
    extension.hooks,
    extension.onboardingSkill,
    extension.interface.logo,
    extension.interface.composerIcon,
  ]) {
    assert.ok(existsSync(join(plugin, file)), file)
  }
  for (const name of readdirSync(join(plugin, "skills"))) {
    const dir = join(plugin, "skills", name)
    const source = readFileSync(join(dir, "SKILL.md"), "utf8")
    assert.equal(source.match(/^---\nname: ([a-z0-9-]+)\ndescription: ".+"\n---\n/)?.[1], name)
    for (const [, ref] of source.matchAll(/\]\(([^)]+\.md)(?:#[^)]+)?\)/g)) {
      assert.ok(existsSync(resolve(dir, ref)), ref)
    }
    assert.doesNotMatch(source, /\b(?:OMO_DAG_SDK_ROOT|PI_SESSION_ID|task_send|team_create|call_omo_agent)\b/)
  }
})

test("language server handles unavailable tools and bad positions without changing files", (t) => {
  const { root } = fixture(t)
  const file = join(root, "a.ts")
  writeFileSync(file, "const x = 1")
  const script = join(plugin, "skills/lsp-setup/scripts/lsp.mjs")
  const opts = { cwd: root, env: { PATH: root }, encoding: "utf8", timeout: 5000 }
  assert.match(
    spawnSync(process.execPath, [script, "references", "a.ts", "0", "0"], opts).stderr,
    /one-based/,
  )
  assert.match(spawnSync(process.execPath, [script, "diagnostics", "a.ts"], opts).stderr, /ENOENT/)
  assert.equal(readFileSync(file, "utf8"), "const x = 1")
})
