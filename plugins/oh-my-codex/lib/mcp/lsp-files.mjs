import { readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { supports } from "../language.mjs"
import { check, digest, stat, write } from "../storage.mjs"
import { applyPaths, inside } from "./workspace.mjs"

// Workspace files for the language tools: the bounded source walk, the rename
// snapshot taken before a server request and checked application of its edits.
export const rel = (root, file) => relative(root, file).split(sep).join("/")
function* workspaceSources(start, partial = false) {
  const queue = [start]
  let visited = 0
  while (queue.length) {
    const dir = queue.shift()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (++visited > 5000) {
        if (partial) return
        throw new Error("Too many sources. Choose a narrower directory.")
      }
      if (
        entry.name.startsWith(".") ||
        ["node_modules", "vendor", "target", "dist", "build"].includes(entry.name)
      ) {
        continue
      }
      const path = join(dir, entry.name)
      if (entry.isDirectory()) queue.push(path)
      else if (entry.isFile() && supports(path)) yield path
    }
  }
}

export function sources(root, start) {
  if (stat(start).isFile()) return [rel(root, start)]
  /** @type {string[]} */
  const files = []
  for (const path of workspaceSources(start)) {
    files.push(rel(root, path))
    check(files.length <= 32, "Too many sources. Choose a narrower directory.")
  }
  check(files.length, "Choose a directory with 1–32 supported files.")
  return files.sort()
}

function patchText(text, edits) {
  const lines = text.split("\n")
  let at = 0
  const offsets = lines.map((line) => {
    const start = at
    at += line.length + 1
    return start
  })
  const offset = ({ line, character }) => {
    check(
      Number.isSafeInteger(line) &&
        line >= 0 &&
        line < lines.length &&
        Number.isSafeInteger(character) &&
        character >= 0 &&
        character <= lines[line].replace(/\r$/, "").length,
      "Invalid LSP edit position",
    )
    return offsets[line] + character
  }
  const changes = edits
    .map(({ range, newText }) => ({ start: offset(range.start), end: offset(range.end), newText }))
    .sort((a, b) => b.start - a.start)
  let right = text.length
  for (const { start, end, newText } of changes) {
    check(start <= end && end <= right && typeof newText === "string", "Overlapping or invalid LSP edits")
    text = text.slice(0, start) + newText + text.slice(end)
    right = start
  }
  check(
    Buffer.byteLength(text) <= 4 * 1024 * 1024 && text.isWellFormed(),
    "Invalid or oversized rename result",
  )
  return text
}

export function renameBaseline(root, file) {
  const hashes = new Map()
  let remaining = 64 * 1024 * 1024
  function capture(path) {
    const size = stat(inside(root, root, path, "file")).size
    if (size > 4 * 1024 * 1024 || size > remaining) return
    hashes.set(rel(root, path), digest(readFileSync(path)))
    remaining -= size
  }
  capture(file)
  for (const path of workspaceSources(root, true)) {
    if (path !== file) capture(path)
  }
  return hashes
}

// The files and edits of one text-only workspace edit inside the workspace.
function renameChanges(ctx, edit) {
  check(
    edit && !edit.changeAnnotations && !(edit.changes && edit.documentChanges),
    "Expected one text-only workspace edit",
  )
  const changes =
    edit.documentChanges?.map(({ textDocument, edits }) => {
      check(
        textDocument?.uri && (!textDocument.version || textDocument.version === 1),
        "Unsupported LSP resource operation or version",
      )
      return [textDocument.uri, edits]
    }) ?? Object.entries(edit.changes ?? {})
  check(changes.length && changes.length <= 64, "Expected text edits for 1–64 files")
  return changes.map(([uri, edits]) => {
    const target = inside(ctx.root, ctx.root, fileURLToPath(uri), "file")
    return { path: rel(ctx.root, target), target, edits }
  })
}

// Records files the snapshot skipped (a large workspace or an ignored
// directory). The caller then asks the server again, so every applied edit
// comes from a request made after its file was recorded.
export function captureMissing(ctx, edit, baseline) {
  let missing = false
  for (const { path, target } of renameChanges(ctx, edit)) {
    if (baseline.has(path) || stat(target).size > 4 * 1024 * 1024) continue
    baseline.set(path, digest(readFileSync(target)))
    missing = true
  }
  return missing
}

export function applyRename(ctx, edit, baseline) {
  const updates = new Map()
  let bytes = 0
  for (const { path, target, edits } of renameChanges(ctx, edit)) {
    check(
      !updates.has(path) && Array.isArray(edits) && edits.length && edits.length <= 10_000,
      "Invalid or duplicate document edits",
    )
    const size = stat(target).size
    bytes += size
    check(size <= 4 * 1024 * 1024 && bytes <= 16 * 1024 * 1024, "Rename request is too large")
    const before = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(target))
    updates.set(path, { before, after: patchText(before, edits) })
  }
  const files = [...updates.keys()]
  applyPaths(
    ctx,
    ctx.root,
    files.map((path) => ({ path })),
  )
  for (const [path, { before }] of updates) {
    const recorded = baseline.get(path)
    check(
      recorded,
      `${path} was not recorded before the language server's edits. Nothing was changed. Retry the rename.`,
    )
    check(
      recorded === digest(before),
      `${path} changed while the language server prepared the rename. Nothing was changed. Retry the rename.`,
    )
  }
  const written = []
  try {
    for (const [path, { before, after }] of updates) {
      const file = inside(ctx.root, ctx.root, path, "file")
      check(
        stat(file).nlink === 1 && readFileSync(file, "utf8") === before,
        "Rename target changed. Request a fresh preview.",
      )
      write(ctx.root, path, after)
      written.push(path)
    }
  } catch (error) {
    for (const path of written.reverse()) {
      const { before, after } = updates.get(path)
      const file = inside(ctx.root, ctx.root, path, "file")
      if (readFileSync(file, "utf8") === after) write(ctx.root, path, before)
    }
    throw error
  }
  return files
}
