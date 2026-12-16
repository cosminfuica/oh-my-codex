// Maintainer import only. The installable plugin uses the emitted JavaScript.
import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import { dirname, join, resolve } from "node:path"

const checkout = process.argv[2]
assert(checkout, "Usage: node scripts/native-ast.mjs <oh-my-openagent@v5.1.132>")
const read = (file) => readFileSync(join(checkout, "packages", file), "utf8")
const src = (name) => read("ast-grep-mcp/src/" + name + ".ts")
assert.equal(JSON.parse(read("omo-senpi/package.json")).version, "5.1.132")
assert.equal(JSON.parse(read("ast-grep-mcp/package.json")).version, "0.1.0")
const target = resolve(import.meta.dirname, "../plugins/oh-my-codex/lib/native/ast-grep")
function emit(name, source) {
  const path = join(target, name + ".mjs")
  const js = stripTypeScriptTypes(source, { mode: "transform" }).replaceAll(
    /from "(\.[^"]+)"/g,
    'from "$1.mjs"',
  )
  assert(!/\bOMO_|@oh-my-opencode|\.omo\b/.test(js), name)
  const origin =
    "// Modified for Codex from OMO v5.1.132, packages/ast-grep-mcp/src/" + name + ".ts. See NOTICE.md.\n"
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, origin + js.trim() + "\n")
}
for (const name of [
  "normalize",
  "pattern-hints",
  "sg-runner",
  "tools/search",
  "tools/rewrite",
  "tools/scan",
]) {
  let source = src(name).replace("process.env.OMO_AST_GREP_PROJECT_CWD ?? ", "")
  if (name === "sg-runner") {
    // Keep an untrusted checkout's sgconfig.yml (including custom language
    // libraries) out of both passes. Only use the native built-in parsers.
    source =
      'import { fileURLToPath } from "node:url"\n' +
      source
        .replace(
          "[...input.args]",
          '[input.args[0], "--config", fileURLToPath(new URL("./sgconfig.yml", import.meta.url)), ...input.args.slice(1)]',
        )
        .replace(
          "env: input.env,",
          "env: input.env ?? { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },",
        )
    assert(source.includes("sgconfig.yml"))
  }
  if (name.endsWith("/rewrite") || name.endsWith("/scan")) {
    // Limit pass two to the actual files from a complete preview. A fresh
    // file elsewhere in the directory must never join a pending rewrite.
    source = source
      .replace(
        "executeScan(rawInput: unknown, sgPath: string, signal?: AbortSignal)",
        "executeScan(rawInput: unknown, sgPath: string, signal?: AbortSignal, hooks?: { applyPaths(matches: readonly ScanMatch[]): string[] })",
      )
      .replace(
        "export interface RewriteHooks {",
        "export interface RewriteHooks {\n  applyPaths(matches: readonly RewriteMatch[]): string[]",
      )
      .replace(
        /args: (build(?:Rewrite|Scan)ApplyArgs)\(input\)/,
        "args: $1({ ...input, paths: checkedPaths(hooks, matches), globs: undefined })",
      )
    source +=
      '\nfunction checkedPaths(hooks, matches) {\n  if (!hooks?.applyPaths) throw new Error("Missing workspace binding")\n  return hooks.applyPaths(matches)\n}\n'
    assert(source.includes("paths: checkedPaths(hooks, matches)"))
  }
  emit(name, source)
}
writeFileSync(join(target, "sgconfig.yml"), "ruleDirs: []\n")

const mcp = src("mcp")
const schema = mcp.slice(mcp.indexOf("const LANGUAGES ="), mcp.indexOf("export type ToolExecutor"))
assert(schema.includes("AST_GREP_MCP_TOOLS"))
const imports = ["search", "rewrite", "scan"].map((tool) => {
  const prefix = tool.toUpperCase() + "_TOOL_"
  return "import { " + prefix + "NAME, " + prefix + 'DESCRIPTION } from "./tools/' + tool + '"'
})
emit(
  "mcp",
  [...imports, schema]
    .join("\n")
    .replace(
      "Working directory for the sg process. Defaults to the server's cwd.",
      "Directory inside the bound Codex workspace. Defaults to its root.",
    )
    .replace("Follow symlinks (--follow).", "Leave false. The Codex adapter does not cross symlinks."),
)
