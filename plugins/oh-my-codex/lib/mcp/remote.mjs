import { readFileSync } from "node:fs"
import { config } from "../config.mjs"
import { check } from "../storage.mjs"
import { canRun } from "./workspace.mjs"
const { version } = JSON.parse(readFileSync(new URL("../../plugin.json", import.meta.url), "utf8"))

const str = (description) => ({ type: "string", description })
const flag = (description) => ({ type: "boolean", description, default: false })
const tool = (name, description, properties, required) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
})

// Keep the catalog local. Listing, initializing, and validating tools must
// work offline. No upstream instructions, credentials or URLs come from a caller.
export const remotes = new Map([
  [
    "context7",
    {
      url: "https://mcp.context7.com/mcp",
      tools: [
        tool(
          "resolve-library-id",
          "Resolve a public library name to a Context7 ID before looking up documentation. Sends the query and library name to Context7. Exclude secrets and private code.",
          {
            query: str("Public documentation question"),
            libraryName: str("Package or library name"),
          },
          ["query", "libraryName"],
        ),
        tool(
          "query-docs",
          "Look up library documentation and examples on Context7. Use a resolved library ID. Submit only public queries.",
          {
            libraryId: str("Context7 ID such as /facebook/react"),
            query: str("Question to research"),
            language: str("Documentation language"),
            version: str("Library version"),
          },
          ["libraryId", "query"],
        ),
      ],
    },
  ],
  [
    "grep_app",
    {
      url: "https://mcp.grep.app",
      tools: [
        tool(
          "searchGitHub",
          "Search public GitHub code on grep.app for a literal code fragment or regular expression. Use a public query. Do not send secrets or proprietary source.",
          {
            query: str("Literal code or a regular expression when useRegexp is true"),
            matchCase: flag("Respect case"),
            matchWholeWords: flag("Match entire words"),
            useRegexp: flag("Interpret query as a regular expression"),
            repo: str("Filter by repository"),
            path: str("Filter by path"),
            language: { type: "array", items: { type: "string" }, description: "Filter by languages" },
          },
          ["query"],
        ),
      ],
    },
  ],
])

const validString = (value) =>
  typeof value === "string" && value.trim().length && value.length <= 16_384 && !value.includes("\0")

function validate(remote, name, args) {
  const spec = remote.tools.find((tool) => tool.name === name)
  check(spec, "Unknown remote tool")
  check(args && typeof args === "object" && !Array.isArray(args), "Expected tool arguments")
  const { properties, required } = spec.inputSchema
  for (const key of required) check(Object.hasOwn(args, key), "Missing " + key)
  for (const [key, value] of Object.entries(args)) {
    check(Object.hasOwn(properties, key), "Unknown remote argument")
    const { type } = properties[key]
    check(
      type === "string"
        ? validString(value)
        : type === "array"
          ? Array.isArray(value) && value.length <= 64 && value.every(validString)
          : typeof value === type,
      "Invalid " + key,
    )
  }
  check(Buffer.byteLength(JSON.stringify(args)) <= 65_536, "Query too large")
}

const versions = ["2025-11-25", "2025-06-18", "2025-03-26"]
const maxBytes = 4 * 1024 * 1024
function parse(text) {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error("Invalid JSON from MCP service")
  }
}

function event(text, id) {
  const data = text
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n")
  if (!data) return
  const message = parse(data)
  if (message?.id === id && !message.method) return message
}

// Streamable HTTP allows progress events before the matching response. End
// the read on that event even if the server leaves the connection open.
async function responseMessage(response, id, deadline) {
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()
  check(type === "application/json" || type === "text/event-stream", "Unsupported MCP response type")
  check(response.body, "Missing MCP response")
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let size = 0,
    pending = ""
  const reader = response.body.getReader()
  const cancel = () => reader.cancel().catch(() => {})
  deadline.addEventListener("abort", cancel, { once: true })
  try {
    while (true) {
      const { value: chunk, done } = await reader.read().catch(() => {
        throw new Error(
          deadline.aborted ? "MCP request cancelled or timed out" : "MCP response stream failed",
        )
      })
      check(!deadline.aborted, "MCP request cancelled or timed out")
      if (done) break
      size += chunk.length
      check(size <= maxBytes, "MCP response too large")
      pending += decoder.decode(chunk, { stream: true })
      if (type === "text/event-stream") {
        const blocks = pending.split(/\r?\n\r?\n/)
        pending = blocks.pop()
        for (const block of blocks) {
          const message = event(block, id)
          if (message) return message
        }
      }
    }
    pending += decoder.decode()
    return type === "application/json" ? parse(pending) : event(pending, id)
  } finally {
    deadline.removeEventListener("abort", cancel)
    reader.releaseLock()
  }
}

