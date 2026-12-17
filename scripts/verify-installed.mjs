// Read the Codex catalogs without starting a thread, calling a model or
// writing trust. Optional --runtime asks Codex to initialize our servers.
import { spawn, spawnSync } from "node:child_process"
import { fingerprint, inventory } from "../plugins/oh-my-codex/lib/distribution.mjs"
import { once } from "node:events"
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { createInterface } from "node:readline"

const cwd = resolve(import.meta.dirname, "..")
const name = "oh-my-codex",
  id = name + "@" + name
const source = join(cwd, "plugins", name)
const marketplacePath = join(cwd, ".agents/plugins/marketplace.json")
const expected = (path) => JSON.parse(readFileSync(join(source, path), "utf8"))
const codex =
  process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === import.meta.filename
    ? spawn("codex", ["app-server", "--stdio"], { cwd, stdio: ["pipe", "pipe", "ignore"] })
    : null
const pending = new Map()
let index = 0
const send = (message) => codex.stdin.write(JSON.stringify(message) + "\n")

function failAll(message) {
  for (const pair of pending.values()) pair.reject(new Error(message))
  pending.clear()
}
if (codex) {
  codex.on("error", (err) => failAll(err.message))
  codex.on("exit", () => failAll("Codex exited before returning its catalogs"))
  codex.stdin.on("error", (err) => failAll(err.message))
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
}

function request(method, params) {
  return new Promise((resolve, reject) => {
    pending.set(++index, { resolve, reject })
    send({ id: index, method, params })
  })
}

export function compare(cache) {
  const sourceFiles = inventory(source)
  const installedFiles = inventory(cache)
  const mismatches = [...sourceFiles.keys()].filter(
    (path) => !installedFiles.get(path)?.equals(sourceFiles.get(path)),
  )
  const unexpected = [...installedFiles.keys()].filter((path) => !sourceFiles.has(path))
  const head =
    existsSync(join(cwd, ".git")) &&
    spawnSync("git", ["rev-parse", "--verify", "HEAD"], { cwd, encoding: "utf8", timeout: 3000 })
  const identity = {
    head: head && head.status === 0 ? head.stdout.trim() : null,
    checkout: fingerprint(sourceFiles),
    cache: fingerprint(installedFiles, true),
    activeThread: "unknown",
    warning: "An active thread may still use stale plugin processes. Start a fresh thread after an upgrade.",
  }
  return { compared: sourceFiles.size, mismatches, unexpected, identity }
}

/**
 * @param {string[]} actual
 * @param {string[]} wanted
 */
const same = (actual, wanted) => JSON.stringify(actual.toSorted()) === JSON.stringify(wanted.toSorted())

async function checkServers(profile, rpc) {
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
    const matches = data.filter((row) => row.name === serverName)
    const item = matches.length === 1 ? matches[0] : undefined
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

export async function inspect({ codexHome, userAgent }, rpc, checkRuntime) {
  const { plugin } = await rpc("plugin/read", { marketplacePath, pluginName: name })
  const { installed, enabled } = plugin.summary
  if (installed !== true || enabled !== true) {
    throw new Error("Run codex plugin add " + id + " and enable the plugin in this profile.")
  }
  const { data: catalogs } = await rpc("skills/list", { cwds: [cwd] })
  const skills = catalogs[0].skills.filter((s) => s.pluginId === id)
  const { data: lists } = await rpc("hooks/list", { cwds: [cwd] })
  const hooks = lists[0].hooks.filter((h) => h.pluginId === id)
  const path = hooks[0]?.sourcePath
  if (!path) throw new Error("No plugin hooks found. Check Codex's hooks settings.")
  const cache = dirname(dirname(path))
  const store = join(codexHome, "plugins/cache", name, name)
  if (dirname(cache) !== store || path !== join(cache, "hooks/hooks.json")) {
    throw new Error("Unexpected Codex hook source path")
  }
  const { compared, mismatches, unexpected, identity } = compare(cache)
  const trust = {}
  for (const hook of hooks) trust[hook.eventName] = hook.enabled ? hook.trustStatus : "disabled"
  const trusted = hooks.every((h) => h.enabled === true && ["trusted", "managed"].includes(h.trustStatus))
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
    plugin.summary.id === id &&
    plugin.summary.source?.type === "local" &&
    plugin.summary.source.path === source &&
    plugin.summary.localVersion === identity.checkout.version &&
    cache === join(store, identity.checkout.version) &&
    catalogs.length === 1 &&
    lists.length === 1 &&
    same(servers, plugin.mcpServers) &&
    same(
      skills.map((s) => s.name),
      skillNames,
    ) &&
    skills.every(
      (s) =>
        s.enabled === true && s.path === join(cache, "skills", s.name.slice(name.length + 1), "SKILL.md"),
    ) &&
    same(
      hooks.map((h) => h.eventName),
      events,
    ) &&
    hooks.every((h) => h.sourcePath === path)
  const runtime = complete && checkRuntime ? await checkServers(codexHome, rpc) : undefined
  return {
    id,
    installed,
    enabled,
    version: identity.checkout.version,
    identity: { ...identity, hostBuild: userAgent ?? null },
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
  }
}

async function main() {
  const host = await request("initialize", {
    clientInfo: { name: "omo-check", version: "1.0" },
    capabilities: { experimentalApi: true },
  })
  send({ method: "initialized" })
  const report = await inspect(host, request, process.argv.includes("--runtime"))
  const { complete, trusted, runtime } = report
  console.log(JSON.stringify(report, null, 2))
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

if (codex) {
  const timeout = setTimeout(() => failAll("Timed out reading the Codex catalogs"), 30_000)
  try {
    await main()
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
}
