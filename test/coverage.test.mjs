// Compare with immutable registration and instruction captures.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { plugin, fixture } from "./fixture.mjs"
import { remotes } from "../plugins/oh-my-codex/lib/mcp/remote.mjs"
import { tools as ast } from "../plugins/oh-my-codex/lib/mcp/ast.mjs"
import { tools } from "../plugins/oh-my-codex/lib/tools.mjs"
import { config } from "../plugins/oh-my-codex/lib/config.mjs"
import { commandSkill } from "../plugins/oh-my-codex/lib/skills.mjs"
import { taskUsage } from "../plugins/oh-my-codex/lib/handoffs.mjs"

const json = (file) => JSON.parse(readFileSync(file, "utf8"))
const capture = readFileSync(new URL("./fixtures/native-registry.json", import.meta.url))
const inventory = JSON.parse(capture.toString("utf8"))
const index = json(new URL("./fixtures/parity/registrations.json", import.meta.url))
const coverage = readFileSync(new URL("../docs/coverage.md", import.meta.url), "utf8")
const component = (name) => inventory.components.find((c) => c.name === name)
const all = (field) => inventory.components.flatMap((c) => c[field] ?? [])
/** @param {string[]} values */
const sorted = (values) => values.toSorted()
const names = (tools) => sorted(tools.map((t) => t.name))

function registrationKeys(source = inventory) {
  const keys = []
  for (const c of [{ name: "host", ...source.host }, ...source.components]) {
    if (c.factory) keys.push([c.name, "component", c.factory, 1])
    for (const [operation, values] of Object.entries(c)) {
      if (Array.isArray(values)) {
        values.forEach((value, i) => keys.push([c.name, operation, value.name ?? value, i + 1]))
      } else if (values === true) keys.push([c.name, operation, "enabled", 1])
    }
  }
  for (const field of ["skills", "conditional"]) {
    source[field].forEach((name, i) => keys.push(["bundled-skills", field, name, i + 1]))
  }
  keys.push(["bundled-skills", "codex-only", "memory", 1])
  for (const [name, trigger, ordinal = 1] of [
    ["model-profile", "model-restrictions"],
    ["task", "child-identity"],
    ["task", "stale-routes", 2],
    ["ultrawork", "interrupted-compaction"],
    ["config-startup", "unreadable-settings"],
    ["memory", "sensitive-output"],
    ["desktop-toolkit", "desktop-action-verification"],
    ["device-service", "device-errors"],
  ]) {
    keys.push([name, "5.1.135", trigger, ordinal])
  }
  return keys
}

function checkIndex(rows, source) {
  const expected = registrationKeys(source)
  assert.equal(rows.length, expected.length, "registration count")
  for (const [i, row] of rows.entries()) {
    assert.equal(row.length, 5)
    assert.deepEqual(row.slice(0, 4), expected[i], "registration " + (i + 1))
    assert.match(index.targets[row[4]], /^(Host|T(?:[3-9]|1[0-2])) · .+/)
  }
  assert.deepEqual(new Set(rows.map((row) => row[4])), new Set(Object.keys(index.targets)))
}

test("the parity index preserves every registration including repeated subscriptions", () => {
  assert.equal(
    createHash("sha256").update(capture).digest("hex"),
    "631ae903c90fe0d2d08a1efad3b1049a6da32735d9c3cf02c9aee4f874585570",
  )
  assert.equal(all("rpc").length, 37)
  assert.equal(all("events").length, 192)
  assert.equal(inventory.host.events.length, 13)
  checkIndex(index.rows)
  const repeated = index.rows.findIndex(([name, field]) => name === "telemetry" && field === "events")
  assert.throws(() => checkIndex(index.rows.slice(1)), /registration count/)
  assert.throws(() => checkIndex(index.rows.with(repeated + 1, index.rows[repeated])), /registration \d+/)
})

function native160() {
  const { base, release, insertions, followup } = json(
    new URL("./fixtures/parity/native-5.1.160.json", import.meta.url),
  )
  assert.equal(base, inventory.version)
  const current = Object.assign(structuredClone(inventory), release)
  const rows = structuredClone(index.rows)
  for (const row of insertions) {
    const [name, field, value, position] = row
    const group = current.components.find((c) => c.name === name)
    group[field].splice(position - 1, 0, value)
    const at = rows.findIndex(([c, k, , i]) => c === name && k === field && i === position)
    assert.ok(at >= 0)
    for (const old of rows.slice(at)) {
      if (old[0] === name && old[1] === field) old[3]++
    }
    rows.splice(at, 0, row)
  }
  return { current, rows, release, followup }
}

