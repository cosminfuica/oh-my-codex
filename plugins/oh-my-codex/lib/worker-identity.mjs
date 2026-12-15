import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs"
import { basename, isAbsolute, relative, sep } from "node:path"
import { profileRoot } from "./config.mjs"
import { safePath, stat } from "./storage.mjs"

// Codex reports a path to the parent and a UUID to the worker. Only the
// session_meta header of the host-supplied child file can join them. Never
// scan sessions, search for a transcript, or use conversation entries.
function header(file) {
  if (!stat(file)?.isFile()) return
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!fstatSync(fd).isFile()) return
    const bytes = Buffer.alloc(256 * 1024)
    for (let offset = 0; offset < bytes.length; ) {
      const length = readSync(fd, bytes, offset, 4096, offset)
      if (!length) break
      const end = bytes.subarray(offset, offset + length).indexOf(10)
      if (end >= 0) {
        const line = JSON.parse(bytes.toString("utf8", 0, offset + end))
        if (line.type === "session_meta") return line.payload
        return
      }
      offset += length
    }
  } finally {
    closeSync(fd)
  }
}

// A supplied but unusable identity is different from an ephemeral thread
// with no local header. Never use a timing-based fallback for the former.
export function childIdentity(event, home) {
  if (!event.transcript_path) return { kind: "absent" }
  const invalid = { kind: "invalid" }
  try {
    const root = profileRoot(home)
    const file = event.transcript_path
    if (!isAbsolute(file) || !basename(file).endsWith("-" + event.agent_id + ".jsonl")) return invalid
    const name = relative(root, file)
    if (!name.startsWith("sessions" + sep)) return invalid
    const meta = header(safePath(root, name))
    if (meta?.id !== event.agent_id || meta.session_id !== event.session_id) return invalid
    const spawn = meta.source?.subagent?.thread_spawn
    if ((meta.parent_thread_id ?? spawn?.parent_thread_id) !== event.session_id) return invalid
    if (spawn?.parent_thread_id && spawn.parent_thread_id !== event.session_id) return invalid
    const path = meta.agent_path ?? spawn?.agent_path
    if (typeof path !== "string" || !/^\/root\/[a-z0-9_]+$/.test(path)) return invalid
    if (spawn?.agent_path && spawn.agent_path !== path) return invalid
    return { kind: "named", name: path.slice(6) }
  } catch {
    // Metadata may not exist on a remote store. Deny uncertain bindings.
    return invalid
  }
}
