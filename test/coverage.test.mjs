// Compare with actual upstream registrations recorded by the independent
// capture-native probe. No upstream repository or account is used in CI.
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { plugin, fixture } from "./fixture.mjs"
import { remotes } from "../plugins/oh-my-codex/lib/mcp/remote.mjs"
import { tools as ast } from "../plugins/oh-my-codex/lib/mcp/ast.mjs"
import { tools } from "../plugins/oh-my-codex/lib/tools.mjs"
import { config } from "../plugins/oh-my-codex/lib/config.mjs"
import { commandSkill } from "../plugins/oh-my-codex/lib/skills.mjs"
import { taskUsage } from "../plugins/oh-my-codex/lib/handoffs.mjs"

const json = (file) => JSON.parse(readFileSync(file, "utf8"))
const inventory = json(new URL("./fixtures/native-registry.json", import.meta.url))
const coverage = readFileSync(new URL("../docs/coverage.md", import.meta.url), "utf8")
const component = (name) => inventory.components.find((c) => c.name === name)
const all = (field) => inventory.components.flatMap((c) => c[field] ?? [])
/** @param {string[]} values */
const sorted = (values) => values.toSorted()
const names = (tools) => sorted(tools.map((t) => t.name))

test("coverage accounts for all Native registrations in the pinned source order", () => {
  const { omo, senpi } = json(join(plugin, "prompts/source-fingerprints.json"))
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
  assert.equal(advertised.length, 21)
  assert.equal(new Set(names(advertised)).size, 21)
})

test("Native LSP names, fields, enums and required arguments survive the Codex adapter", () => {
  const codex = tools.filter((t) => t.name.startsWith("lsp_"))
  const upstream = component("lsp")
  assert.deepEqual(names(codex), sorted(upstream.tools))
  for (const { name, inputSchema } of codex) {
    const fields = {}
    for (const [key, p] of Object.entries(inputSchema.properties)) {
      if (key === "apply" && name === "lsp_rename") {
        assert.equal(p.type, "boolean")
        assert.equal(p.default, false)
        continue
      }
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
  assert.deepEqual(
    inventory.skills.filter((name) => !actual.includes(name)),
    ["omo-relay", "ultimate-browsing"],
  )
  assert.deepEqual(
    actual.filter((name) => !inventory.skills.includes(name)),
    ["memory"],
  )
  assert.deepEqual(inventory.conditional, ["x-search"])
  assert.equal(actual.length, 27)
  for (const name of actual) assert.equal(commandSkill("/" + name + " help"), name)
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
