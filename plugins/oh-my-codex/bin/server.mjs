import { createInterface } from "node:readline"
import { sessionContext } from "../lib/storage.mjs"
import { invoke, tools } from "../lib/tools.mjs"
import { readFileSync } from "node:fs"

const manifest = JSON.parse(readFileSync(new URL("../plugin.json", import.meta.url), "utf8"))
const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
async function call(params) {
  try {
    // The host supplies threadId in request metadata. Never use a caller's
    // arguments, server cwd (the plugin cache), or another thread as fallback.
    let ctx
    try { ctx = sessionContext(process.env.PLUGIN_DATA, params._meta?.threadId) }
    catch (error) { if (params.name !== "omo_role") throw error }
    const result = await invoke(ctx, params.name, params.arguments ?? {})
    return { content: [{ type: "text", text: JSON.stringify(result) }] }
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: e.message }] }
  }
}

async function handle({ jsonrpc, id, method, params = {} }) {
  if (jsonrpc !== "2.0" || typeof method !== "string") {
    return { id: null, error: { code: -32600, message: "Invalid request" } }
  }
  if (id === undefined) return
  switch (method) {
    case "initialize":
      return { id, result: {
        protocolVersion: versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0],
        capabilities: { tools: {} }, serverInfo: { name: manifest.name, version: manifest.version },
      } }
    case "ping": return { id, result: {} }
    case "resources/list": return { id, result: { resources: [] } }
    case "resources/templates/list": return { id, result: { resourceTemplates: [] } }
    case "tools/list": return { id, result: { tools } }
    case "tools/call": return { id, result: await call(params) }
    default: return { id, error: { code: -32601, message: "Method not found" } }
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let response
  try { response = await handle(JSON.parse(line)) }
  catch { response = { id: null, error: { code: -32700, message: "Parse error" } } }
  if (response) console.log(JSON.stringify({ jsonrpc: "2.0", ...response }))
}
