import { execFileSync } from "node:child_process"
import { basename, dirname, extname } from "node:path"
import { readFileSync } from "node:fs"
import { safePath, stat, write } from "../../../lib/storage.mjs"

const root = process.cwd()
const git = (...args) =>
  execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 10_000,
  })
const [flag, mode] = process.argv.slice(2)
if (flag && (flag !== "--snapshot" || !["local", "committed"].includes(mode))) {
  throw new Error("Usage: node inventory.mjs [--snapshot local|committed]")
}
const tracked = git("ls-files", "-z").split("\0").filter(Boolean)
const skip =
  /(^|\/)(?:node_modules|\.git|\.oh-my-codex|dist|build|out|vendor|target|coverage|generated|__pycache__)(?:\/|$)|(?:\.min\.\w+|\.lockb?|lock\.json|lock\.yaml)$/
const code = new Set(
  "js jsx mjs cjs ts tsx py rb php go rs java kt swift c h cpp cs scala lua ex exs zig dart css scss vue svelte sh sql".split(
    " ",
  ),
)
const map = new Map(),
  existing = []
let loc = 0,
  bytes = 0
for (const name of tracked) {
  if (skip.test(name)) continue
  let path
  try {
    path = safePath(root, name)
  } catch {
    continue
  }
  const info = stat(path)
  if (!info?.isFile()) continue
  if (/^(?:AGENTS|CLAUDE)\.md$/.test(basename(name))) existing.push(name)
  const isCode = code.has(extname(name).slice(1))
  if (isCode && info.size > 0 && info.size <= 2 * 1024 * 1024) {
    const source = readFileSync(path, "utf8")
    if (!source.includes("\0")) {
      bytes += info.size
      loc += source.split("\n").length - Number(source.endsWith("\n"))
    }
  }
  let dir = dirname(name)
  let child
  while (true) {
    let entry = map.get(dir)
    if (!entry) {
      entry = { dir, files: 0, sources: 0, children: new Set(), ownConfig: false, boundary: false }
      map.set(dir, entry)
    }
    entry.files++
    if (isCode) entry.sources++
    if (child) entry.children.add(child)
    else {
      entry.ownConfig ||=
        /^(?:package\.json|tsconfig.*\.json|pyproject\.toml|go\.mod|Cargo\.toml|Makefile)$/.test(
          basename(name),
        )
      entry.boundary ||= /^(?:index\.[jt]sx?|__init__\.py|lib\.rs|mod\.rs)$/.test(basename(name))
    }
    if (dir === ".") break
    child = dir
    dir = dirname(dir)
  }
}
let commitSha = null
try {
  commitSha = git("rev-parse", "--verify", "--quiet", "HEAD").trim()
} catch {
  /* initial checkout */
}
const snapshot = { commitSha, fileCount: tracked.length, loc, timestamp: Date.now(), mode }
const directories = [...map.values()]
  .map(({ children, ...d }) => ({
    ...d,
    subdirs: children.size,
    score:
      3 * (d.files > 20) +
      2 * (children.size > 5) +
      2 * (d.sources / d.files > 0.7) +
      Number(d.ownConfig) +
      2 * d.boundary,
  }))
  .sort((a, b) => b.score - a.score || b.files - a.files || a.dir.localeCompare(b.dir))
if (flag) {
  if (!commitSha) throw new Error("Cannot snapshot a repository without a commit.")
  write(root, ".oh-my-codex/init-deep.json", snapshot)
}
console.log(
  JSON.stringify(
    {
      ...snapshot,
      bytes,
      estimatedChunks: Math.ceil(bytes / 409_600),
      existing,
      directories: directories.filter((d) => d.dir === "." || d.score >= 3).slice(0, 100),
    },
    null,
    2,
  ),
)
