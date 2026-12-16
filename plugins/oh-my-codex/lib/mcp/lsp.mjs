import { languageRequest } from "../language.mjs"
import { check, json, locked, sessionFile, stat, string, write } from "../storage.mjs"
import { observe } from "../receipts.mjs"
import { applyRename, captureMissing, rel, renameBaseline, sources } from "./lsp-files.mjs"
import { canEdit, inside } from "./workspace.mjs"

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
  const ask = async () => {
    const reply = await request(
      ctx.root,
      { ...args, action, file: rel(ctx.root, file), column: args.character + 1 },
      stop,
    )
    stop.throwIfAborted()
    return reply
  }
  let response = await ask()
  if (action === "rename") {
    if (args.apply && captureMissing(ctx, response.result, baseline)) response = await ask()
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
