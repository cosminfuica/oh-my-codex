import { createHash, randomUUID } from "node:crypto"
import {
  lstatSync,
  mkdirSync,
  openSync,
  closeSync,
  fchmodSync,
  readFileSync,
  readdirSync,
  renameSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
  fsyncSync,
} from "node:fs"
import { isAbsolute, join, relative, sep } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

export const digest = (value) => createHash("sha256").update(value).digest("hex")
export const now = () => new Date().toISOString()
export const check = (condition, message) => {
  if (!condition) throw new Error(message)
}

export function string(value, label, max = 4096) {
  check(
    typeof value === "string" && value.trim() && value.length <= max && !value.includes("\0"),
    `${label} must be a nonempty string of at most ${max} characters`,
  )
  return value.trim()
}

export function slug(value, label = "key") {
  check(
    typeof value === "string" &&
      /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(value) &&
      !value.endsWith(".") &&
      !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(value),
    `Invalid ${label}. Use 1–80 letters, digits, hyphens, underscores or dots, starting with a letter or digit.`,
  )
  return value
}

export function parts(name) {
  check(typeof name === "string" && name && !isAbsolute(name), "Expected a workspace-relative path")
  const segments = name.split(/[\\/]/)
  for (const part of segments) {
    check(part && part !== "." && part !== ".." && !/[\u0000-\u001f:]/.test(part), "Invalid path segment")
  }
  return segments
}

export function stat(path) {
  return lstatSync(path, { throwIfNoEntry: false })
}

// All workspace state goes through this boundary. In particular a checked-in
// .oh-my-codex link must not redirect an installed MCP server outside the project.
export function safePath(root, name, createParents = false) {
  const segments = parts(name)
  let current = root
  for (const [i, part] of segments.entries()) {
    current = join(current, part)
    let info = stat(current)
    if (!info && createParents && i < segments.length - 1) {
      try {
        mkdirSync(current, { mode: 0o700 })
      } catch (error) {
        if (error.code !== "EEXIST") throw error
      }
      info = stat(current)
    }
    if (!info) continue
    check(!info.isSymbolicLink(), `Refusing symlink at ${current}`)
    if (i < segments.length - 1) check(info.isDirectory(), `Expected directory at ${current}`)
  }
  const rel = relative(root, current)
  check(rel && !isAbsolute(rel) && !rel.startsWith(".." + sep), "Path escaped workspace")
  return current
}

const MAX_STATE = 16 * 1024 * 1024
export function read(root, name, limit = MAX_STATE) {
  const path = safePath(root, name)
  const info = stat(path)
  if (!info) return null
  check(info.isFile() && info.size <= limit, `Expected a regular file under ${limit} bytes at ${name}`)
  return readFileSync(path, "utf8")
}

export function json(root, name) {
  const raw = read(root, name)
  if (raw === null) return null
  let value
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Error(`Invalid JSON at ${name}. Repair it before continuing.`)
  }
  check(value && typeof value === "object" && !Array.isArray(value), `Invalid state at ${name}`)
  return value
}

export function list(root, name, suffix) {
  const path = safePath(root, name)
  if (!stat(path)) return []
  return readdirSync(path, { withFileTypes: true })
    .filter((f) => f.isFile() && f.name.endsWith(suffix))
    .map((f) => f.name.slice(0, -suffix.length))
    .sort()
}

