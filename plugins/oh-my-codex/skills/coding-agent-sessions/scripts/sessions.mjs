// Read-only handoff reader. An explicit source and directory are mandatory.
// Never scan home, discover account databases or load files at session startup.
import { closeSync, constants, fstatSync, openSync, opendirSync, readSync, realpathSync } from "node:fs"
import { isAbsolute, join, relative, resolve } from "node:path"
import { parseArgs } from "node:util"
import { check, safePath, stat } from "../../../lib/storage.mjs"

const MiB = 1024 * 1024
const maxLine = 2 * MiB
const maxFile = 128 * MiB
const options = Object.fromEntries(
  ["source", "root", "path", "query", "limit", "before", "after"].map((k) => [k, { type: "string" }]),
)

function bounded(value, fallback, min, max) {
  if (value === undefined) return fallback
  const n = Number(value)
  check(
    /^[0-9]+$/.test(value) && Number.isSafeInteger(n) && n >= min && n <= max,
    "Invalid limit or message index",
  )
  return n
}

// Buffer at most one bounded record. Overlong tool results do not hide later
// user messages. Stop immediately after a missing or foreign session header.
function* records(fd, state) {
  const block = Buffer.alloc(65_536)
  let parts = [],
    size = 0,
    count
  function parse() {
    try {
      if (!size) return
      if (size > maxLine) {
        state.skipped++
        return
      }
      return JSON.parse(Buffer.concat(parts, size).toString("utf8"))
    } catch {
      state.skipped++
    } finally {
      size = 0
      parts = []
    }
  }
  let remaining = maxFile
  while (remaining && (count = readSync(fd, block, 0, Math.min(block.length, remaining)))) {
    remaining -= count
    let at = 0
    while (at < count) {
      let end = block.subarray(0, count).indexOf(10, at)
      if (end < 0) end = count
      size += end - at
      if (size <= maxLine) parts.push(Buffer.from(block.subarray(at, end)))
      if (end < count) yield parse()
      at = end + 1
    }
  }
  if (size) yield parse()
}

function visible(row, source) {
  if (source === "codex") {
    if (row?.type !== "event_msg") return
    const event = row.payload
    if (!["user_message", "agent_message"].includes(event?.type) || typeof event.message !== "string") return
    return { role: event.type === "user_message" ? "user" : "assistant", text: event.message }
  }
  const m = row?.message
  if (row?.type !== "message" || !["user", "assistant"].includes(m?.role)) return
  const text =
    typeof m.content === "string"
      ? m.content
      : Array.isArray(m.content)
        ? m.content
            .filter((p) => p?.type === "text" && typeof p.text === "string")
            .map((p) => p.text)
            .join("\n")
        : ""
  return { role: m.role, text }
}

// Best effort only. Exclude an entire turn for common secret assignments.
function sensitive(text) {
  return /(?:\b(?:authorization|cookie|set-cookie|password|passphrase|[a-z0-9_]*(?:api[_-]?key|token|secret))["']?\s*[:=]|-----BEGIN [\w ]*PRIVATE KEY-----|\bbearer\s+\S+|\b(?:sk[-_]|gh[pousr]_)[a-z0-9_-]{12,})/i.test(
    text,
  )
}

function inspect(root, path, mode, opts, budget) {
  check(path.endsWith(".jsonl"), "Expected a relative JSONL session path")
  const file = safePath(root, path)
  const info = stat(file)
  check(
    info?.isFile() && info.nlink === 1 && info.size <= maxFile,
    "Expected a regular, unlinked session of at most 128 MiB",
  )
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const current = fstatSync(fd)
    check(
      current.isFile() && current.ino === info.ino && current.dev === info.dev && current.size <= maxFile,
      "Session changed",
    )
    const state = { skipped: 0 },
      stream = records(fd, state)
    const header = stream.next().value
    const meta =
      opts.source === "codex"
        ? header?.type === "session_meta" && header.payload
        : header?.type === "session" && header
    if (
      !meta ||
      typeof meta.cwd !== "string" ||
      !isAbsolute(meta.cwd) ||
      resolve(meta.cwd) !== opts.cwd ||
      typeof meta.id !== "string" ||
      !/^[\w.-]{1,120}$/.test(meta.id)
    ) {
      return
    }
    const row = { path, id: meta.id, modified: current.mtime.toISOString() }
    if (mode === "list") return row
    if (budget.remaining < current.size) {
      budget.partial = true
      return
    }
    budget.remaining -= current.size
    const messages = []
    let index = 0
    for (const value of stream) {
      if (["session", "session_meta"].includes(value?.type)) return
      const msg = visible(value, opts.source)
      if (!msg?.text.trim()) continue
      index++
      if (index <= opts.after || index >= opts.before) continue
      if (sensitive(msg.text)) {
        state.skipped++
        continue
      }
      if (mode === "search") {
        const pos = msg.text.toLowerCase().indexOf(opts.query)
        if (pos < 0) continue
        return { ...row, index, role: msg.role, snippet: msg.text.slice(Math.max(0, pos - 80), pos + 180) }
      }
      if (messages.length === opts.limit && opts.after > 0) continue
      messages.push({
        index,
        role: msg.role,
        text: msg.text.slice(0, 2048),
        truncated: msg.text.length > 2048,
      })
      if (messages.length > opts.limit) messages.shift()
    }
    if (mode === "read") return { ...row, messages, visibleCount: index, skipped: state.skipped }
    if (state.skipped) budget.partial = true
  } finally {
    closeSync(fd)
  }
}

