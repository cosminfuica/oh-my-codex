// Read the Codex catalogs without starting a thread, calling a model or
// writing trust. Optional --runtime asks Codex to initialize our servers.
import { spawn } from "node:child_process"
import { once } from "node:events"
import { lstatSync, readFileSync, readdirSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { createInterface } from "node:readline"

const cwd = resolve(import.meta.dirname, "..")
const name = "oh-my-codex",
  id = name + "@" + name
const source = join(cwd, "plugins", name)
const marketplacePath = join(cwd, ".agents/plugins/marketplace.json")
const expected = (path) => JSON.parse(readFileSync(join(source, path), "utf8"))
const codex = spawn("codex", ["app-server", "--stdio"], { cwd, stdio: ["pipe", "pipe", "ignore"] })
const pending = new Map()
let index = 0

function failAll(message) {
  for (const pair of pending.values()) pair.reject(new Error(message))
  pending.clear()
}
codex.on("error", (err) => failAll(err.message))
codex.on("exit", () => failAll("Codex exited before returning its catalogs"))
codex.stdin.on("error", (err) => failAll(err.message))
const send = (message) => codex.stdin.write(JSON.stringify(message) + "\n")
createInterface({ input: codex.stdout }).on("line", (line) => {
  let m
  try {
    m = JSON.parse(line)
  } catch {
    return
  }
  if (m.id === undefined) return
  if (m.method) {
    send({ id: m.id, error: { code: -32_601, message: "Inspection only" } })
    return
  }
  const pair = pending.get(m.id)
  pending.delete(m.id)
  if (m.error) pair?.reject(new Error(m.error.message))
  else pair?.resolve(m.result)
})

function rpc(method, params) {
  return new Promise((resolve, reject) => {
    pending.set(++index, { resolve, reject })
    send({ id: index, method, params })
  })
}

function inventory(dir) {
  const files = new Set()
  function visit(base) {
    for (const item of readdirSync(base, { withFileTypes: true })) {
      if (item.name === ".DS_Store") continue
      const path = join(base, item.name)
      if (item.isDirectory()) visit(path)
      else if (item.isFile() && lstatSync(path).isFile()) files.add(relative(dir, path))
      else throw new Error("Unexpected link or non-file in plugin at " + relative(dir, path))
    }
  }
  visit(dir)
  return files
}

function compare(cache) {
  const sourceFiles = inventory(source)
  const installedFiles = inventory(cache)
  const mismatches = [...sourceFiles].filter(
    (path) =>
      !installedFiles.has(path) || !readFileSync(join(cache, path)).equals(readFileSync(join(source, path))),
  )
  const unexpected = [...installedFiles].filter((path) => !sourceFiles.has(path))
  return { compared: sourceFiles.size, mismatches, unexpected }
}

/**
 * @param {string[]} actual
 * @param {string[]} wanted
 */
const same = (actual, wanted) => JSON.stringify(actual.toSorted()) === JSON.stringify(wanted.toSorted())

async function checkServers(profile) {
  const { tools } = await import("../plugins/oh-my-codex/lib/tools.mjs")
  const { tools: ast } = await import("../plugins/oh-my-codex/lib/mcp/ast.mjs")
  const { remotes } = await import("../plugins/oh-my-codex/lib/mcp/remote.mjs")
  const { enabled } = await import("../plugins/oh-my-codex/lib/mcp/policy.mjs")
  const catalogs = new Map([
    ["oh_my_codex", tools],
    ["_ast_grep", ast],
    ...[...remotes].map(([name, spec]) => [name, spec.tools]),
  ])
  const results = []
  for (const [serverName, tools] of catalogs) {
    const active = enabled(serverName, profile)
    if (!active) {
      results.push({ serverName, disabled: true })
      continue
    }
    const { data } = await rpc("mcpServerStatus/list", { serverName, detail: "toolsAndAuthOnly" })
    const item = data.find((row) => row.name === serverName)
    const names = Object.keys(item?.tools ?? {}).sort()
    // Outside a thread runtimeStatus can be null even after successful
    // initialization. Check the returned handshake and catalog together.
    const initialized =
      item?.pluginId === id &&
      item?.serverCapabilities?.tools &&
      !item.toolsError &&
      item.serverInfo?.version === expected("plugin.json").version &&
      item.serverInfo.name === (serverName === "oh_my_codex" ? name : serverName)
    const matched = Boolean(
      initialized &&
        same(
          names,
          tools.map((t) => t.name),
        ),
    )
    results.push({
      serverName,
      status: item?.runtimeStatus ?? (initialized ? "initialized" : "unavailable"),
      tools: names,
      matched,
    })
  }
  return results
}

async function inspect() {
  const { codexHome } = await rpc("initialize", {
    clientInfo: { name: "omo-check", version: "1.0" },
    capabilities: { experimentalApi: true },
  })
  send({ method: "initialized" })
  const { plugin } = await rpc("plugin/read", { marketplacePath, pluginName: name })
  const { installed, enabled } = plugin.summary
  if (!installed || !enabled) {
    throw new Error("Run codex plugin add " + id + " and enable the plugin in this profile.")
  }
  const { data: catalogs } = await rpc("skills/list", { cwds: [cwd] })
  const skills = catalogs[0].skills.filter((s) => s.pluginId === id && s.enabled)
  const { data: lists } = await rpc("hooks/list", { cwds: [cwd] })
  const hooks = lists[0].hooks.filter((h) => h.pluginId === id)
  const path = hooks[0]?.sourcePath
  if (!path) throw new Error("No plugin hooks found. Check Codex's hooks settings.")
  const cache = dirname(dirname(path))
  if (relative(cache, path) !== join("hooks", "hooks.json")) {
    throw new Error("Unexpected Codex hook source path")
  }
  const { compared, mismatches, unexpected } = compare(cache)
  const trust = {}
  for (const hook of hooks) trust[hook.eventName] = hook.enabled ? hook.trustStatus : "disabled"
  const trusted = hooks.every((h) => h.enabled && ["trusted", "managed"].includes(h.trustStatus))
  const servers = Object.keys(expected("mcp.json").mcpServers)
  const skillNames = readdirSync(join(source, "skills"), { withFileTypes: true })
    .filter((s) => s.isDirectory())
    .map((s) => name + ":" + s.name)
  const events = Object.keys(expected("hooks/hooks.json").hooks).map(
    (key) => key[0].toLowerCase() + key.slice(1),
  )
  const complete =
    !mismatches.length &&
    !unexpected.length &&
    same(servers, plugin.mcpServers) &&
    same(
      skills.map((s) => s.name),
      skillNames,
    ) &&
    same(
      hooks.map((h) => h.eventName),
      events,
    ) &&
    hooks.every((h) => h.sourcePath === path)
  const runtime = complete && process.argv.includes("--runtime") ? await checkServers(codexHome) : undefined
  console.log(
    JSON.stringify(
      {
        id,
        installed,
        enabled,
        version: expected("plugin.json").version,
        cache,
        compared,
        mismatches,
        unexpected,
        skills: skills.length,
        mcpServers: plugin.mcpServers,
        hooks: trust,
        complete,
        trusted,
        runtime,
      },
      null,
      2,
    ),
  )
  if (!complete) {
    throw new Error("The installation differs from this checkout. Reinstall and check your plugin settings.")
  }
  if (
    runtime?.some(
      (server) =>
        !server.disabled && (!server.matched || !["initialized", "connected"].includes(server.status)),
    )
  ) {
    throw new Error("Codex did not return the expected live tools from each enabled server.")
  }
  if (!trusted) console.log("Review the hooks in /hooks or Settings → Hooks, then start a fresh thread.")
  if (!trusted && process.argv.includes("--strict")) process.exitCode = 1
}

const timeout = setTimeout(() => failAll("Timed out reading the Codex catalogs"), 30_000)
try {
  await inspect()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  clearTimeout(timeout)
  if (codex.pid && codex.exitCode === null && codex.signalCode === null) {
    const exit = once(codex, "exit")
    codex.stdin.end()
    const kill = setTimeout(() => codex.kill(), 3000)
    await exit
    clearTimeout(kill)
  }
}
