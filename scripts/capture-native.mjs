// Maintainer-only probe of a trusted, unpacked upstream release. No discovery
// of installed packages or profiles. Run only on an isolated staging copy.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const revision = "2b26fb86d1b15480bd6113f721b51bdf2bf2d9a4"
const version = "5.1.118"
const senpi = "2026.12.14-2"
const target = resolve(import.meta.dirname, "../test/fixtures/native-registry.json")

async function capture(pkg) {
  assert(process.permission && !process.permission.has("child"), "Use the parent probe")
  globalThis.fetch = async () => {
    throw new Error("Offline probe")
  }
  const { omoSenpiComponents, composeOmoSenpiExtension } = await import(
    pathToFileURL(join(pkg, "extensions/omo.js"))
  )
  const components = [],
    tools = [],
    issues = []
  const noop = () => {}
  const host = {}
  let current = host
  const on = (label) => (key) => {
    const name = typeof key === "string" ? key : key?.name
    assert.match(name, /^[a-z0-9_:./-]+$/i)
    ;(current[label] ??= []).push(name)
    return noop
  }
  const pi = {
    cwd: process.cwd(),
    hostVersion: senpi,
    sessionContext: undefined,
    appendEntry: noop,
    registerEntryRenderer: on("entry"),
    events: { emit: noop, on: on("bus") },
    getAllTools: () => tools,
    getActiveTools: () => tools.map((t) => t.name),
    setActiveTools: noop,
    executeTool: noop,
    getCommands: () => [],
    getPermissionPreset: () => "standard",
    getSessionName: () => undefined,
    lifecycle: { markRunCompleted: noop },
    on: on("events"),
    provideEvalHandleHost: () => {
      current.evalHandleHost = true
    },
    registerMcpServer: (name, { type, url, enabled, lifecycle, exposure, auth }) => {
      ;(current.servers ??= []).push({ name, type, url, enabled, lifecycle, exposure, auth })
    },
    registerMemoryReporter: noop,
    registerMessageRenderer: on("renderers"),
    registerReadClassifier: noop,
    registerRemovedToolHint: on("hints"),
    registerRpcRemoteSource: () => {
      current.rpcRemoteSource = true
    },
    registerTool: (tool) => {
      on("tools")(tool)
      tools.push(tool)
      if (current.name === "lsp") {
        const { properties, required } = tool.parameters
        const fields = Object.fromEntries(
          Object.entries(properties).map(([field, p]) => [
            field,
            p.anyOf ? p.anyOf.map((item) => item.const).sort() : p.type,
          ]),
        )
        ;(current.inputs ??= {})[tool.name] = { required: [...required].sort(), fields }
      }
    },
    rpc: { emit: noop, handle: on("rpc") },
    setSessionThinkingLevel: noop,
    registerFlag: (name, spec) => {
      on("flags")(name)
      if (typeof spec.default === "boolean") (current.defaults ??= {})[name] = spec.default
    },
    getFlag: () => undefined,
    registerCommand: on("commands"),
    sendMessage: noop,
    sendUserMessage: noop,
  }
  const items = omoSenpiComponents.map((c) => ({
    name: c.name,
    register: async (...args) => {
      current = { name: c.name }
      components.push(current)
      try {
        await c.register(...args)
      } catch (error) {
        issues.push(c.name + " " + error.message + " " + (error.resource ?? ""))
      } finally {
        current = host
      }
    },
  }))
  const report = (message) => issues.push(message)
  await composeOmoSenpiExtension(items, { logger: { info: noop, warn: report, error: report } })(pi)
  assert.deepEqual(issues, [])
  assert.deepEqual(
    components.map((c) => c.name),
    items.map((c) => c.name),
  )
  writeFileSync("capture.json", JSON.stringify({ host, components }))
}

function compare(checkout, release, mode) {
  assert(
    checkout && release && (!mode || mode === "--write"),
    "Usage: node scripts/capture-native.mjs <pinned checkout> <staged plugin> [--write]",
  )
  const pkg = realpathSync(release)
  const manifest = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"))
  assert.equal(manifest.name, "@code-yeongyu/omo-senpi")
  assert.equal(manifest.version, version)
  assert.equal(
    execFileSync("git", ["rev-parse", "HEAD"], { cwd: checkout, encoding: "utf8" }).trim(),
    revision,
  )
  const src = "packages/omo-senpi/src/extension/component-list.ts"
  const list = readFileSync(join(checkout, src), "utf8")
  const factories = [...list.matchAll(/^\s+(create\w+Component\(\)|taskComponent),$/gm)].map((m) => m[1])
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "native-probe-")))
  const hash = (data) => createHash("sha256").update(data).digest("hex")
  const skills = (name) =>
    readdirSync(join(pkg, name), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((id) => lstatSync(join(pkg, name, id, "SKILL.md"), { throwIfNoEntry: false })?.isFile())
      .sort()
  try {
    execFileSync(
      process.execPath,
      [
        "--permission",
        "--allow-fs-read=" + import.meta.filename,
        "--allow-fs-read=" + dirname(pkg),
        "--allow-fs-read=" + dir,
        "--allow-fs-write=" + dir,
        // The task loader tests both source and release layouts with existsSync.
        "--allow-fs-read=" + resolve(pkg, "../../plugin/skills*"),
        import.meta.filename,
        "--probe",
        pkg,
      ],
      {
        cwd: dir,
        timeout: 30000,
        env: {
          PATH: dir,
          HOME: dir,
          USERPROFILE: dir,
          TMPDIR: dir,
          LANG: "en_US.UTF-8",
          NO_COLOR: "1",
          DO_NOT_TRACK: "1",
          OMO_PACKAGE_DIR: dirname(pkg),
          OMO_SENPI_DISABLE_POSTHOG: "1",
        },
      },
    )
    const { host, components } = JSON.parse(readFileSync(join(dir, "capture.json"), "utf8"))
    assert.equal(components.length, factories.length)
    const inventory = {
      version,
      revision,
      senpi,
      source: src,
      sourceDigest: hash(list),
      extensionDigest: hash(readFileSync(join(pkg, "extensions/omo.js"))),
      astDigest: hash(readFileSync(join(pkg, "runtime/ast-grep-mcp/cli.js"))),
      skills: skills("skills"),
      conditional: skills("skills-conditional"),
      host,
      components: components.map((row, index) => ({ factory: factories[index], ...row })),
    }
    const data = JSON.stringify(inventory, null, 2) + "\n"
    assert(!data.includes(dir) && !data.includes(pkg))
    if (mode === "--write") writeFileSync(target, data)
    else assert.deepEqual(inventory, JSON.parse(readFileSync(target, "utf8")))
    const count = (field) => components.flatMap((c) => c[field] ?? []).length
    console.log(
      "Matched Native",
      version,
      components.length,
      "components,",
      count("tools"),
      "direct tools,",
      count("commands"),
      "commands,",
      count("servers"),
      "MCP servers,",
      inventory.skills.length,
      "skills and",
      inventory.conditional.length,
      "conditional skill(s).",
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[2] === "--probe") {
  await capture(process.argv[3])
  process.exit(0) // The packaged extension can leave startup timers behind.
} else compare(...process.argv.slice(2))
