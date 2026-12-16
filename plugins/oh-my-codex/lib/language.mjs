import { spawnSync } from "node:child_process"
import { basename, delimiter, extname, isAbsolute, join, relative, sep } from "node:path"
import { existsSync, statSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { check, read, safePath } from "./storage.mjs"
import { parseConfig, profileRoot, settingsText } from "./config.mjs"
import { connect } from "./lsp-client.mjs"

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
