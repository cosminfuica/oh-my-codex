import { isUtf8 } from "node:buffer"
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs"
import { relative } from "node:path"
import { privatePart } from "../memory/note.mjs"
import { observe } from "../receipts.mjs"
import { check, interrupted, json, locked, parts, safePath, sessionFile, stat, write } from "../storage.mjs"

// Bound both the file and the returned page. Reopen on every call, including
// after an atomic save that replaces a file without changing its size.
function contents(root, path) {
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
    check(end.size === opened.size && end.mtimeMs === opened.mtimeMs, "File changed while reading")
    check(!bytes.includes(0) && isUtf8(bytes), "Expected UTF-8 text without binary data")
    return bytes
  } finally {
    closeSync(fd)
  }
}

function page(bytes, { offset = 1, limit = 2000 }) {
  let start = 0
  for (let line = 1; line < offset; line++) {
    start = bytes.indexOf(10, start) + 1
    check(start && start < bytes.length, "Offset is past the end of the file")
  }
  let end = start
  let lines = 0
  while (end < bytes.length && lines < Math.min(limit, 2000)) {
    const next = bytes.indexOf(10, end) + 1 || bytes.length
    if (next - start > 50 * 1024) {
      check(lines, "Line exceeds 50 KiB. Use a bounded host read.")
      break
    }
    end = next
    lines++
  }
  return {
    offset,
    lines,
    ...(end < bytes.length && { nextOffset: offset + lines }),
    text: bytes.toString("utf8", start, end),
  }
}

export function readSource(ctx, args, settings) {
  const read = () => page(contents(ctx.root, args.path), args)
  // CLI and child lookups must never contribute evidence to the lead.
  if (!ctx.hostBound || ctx.child) return read()
  const file = sessionFile(ctx.session)
  return locked(ctx.data, file + ".lock", () => {
    const state = json(ctx.data, file)
    check(
      state?.session === ctx.session && state.cwd === ctx.root && state.turn === ctx.turn,
      "Thread changed before read",
    )
    check(!interrupted(ctx.data, state), "Thread is interrupted")
    const result = read()
    if (settings.checks && state.turn) {
      observe(ctx, state, { tool_name: "omo_read" })
      write(ctx.data, file, state)
    }
    return result
  })
}
