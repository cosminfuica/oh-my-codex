import { isAbsolute, relative, resolve, sep } from "node:path"
import { check, json, locked, safePath, sessionFile, stat, write } from "../storage.mjs"
import { observe } from "../receipts.mjs"

export function inside(root, cwd, name, kind) {
  const rel = relative(root, resolve(cwd, name))
  check(!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep), "Path escaped workspace")
  const file = rel ? safePath(root, rel) : root
  const info = stat(file)
  check(
    info &&
      (kind === "directory"
        ? info.isDirectory()
        : kind === "file"
          ? info.isFile()
          : info.isFile() || info.isDirectory()),
    "Expected an existing workspace " + (kind ?? "file or directory"),
  )
  return file
}

function editable(state) {
  check(
    !state.planOnly && !["plan", "read-only"].includes(state.permission) && !state.interrupted,
    "Workspace writes are disabled while planning, paused or read-only",
  )
}

// A pinned call may outlive its turn. Check once before starting a process
// and again inside the lock immediately before its mutation.
export function canEdit(ctx) {
  editable(ctx)
  check(ctx.data, "Apply requires a Codex thread. Use the CLI for previews.")
  const live = json(ctx.data, sessionFile(ctx.session))
  check(
    live?.session === ctx.session && live.cwd === ctx.root && live.turn === ctx.turn,
    "Thread changed before apply",
  )
  editable(live)
}

// Invalidating receipts here covers MCP edits even when Codex omits a
// PostToolUse event. A failed second pass might have edited some files.
export function applyPaths(ctx, cwd, matches) {
  const files = [...new Set(matches.map((match) => inside(ctx.root, cwd, match.path, "file")))]
  const names = files.map((file) => {
    const name = relative(ctx.root, file).split(sep).join("/")
    check(
      !/(^|\/)\.(git|codex|agents|oh-my-codex)(\/|$)/i.test(name) && stat(file).nlink === 1,
      "Cannot apply to control files or hard links",
    )
    return name
  })
  const file = sessionFile(ctx.session)
  locked(ctx.data, file + ".lock", () => {
    const state = json(ctx.data, file)
    check(
      state?.session === ctx.session && state.cwd === ctx.root && state.turn === ctx.turn,
      "Thread changed before apply",
    )
    editable(state)
    observe(ctx, state, {}, names)
    write(ctx.data, file, state)
  })
  return files
}
