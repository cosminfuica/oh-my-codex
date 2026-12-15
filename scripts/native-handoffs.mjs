// Rebuild graph verification prompts from the trusted, pinned Senpi sources.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fingerprint } from "./senpi-context.mjs"

const checkout = process.argv[2]
assert(checkout, "Usage: node scripts/native-handoffs.mjs <oh-my-openagent@v5.1.118>")
const read = (file) => readFileSync(join(checkout, "packages", file), "utf8")
assert.equal(JSON.parse(read("omo-senpi/package.json")).version, "5.1.118")
const file = "senpi-task/src/completion/dag-verification-directive.ts"
const source = read(file)
const fields = [...source.matchAll(/export const (\w+) = `([^`]+)`/g)]
assert.equal(fields.length, 3)
const task = read("omo-senpi/src/components/task/usage-guidance.ts")
const lines = task
  .slice(task.indexOf("[\n") + 2, task.indexOf("].join"))
  .trim()
  .split("\n")
const usage = lines.map((line) => line.trim().slice(1, -2).replaceAll(String.raw`\'`, "'")).join("\n")
assert.equal(lines.length, 7)
assert(usage.startsWith("<omo-senpi-task>"))
const adapted = fields.map(([, key, value]) => {
  const result = value
    .replaceAll(
      /\((?:dag|workflow) action "send" with this run_id and node_id; "retry" when it cannot be continued\)/g,
      "(use the Codex worker handle to send corrections, or omo_workflow retry for an interrupted or failed attempt)",
    )
    .replace(
      "revert what fell outside the scope",
      "correct out-of-scope work without discarding other people's changes",
    )
  assert(!result.includes("run_id"))
  return "export const " + key + " = `" + result + "`"
})
const output = [
  "// Modified for Codex from OMO v5.1.118, " + file + ". See NOTICE.md.",
  "// Usage digest from omo-senpi/src/components/task/usage-guidance.ts.",
  'export const NATIVE_USAGE_DIGEST = "' + fingerprint(usage) + '"',
  ...adapted,
].join("\n\n")
writeFileSync(
  resolve(import.meta.dirname, "../plugins/oh-my-codex/lib/native/task/handoff.mjs"),
  output + "\n",
)