test("the 5.1.160 and 5.1.162 deltas reproduce both Native captures and every new position", () => {
  const { current, rows, release, followup } = native160()
  assert.equal(
    createHash("sha256")
      .update(JSON.stringify(current, null, 2) + "\n")
      .digest("hex"),
    "ac909d300ee224d683c42682f6917dea78a651105c356aae532c7ae2a9921b67",
  )
  assert.equal(
    createHash("sha256")
      .update(JSON.stringify({ ...current, ...followup }, null, 2) + "\n")
      .digest("hex"),
    "582cb4c9d6001b58956716226d972ef2822957ae89501d5dfce11fc6f8a3f628",
  )
  assert.ok(coverage.includes(followup.revision + "/" + current.source))
  checkIndex(rows, current)
  assert.equal(rows.length, 460)
  for (const [field, count] of [
    ["events", 193],
    ["tools", 41],
    ["commands", 22],
  ]) {
    const entries = current.components.flatMap((c) => c[field] ?? [])
    assert.equal(entries.length, count)
    if (field === "tools") for (const name of entries) assert.ok(coverage.includes("`" + name + "`"), name)
  }
  assert.ok(coverage.includes(release.revision + "/" + current.source))
  assert.ok(tools.find((t) => t.name === "omo_status").inputSchema.properties.detail.enum.includes("restart"))
  assert.ok(json(join(plugin, "hooks/hooks.json")).hooks.SessionEnd.length)
})

test("5.1.182 and 5.1.183 reproduce the ordered registration changes and the memory policy", () => {
  const { current, rows } = native160()
  const group = (name) => current.components.find((c) => c.name === name)
  const github = "github-cli-reminder"
  const computer = "computer-use"
  assert.deepEqual(group(github).events.splice(0, 2), ["agent_start", "session_shutdown"])
  group(computer).events.splice(6, 0, "session_shutdown")
  const memory = group("memory")
  const { commands, bus } = memory
  delete memory.commands
  delete memory.bus
  Object.assign(memory, { filesystemPolicy: true, commands, bus })
  const at = (name, field, index) => rows.findIndex(([c, k, , i]) => c === name && k === field && i === index)
  rows.splice(at(github, "events", 1), 3, [github, "events", "tool_result", 1, github])
  const position = at(computer, "events", 7)
  for (const row of rows.slice(position)) if (row[0] === computer && row[1] === "events") row[3]++
  rows.splice(position, 0, [computer, "events", "session_shutdown", 7, computer])
  rows.splice(at("memory", "commands", 1), 0, ["memory", "filesystemPolicy", "enabled", 1, "memory"])
  checkIndex(rows, current)
  assert.equal(rows.length, 460)
  assert.equal(current.components.flatMap((c) => c.events ?? []).length, 192)
  const releases = json(new URL("./fixtures/parity/native-5.1.183.json", import.meta.url))
  const outputs = json(new URL("./fixtures/parity/outputs-5.1.183.json", import.meta.url))
  assert.equal(outputs.revision, releases.at(-1).revision)
  assert.equal(
    outputs.programs.reduce((n, example) => n + Object.keys(example.files).length, 0),
    32,
  )
  assert.equal(outputs.recall.count, 1500)
  assert.equal(outputs.frontend.length, 4)
  assert.deepEqual(
    releases.map((r) => r.version),
    ["5.1.182", "5.1.183"],
  )
  for (const { sha256, ...release } of releases) {
    const body = JSON.stringify({ ...current, ...release }, null, 2) + "\n"
    assert.equal(createHash("sha256").update(body).digest("hex"), sha256)
    assert.ok(coverage.includes(release.revision + "/" + current.source))
  }
})

test("coverage accounts for all Native registrations in the pinned source order", () => {
  const fingerprints = readFileSync(join(plugin, "prompts/source-fingerprints.json"))
  assert.equal(
    createHash("sha256").update(fingerprints).digest("hex"),
    "7a63cfbac7900e6def79c6fcbfe8ac1ac99be0366ba0fa64c54b5f46c7fd4fae",
  )
  const { omo, senpi } = JSON.parse(fingerprints.toString("utf8"))
  assert.equal(omo, inventory.version)
  assert.equal(senpi, inventory.senpi)
  assert.ok(coverage.includes(inventory.revision + "/" + inventory.source))
  assert.equal(inventory.components.length, 38)
  const rows = [...coverage.matchAll(/^\| +`([\w-]+)` +\| +(Adapted|Partial|Host|Omitted) +\| +\S.+ \|$/gm)]
  assert.deepEqual(
    rows.map((row) => row[1]),
    inventory.components.map((c) => c.name),
  )
  for (const [field, count, prefix] of [
    ["tools", 40, ""],
    ["commands", 22, "/"],
  ]) {
    const list = all(field)
    assert.equal(list.length, count)
    for (const name of list) {
      assert.ok(coverage.includes("`" + prefix + name + "`"), "Missing " + field + " entry " + name)
    }
  }
  assert.equal(new Set(inventory.components.map((c) => c.factory)).size, 38)
  for (const name of ["sourceDigest", "extensionDigest", "astDigest"]) {
    assert.match(inventory[name], /^[0-9a-f]{64}$/)
  }
})