export function write(root, name, content, expectedMode, beforeReplace) {
  const path = safePath(root, name, expectedMode === undefined)
  const previous = stat(path)
  check(!previous || previous.isFile(), `Expected a regular file at ${name}`)
  if (expectedMode !== undefined) {
    check(previous?.nlink === 1 && (previous.mode & 0o777) === expectedMode, "File mode changed before write")
  }
  const body = typeof content === "string" ? content : JSON.stringify(content, null, 2) + "\n"
  check(Buffer.byteLength(body) <= MAX_STATE, `${name} too large. Split this workflow into phases.`)
  const temp = path + "." + randomUUID() + ".tmp"
  const fd = openSync(temp, "wx", previous ? previous.mode & 0o777 : 0o600)
  try {
    try {
      writeFileSync(fd, body)
      // Only a checked source edit restores mode bits masked by umask.
      if (expectedMode !== undefined) fchmodSync(fd, expectedMode)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    // A competing edit can land while the replacement is being flushed.
    beforeReplace?.()
    renameSync(temp, path)
  } finally {
    if (stat(temp)) unlinkSync(temp)
  }
}

function recoverLock(path, info) {
  const entries = readdirSync(path)
  if (!entries.length) {
    if (Date.now() - info.mtimeMs < 30_000) return false
  } else {
    const owner = entries.length === 1 && /^owner-(\d+)-[a-f0-9-]{36}$/.exec(entries[0])
    if (!owner || Number(owner[1]) <= 0) return false
    try {
      process.kill(Number(owner[1]), 0)
      return false
    } catch (error) {
      if (error.code !== "ESRCH") return false
    }
    // A racing reaper can remove only this generation's unique owner.
    rmdirSync(join(path, entries[0]))
  }
  rmdirSync(path)
  return true
}

function busy(path) {
  try {
    const info = stat(path)
    return !!info && (!info.isDirectory() || !recoverLock(path, info))
  } catch (error) {
    // Another writer recovered or released it first.
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error
    return true
  }
}

export function lockBusy(root, name) {
  return busy(safePath(root, name))
}

// Another writer's entry keeps a shared directory in place.
function release(path, owner) {
  if (stat(owner)) rmdirSync(owner)
  try {
    rmdirSync(path)
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error
  }
}

// mkdir stays the exclusive step, so older plugin processes still exclude us.
// The owner entry lets the next writer recover a lock its owner left behind.
// A writer recovering an old lock can remove our new directory before that entry lands, and another
// writer can replace it. So go in only when our entry is alone. Writers who share one back out.
function acquire(path, owner) {
  try {
    mkdirSync(path, { mode: 0o700 })
  } catch (error) {
    if (error.code !== "EEXIST") throw error
    return false
  }
  try {
    mkdirSync(owner, { mode: 0o700 })
    if (readdirSync(path).length === 1) return true
  } catch (error) {
    // Our new directory is gone. macOS answers EINVAL when that happens during the call.
    if (["ENOENT", "EINVAL"].includes(error.code)) return false
    release(path, owner)
    throw error
  }
  release(path, owner)
  return false
}

export function locked(root, name, work, deadline = performance.now() + 2000, onBusy) {
  const path = safePath(root, name, true)
  const owner = join(path, `owner-${process.pid}-${randomUUID()}`)
  while (!acquire(path, owner)) {
    if (!busy(path)) continue
    if (onBusy) return onBusy()
    check(
      performance.now() < deadline,
      `Busy: ${path}. Retry after the active writer finishes. If none is running, remove that lock directory.`,
    )
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
  }
  try {
    return work()
  } finally {
    release(path, owner)
  }
}

export function context(cwd, session, data) {
  check(isAbsolute(cwd), "Codex did not supply an absolute working directory")
  const root = realpathSync(cwd)
  check(stat(root).isDirectory(), "Missing project directory")
  return { root, session: slug(session, "thread id"), data, project: digest(root) }
}

export function sessionFile(id) {
  return `threads/${slug(id, "thread id")}.json`
}

export function interruptFile(state) {
  return sessionFile(state.session) + ".interrupt-" + digest(JSON.stringify([state.cwd, state.turn]))
}

export const vetoFile = (state) => interruptFile(state) + ".veto"

export function interrupted(data, state) {
  return (
    state.interrupted ||
    Boolean(stat(safePath(data, interruptFile(state))) || stat(safePath(data, vetoFile(state))))
  )
}

const childFile = (id) => `children/${slug(id, "agent id")}.json`

// Drop the oldest disposable entry, never a live binding. At saturation
// callers reserving new work must refuse it before publishing the launch.
export function retain(entries = [], item, protectedEntry, limit = 256) {
  if (entries.length < limit) return [...entries, item]
  const index = entries.findIndex((entry) => !protectedEntry(entry))
  return index < 0 ? entries : entries.toSpliced(index, 1).concat(item)
}

// A stop ends worker access. The lead still needs the dispatch and UUID role
// to assign the result and record evidence until this claim is resolved.
export function pendingResult(state, job) {
  return job.claimed && state.claims?.some((c) => c.active && c.name === job.name && c.tool === job.tool)
}

export function pinnedChild(state, id) {
  const job = state.dispatches?.find((j) => j.worker === id)
  return job
    ? !job.terminal || (job.marker && pendingResult(state, job))
    : state.childScopes?.some((s) => s.worker === id && s.marker)
}

// The child link outlives the bounded parent history. Its flag can only
// withhold permission, never recreate an assignment.
export function guardedChild(ctx, id) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(id)) return false
  const link = json(ctx.data, childFile(id))
  return link?.guarded && link.parent === ctx.session && link.cwd === ctx.root
}

