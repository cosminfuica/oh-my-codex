import { readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { privatePart } from "../memory/note.mjs"
import { sourceFile, supports } from "../language.mjs"
import { check, digest, locked, sessionFile, stat, write } from "../storage.mjs"
import { canRun, commitEdits, editableFile, inside } from "./workspace.mjs"

// Workspace files for the language tools: the bounded source walk, the rename
// snapshot taken before a server request and checked application of its edits.
export const rel = (root, file) => relative(root, file).split(sep).join("/")
function* workspaceSources(start, excluded) {
  const queue = [start]
  let visited = 0
  while (queue.length) {
    const dir = queue.shift()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (++visited > 5000) {
        if (!excluded) return
        throw new Error(
          "Diagnostic inventory exceeds 5,000 entries. No sources checked. Choose a narrower directory.",
        )
      }
      const path = join(dir, entry.name)
      const skipDirectory =
        entry.isDirectory() &&
        (entry.name.startsWith(".") ||
          ["node_modules", "vendor", "target", "dist", "build"].includes(entry.name))
      const hidden = privatePart.test(entry.name)
      if (hidden || skipDirectory || entry.isSymbolicLink()) {
        if (excluded) {
          excluded.total++
          if (hidden) excluded.protected++
          else if (excluded.examples.length < 10) excluded.examples.push(rel(start, path))
        }
        continue
      }
      if (entry.isDirectory()) queue.push(path)
      else if (entry.isFile() && supports(path)) yield path
    }
  }
}

export function sources(root, start, filter) {
  const directory = stat(inside(root, root, start)).isDirectory()
  const excluded = { total: 0, protected: 0, examples: [] }
  const files = directory
    ? [...workspaceSources(start, excluded)].map((path) => rel(root, path)).sort((a, b) => a.localeCompare(b))
    : [rel(root, start)]
  check(
    files.length,
    `Choose a directory with supported files. Excluded ${excluded.total} protected entries, links or subtrees.`,
  )
  let remaining = 128 * 1024 * 1024
  const hashes = files.map((name) => {
    const file = sourceFile(root, name)
    const size = stat(file).size
    remaining -= size
    check(
      size <= 4 * 1024 * 1024 && remaining >= 0,
      "Diagnostic snapshot exceeds 4 MiB per file or 128 MiB total. Narrow the scope.",
    )
    return digest(readFileSync(file))
  })
  return { files, excluded, revision: digest(JSON.stringify([filter, files, hashes, excluded])) }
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

function snapshot(path) {
  return { hash: digest(readFileSync(path)), mode: stat(path).mode & 0o777 }
}

export function renameBaseline(root, file) {
  const hashes = new Map()
  let remaining = 64 * 1024 * 1024
  function capture(path) {
    const size = stat(inside(root, root, path, "file")).size
    if (size > 4 * 1024 * 1024 || size > remaining) return
    hashes.set(rel(root, path), snapshot(path))
    remaining -= size
  }
  capture(file)
  for (const path of workspaceSources(root)) {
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
        textDocument?.uri && [null, undefined, 1].includes(textDocument.version),
        "Unsupported LSP resource operation or version",
      )
      return [textDocument.uri, edits]
    }) ?? Object.entries(edit.changes ?? {})
  check(changes.length && changes.length <= 64, "Expected text edits for 1–64 files")
  return changes.map(([uri, edits]) => {
    const target = editableFile(ctx.root, fileURLToPath(uri))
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
    baseline.set(path, snapshot(target))
    missing = true
  }
  return missing
}

export function applyRename(ctx, edit, baseline, args) {
  const updates = new Map()
  let bytes = 0
  for (const { path, target, edits } of renameChanges(ctx, edit)) {
    check(
      !updates.has(path) && Array.isArray(edits) && edits.length && edits.length <= 10_000,
      "Invalid or duplicate document edits",
    )
    const { size, mode } = stat(target)
    bytes += size
    check(size <= 4 * 1024 * 1024 && bytes <= 16 * 1024 * 1024, "Rename request is too large")
    const before = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(target))
    updates.set(path, { before, after: patchText(before, edits), mode: mode & 0o777 })
  }
  const changes = []
  for (const [path, { before, after, mode }] of updates) {
    const recorded = baseline.get(path)
    check(
      recorded,
      `${path} was not recorded before the language server's edits. Nothing was changed. Retry the rename.`,
    )
    check(
      recorded.mode === mode && recorded.hash === digest(before),
      `${path} changed while the language server prepared the rename. Nothing was changed. Retry the rename.`,
    )
    changes.push([path, recorded, digest(after)])
  }
  const { filePath, line, character, newName } = args
  const preview = digest(JSON.stringify([ctx.turn, ctx.inputId, filePath, line, character, newName, changes]))
  if (!args.apply) {
    if (ctx.hostBound && !ctx.child) {
      const file = sessionFile(ctx.session)
      locked(ctx.data, file + ".lock", () => {
        const state = canRun(ctx)
        state.renamePreview = preview
        write(ctx.data, file, state)
      })
    }
    return []
  }
  return commitEdits(ctx, updates, preview)
}
