// Optional maintainer test. Replay identical requests through two independent
// stdio entry points. The pinned release is never loaded by the shipped plugin.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { binary } from "../plugins/oh-my-codex/lib/mcp/ast.mjs"
import { digest, write } from "../plugins/oh-my-codex/lib/storage.mjs"

const [pkg] = process.argv.slice(2)
assert(pkg, "Usage: node scripts/compare-ast.mjs <pinned release/plugin>")
const registry = JSON.parse(
  readFileSync(new URL("../test/fixtures/native-registry.json", import.meta.url), "utf8"),
)
const native = resolve(pkg, "runtime/ast-grep-mcp/cli.js")
assert.equal(digest(readFileSync(native)), registry.astDigest)
const codex = resolve(import.meta.dirname, "../plugins/oh-my-codex/bin/server.mjs")
const sg = binary()
const temp = realpathSync(mkdtempSync(join(tmpdir(), "ast-compare-")))
const root = join(temp, "project space"),
  data = join(temp, "data")
const js = "test file.js"
const q = { pattern: "oldName($X)", language: "javascript", paths: [js] }
const rewrite = { ...q, rewrite: "newName($X)" }
const scan = {
  paths: [js],
  inlineRules:
    "id: change\nlanguage: javascript\nrule:\n  pattern: oldName($X)\nfix: nextName($X)\nseverity: warning",
}
const cases = [
  ["search", q],
  ["search", { ...q, pattern: "missing($X)" }],
  ["search", { ...q, maxMatches: 1 }],
  ["search", { ...q, pattern: "oldName($bad)" }],
  ["search", { ...q, pattern: "oldName($$$ARGS)" }],
  ["search", { language: "python", pattern: "run($VAR)", paths: ["sample.py"] }],
  ["search", { language: "typescript", pattern: "const $KEY = $VALUE", paths: ["sample.ts"] }],
  ["rewrite", rewrite],
  ["rewrite", { ...rewrite, rewrite: "newName($OTHER)" }],
  ["rewrite", { ...rewrite, apply: true, maxMatches: 1 }],
  ["rewrite", { ...rewrite, apply: true }],
  ["scan", scan],
  ["scan", { ...scan, apply: true, maxMatches: 1 }],
  ["scan", { ...scan, apply: true }],
]
function replay(upstream, method, params) {
  const script = upstream ? native : codex
  const env = {
    HOME: temp,
    USERPROFILE: temp,
    PATH: dirname(sg),
    CODEX_HOME: temp,
    ...(upstream
      ? { OMO_AST_GREP_SG_PATH: sg, OMO_AST_GREP_PROJECT_CWD: root }
      : { OH_MY_CODEX_AST_GREP_SG_PATH: sg, PLUGIN_DATA: data }),
  }
  const msg = { jsonrpc: "2.0", id: 1, method, params }
  const output = execFileSync(process.execPath, [script, upstream ? "mcp" : "_ast_grep"], {
    cwd: root,
    env,
    input: JSON.stringify(msg) + "\n",
    encoding: "utf8",
    timeout: 10_000,
  })
  const { result, error } = JSON.parse(output)
  assert.equal(error, undefined)
  return result
}
function run(upstream, name, args) {
  writeFileSync(join(root, js), "oldName(41)\noldName('雪')\n")
  const result = replay(upstream, "tools/call", { name, arguments: args, _meta: { threadId: "check" } })
  const payload = JSON.parse(result.content[0].text)
  delete payload.durationMs
  assert.equal(result.isError, !payload.ok)
  return { payload, files: [js, "sample.py", "sample.ts"].map((f) => readFileSync(join(root, f), "utf8")) }
}
try {
  mkdirSync(root)
  mkdirSync(data)
  write(data, "threads/check.json", { session: "check", cwd: root, turn: "t1" })
  writeFileSync(join(root, "sample.py"), "run(23)\n")
  writeFileSync(join(root, "sample.ts"), "const number = 23\n")
  const contract = (native) =>
    JSON.parse(
      JSON.stringify(replay(native, "tools/list", {}).tools, (key, value) =>
        ["annotations", "description"].includes(key) ? undefined : value,
      ),
    )
  assert.deepEqual(contract(false), contract(true))
  for (const [name, args] of cases) {
    const expected = run(true, name, args)
    assert.deepEqual(run(false, name, args), expected)
    console.log(
      name,
      expected.payload.ok ? expected.payload.matches.length + " matches" : expected.payload.error.code,
      expected.payload.applied ? "applied" : "no write",
    )
  }
  console.log(
    "Matched Native and Codex AST contracts,",
    cases.length,
    "complete payloads (excluding duration) and file contents.",
  )
} finally {
  rmSync(temp, { recursive: true, force: true })
}
