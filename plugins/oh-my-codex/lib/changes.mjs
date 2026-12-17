import { isUtf8 } from "node:buffer"
import { randomUUID } from "node:crypto"
import { readdirSync, readFileSync, realpathSync } from "node:fs"
import { relative, sep } from "node:path"
import { canRun } from "./mcp/workspace.mjs"
import { privatePart } from "./memory/note.mjs"
import { planEdits } from "./post-edit.mjs"
import { observe } from "./receipts.mjs"
import { inspectLine } from "./rules.mjs"
import { check, digest, json, locked, parts, safePath, sessionFile, stat, write } from "./storage.mjs"

const hidden = (part) => privatePart.test(part) || part === "node_modules"
const revisionOf = (baseline, tree) => digest(JSON.stringify([baseline, tree]))

// Compare workspace bytes, including dirty and untracked files. A move has two
// independent sides. Only a side inside the selected scope belongs in the list.
function inventory(root, paths) {
  const files = new Map()
  const visited = new Set()
  let excluded = 0,
    bytes = 0
  function visit(path) {
    check(
      path.length <= 1024 && !path.includes("\\") && !path.includes("\ufffd"),
      "Unsupported path in scope",
    )
    if (parts(path).some(hidden)) {
      excluded++
      return
    }
    const file = safePath(root, path)
    const info = stat(file)
    if (!info) return
    const name = relative(root, realpathSync.native(file)).split(sep).join("/")
    check(!parts(name).some(hidden), "Cannot inventory a private path")
    if (visited.has(name)) return
    visited.add(name)
    check(visited.size <= 4096, "Narrow the change scope to 4096 entries")
    if (info.isDirectory()) {
      const entries = readdirSync(file)
      check(entries.length <= 4096, "Narrow the change scope to 4096 entries per directory")
      for (const child of entries.sort()) visit(name + "/" + child)
      return
    }
    check(info.isFile() && info.nlink === 1, "Unsupported file or hard link in change scope")
    bytes += info.size
    check(
      bytes <= 128 * 1024 * 1024 && info.size <= 64 * 1024 * 1024,
      "Narrow the change scope to 128 MiB and 64 MiB per file",
    )
    files.set(name, fingerprint(info, readFileSync(file)))
  }
  for (const path of paths) visit(path)
  return { files: [...files], excluded }
}

const fingerprint = (info, bytes) => (info.mode & 0o111) + "/" + digest(bytes)

function warnings(root, name, expected) {
  const file = safePath(root, name)
  const info = stat(file)
  check(info?.isFile() && info.nlink === 1, "Stale inventory or linked file")
  if (info.size > 1_048_576) return ["Review manually, file exceeds 1 MiB"]
  const bytes = readFileSync(file)
  check(fingerprint(info, bytes) === expected, "Stale inventory, restart paging")
  if (!isUtf8(bytes) || bytes.includes(0)) return ["Review manually, binary or non-UTF-8 file"]
  const issues = new Set()
  for (const line of bytes.toString().split(/\r?\n/)) inspectLine(line, issues)
  return [...issues]
}

function page(ctx, args, settings, saved, current, revision) {
  const { cursor = 0, limit = 32 } = args
  check(!cursor || args.revision, "Repeat revision to continue paging")
  check(args.revision === undefined || args.revision === revision, "Stale inventory revision, restart paging")
  const before = new Map(saved.files)
  const after = new Map(current.files)
  const names = [...new Set([...before.keys(), ...after.keys()])]
    .filter((name) => before.get(name) !== after.get(name))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  check(!cursor || cursor < names.length, "Cursor past final page")
  const selected = names.slice(cursor, cursor + Math.min(limit, 32))
  let plan = [],
    gap
  if (settings.checks) {
    try {
      plan = planEdits(
        ctx.root,
        selected.filter((name) => after.has(name)),
        settings,
      )
    } catch {
      gap = "Check suggestions unavailable. Inspect ignore rules and formatter configuration."
    }
  } else gap = "Edit checks disabled."
  const items = selected.map((name) => {
    const change = !after.has(name) ? "deleted" : before.has(name) ? "modified" : "added"
    const row = plan.find((item) => item.name === name)
    return {
      name,
      change,
      checked: false,
      ...(after.has(name) && settings.checks && { warnings: warnings(ctx.root, name, after.get(name)) }),
      formatter: row?.format?.tool ?? null,
      diagnostics: row?.diagnostics ?? false,
    }
  })
  const next = cursor + selected.length
  const excluded = { baseline: saved.excluded, current: current.excluded }
  return {
    revision,
    total: names.length,
    items,
    excluded,
    complete: !saved.excluded && !current.excluded && next === names.length,
    ...(next < names.length && { nextCursor: next }),
    gap,
    guidance:
      "Inventory only. Inspect deletions and warnings. Run approved formatter and diagnostic checks and verify with project tests.",
  }
}

export function changes(ctx, args, settings) {
  check(ctx.data && !ctx.child, "Change inventory requires an active lead with PLUGIN_DATA")
  const thread = sessionFile(ctx.session)
  const file = "changes/" + digest(JSON.stringify([ctx.root, ctx.session])) + ".json"
  return locked(ctx.data, thread + ".lock", () => {
    canRun(ctx)
    if (args.detail === "baseline") {
      const { paths } = args
      check(paths?.length && paths.length <= 256, "Supply 1–256 scoped paths")
      const initial = inventory(ctx.root, paths)
      const baseline = randomUUID()
      canRun(ctx)
      write(ctx.data, file, { baseline, paths, ...initial, revision: revisionOf(baseline, initial) })
      return {
        baseline,
        files: initial.files.length,
        excluded: initial.excluded,
        complete: initial.excluded === 0,
      }
    }
    const saved = json(ctx.data, file)
    check(
      args.baseline && saved?.baseline === args.baseline,
      "Missing or stale baseline for this workspace and thread",
    )
    const current = inventory(ctx.root, saved.paths)
    const revision = revisionOf(saved.baseline, current)
    const state = canRun(ctx)
    if (state && settings.checks && saved.revision !== revision) {
      // External writes may have no tool event. Invalidate once per observed
      // transition, including a revert to baseline after a passing check.
      observe(ctx, state, { incompleteEdit: true }, [])
      write(ctx.data, thread, state)
      write(ctx.data, file, { ...saved, revision })
    }
    const result = page(ctx, args, settings, saved, current, revision)
    canRun(ctx)
    return result
  })
}
