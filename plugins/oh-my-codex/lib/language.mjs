import { spawnSync } from "node:child_process"
import { basename, delimiter, extname, isAbsolute, join, relative, sep } from "node:path"
import { existsSync, realpathSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { check, read, parts, stat } from "./storage.mjs"
import { privatePart } from "./memory/note.mjs"
import { externalFile, inside } from "./mcp/workspace.mjs"
import { config, parseConfig, profileRoot, settingsLayers, settingsText } from "./config.mjs"
import { connect } from "./lsp-client.mjs"

function compilerFallback(root) {
  if (existsSync(join(root, "node_modules/typescript/lib/tsserver.js"))) return
  // Read only the user's fallback. Do not copy arbitrary server commands,
  // plugins or a workspace's executable paths into initializationOptions.
  try {
    const raw = settingsText(profileRoot(), "oh-my-codex")
    if (!raw) return
    const file = settingsLayers(parseConfig(raw))
      .map((layer) => layer?.lsp?.typescript?.initialization?.tsserver?.fallbackPath)
      .findLast((path) => path !== undefined)
    if (
      typeof file === "string" &&
      isAbsolute(file) &&
      basename(file) === "tsserver.js" &&
      externalFile(root, file)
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

export function sourceFile(root, path) {
  const file = inside(root, root, path, "file")
  check(stat(file).nlink === 1, "Cannot check linked files")
  check(
    !parts(relative(root, realpathSync(file))).some((part) => privatePart.test(part)),
    "Private workspace file",
  )
  return file
}

function serverEnv(root) {
  // Use host-installed executables only. A server may itself load a project
  // compiler or configuration, so these tools require a trusted project.
  const dirs = (process.env.PATH ?? "").split(delimiter).filter((dir) => {
    if (!isAbsolute(dir)) return false
    try {
      const path = relative(root, realpathSync(dir))
      return path === ".." || path.startsWith(".." + sep) || isAbsolute(path)
    } catch {
      return false
    }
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

function program(root, env, name) {
  const file = process.platform === "win32" ? name + ".exe" : name
  return env.PATH.split(delimiter)
    .map((dir) => join(dir, file))
    .find((path) => externalFile(root, path))
}

export function languageSettings(root, action, home) {
  const settings = config(root, home)
  check(
    settings.lsp && (action !== "diagnostics" || settings.diagnostics),
    "Language tool disabled in Oh My Codex settings",
  )
  return settings
}

const coordinate = (value) => Number.isInteger(value) && value >= 0 && value <= 2_147_483_647
const position = (point) => coordinate(point?.line) && coordinate(point.character)
function range(value) {
  const { start, end } = value ?? {}
  return (
    position(start) &&
    position(end) &&
    (start.line < end.line || (start.line === end.line && start.character <= end.character))
  )
}
const uri = (value) => typeof value === "string" && URL.canParse(value)
const location = (value) => uri(value?.uri) && range(value.range)
function symbol(value, workspace) {
  if (typeof value?.name !== "string" || !Number.isInteger(value.kind) || value.kind < 1 || value.kind > 26) {
    return false
  }
  if (value.location) {
    return (
      location(value.location) || (workspace && uri(value.location.uri) && value.location.range === undefined)
    )
  }
  return (
    !workspace &&
    range(value.range) &&
    range(value.selectionRange) &&
    (value.children === undefined ||
      (Array.isArray(value.children) && value.children.every((child) => symbol(child, false))))
  )
}

function validReply(action, result, scope) {
  if (result === null) return true
  switch (action) {
    case "references":
      return Array.isArray(result) && result.every(location)
    case "definition":
      return (
        location(result) ||
        (Array.isArray(result) &&
          result.every(
            (item) =>
              location(item) ||
              (uri(item?.targetUri) && range(item.targetRange) && range(item.targetSelectionRange)),
          ))
      )
    case "symbols":
      return Array.isArray(result) && result.every((item) => symbol(item, scope === "workspace"))
    case "prepareRename":
      return (
        range(result) ||
        (range(result?.range) && typeof result.placeholder === "string") ||
        result?.defaultBehavior === true
      )
    case "rename":
      return (
        Array.isArray(result?.documentChanges) ||
        (result?.changes && typeof result.changes === "object" && !Array.isArray(result.changes))
      )
    default:
      return result?.contents !== undefined && (result.range === undefined || range(result.range))
  }
}

async function openServer(root, command, signal) {
  const rootUri = pathToFileURL(root).href
  const env = serverEnv(root)
  let initializationOptions
  if (command === ts) {
    env.npm_config_offline = "true"
    initializationOptions = { ...compilerFallback(root), disableAutomaticTypingAcquisition: true }
  }
  let executable = command
  if (
    command === ts &&
    !initializationOptions.tsserver &&
    !existsSync(join(root, "node_modules/typescript/lib/tsserver.js"))
  ) {
    const compiler = program(root, env, "tsc")
    const version =
      compiler &&
      spawnSync(compiler, ["--version"], {
        env,
        cwd: root,
        timeout: 2500,
        killSignal: "SIGKILL",
        encoding: "utf8",
        maxBuffer: 4096,
      })
    if (version?.status === 0 && Number(version.stdout.match(/^Version (\d+)\./)?.[1]) >= 7) {
      executable = ["tsc", "--lsp", "--stdio"]
      // The native server reads userPreferences and spells this option differently.
      initializationOptions = {
        enableTelemetry: false,
        userPreferences: { disableAutomaticTypeAcquisition: true },
      }
    }
  }
  const [name, ...args] = executable
  const binary = program(root, env, name)
  check(binary, "ENOENT: " + name + " unavailable on external PATH. Use approved project tooling.")
  signal.throwIfAborted()
  const client = connect(root, [binary, ...args], signal, env)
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
    check(
      capabilities && typeof capabilities === "object" && !Array.isArray(capabilities),
      "Invalid language server capabilities",
    )
    client.send({ method: "initialized", params: {} })
    return { client, name, capabilities }
  } catch (error) {
    await client.stop()
    throw error
  }
}

const methods = ["diagnostics", "definition", "references", "hover", "symbols", "prepareRename", "rename"]
export async function languageRequest(
  root,
  { action, file, line, column, newName, includeDeclaration = true, scope, query },
  signal = AbortSignal.timeout(45_000),
  settings,
  clients,
) {
  if (!settings) languageSettings(root, action)
  check(
    methods.includes(action) && file,
    `Usage: node lsp.mjs ${methods.join("|")} <file> [line column [newName]]`,
  )
  const target = sourceFile(root, file)
  const text = read(root, file, 4 * 1024 * 1024)
  check(text !== null, "File does not exist")
  check(supports(file), "No bundled mapping for this language. Use the project's own tooling.")
  const [languageId, command] = servers[extname(file).slice(1)]
  const uri = pathToFileURL(target).href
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
  // One initialization per server command in a single directory request.
  const connection = clients?.get(command) ?? openServer(root, command, signal)
  clients?.set(command, connection)
  const { client, name, capabilities } = await connection
  try {
    signal.throwIfAborted()
    client.send({
      method: "textDocument/didOpen",
      params: { textDocument: { uri, languageId, text, version: 1 } },
    })
    const method = action === "symbols" ? "documentSymbol" : action
    const result =
      action === "diagnostics"
        ? capabilities.diagnosticProvider
          ? await client.request("textDocument/diagnostic", params)
          : await client.published(uri)
        : action === "symbols" && scope === "workspace"
          ? await client.request("workspace/symbol", { query })
          : await client.request("textDocument/" + method, params)
    check(
      text === read(root, file, 4 * 1024 * 1024),
      "The source changed while the language server was running. Retry.",
    )
    const response = { server: name, action, file, result }
    if (action === "diagnostics") {
      if (capabilities.diagnosticProvider) {
        check(result?.kind === "full", "Incomplete diagnostic response")
        response.result = result.items
      } else response.incomplete = true
      check(
        Array.isArray(response.result) &&
          response.result.every(
            (d) =>
              typeof d?.message === "string" &&
              range(d.range) &&
              (d.severity === undefined || [1, 2, 3, 4].includes(d.severity)),
          ),
        "Invalid diagnostic response",
      )
    } else {
      check(validReply(action, result, scope), "Invalid language server response")
    }
    return response
  } finally {
    if (!clients) await client.stop()
  }
}
