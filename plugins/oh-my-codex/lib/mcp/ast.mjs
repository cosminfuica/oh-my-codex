import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { delimiter, isAbsolute, join, relative, sep } from "node:path"
import { AST_GREP_MCP_TOOLS } from "../native/ast-grep/mcp.mjs"
import { executeSearch, searchInputSchema } from "../native/ast-grep/tools/search.mjs"
import { executeRewrite, rewriteInputSchema } from "../native/ast-grep/tools/rewrite.mjs"
import { executeScan, scanInputSchema } from "../native/ast-grep/tools/scan.mjs"
import { check, digest, safePath, stat, write } from "../storage.mjs"
import { config } from "../config.mjs"
import { canEdit, canRun, commitEdits, editableFile, externalFile, inside } from "./workspace.mjs"

export const tools = AST_GREP_MCP_TOOLS.map((tool) => ({
  ...tool,
  ...(tool.name !== "search" && {
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...tool.inputSchema.properties,
        revision: {
          type: "string",
          description:
            "Pass the preview revision with apply:true to refuse drift. Without a revision apply uses a fresh preview.",
        },
      },
    },
  }),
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
  ].filter(isAbsolute)
  const candidates = env.OH_MY_CODEX_AST_GREP_SG_PATH
    ? [env.OH_MY_CODEX_AST_GREP_SG_PATH]
    : ["ast-grep", "sg"].flatMap((name) => dirs.map((dir) => join(dir, name + (windows ? ".exe" : ""))))
  for (const file of new Set(candidates)) {
    if (!externalFile(root, file)) continue
    const result = spawnSync(file, ["--version"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 2500,
      killSignal: "SIGKILL",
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

const decode = (bytes) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)

// Compute the bytes approved by the preview. ast-grep's mutation pass reports
// an exit code, not the edits it actually performed.
function preview(ctx, input, matches) {
  const groups = new Map()
  for (const match of matches) {
    const file = inside(ctx.root, input.workdir, match.path, "file")
    check(
      input.paths.some((base) => {
        const rel = relative(base, file)
        return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep)
      }),
      "AST match outside requested paths",
    )
    const path = relative(ctx.root, file).split(sep).join("/")
    if (!groups.has(path)) groups.set(path, [])
    groups.get(path).push(match)
  }
  const updates = new Map()
  const hashes = []
  let budget = 32 * 1024 * 1024
  const source = (path) => {
    const file = editableFile(ctx.root, path)
    const { size, mode } = stat(file)
    budget -= size
    check(size <= 8 * 1024 * 1024 && budget >= 0, "Narrow the AST preview to smaller files")
    const bytes = readFileSync(file)
    hashes.push([path, digest(bytes), mode & 0o777])
    return { bytes, mode: mode & 0o777 }
  }
  if (input.ruleFile) source(input.ruleFile)
  for (const [path, edits] of groups) {
    const { bytes, mode } = source(path)
    let at = 0
    const chunks = []
    for (const { range, text, replacement, replacementOffsets } of edits) {
      check(
        bytes.subarray(range.start.byteOffset, range.end.byteOffset).equals(Buffer.from(text)),
        "Stale AST preview",
      )
      if (!replacementOffsets) continue
      const { start, end } = replacementOffsets
      check(
        Number.isSafeInteger(start) &&
          Number.isSafeInteger(end) &&
          start >= at &&
          start <= end &&
          end <= bytes.length,
        "Overlapping or invalid AST fixes",
      )
      chunks.push(bytes.subarray(at, start), Buffer.from(replacement))
      at = end
    }
    const after = Buffer.concat([...chunks, bytes.subarray(at)])
    if (!after.equals(bytes)) updates.set(path, { before: decode(bytes), after: decode(after), mode })
  }
  const revision = digest(
    JSON.stringify([
      ctx.session,
      ctx.turn,
      ctx.inputId,
      { ...input, apply: false },
      hashes,
      matches.map((m) => [m.path, m.range, m.replacementOffsets, m.replacement]),
    ]),
  )
  return { updates, revision }
}

export async function ast(ctx, name, args, signal, resolveBinary = binary) {
  let code = "INVALID_ARGUMENT"
  let stage
  try {
    check(operations.has(name), "Unknown AST tool")
    const [schema, execute] = operations.get(name)
    const { revision, ...params } = args
    const input = schema.parse(params)
    check(
      revision === undefined ||
        (input.apply && typeof revision === "string" && /^[a-f0-9]{64}$/.test(revision)),
      "Invalid preview revision",
    )
    if (signal?.aborted) {
      code = "ABORTED"
      signal.throwIfAborted()
    }
    check(config(ctx.root, ctx.home, ctx.model).ast, "Disabled in Oh My Codex settings")
    check(!input.followSymlinks, "The Codex adapter does not follow symlinks")
    if (input.apply) canEdit(ctx)
    else canRun(ctx)
    const cwd = inside(ctx.root, ctx.root, input.workdir ?? ".", "directory")
    input.workdir = cwd
    input.paths = input.paths.map((path) => inside(ctx.root, cwd, path))
    if (input.ruleFile) input.ruleFile = inside(ctx.root, cwd, input.ruleFile, "file")
    code = "BINARY_NOT_FOUND"
    const file = resolveBinary(process.env, ctx.root)
    code = "SG_FAILED"
    let updates
    const result = await execute(input, file, signal, {
      applyPaths(matches) {
        canEdit(ctx)
        const plan = preview(ctx, input, matches)
        check(!revision || plan.revision === revision, "Stale AST preview. Request a fresh preview.")
        updates = plan.updates
        check(updates.size, "No changes in the AST preview")
        stage = mkdtempSync(join(tmpdir(), "omo-ast-"))
        return Array.from(updates, ([path, { before }]) => {
          write(stage, path, before)
          return join(stage, path)
        })
      },
    })
    if (!result.ok) return result
    canRun(ctx)
    if (name === "search") return result
    if (!input.apply && !result.truncation.truncated && result.matches.length) {
      result.revision = preview(ctx, input, result.matches).revision
    }
    if (input.apply && revision && !result.applied) {
      throw new Error("Stale AST preview. Request a fresh preview.")
    }
    if (result.applied) {
      for (const [path, { after }] of updates) {
        const staged = safePath(stage, path)
        check(
          stat(staged)?.size === Buffer.byteLength(after) && readFileSync(staged).equals(Buffer.from(after)),
          "AST result differs from preview. No changes applied.",
        )
      }
      signal?.throwIfAborted()
      result.application.files = commitEdits(ctx, updates)
    }
    return result
  } catch (error) {
    return {
      schemaVersion: 1,
      ok: false,
      error: { code, message: error.message, retryable: false, phase: "preflight", details: {} },
    }
  } finally {
    if (stage) rmSync(stage, { recursive: true, force: true })
  }
}
