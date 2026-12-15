import { spawnSync } from "node:child_process"
import { realpathSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, isAbsolute, join, relative, sep } from "node:path"
import { AST_GREP_MCP_TOOLS } from "../native/ast-grep/mcp.mjs"
import { executeSearch, searchInputSchema } from "../native/ast-grep/tools/search.mjs"
import { executeRewrite, rewriteInputSchema } from "../native/ast-grep/tools/rewrite.mjs"
import { executeScan, scanInputSchema } from "../native/ast-grep/tools/scan.mjs"
import { check, stat } from "../storage.mjs"
import { applyPaths, canEdit, inside } from "./workspace.mjs"

export const tools = AST_GREP_MCP_TOOLS.map((tool) => ({
  ...tool,
  annotations: {
    readOnlyHint: tool.name === "search",
    destructiveHint: tool.name !== "search",
    openWorldHint: false,
  },
}))

// Resolve only when a validated tool is called. Linux also ships an unrelated
// program called sg. Never auto-install software or search the workspace.
export function binary(env = process.env, root) {
  const windows = process.platform === "win32"
  const cache = windows
    ? env.LOCALAPPDATA || join(homedir(), "AppData", "Local")
    : env.XDG_CACHE_HOME || join(homedir(), ".cache")
  const dirs = [
    env.OH_MY_CODEX_AST_GREP_BIN_DIR || join(cache, "oh-my-codex-ast-grep", "bin"),
    ...(env.PATH ?? "").split(delimiter),
  ]
  const candidates = env.OH_MY_CODEX_AST_GREP_SG_PATH
    ? [env.OH_MY_CODEX_AST_GREP_SG_PATH]
    : ["ast-grep", "sg"].flatMap((name) =>
        dirs.filter(isAbsolute).map((dir) => join(dir, name + (windows ? ".exe" : ""))),
      )
  for (const file of new Set(candidates)) {
    if (!isAbsolute(file) || !stat(file)) continue
    let target
    try {
      target = realpathSync(file)
    } catch {
      continue
    }
    if (!stat(target)?.isFile()) continue
    if (
      root &&
      [file, target].some((path) => {
        const rel = relative(root, path)
        return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep)
      })
    )
      continue
    const result = spawnSync(file, ["--version"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 2500,
      maxBuffer: 4096,
      env: { PATH: env.PATH, SystemRoot: env.SystemRoot },
    })
    if (result.status === 0 && /^ast-grep \d+\.\d+\.\d+/.test(result.stdout)) return file
  }
  throw new Error(
    "Install ast-grep on PATH or set OH_MY_CODEX_AST_GREP_SG_PATH to its absolute path. No binary was downloaded.",
  )
}

const operations = new Map([
  ["search", [searchInputSchema, executeSearch]],
  ["rewrite", [rewriteInputSchema, executeRewrite]],
  ["scan", [scanInputSchema, executeScan]],
])

export async function ast(ctx, name, args, signal, resolveBinary = binary) {
  let code = "INVALID_ARGUMENT"
  try {
    check(operations.has(name), "Unknown AST tool")
    const [schema, execute] = operations.get(name)
    const input = schema.parse(args)
    check(!input.followSymlinks, "The Codex adapter does not follow symlinks")
    if (input.apply) canEdit(ctx)
    const cwd = inside(ctx.root, ctx.root, input.workdir ?? ".", "directory")
    input.workdir = cwd
    input.paths = input.paths.map((path) => inside(ctx.root, cwd, path))
    if (input.ruleFile) input.ruleFile = inside(ctx.root, cwd, input.ruleFile, "file")
    code = "BINARY_NOT_FOUND"
    const file = resolveBinary(process.env, ctx.root)
    code = "SG_FAILED"
    return await execute(input, file, signal, { applyPaths: (matches) => applyPaths(ctx, cwd, matches) })
  } catch (error) {
    return {
      schemaVersion: 1,
      ok: false,
      error: { code, message: error.message, retryable: false, phase: "preflight", details: {} },
    }
  }
}
