import { isUtf8 } from "node:buffer"
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs"
import { relative } from "node:path"
import { privatePart } from "../memory/note.mjs"
import { observe } from "../receipts.mjs"
import { check, digest, locked, parts, safePath, sessionFile, stat, write } from "../storage.mjs"
import { canRun } from "./workspace.mjs"

// Bound both the file and the returned page. Reopen on every call, including
// after an atomic save that replaces a file without changing its size.
function snapshot(root, path) {
  const file = safePath(root, path.replace(/^\.[/\\]/, ""))
  const info = stat(file)
  check(info?.isFile() && info.nlink === 1, "Expected an existing regular workspace file without links")
  const name = relative(realpathSync.native(root), realpathSync.native(file))
  check(!parts(name).some((part) => privatePart.test(part)), "Private workspace file")
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const opened = fstatSync(fd)
    check(
      opened.isFile() && opened.nlink === 1 && opened.dev === info.dev && opened.ino === info.ino,
      "File changed before reading",
    )
    check(opened.size <= 8 * 1024 * 1024, "Use a bounded host read for files over 8 MiB")
    const bytes = Buffer.alloc(opened.size)
    let at = 0
    while (at < bytes.length) {
      const count = readSync(fd, bytes, at, bytes.length - at)
      check(count, "File changed while reading")
      at += count
    }
    const end = fstatSync(fd)
    const current = stat(file)
    check(
      end.nlink === 1 &&
        end.size === opened.size &&
        end.mtimeMs === opened.mtimeMs &&
        end.ctimeMs === opened.ctimeMs &&
        current?.dev === opened.dev &&
        current.ino === opened.ino,
      "File changed while reading",
    )
    check(!bytes.includes(0) && isUtf8(bytes), "Expected UTF-8 text without binary data")
    let revision
    const version = () => (revision ??= digest(JSON.stringify([name, opened.dev, opened.ino, digest(bytes)])))
    return { bytes, version }
  } finally {
    closeSync(fd)
  }
}

const batchBytes = 100 * 1024

function page({ bytes, version }, { offset = 1, limit, revision }, remaining) {
  if (revision !== undefined) check(revision === version(), "Stale file revision. Restart the read.")
  const maxBytes = remaining === undefined ? 50 * 1024 : batchBytes
  const maxLines = remaining === undefined ? 2000 : 4000
  let start = 0
  for (let line = 1; line < offset; line++) {
    start = bytes.indexOf(10, start) + 1
    check(start && start < bytes.length, "Offset is past the end of the file")
  }
  let end = start
  let lines = 0
  while (end < bytes.length && lines < Math.min(limit ?? maxLines, maxLines)) {
    const next = bytes.indexOf(10, end) + 1 || bytes.length
    if (next - start > (remaining ?? maxBytes)) {
      if (!lines && next - start <= maxBytes) return { deferred: true }
      check(lines, "Line exceeds " + maxBytes / 1024 + " KiB. Use a bounded host read.")
      break
    }
    end = next
    lines++
  }
  return {
    offset,
    lines,
    ...(end < bytes.length && { nextOffset: offset + lines, revision: version() }),
    text: bytes.toString("utf8", start, end),
  }
}

function lookup(root, args) {
  const { files } = args
  if (!files) {
    check(args.path !== undefined, "Missing arguments.path or arguments.files")
    return page(snapshot(root, args.path), args)
  }
  check(Object.keys(args).length === 1, "Use files without top-level path, offset, revision or limit")
  let remaining = batchBytes
  const snapshots = new Map()
  const paths = files.map(({ path }) => path.replace(/^\.[/\\]/, ""))
  const results = files.map((range, index) => {
    if (!remaining) return { deferred: true }
    const path = paths[index]
    try {
      const source = snapshots.get(path) ?? snapshot(root, range.path)
      if (paths.includes(path, index + 1)) snapshots.set(path, source)
      else snapshots.delete(path)
      const result = page(source, range, remaining)
      if (!result.deferred) remaining -= Buffer.byteLength(result.text)
      return result
    } catch (error) {
      return { error: error.code ? "Workspace read failed: " + error.code : error.message.slice(0, 256) }
    }
  })
  if (results.every((r) => r.error)) throw new Error(results.map((r) => r.error).join("\n"))
  return { results }
}

export function readSource(ctx, args, settings) {
  // CLI and child lookups must never contribute evidence to the lead.
  if (!ctx.hostBound || ctx.child) {
    canRun(ctx)
    return lookup(ctx.root, args)
  }
  const file = sessionFile(ctx.session)
  return locked(ctx.data, file + ".lock", () => {
    const state = canRun(ctx)
    const result = lookup(ctx.root, args)
    if (settings.checks && state.turn) {
      // Consecutive lookups share a receipt until another event or turn intervenes.
      const last = state.timeline?.checks.at(-1)
      if (last?.kind === "lookup" && last.turn === state.turn && last.at === state.timeline.clock) {
        return result
      }
      observe(ctx, state, { tool_name: "omo_read" })
      write(ctx.data, file, state)
    }
    return result
  })
}