test("all Native servers resolve through the installed entry point and the pinned remote targets", () => {
  const { mcpServers } = json(join(plugin, "mcp.json"))
  const declared = all("servers")
  assert.equal(declared.length, 3)
  assert.deepEqual(Object.keys(mcpServers).sort(), sorted([...names(declared), "oh_my_codex"]))
  for (const { name, type, url, enabled, lifecycle, exposure } of declared) {
    assert.equal(enabled, true)
    assert.equal(lifecycle, "lazy")
    assert.equal(exposure, "search")
    assert.deepEqual(mcpServers[name], {
      type: "stdio",
      command: "node",
      args: ["${PLUGIN_ROOT}/bin/server.mjs", name],
    })
    if (type === "http") assert.equal(remotes.get(name).url, url)
    else assert.equal(name, "_ast_grep")
  }
  assert.deepEqual([...remotes.keys()].sort(), names(declared.filter((s) => s.type === "http")))
  assert.deepEqual(names(ast), ["rewrite", "scan", "search"])
  const advertised = [...tools, ...ast, ...[...remotes.values()].flatMap((r) => r.tools)]
  assert.equal(advertised.length, 22)
  assert.equal(new Set(names(advertised)).size, 22)
})

test("Native LSP names, fields, enums and required arguments survive the Codex adapter", () => {
  const codex = tools.filter((t) => t.name.startsWith("lsp_"))
  const upstream = component("lsp")
  assert.deepEqual(names(codex), sorted(upstream.tools))
  for (const { name, inputSchema } of codex) {
    const fields = {}
    if (name === "lsp_diagnostics") {
      const { cursor, revision } = inputSchema.properties
      assert.equal(cursor.type, "integer")
      assert.equal(cursor.minimum, 1)
      assert.equal(revision.type, "string")
    }
    for (const [key, p] of Object.entries(inputSchema.properties)) {
      if (key === "apply" && name === "lsp_rename") {
        assert.equal(p.type, "boolean")
        assert.equal(p.default, false)
        continue
      }
      if (name === "lsp_diagnostics" && ["cursor", "revision"].includes(key)) continue
      fields[key] = p.enum ? sorted(p.enum) : p.type === "integer" ? "number" : p.type
    }
    assert.deepEqual({ fields, required: sorted(inputSchema.required) }, upstream.inputs[name], name)
  }
})

test("the skill inventory exposes each shared name and only the documented differences", () => {
  const actual = readdirSync(join(plugin, "skills"), { withFileTypes: true })
    .filter((item) => item.isDirectory())
    .map((item) => item.name)
    .sort()
  assert.deepEqual(inventory.conditional, ["x-search"])
  assert.deepEqual(actual, sorted([...inventory.skills, ...inventory.conditional, "memory"]))
  assert.equal(actual.length, 30)
  for (const name of actual) assert.equal(commandSkill("/" + name + " help"), name)
})

test("the 39 captured disable flags map to effective controls or explicit host boundaries", (t) => {
  const f = fixture(t)
  const read = () => f.call("status", { detail: "controls" })
  const defaults = read()
  const doc = readFileSync(new URL("../docs/feature-controls.md", import.meta.url), "utf8")
  const rows = [...doc.matchAll(/^\| +`([\w-]+)` +\| +`([\w -]+)` +\|/gm)]
  assert.equal(rows.length, 39)
  assert.deepEqual(
    rows.map((row) => row[1]),
    inventory.host.flags,
  )
  for (const [, name, control] of rows) {
    if (control === "Codex" || control === "Absent") continue
    const skill = control.startsWith("skill ") && control.slice(6)
    if (skill) assert.equal(commandSkill("/" + skill), skill)
    else assert.equal(typeof defaults.features[control], "boolean", name)
    const personal = skill
      ? { disabled_skills: [skill] }
      : control === "memory"
        ? { memory: { enabled: false } }
        : control === "githubReminder"
          ? { github_cli_reminder: { enabled: false } }
          : { oh_my_codex: { [control]: false } }
    write(f.home, ".codex/oh-my-codex/settings.jsonc", personal)
    const actual = read()
    assert(!actual.invalid)
    if (skill) assert(actual.disabledSkills.includes(skill), name)
    else assert.equal(actual.features[control], false, name)
  }
})

test("default diagnostics, lead task hint and claim nudge match the captured flags", (t) => {
  const { root, home, fire } = fixture(t)
  const defaults = config(root, home)
  assert.equal(
    defaults.claimReceiptNudge,
    component("claim-receipt").defaults["omo-senpi-claim-receipt-nudge"],
  )
  assert.equal(defaults.diagnostics, component("lsp").defaults["omo-senpi-lsp-post-edit-diagnostics-enabled"])
  const context = fire("SessionStart", { model: "gpt-6.3-astra" }).hookSpecificOutput.additionalContext
  assert.equal(context.includes(taskUsage), component("task").defaults["omo-task-usage-hint"])
})
