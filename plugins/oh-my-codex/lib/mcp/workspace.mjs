import { readFileSync, realpathSync } from "node:fs"
import { isAbsolute, relative, resolve, sep } from "node:path"
import {
  check,
  childBinding,
  interrupted,
  json,
  locked,
  safePath,
  sessionFile,
  stat,
  write,
} from "../storage.mjs"
import { observe } from "../receipts.mjs"
import { config } from "../config.mjs"
import { privatePart } from "../memory/note.mjs"

// Never run a project binary, including a PATH alias that points into the checkout.
export function externalFile(root, file) {
  if (!isAbsolute(file) || !stat(file)) return false
  let target
  try {
    target = realpathSync(file)
  } catch {
    return false
  }
  return (
    stat(target)?.isFile() &&
    (!root ||
      [file, target].every((path) => {
        const rel = relative(root, path)
        return isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)
      }))
  )
}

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

export function canRun(ctx) {
  check(!ctx.interrupted && !ctx.hostVeto, "Thread interrupted or vetoed by the host")
  if (!ctx.hostBound && !ctx.child) return
  const child = ctx.child && childBinding(ctx.data, ctx.session)
  const live = ctx.child ? child?.owner : json(ctx.data, sessionFile(ctx.session))
  check(
    live?.cwd === ctx.root &&
      (ctx.child ? child?.link.turn === ctx.turn : live.session === ctx.session && live.turn === ctx.turn),
    "Thread changed before operation",
  )
  check(!live.hostVeto && !interrupted(ctx.data, live), "Thread interrupted or vetoed by the host")
  return live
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
  check(ctx.hostBound && !ctx.child, "Apply requires a Codex thread. Use the CLI for previews.")
  const live = canRun(ctx)
  editable(live)
  check(ctx.inputId === live.inputId, "Thread changed before edit. Review the latest user request.")
  return live
}

export function editableFile(root, path) {
  const file = inside(root, root, path, "file")
  check(
    !relative(root, file)
      .split(sep)
      .some((part) => privatePart.test(part) || /^\.agents$/i.test(part)) && stat(file).nlink === 1,
    "Cannot apply to control files or hard links",
  )
  return file
}

// Keep the authorization, receipt and writes in the same critical section.
export function commitEdits(ctx, updates, renamePreview) {
  const file = sessionFile(ctx.session)
  return locked(ctx.data, file + ".lock", () => {
    const state = canEdit(ctx)
    const settings = config(ctx.root, ctx.home, ctx.model)
    check(renamePreview ? settings.lsp : settings.ast, "Disabled in Oh My Codex settings")
    if (renamePreview) {
      check(state.renamePreview === renamePreview, "Rename changed. Request a fresh preview.")
    }
    const unchanged = (path, before, mode) => {
      const target = editableFile(ctx.root, path)
      const info = stat(target)
      check(
        (info.mode & 0o777) === mode &&
          info.size === Buffer.byteLength(before) &&
          readFileSync(target).equals(Buffer.from(before)),
        "Target changed. Request a fresh preview.",
      )
    }
    for (const [path, { before, mode }] of updates) unchanged(path, before, mode)
    const written = []
    try {
      observe(ctx, state, {}, [...updates.keys()])
      write(ctx.data, file, state)
      for (const [path, { before, after, mode }] of updates) {
        write(ctx.root, path, after, mode, () => {
          unchanged(path, before, mode)
          check(!interrupted(ctx.data, state), "Thread is interrupted")
        })
        written.push(path)
        unchanged(path, after, mode)
      }
    } catch (error) {
      for (const path of written.reverse()) {
        const { before, after, mode } = updates.get(path)
        const target = editableFile(ctx.root, path)
        if ((stat(target).mode & 0o777) === mode && readFileSync(target).equals(Buffer.from(after))) {
          write(ctx.root, path, before, mode, () => unchanged(path, after, mode))
        }
      }
      throw error
    }
    return written
  })
}
