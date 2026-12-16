import { spawn, spawnSync } from "node:child_process"
import { basename, delimiter, extname, isAbsolute, join, relative, sep } from "node:path"
import { existsSync, statSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { check, read, safePath } from "./storage.mjs"
import { parseConfig, profileRoot, settingsText } from "./config.mjs"

function compilerFallback(root) {
  if (existsSync(join(root, "node_modules/typescript/lib/tsserver.js"))) return
  // Read only the user's fallback. Do not copy arbitrary server commands,
  // plugins or a workspace's executable paths into initializationOptions.
  try {
    const raw = settingsText(profileRoot(), "oh-my-codex")
    if (!raw) return
    const file = parseConfig(raw)?.lsp?.typescript?.initialization?.tsserver?.fallbackPath
    if (
      typeof file === "string" &&
      isAbsolute(file) &&
      basename(file) === "tsserver.js" &&
      statSync(file).isFile()
    ) {
      return { tsserver: { fallbackPath: file } }
    }
  } catch {
    /* Missing or stale compiler fallback. Let the server resolve it. */
  }
}

const ts = ["typescript-language-server", "--stdio"]
const clang = ["clangd", "--background-index=false", "--enable-config=false"]
const servers = {
  ts: ["typescript", ts],
  tsx: ["typescriptreact", ts],
  mts: ["typescript", ts],
  cts: ["typescript", ts],
  js: ["javascript", ts],
  jsx: ["javascriptreact", ts],
  mjs: ["javascript", ts],
  cjs: ["javascript", ts],
  py: [
    "python",
    [
      process.env.OH_MY_CODEX_PYRIGHT === "pyright" ? "pyright-langserver" : "basedpyright-langserver",
      "--stdio",
    ],
  ],
  go: ["go", ["gopls"]],
  rs: ["rust", ["rust-analyzer"]],
  c: ["c", clang],
  h: ["c", clang],
  cpp: ["cpp", clang],
  hpp: ["cpp", clang],
  swift: ["swift", ["sourcekit-lsp"]],
}

export const supports = (file) => Object.hasOwn(servers, extname(file).slice(1))

function serverEnv(root) {
  // Use host-installed executables only. A server may itself load a project
  // compiler or configuration, so these tools require a trusted project.
  const dirs = (process.env.PATH ?? "").split(delimiter).filter((dir) => {
    if (!isAbsolute(dir)) return false
    const path = relative(root, dir)
    return path === ".." || path.startsWith(".." + sep) || isAbsolute(path)
  })
  check(dirs.length, "ENOENT: no external language server on PATH")
  const env = { PATH: dirs.join(delimiter) }
  for (const key of [
    "HOME",
    "USERPROFILE",
    "SystemRoot",
    "LANG",
    "LC_ALL",
    "TMPDIR",
    "TEMP",
    "TMP",
    "XDG_CACHE_HOME",
    "GOROOT",
    "GOPATH",
    "CARGO_HOME",
    "RUSTUP_HOME",
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

function connect(root, [command, ...args], signal, env) {
  const child = spawn(command, args, { cwd: root, env, signal, stdio: ["pipe", "pipe", "pipe"] })
  let buffer = Buffer.alloc(0),
    serial = 0,
    closed,
    stderr = ""
  const pending = new Map(),
    diagnostics = new Map()
  function finish(error) {
    closed = error
    for (const { reject } of pending.values()) reject(error)
    pending.clear()
  }
  child.on("error", finish)
  child.stdin.on("error", finish)
  child.stdout.on("error", finish)
  child.stderr.on("error", finish)
  child.stderr.on("data", (data) => {
    stderr = (stderr + data.toString()).slice(-800)
  })
  child.once("exit", (code) => finish(new Error(`${command} exited (${code}) ${stderr}`)))
  function send(obj) {
    if (closed) throw closed
    const body = JSON.stringify({ jsonrpc: "2.0", ...obj })
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
  }
  function receive({ id, method, params, error, result }) {
    if (method === "textDocument/publishDiagnostics") {
      diagnostics.set(params.uri, { at: Date.now(), items: params.diagnostics })
    } else if (method && id !== undefined) {
      // No server-initiated writes or command execution.
      if (method === "workspace/applyEdit") send({ id, result: { applied: false } })
      else if (method === "workspace/configuration") send({ id, result: params.items.map(() => null) })
      else if (
        [
          "client/registerCapability",
          "client/unregisterCapability",
          "window/workDoneProgress/create",
        ].includes(method)
      ) {
        send({ id, result: null })
      } else send({ id, error: { code: -32_601, message: "Unsupported method" } })
    } else if (pending.has(id)) {
      const pair = pending.get(id)
      pending.delete(id)
      if (error) pair.reject(new Error(error.message))
      else pair.resolve(result)
    }
  }
  child.stdout.on("data", (chunk) => {
    try {
      buffer = Buffer.concat([buffer, chunk])
      while (true) {
        const end = buffer.indexOf("\r\n\r\n")
        if (end < 0) {
          check(buffer.length < 65_536, "LSP header too large")
          return
        }
        const length = Number(buffer.toString("ascii", 0, end).match(/Content-Length:\s*(\d+)/i)?.[1])
        check(Number.isSafeInteger(length) && length <= 32 * 1024 * 1024, "Invalid LSP response size")
        if (buffer.length < end + 4 + length) return
        receive(JSON.parse(buffer.toString("utf8", end + 4, end + 4 + length)))
        buffer = buffer.subarray(end + 4 + length)
      }
    } catch (error) {
      finish(error)
    }
  })
  function request(method, params, timeout = 15_000) {
    const id = ++serial
    let timer
    return new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out waiting for ${method}`)), timeout)
      pending.set(id, { resolve, reject })
      send({ id, method, params })
    }).finally(() => {
      clearTimeout(timer)
      pending.delete(id)
    })
  }
  async function published(uri) {
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (closed) throw closed
      const value = diagnostics.get(uri)
      if (value && Date.now() - value.at >= 500) return value.items
      await delay(50)
    }
    throw new Error("No diagnostic report received. Run the project's compiler to verify this file.")
  }
  async function stop() {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
    // Transport errors (including AbortError) do not mean the child exited.
    const exited = new Promise((resolve) => {
      child.once("exit", resolve)
    })
    if (closed) child.kill()
    else {
      try {
        await request("shutdown", null, 1000)
        send({ method: "exit" })
      } catch {
        child.kill()
      }
    }
    child.stdin.end()
    const kill = setTimeout(() => child.kill("SIGKILL"), 1500)
    await exited
    clearTimeout(kill)
  }
  return { send, request, published, stop, command }
}

const methods = ["diagnostics", "definition", "references", "hover", "symbols", "prepareRename", "rename"]
export async function languageRequest(
  root,
  { action, file, line, column, newName, includeDeclaration = true, scope, query },
  signal,
) {
  check(
    methods.includes(action) && file,
    `Usage: node lsp.mjs ${methods.join("|")} <file> [line column [newName]]`,
  )
  const text = read(root, file, 4 * 1024 * 1024)
  check(text !== null, "File does not exist")
  check(supports(file), "No bundled mapping for this language. Use the project's own tooling.")
  const [languageId, command] = servers[extname(file).slice(1)]
  const rootUri = pathToFileURL(root).href
  const uri = pathToFileURL(safePath(root, file)).href
  const params = { textDocument: { uri } }
  if (!["diagnostics", "symbols"].includes(action)) {
    const position = { line: Number(line) - 1, character: Number(column) - 1 }
    const row = text.split(/\r?\n/)[position.line]
    check(
      Number.isInteger(position.line) &&
        Number.isInteger(position.character) &&
        row !== undefined &&
        position.character >= 0 &&
        position.character <= row.length,
      "Supply valid one-based line and UTF-16 column",
    )
    params.position = position
  }
  if (action === "references") params.context = { includeDeclaration }
  if (action === "rename") {
    check(newName, "Supply the new name for a preview")
    params.newName = newName
  }
  if (action === "symbols" && scope === "workspace") check(query?.trim(), "Supply a workspace symbol query")
  const env = serverEnv(root)
  const initializationOptions = command === ts ? compilerFallback(root) : undefined
  let executable = command
  if (
    command === ts &&
    !initializationOptions &&
    !existsSync(join(root, "node_modules/typescript/lib/tsserver.js"))
  ) {
    const version = spawnSync("tsc", ["--version"], {
      env,
      cwd: root,
      timeout: 2500,
      encoding: "utf8",
      maxBuffer: 4096,
    })
    if (version.status === 0 && Number(version.stdout.match(/^Version (\d+)\./)?.[1]) >= 7) {
      executable = ["tsc", "--lsp", "--stdio"]
    }
  }
  const client = connect(root, executable, signal, env)
  try {
    const { capabilities } = await client.request("initialize", {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: "project" }],
      initializationOptions,
      capabilities: {
        textDocument: {
          rename: { prepareSupport: true },
          diagnostic: {},
          publishDiagnostics: {},
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
        },
      },
    })
    client.send({ method: "initialized", params: {} })
    client.send({
      method: "textDocument/didOpen",
      params: { textDocument: { uri, languageId, text, version: 1 } },
    })
    const method = action === "symbols" ? "documentSymbol" : action
    const result =
      action === "diagnostics"
        ? capabilities.diagnosticProvider
          ? (await client.request("textDocument/diagnostic", params)).items
          : await client.published(uri)
        : action === "symbols" && scope === "workspace"
          ? await client.request("workspace/symbol", { query })
          : await client.request("textDocument/" + method, params)
    check(
      text === read(root, file, 4 * 1024 * 1024),
      "The source changed while the language server was running. Retry.",
    )
    if (action === "diagnostics") check(Array.isArray(result), "Incomplete diagnostic response")
    return { server: client.command, action, file, result }
  } finally {
    await client.stop()
  }
}
