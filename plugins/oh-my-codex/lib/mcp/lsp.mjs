import { languageRequest, languageSettings } from "../language.mjs"
import { check, locked, sessionFile, stat, string, write } from "../storage.mjs"
import { observe } from "../receipts.mjs"
import { applyRename, captureMissing, rel, renameBaseline, sources } from "./lsp-files.mjs"
import { canEdit, canRun, inside } from "./workspace.mjs"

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
    "Inspect one file or 32 supported files per page. Continue with nextCursor as cursor and revision until no nextCursor remains. Partial pages cannot certify a clean check.",
    {
      filePath,
      severity: { type: "string", enum: severity },
      cursor: { type: "integer", minimum: 1 },
      revision: { type: "string" },
    },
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
    "Preview a rename. After checking references and scope repeat the same preview request this turn with apply:true for an authorized text-only workspace rename.",
    { ...point, newName: { type: "string" }, apply: { type: "boolean", default: false } },
    [...Object.keys(point), "newName"],
  ),
]

async function diagnose(ctx, target, args, signal, request, settings) {
  const { severity: filter = "all", cursor = 0 } = args
  const { files: all, revision, excluded } = sources(ctx.root, target, filter)
  check(!cursor || args.revision, "Supply the revision with the cursor")
  check(
    args.revision === undefined || args.revision === revision,
    "Diagnostic sources or filter changed. Restart from the first page.",
  )
  check(cursor < all.length && cursor % 32 === 0, "Invalid diagnostic cursor")
  const files = all.slice(cursor, cursor + 32)
  const next = cursor + files.length
  const diagnostics = []
  const severities = new Set()
  let totalDiagnostics = 0,
    errorCount = 0
  const initial = canRun(ctx)
  let incomplete = excluded.total > 0 || files.length !== all.length || filter !== "all"
  const clients = new Map()
  const run = async (file) => {
    const reply = await request(ctx.root, { file, action: "diagnostics" }, signal, settings, clients)
    check(Array.isArray(reply.result), "Missing language server diagnostics")
    if (reply.incomplete) incomplete = true
    return { file, items: reply.result }
  }
  try {
    for (let i = 0; i < files.length; i += 3) {
      signal.throwIfAborted()
      canRun(ctx)
      const batch = await Promise.allSettled(files.slice(i, i + 3).map(run))
      for (const result of batch) {
        if (result.status === "rejected") throw result.reason
        const { file, items } = result.value
        for (const diagnostic of items) {
          severities.add(diagnostic.severity)
          if (diagnostic.severity === 1) errorCount++
          if (filter !== "all" && diagnostic.severity !== severity.indexOf(filter)) continue
          if (++totalDiagnostics <= 200) diagnostics.push({ file, diagnostic })
        }
      }
    }
  } finally {
    const sessions = await Promise.allSettled(clients.values())
    await Promise.all(sessions.map((s) => s.status === "fulfilled" && s.value.client.stop()))
  }
  signal.throwIfAborted()
  check(
    revision === sources(ctx.root, target, filter).revision,
    "Diagnostic sources changed. Restart from the first page.",
  )
  const truncated = totalDiagnostics > diagnostics.length
  incomplete ||= truncated
  // Only a full, unfiltered report can pass. Retain every error even on partial pages.
  if (initial && !ctx.child && settings.checks && ctx.turn) {
    const file = sessionFile(ctx.session)
    locked(ctx.data, file + ".lock", () => {
      const state = canRun(ctx)
      if (state.timeline?.edits.at(-1)?.at !== initial.timeline?.edits.at(-1)?.at) return
      observe(ctx, state, {
        tool_name: "lsp_diagnostics",
        tool_response: [...severities],
        incomplete,
      })
      write(ctx.data, file, state)
    })
  }
  return {
    mode: stat(target).isDirectory() ? "directory" : "file",
    files,
    totalFiles: all.length,
    ...(excluded.total && { excluded }),
    revision,
    ...(next < all.length && { nextCursor: next }),
    complete: !incomplete,
    severity: filter,
    diagnostics,
    totalDiagnostics,
    errorCount,
    truncated,
  }
}

export async function language(ctx, name, args, signal, request = languageRequest) {
  const action = actions.get(name)
  check(action, "Unknown language tool")
  const timeout = AbortSignal.timeout(45_000)
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
  stop.throwIfAborted()
  canRun(ctx)
  const settings = languageSettings(ctx.root, action, ctx.home)
  const file = inside(
    ctx.root,
    ctx.root,
    string(args.filePath, "filePath"),
    action === "diagnostics" ? undefined : "file",
  )
  if (action === "diagnostics") return diagnose(ctx, file, args, stop, request, settings)
  let baseline
  if (action === "rename") {
    string(args.newName, "newName", 1024)
    if (args.apply) check(canEdit(ctx).renamePreview, "Request a rename preview before applying.")
    baseline = renameBaseline(ctx.root, file)
  }
  const ask = async () => {
    canRun(ctx)
    const reply = await request(
      ctx.root,
      { ...args, action, file: rel(ctx.root, file), column: args.character + 1 },
      stop,
      settings,
    )
    stop.throwIfAborted()
    return reply
  }
  let response = await ask()
  if (action === "rename") {
    if (!args.apply && response.result === null) return { ...response, applied: [] }
    if (captureMissing(ctx, response.result, baseline)) response = await ask()
    return { ...response, applied: applyRename(ctx, response.result, baseline, args) }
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
