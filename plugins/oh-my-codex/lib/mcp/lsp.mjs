import { readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { languageRequest, supports } from "../language.mjs"
import { check, digest, json, locked, sessionFile, stat, string, write } from "../storage.mjs"
import { observe } from "../receipts.mjs"
import { applyPaths, canEdit, inside } from "./workspace.mjs"

const filePath = {
  type: "string",
  description: "File in the current trusted workspace. Diagnostics also accept a directory.",
}
const point = {
  filePath,
  line: { type: "integer", minimum: 1, description: "1-based line" },
  character: { type: "integer", minimum: 0, description: "0-based UTF-16 column" },
}
const actions = new Map()
function tool(name, action, description, properties, required = Object.keys(properties)) {
  actions.set(name, action)
  return {
    name,
    description: description + " Runs an installed language server in a trusted workspace.",
    inputSchema: { type: "object", properties, required, additionalProperties: false },
    // Servers can run project compilers, plugins or build scripts.
    annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: action === "rename" },
  }
}
const severity = ["all", "error", "warning", "information", "hint"]
export const languageTools = [
  tool(
    "lsp_diagnostics",
    "diagnostics",
    "Inspect diagnostics for one file or a bounded directory.",
    { filePath, severity: { type: "string", enum: severity } },
    ["filePath"],
  ),
  tool("lsp_goto_definition", "definition", "Find the symbol definition at a position.", point),
  tool(
    "lsp_find_references",
    "references",
    "Find up to 200 symbol references.",
    { ...point, includeDeclaration: { type: "boolean", default: true } },
    Object.keys(point),
  ),
  tool(
    "lsp_symbols",
    "symbols",
    "List document symbols or search the workspace with a query.",
    {
      filePath,
      scope: { type: "string", enum: ["document", "workspace"] },
      query: { type: "string" },
      limit: { type: "integer", minimum: 1 },
    },
    ["filePath", "scope"],
  ),
  tool("lsp_prepare_rename", "prepareRename", "Check whether a symbol can be renamed.", point),
  tool(
    "lsp_rename",
    "rename",
    "Preview a rename. After checking references and scope use apply:true for an authorized text-only workspace rename.",
    { ...point, newName: { type: "string" }, apply: { type: "boolean", default: false } },
    [...Object.keys(point), "newName"],
  ),
]

const rel = (root, file) => relative(root, file).split(sep).join("/")
function* workspaceSources(start, partial = false) {
  const queue = [start]
  let visited = 0
  while (queue.length) {
    const dir = queue.shift()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (++visited > 5000) {
        if (partial) return
        throw new Error("Too many sources. Choose a narrower directory.")
      }
      if (
        entry.name.startsWith(".") ||
        ["node_modules", "vendor", "target", "dist", "build"].includes(entry.name)
      ) {
        continue
      }
      const path = join(dir, entry.name)
      if (entry.isDirectory()) queue.push(path)
      else if (entry.isFile() && supports(path)) yield path
    }
  }
}

function sources(root, start) {
  if (stat(start).isFile()) return [rel(root, start)]
  /** @type {string[]} */
  const files = []
  for (const path of workspaceSources(start)) {
    files.push(rel(root, path))
    check(files.length <= 32, "Too many sources. Choose a narrower directory.")
  }
  check(files.length, "Choose a directory with 1–32 supported files.")
  return files.sort()
}

async function diagnose(ctx, target, filter, signal, request) {
  const files = sources(ctx.root, target)
  const diagnostics = []
  const initial = ctx.data && json(ctx.data, sessionFile(ctx.session))
  const run = async (file) => {
    const { result } = await request(ctx.root, { file, action: "diagnostics" }, signal)
    check(Array.isArray(result), "Missing language server diagnostics")
    for (const diagnostic of result) diagnostics.push({ file, diagnostic })
  }
  for (let i = 0; i < files.length; i += 3) {
    signal.throwIfAborted()
    const batch = await Promise.allSettled(files.slice(i, i + 3).map(run))
    for (const result of batch) if (result.status === "rejected") throw result.reason
  }
  // Persist the outcome of the complete report, never a filtered "pass".
  if (initial) {
    const file = sessionFile(ctx.session)
    locked(ctx.data, file + ".lock", () => {
      const state = json(ctx.data, file)
      if (
        state?.cwd !== ctx.root ||
        state.turn !== ctx.turn ||
        state.timeline?.edits.at(-1)?.at !== initial.timeline?.edits.at(-1)?.at
      ) {
        return
      }
      observe(ctx, state, {
        tool_name: "lsp_diagnostics",
        tool_response: diagnostics.map((d) => d.diagnostic?.severity),
      })
      write(ctx.data, file, state)
    })
  }
  const visible =
    filter === "all"
      ? diagnostics
      : diagnostics.filter((d) => d.diagnostic.severity === severity.indexOf(filter))
  visible.sort((a, b) => a.file.localeCompare(b.file))
  return {
    mode: stat(target).isDirectory() ? "directory" : "file",
    files,
    severity: filter,
    diagnostics: visible.slice(0, 200),
    totalDiagnostics: visible.length,
    truncated: visible.length > 200,
  }
}