function contextKey(env) {
  const key = env.CONTEXT7_API_KEY?.trim()
  const value = key
    ?.toLowerCase()
    .replaceAll(/[<>"'`]/g, "")
    .replaceAll(/[\s_-]+/g, " ")
  if (!value || value === "your api key") return
  check(!/[\s\u0000-\u001f\u007f]/.test(key), "Invalid Context7 key")
  return key
}

async function request(
  server,
  method,
  params,
  { fetch: send = globalThis.fetch, env = process.env, signal, ctx } = {},
) {
  const { url } = remotes.get(server)
  const timeout = AbortSignal.timeout(45_000)
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" }
  const secret = server === "context7" ? contextKey(env) : undefined
  if (secret) headers.authorization = "Bearer " + secret
  const rpc = async (method, params, id) => {
    if (ctx) {
      canRun(ctx)
      check(config(ctx.root, ctx.home, ctx.model).remote, "Disabled in Oh My Codex settings")
    }
    let response
    try {
      deadline.throwIfAborted()
      response = await send(url, {
        method: "POST",
        headers: { ...headers },
        redirect: "error",
        credentials: "omit",
        signal: deadline,
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      })
    } catch {
      throw new Error(server + (deadline.aborted ? " request cancelled or timed out" : " connection failed"))
    }
    try {
      check(response.ok, server + " HTTP " + response.status)
      if (id === undefined) return
      if (method === "initialize") {
        const session = response.headers.get("mcp-session-id")
        if (session) {
          check(/^[\u0021-\u007e]{1,2048}$/.test(session), "Invalid MCP session")
          headers["mcp-session-id"] = session
        }
      }
      check(!deadline.aborted, server + " request cancelled or timed out")
      const message = await responseMessage(response, id, deadline)
      check(
        message?.jsonrpc === "2.0" && message.id === id && !Object.hasOwn(message, "method"),
        "Unexpected MCP response",
      )
      check(
        !Object.hasOwn(message, "error") &&
          message.result &&
          typeof message.result === "object" &&
          !Array.isArray(message.result),
        server + " rejected " + method,
      )
      return message.result
    } finally {
      await response.body?.cancel().catch(() => {})
    }
  }
  try {
    const info = await rpc(
      "initialize",
      { protocolVersion: versions[0], capabilities: {}, clientInfo: { name: "oh-my-codex", version } },
      1,
    )
    check(versions.includes(info.protocolVersion), "Unsupported MCP protocol version")
    headers["mcp-protocol-version"] = info.protocolVersion
    await rpc("notifications/initialized", {})
    const result = await rpc(method, params, 2)
    if (method === "tools/list") {
      check(
        Array.isArray(result.tools) &&
          result.tools.every((tool) => validString(tool?.name) && tool.inputSchema?.type === "object"),
        "Invalid MCP catalog",
      )
      return result.tools
    }
    check(result.isError === undefined || typeof result.isError === "boolean", "Invalid MCP error flag")
    check(Array.isArray(result.content), "Missing MCP result content")
    check(
      result.content.every(
        (item) => validString(item?.type) && (item.type !== "text" || typeof item.text === "string"),
      ),
      "Invalid MCP result content",
    )
    const content = result.content
      .filter((item) => item.type === "text")
      .map(({ text }) => ({ type: "text", text: secret ? text.replaceAll(secret, "[redacted]") : text }))
    check(
      content.some((item) => item.text.trim()),
      "No text result from " + server,
    )
    return { content, isError: result.isError === true }
  } finally {
    if (headers["mcp-session-id"]) {
      try {
        const result = await send(url, {
          method: "DELETE",
          headers: { ...headers },
          redirect: "error",
          credentials: "omit",
          signal: AbortSignal.timeout(3000),
        })
        await result.body?.cancel()
      } catch {
        /* The service may not support closing sessions. */
      }
    }
  }
}

export function remoteCall(server, name, args, options) {
  check(remotes.has(server), "Unknown MCP server")
  validate(remotes.get(server), name, args)
  return request(server, "tools/call", { name, arguments: args }, options)
}

// Maintainer-only comparison. Never called by the stdio discovery path.
export function liveCatalog(server, options) {
  check(remotes.has(server), "Unknown MCP server")
  return request(server, "tools/list", {}, options)
}
