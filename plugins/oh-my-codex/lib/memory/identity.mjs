import { realpathSync } from "node:fs"
import { basename, dirname, join, relative, resolve } from "node:path"
import { config } from "../config.mjs"
import { check, digest, read, safePath, stat, write } from "../storage.mjs"
import { restrictMemory } from "./settings.mjs"

// Recognize only the standard, reciprocal Git admin layout. Do not execute
// checkout-supplied Git configuration or derive identity from the remote.
function pointer(dir, name) {
  const value = read(dir, name, 8192)?.trim()
  if (!value || /[\0\r\n]/.test(value)) throw new Error("Ambiguous Git pointer")
  return value
}

function layout(root) {
  for (let dir = root; ; dir = dirname(dir)) {
    const marker = join(dir, ".git")
    const entry = stat(marker)
    if (entry?.isDirectory()) return { common: marker }
    if (entry?.isFile()) {
      const target = pointer(dir, ".git").match(/^gitdir:\s+(.+)$/)?.[1]
      if (!target) return
      const admin = resolve(dir, target)
      const group = dirname(admin)
      const common = dirname(group)
      if (basename(common) !== ".git" || basename(group) !== "worktrees") return
      if (realpathSync(admin) !== admin || !stat(admin)?.isDirectory()) return
      if (resolve(admin, pointer(admin, "commondir")) !== common) return
      if (resolve(admin, pointer(admin, "gitdir")) !== marker) return
      if (!stat(join(admin, "HEAD"))?.isFile()) return
      const base = dirname(common)
      const main = join(base, relative(dir, root))
      if (realpathSync(main) !== main || !stat(main)?.isDirectory()) return
      // An independently cloned subproject in the main tree is another identity.
      for (let child = main; child !== base; child = dirname(child)) {
        if (stat(join(child, ".git"))) return
      }
      return { main, common }
    }
    if (entry || dirname(dir) === dir) return
  }
}

function checkout(root) {
  try {
    const found = layout(root)
    if (!found) return
    const { common } = found
    if (!stat(join(common, "objects"))?.isDirectory() || !stat(join(common, "HEAD"))?.isFile()) return
    const info = stat(common)
    if (info?.isDirectory()) {
      return { ...found, stamp: digest([info.dev, info.ino, info.birthtimeMs].join(":")) }
    }
  } catch {
    // Missing, oversized, linked or unreadable markers cannot authorize sharing.
    return
  }
}

// Preserve the original storage key for upgrades. After the first write in
// Git mode a different clone reusing that path gets its own storage key.
function bindPath(target, stamp) {
  const file = "memory/" + target.project + ".identity"
  const owner = read(target.data, file, 64)
  check(owner === null || /^[a-f0-9]{64}$/.test(owner), "Invalid memory clone binding")
  if (owner && owner !== stamp) {
    return { ...target, project: digest(target.project + "\0" + (stamp ?? "no-checkout")) }
  }
  if (!owner && stamp && target.settings.memoryPolicy.autoIdentity === "git") {
    return { ...target, claim: { file, stamp } }
  }
  return target
}

// Called only under the private identity's writer lock.
export function bindClone(ctx) {
  if (!ctx.claim) return
  const { file, stamp } = ctx.claim
  const owner = read(ctx.data, file, 64)
  check(
    (owner === null || owner === stamp) && checkout(ctx.root)?.stamp === stamp,
    "Memory checkout changed. Retry in the active project.",
  )
  if (owner === null) write(ctx.data, file, stamp)
}

export function scope(ctx, settings, workspaceOnly = false) {
  const local = { ...ctx, settings, shared: false }
  if (!settings.memory || !ctx.data) return local
  const git = settings.memoryPolicy.autoIdentity === "git"
  if (!git && !stat(safePath(ctx.data, "memory/" + ctx.project + ".identity"))) return local
  const repo = checkout(ctx.root)
  if (git && !workspaceOnly && repo?.main) {
    const primary = config(repo.main, ctx.home, ctx.model)
    if (primary.memoryPolicy.autoIdentity === "git") {
      const shared = {
        ...ctx,
        project: digest(repo.main),
        shared: true,
        settings: restrictMemory(settings, primary),
      }
      return bindPath(shared, repo.stamp)
    }
  }
  return bindPath(local, repo?.stamp)
}