function patchText(text, edits) {
  const lines = text.split("\n")
  let at = 0
  const offsets = lines.map((line) => {
    const start = at
    at += line.length + 1
    return start
  })
  const offset = ({ line, character }) => {
    check(
      Number.isSafeInteger(line) &&
        line >= 0 &&
        line < lines.length &&
        Number.isSafeInteger(character) &&
        character >= 0 &&
        character <= lines[line].replace(/\r$/, "").length,
      "Invalid LSP edit position",
    )
    return offsets[line] + character
  }
  const changes = edits
    .map(({ range, newText }) => ({ start: offset(range.start), end: offset(range.end), newText }))
    .sort((a, b) => b.start - a.start)
  let right = text.length
  for (const { start, end, newText } of changes) {
    check(start <= end && end <= right && typeof newText === "string", "Overlapping or invalid LSP edits")
    text = text.slice(0, start) + newText + text.slice(end)
    right = start
  }
  check(
    Buffer.byteLength(text) <= 4 * 1024 * 1024 && text.isWellFormed(),
    "Invalid or oversized rename result",
  )
  return text
}

function renameBaseline(root, file) {
  const hashes = new Map()
  let remaining = 64 * 1024 * 1024
  function capture(path) {
    const size = stat(inside(root, root, path, "file")).size
    if (size > 4 * 1024 * 1024 || size > remaining) return
    hashes.set(rel(root, path), digest(readFileSync(path)))
    remaining -= size
  }
  capture(file)
  for (const path of workspaceSources(root, true)) {
    if (path !== file) capture(path)
  }
  return hashes
}

function applyRename(ctx, edit, baseline) {
  check(
    edit && !edit.changeAnnotations && !(edit.changes && edit.documentChanges),
    "Expected one text-only workspace edit",
  )
  const changes =
    edit.documentChanges?.map(({ textDocument, edits }) => {
      check(
        textDocument?.uri && (!textDocument.version || textDocument.version === 1),
        "Unsupported LSP resource operation or version",
      )
      return [textDocument.uri, edits]
    }) ?? Object.entries(edit.changes ?? {})
  check(changes.length && changes.length <= 64, "Expected text edits for 1–64 files")
  const updates = new Map()
  let bytes = 0
  for (const [uri, edits] of changes) {
    const target = inside(ctx.root, ctx.root, fileURLToPath(uri), "file")
    const path = rel(ctx.root, target)
    check(
      !updates.has(path) && Array.isArray(edits) && edits.length && edits.length <= 10_000,
      "Invalid or duplicate document edits",
    )
    const size = stat(target).size
    bytes += size
    check(size <= 4 * 1024 * 1024 && bytes <= 16 * 1024 * 1024, "Rename request is too large")
    const before = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(target))
    updates.set(path, { before, after: patchText(before, edits) })
  }
  const files = [...updates.keys()]
  applyPaths(
    ctx,
    ctx.root,
    files.map((path) => ({ path })),
  )
  for (const [path, { before }] of updates) {
    check(baseline.get(path) === digest(before), "Rename target changed or was not captured. Retry.")
  }
  const written = []
  try {
    for (const [path, { before, after }] of updates) {
      const file = inside(ctx.root, ctx.root, path, "file")
      check(
        stat(file).nlink === 1 && readFileSync(file, "utf8") === before,
        "Rename target changed. Request a fresh preview.",
      )
      write(ctx.root, path, after)
      written.push(path)
    }
  } catch (error) {
    for (const path of written.reverse()) {
      const { before, after } = updates.get(path)
      const file = inside(ctx.root, ctx.root, path, "file")
      if (readFileSync(file, "utf8") === after) write(ctx.root, path, before)
    }
    throw error
  }
  return files
}

export async function language(ctx, name, args, signal, request = languageRequest) {
  const action = actions.get(name)
  check(action, "Unknown language tool")
  const timeout = AbortSignal.timeout(45_000)
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
  stop.throwIfAborted()
  const file = inside(
    ctx.root,
    ctx.root,
    string(args.filePath, "filePath"),
    action === "diagnostics" ? undefined : "file",
  )
  if (action === "diagnostics") return diagnose(ctx, file, args.severity ?? "all", stop, request)
  let baseline
  if (action === "rename") {
    string(args.newName, "newName", 1024)
    if (args.apply) {
      canEdit(ctx)
      baseline = renameBaseline(ctx.root, file)
    }
  }
  const response = await request(
    ctx.root,
    { ...args, action, file: rel(ctx.root, file), column: args.character + 1 },
    stop,
  )
  stop.throwIfAborted()
  if (action === "rename") {
    return { ...response, applied: args.apply ? applyRename(ctx, response.result, baseline) : [] }
  }
  const limit = Math.min(200, args.limit ?? 200)
  if (Array.isArray(response.result)) {
    return {
      ...response,
      result: response.result.slice(0, limit),
      total: response.result.length,
      truncated: response.result.length > limit,
    }
  }
  return response
}
