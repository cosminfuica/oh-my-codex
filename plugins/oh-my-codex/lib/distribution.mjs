import { lstatSync, readFileSync, readdirSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"
import { digest as sha256 } from "./storage.mjs"

export function inventory(dir) {
  if (!lstatSync(dir).isDirectory()) throw new Error("Expected a plugin directory")
  /** @type {string[]} */
  const files = []
  function visit(base) {
    for (const item of readdirSync(base, { withFileTypes: true })) {
      if (item.name === ".DS_Store" && item.isFile()) continue
      const path = join(base, item.name)
      if (item.isDirectory()) visit(path)
      else if (item.isFile() && lstatSync(path).isFile()) files.push(relative(dir, path).split(sep).join("/"))
      else throw new Error("Unexpected link or non-file in plugin at " + relative(dir, path))
    }
  }
  visit(dir)
  return new Map(files.sort().map((file) => [file, readFileSync(join(dir, file))]))
}

export function fingerprint(files, cached = false) {
  const hashes = Object.fromEntries([...files].map(([path, data]) => [path, sha256(data)]))
  let version = null
  try {
    const manifest = JSON.parse(files.get("plugin.json").toString("utf8"))
    if (typeof manifest.version !== "string" || !manifest.version) throw new Error("Missing plugin version")
    version = manifest.version
  } catch (error) {
    // A missing or corrupt cached manifest must still appear in the byte comparison.
    if (!cached) throw error
  }
  return { version, digest: sha256(JSON.stringify(hashes)) }
}

// Always inspect this module's own installation, never a caller-selected path.
export function distribution() {
  const files = inventory(resolve(import.meta.dirname, ".."))
  const manifest = (name) => JSON.parse(files.get(name).toString("utf8"))
  return {
    ...fingerprint(files),
    files: files.size,
    skills: [...files.keys()].filter((name) => /^skills\/[^/]+\/SKILL\.md$/.test(name)).length,
    hooks: Object.keys(manifest("hooks/hooks.json").hooks),
    servers: Object.keys(manifest("mcp.json").mcpServers),
  }
}