// Codex reports the parent session on SubagentStart but supplies the child
// UUID as threadId on MCP requests. Only a host event can create this link.
// The parent holds the live set so stop/interrupt revokes it atomically.
export function childConflict(ctx, id) {
  const prior = json(ctx.data, childFile(id))
  return (
    id === ctx.session ||
    prior?.conflict ||
    (prior && (prior.parent !== ctx.session || prior.cwd !== ctx.root || prior.worker !== id)) ||
    Boolean(json(ctx.data, sessionFile(id)))
  )
}

export function bindChild(ctx, state, event, guarded) {
  const id = event.agent_id
  if (!id || id === ctx.session || state.interrupted) return
  const binding = {
    parent: ctx.session,
    worker: id,
    cwd: ctx.root,
    model: event.model ?? state.model,
    turn: event.turn_id,
    guarded: guarded || guardedChild(ctx, id),
  }
  if (childConflict(ctx, id)) binding.conflict = true
  write(ctx.data, childFile(id), binding)
  state.children = retain(
    state.children?.filter((worker) => worker !== id),
    id,
    (worker) => pinnedChild(state, worker),
  )
  return binding
}

export function resumeChild(ctx, state, worker, turn) {
  const link = json(ctx.data, childFile(worker))
  if (!link || link.guarded || childConflict(ctx, worker)) return
  return bindChild(ctx, state, { agent_id: worker, turn_id: turn, model: link.model }, false)
}

export function childBinding(data, id) {
  const link = json(data, childFile(id))
  if (!link) return
  const owner = json(data, sessionFile(link.parent))
  check(
    !link.conflict &&
      link.worker === id &&
      owner?.session === link.parent &&
      owner.cwd === link.cwd &&
      !interrupted(data, owner),
    "Worker has no active OMO workspace binding",
  )
  if (!owner.children?.includes(id)) {
    const error = new Error("Worker has no active OMO workspace binding")
    error.pending = owner.ordinary?.find((r) => r.worker === id && r.idle)?.pending
    throw error
  }
  return { owner, link }
}

// A child can request its first tool before the parent's follow-up reply reaches PostToolUse.
export async function requestContext(data, id, signal) {
  const deadline = performance.now() + 2000
  let pending
  for (;;) {
    try {
      const ctx = sessionContext(data, id)
      check(!pending || (ctx.child && ctx.turn === pending), "Worker changed before follow-up")
      return ctx
    } catch (error) {
      if (!error.pending || (pending && error.pending !== pending) || performance.now() >= deadline) {
        throw error
      }
      pending = error.pending
      await delay(20, undefined, { signal })
    }
  }
}

export function sessionContext(data, id) {
  check(
    data && id,
    "Missing Codex thread. Review the plugin hooks and start a fresh turn, or use the bundled CLI.",
  )
  const bound = json(data, sessionFile(id))
  const worker = childBinding(data, id)
  if (worker) {
    check(!bound, "Conflicting worker and lead bindings")
    const { owner, link } = worker
    const child = context(owner.cwd, id, data)
    check(child.root === owner.cwd, "Worker workspace changed")
    return { ...child, child: true, permission: "read-only", turn: link.turn, model: link.model }
  }
  check(
    bound?.cwd && bound.session === id,
    "Thread has no OMO workspace binding. Trust the hooks and submit a prompt, or use the bundled CLI.",
  )
  const ctx = context(bound.cwd, id, data)
  check(ctx.root === bound.cwd, "Workspace changed. Submit a new prompt before using OMO tools.")
  return {
    ...ctx,
    // A resumed desktop thread can have a SessionStart binding before the
    // first UserPromptSubmit. This is still a host-attested session.
    hostBound: true,
    permission: bound.awaitingPrompt && bound.permission !== "plan" ? "read-only" : bound.permission,
    turn: bound.turn,
    inputId: bound.inputId,
    model: bound.model,
    interrupted: interrupted(data, bound),
    hostVeto: bound.hostVeto,
    memoryDisabled: bound.memoryTurn?.disabled,
    planning: bound.planning,
    executing: bound.executing,
    planOnly: bound.planOnly,
    plans: bound.plans ?? [],
    reviewSpawns: bound.reviewSpawns ?? [],
    verifierSpawns: bound.verifierSpawns ?? [],
    dispatches: (bound.dispatches ?? []).map(({ memory, ...publicFields }) => publicFields),
    workerRoles: bound.workerRoles ?? [],
  }
}