function candidates(root, budget) {
  const paths = []
  let entries = 0
  function visit(dir, depth) {
    const handle = opendirSync(dir)
    try {
      let item
      while ((item = handle.readSync())) {
        if (++entries > 10_000) {
          budget.partial = true
          return
        }
        const file = join(dir, item.name)
        if (item.isDirectory() && depth < 4) visit(file, depth + 1)
        else if (item.isFile() && item.name.endsWith(".jsonl")) {
          const info = stat(file)
          if (info) paths.push({ path: relative(root, file), time: info.mtimeMs })
        }
      }
    } finally {
      handle.closeSync()
    }
  }
  visit(root, 0)
  if (paths.length > 256) budget.partial = true
  return paths.sort((a, b) => b.time - a.time).slice(0, 256)
}

function main() {
  const { values, positionals } = parseArgs({ options, allowPositionals: true })
  const [mode] = positionals
  check(
    positionals.length === 1 &&
      ["list", "search", "read"].includes(mode) &&
      ["codex", "omo"].includes(values.source) &&
      values.root?.trim(),
    "Usage: sessions.mjs list|search|read --source codex|omo --root <authorized session directory> [--query text | --path file.jsonl]",
  )
  const root = resolve(values.root)
  check(stat(root)?.isDirectory() && root !== resolve(root, ".."), "Specify a non-linked session directory")
  const opts = {
    ...values,
    cwd: realpathSync(process.cwd()),
    limit: bounded(values.limit, 10, 1, 25),
    before: bounded(values.before, Infinity, 1, Number.MAX_SAFE_INTEGER),
    after: bounded(values.after, 0, 0, Number.MAX_SAFE_INTEGER),
    query: values.query?.trim().toLowerCase(),
  }
  const budget = { remaining: 256 * MiB, partial: false }
  check(!values.path || mode === "read", "Use --path only with read")
  check(!values.query || mode === "search", "Use --query only with search")
  if (mode === "read") {
    check(values.path && opts.before > opts.after, "Supply --path and a valid range")
    const row = inspect(root, values.path, mode, opts, budget)
    check(row, "Session does not belong to this source and current workspace")
    return row
  }
  check(!values.before && !values.after, "Only read accepts a message range")
  check(
    mode !== "search" || (opts.query && opts.query.length <= 256),
    "Search requires a literal --query of 1–256 characters",
  )
  const results = []
  for (const { path } of candidates(root, budget)) {
    if (results.length >= opts.limit) {
      budget.partial = true
      break
    }
    try {
      const row = inspect(root, path, mode, opts, budget)
      if (row) results.push(row)
    } catch {
      budget.partial = true
    }
  }
  return { results, partial: budget.partial }
}

try {
  console.log(JSON.stringify(main()))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
