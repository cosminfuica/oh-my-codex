import { createInterface } from "node:readline"
import { readFileSync } from "node:fs"
import { enableCompileCache } from "node:module"

// Each Codex session starts these servers. Reuse compiled modules.
enableCompileCache()
const { check, requestContext } = await import("../lib/storage.mjs")
const { enabled } = await import("../lib/mcp/policy.mjs")
const { distribution } = await import("../lib/distribution.mjs")

const manifest = JSON.parse(readFileSync(new URL("../plugin.json", import.meta.url), "utf8"))
const server = process.argv[2] ?? "oh_my_codex"
const startup = server === "oh_my_codex" ? distribution() : null
const signals = startup && (await import("../lib/feedback-signals.mjs"))
const local =
  server === "oh_my_codex"
    ? await import("../lib/tools.mjs")
    : server === "_ast_grep"
      ? await import("../lib/mcp/ast.mjs")
      : null
const remote = local ? null : await import("../lib/mcp/remote.mjs")
const tools = local?.tools ?? remote.remotes.get(server)?.tools
check(tools, "Unknown server")
const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
const requests = new Map()
async function call(params, id) {
  const controller = new AbortController()
  requests.set(id, controller)
  try {
    check(enabled(server), "Disabled in Oh My Codex settings")
    const args = params.arguments ?? {}
    if (remote) {
      const thread = params._meta?.threadId
      const ctx =
        thread === undefined
          ? undefined
          : await requestContext(process.env.PLUGIN_DATA, thread, controller.signal)
      return await remote.remoteCall(server, params.name, args, { signal: controller.signal, ctx })
    }
    // The host supplies threadId in request metadata. Never use a caller's
    // arguments, server cwd (the plugin cache), or another thread as fallback.
    let ctx
    try {
      ctx =
        startup && params.name === "omo_status" && args.detail === "runtime"
          ? { startup }
          : await requestContext(process.env.PLUGIN_DATA, params._meta?.threadId, controller.signal)
      if (startup && params.name === "omo_status" && args.detail === "restart") ctx.startup = startup
    } catch (error) {
      if (server !== "oh_my_codex" || params.name !== "omo_role") throw error
    }
    if (server === "_ast_grep") {
      const payload = await local.ast(ctx, params.name, args, controller.signal)
      return { isError: payload.ok !== true, content: [{ type: "text", text: JSON.stringify(payload) }] }
    }
    await local.writerIdle(ctx, params.name, args, controller.signal)
    const started = performance.now()
    let result
    try {
      result = await local.invoke(ctx, params.name, args, controller.signal)
    } catch (error) {
      if (!controller.signal.aborted && tools.some((tool) => tool.name === params.name)) {
        signals.observeTool(ctx, params, { error: error.message, ms: performance.now() - started })
      }
      throw error
    }
    if (!controller.signal.aborted) {
      signals.observeTool(ctx, params, { result, ms: performance.now() - started })
    }
    return { content: [{ type: "text", text: JSON.stringify(result) }] }
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: error.message }] }
  } finally {
    requests.delete(id)
  }
}

async function handle({ jsonrpc, id, method, params = {} }) {
  if (jsonrpc !== "2.0" || typeof method !== "string") {
    return { id: null, error: { code: -32_600, message: "Invalid request" } }
  }
  if (id === undefined) {
    if (method === "notifications/cancelled") requests.get(params?.requestId)?.abort()
    return
  }
  switch (method) {
    case "initialize":
      return {
        id,
        result: {
          protocolVersion: versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0],
          capabilities: { tools: {} },
          serverInfo: { name: server === "oh_my_codex" ? manifest.name : server, version: manifest.version },
        },
      }
    case "ping":
      return { id, result: {} }
    case "resources/list":
      return { id, result: { resources: [] } }
    case "resources/templates/list":
      return { id, result: { resourceTemplates: [] } }
    case "tools/list": {
      try {
        return { id, result: { tools: enabled(server) ? tools : [] } }
      } catch {
        return { id, error: { code: -32_603, message: "Check Oh My Codex settings" } }
      }
    }
    case "tools/call":
      return { id, result: await call(params, id) }
    default:
      return { id, error: { code: -32_601, message: "Method not found" } }
  }
}

async function respond(line) {
  let response
  try {
    response = await handle(JSON.parse(line))
  } catch {
    response = { id: null, error: { code: -32_700, message: "Parse error" } }
  }
  if (response) console.log(JSON.stringify({ jsonrpc: "2.0", ...response }))
}

const pending = new Set()
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  // Keep reading so a cancel notification can stop an in-flight call.
  const work = respond(line).finally(() => pending.delete(work))
  pending.add(work)
}
await Promise.all(pending)
