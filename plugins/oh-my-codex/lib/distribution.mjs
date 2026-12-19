import { lstatSync, readFileSync, readdirSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"
import { check, digest as sha256, json, sessionFile } from "./storage.mjs"

export function inventory(dir) {
  if (!lstatSync(dir).isDirectory()) throw new Error("Expected a plugin directory")
  /** @type {string[]} */
  const files = []
  function visit(base) {
    for (const item of readdirSync(base, { withFileTypes: true })) {
      if (item.name === ".DS_Store" && item.isFile()) continue
      const path = join(base, item.name)
      if (item.isDirectory()) visit(path)
      else if (item.isFile() && lstatSync(path).isFile()) files.push(relative(dir, path).split(sep).join("/"))
      else throw new Error("Unexpected link or non-file in plugin at " + relative(dir, path))
    }
  }
  visit(dir)
  return new Map(files.sort().map((file) => [file, readFileSync(join(dir, file))]))
}

export function fingerprint(files, cached = false) {
  const hashes = Object.fromEntries([...files].map(([path, data]) => [path, sha256(data)]))
  let version = null
  try {
    const manifest = JSON.parse(files.get("plugin.json").toString("utf8"))
    if (typeof manifest.version !== "string" || !manifest.version) throw new Error("Missing plugin version")
    version = manifest.version
  } catch (error) {
    // A missing or corrupt cached manifest must still appear in the byte comparison.
    if (!cached) throw error
  }
  return { version, digest: sha256(JSON.stringify(hashes)) }
}

// Always inspect this module's own installation, never a caller-selected path.
export function distribution() {
  const files = inventory(resolve(import.meta.dirname, ".."))
  const manifest = (name) => JSON.parse(files.get(name).toString("utf8"))
  return {
    ...fingerprint(files),
    files: files.size,
    skills: [...files.keys()].filter((name) => /^skills\/[^/]+\/SKILL\.md$/.test(name)).length,
    hooks: Object.keys(manifest("hooks/hooks.json").hooks),
    servers: Object.keys(manifest("mcp.json").mcpServers),
  }
}

// Only Codex can unload a thread. Report outstanding callbacks separately from host termination.
export function restartCheck(ctx) {
  check(ctx.hostBound && !ctx.child, "Check restart from the bound lead thread")
  const state = json(ctx.data, sessionFile(ctx.session))
  check(state?.session === ctx.session && state.cwd === ctx.root, "Thread changed before inspection")
  const jobs = state.dispatches ?? []
  const pendingStops = jobs.filter((job) => job.worker && job.terminal && !job.stopped).length
  const busy = Boolean(
    state.children?.length ||
      state.workerStarts?.length ||
      state.launchGroup?.calls?.length ||
      jobs.some((job) => !job.terminal || job.conflict),
  )
  const { version, digest } = distribution()
  const current = ctx.startup ? digest === ctx.startup.digest : null
  const reason = busy
    ? "workers_active"
    : pendingStops
      ? "stop_pending"
      : current === null
        ? "unknown_runtime"
        : current
          ? "already_current"
          : "reopen_required"
  return {
    thread: ctx.session,
    restarted: false,
    reason,
    pendingStops,
    plugin: { version, digest, current },
    startup: ctx.startup && { version: ctx.startup.version, digest: ctx.startup.digest },
    next:
      busy || pendingStops
        ? "Reconcile Codex handles and wait for SubagentStop before replacing this installation."
        : current === null
          ? "Check runtime in the owning Codex thread."
          : current
            ? "The running plugin matches its files. Check the Codex build separately."
            : "Pause work, check queued messages, let this turn finish and reopen the same thread in Codex. Verify the thread and runtime digest before resuming.",
  }
}
