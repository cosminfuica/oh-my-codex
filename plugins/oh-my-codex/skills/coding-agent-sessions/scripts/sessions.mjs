// Read-only handoff reader. An explicit source and directory are mandatory.
// Never scan home, discover account databases or load files at session startup.
import { closeSync, constants, fstatSync, openSync, opendirSync, readSync, realpathSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { parseArgs } from "node:util"
import { config } from "../../../lib/config.mjs"
import { readSource } from "../../../lib/mcp/read.mjs"
import { sensitive } from "../../../lib/memory/note.mjs"
import { check, safePath, stat } from "../../../lib/storage.mjs"

const MiB = 1024 * 1024
const maxLine = 2 * MiB
const maxFile = 128 * MiB
const options = Object.fromEntries(
  ["source", "root", "path", "query", "query-file", "limit", "before", "after", "pick"].map((k) => [
    k,
    { type: "string" },
  ]),
)

function queryFile(root, path) {
  if (path === "-") {
    const bytes = Buffer.alloc(1025)
    let size = 0,
      count
    while ((count = readSync(0, bytes, size, bytes.length - size))) {
      size += count
      check(size < bytes.length, "Search input exceeds 1024 bytes")
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size))
  }
  const page = readSource({ root }, { path })
  check(!page.nextOffset && page.text.length <= 1024, "Search input too large")
  return page.text
}

// Project only previously validated, visible fields. Keep partial and skipped indicators.
function project(result, mode, pick) {
  if (pick === undefined) return result
  const fields = new Set(pick.split(",").map((key) => key.trim()))
  const allowed = mode === "read" ? ["index", "role", "text", "truncated"] : ["id", "path", "modified"]
  if (mode === "search") allowed.push("index", "role", "snippet")
  check(
    [...fields].every((field) => allowed.includes(field)),
    "Unknown session result field",
  )
  const select = (row) => Object.fromEntries([...fields].map((field) => [field, row[field]]))
  if (mode !== "read") return { ...result, results: result.results.map(select) }
  const { messages, visibleCount, skipped, partial } = result
  return {
    messages: messages.map(select),
    visibleCount,
    skipped,
    partial: partial || messages.some((m) => m.truncated),
  }
}

function bounded(value, fallback, min, max) {
  if (value === undefined) return fallback
  const n = Number(value)
  check(
    /^[0-9]+$/.test(value) && Number.isSafeInteger(n) && n >= min && n <= max,
    "Invalid limit or message index",
  )
  return n
}

// Check identity even on oversized rows. Beyond 4 MiB we cannot certify the file.
function* records(fd, state) {
  const block = Buffer.alloc(65_536)
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let parts = [],
    size = 0,
    count
  function parse() {
    state.oversized = size > maxLine
    const raw = decoder.decode(Buffer.concat(parts, size))
    size = 0
    parts = []
    if (!raw.trim()) return
    try {
      return JSON.parse(raw)
    } catch {
      check(!raw.includes("{"), "Unverifiable session record")
      state.skipped++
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
      check(size <= 4 * MiB, "Session record exceeds validation limit")
      parts.push(Buffer.from(block.subarray(at, end)))
      if (end < count) yield parse()
      at = end + 1
    }
  }
  if (size) yield parse()
}

function hidden(value) {
  return (
    value?.hidden ||
    value?.private ||
    (value?.role !== undefined && !["user", "assistant"].includes(value.role)) ||
    (value?.visible !== undefined && value.visible !== true) ||
    (value?.visibility !== undefined && value.visibility !== "visible") ||
    (value?.channel !== undefined && !["commentary", "final"].includes(value.channel))
  )
}

function visible(row, source) {
  if (hidden(row)) return
  if (source === "codex") {
    if (row?.type !== "event_msg") return
    const event = row.payload
    if (
      !["user_message", "agent_message"].includes(event?.type) ||
      typeof event.message !== "string" ||
      hidden(event)
    ) {
      return
    }
    const role = event.type === "user_message" ? "user" : "assistant"
    if (event.role !== undefined && event.role !== role) return
    return { role, text: event.message }
  }
  const m = row?.message
  if (row?.type !== "message" || !["user", "assistant"].includes(m?.role) || hidden(m)) return
  const text =
    typeof m.content === "string"
      ? m.content
      : Array.isArray(m.content)
        ? m.content
            .filter((p) => p?.type === "text" && typeof p.text === "string" && !hidden(p))
            .map((p) => p.text)
            .join("\n")
        : ""
  return { role: m.role, text }
}

// Check the entire message before extracting a snippet or clipping its tail.
function privateText(text) {
  return (
    sensitive(text) ||
    /[\\/]users[\\/]|\/home\/|:\/\/[^\s/?#@]+@/i.test(text) ||
    /(?:\b(?:authorization|cookie|set-cookie|password|passphrase|\w*(?:api[_-]?key|token|secret))["']?\s*[:=]|-----BEGIN [\w ]*PRIVATE KEY-----|\bbearer\s+\S+|\b(?:sk[-_]|gh[pousr]_)[a-z0-9_-]{12,})/i.test(
      text,
    )
  )
}

function sameSession(value, cwd, id) {
  return (
    (value?.cwd === undefined || value.cwd === cwd) &&
    (value?.session_id === undefined || value.session_id === id) &&
    (value?.thread_id === undefined || value.thread_id === id)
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
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const current = fstatSync(fd)
    check(
      current.isFile() &&
        current.ino === info.ino &&
        current.dev === info.dev &&
        current.nlink === 1 &&
        current.size <= maxFile,
      "Session changed",
    )
    if (budget.remaining < current.size) {
      budget.partial = true
      return
    }
    budget.remaining -= current.size
    const state = { skipped: 0 },
      stream = records(fd, state)
    const header = stream.next().value
    const codex = opts.source === "codex"
    check(["session_meta", "session"].includes(header?.type), "Missing session header")
    if (header.type !== (codex ? "session_meta" : "session")) return
    const meta = codex ? header.payload : header
    check(typeof meta?.cwd === "string", "Missing session workspace")
    if (meta.cwd !== opts.cwd) return
    check(
      !state.oversized &&
        !hidden(header) &&
        !hidden(meta) &&
        typeof meta.id === "string" &&
        /^[\w.-]{1,120}$/.test(meta.id) &&
        !meta.source?.subagent &&
        !meta.parent_thread_id &&
        (meta.agent_path === undefined || meta.agent_path === "/root") &&
        sameSession(header, opts.cwd, meta.id) &&
        sameSession(meta, opts.cwd, meta.id) &&
        !privateText(meta.id) &&
        !privateText(path),
      "Invalid or private session identity",
    )
    const row = { path, id: meta.id, modified: current.mtime.toISOString() }
    const foreign = codex ? ["message"] : ["event_msg", "turn_context", "response_item"]
    const messages = []
    let firstRequest = null,
      outcome = null,
      requested = false
    let index = 0,
      match
    for (const value of stream) {
      if (!value) continue
      check(
        typeof value.type === "string" &&
          !["session", "session_meta"].includes(value.type) &&
          !foreign.includes(value.type) &&
          (value.type !== "turn_context" || value.payload?.cwd === opts.cwd) &&
          sameSession(value, opts.cwd, meta.id) &&
          sameSession(value.payload, opts.cwd, meta.id) &&
          sameSession(value.message, opts.cwd, meta.id),
        "Mixed session or workspace",
      )
      if (state.oversized) {
        state.skipped++
        outcome = null
        continue
      }
      if (mode === "list" || match) continue
      const msg = visible(value, opts.source)
      if (!msg?.text.trim()) continue
      index++
      if (index <= opts.after || index >= opts.before) continue
      const omitted = privateText(msg.text)
      if (mode === "digest") {
        const limit = msg.role === "user" ? 1500 : 1000
        const excerpt = omitted
          ? null
          : { index, text: msg.text.slice(0, limit), truncated: msg.text.length > limit }
        if (omitted) state.skipped++
        if (msg.role === "user") {
          if (!requested) firstRequest = excerpt
          requested = true
          outcome = null
        } else if (requested) {
          const item = codex ? value.payload : value.message
          if (![value.channel, item.channel, item.phase].includes("commentary")) outcome = excerpt
        }
        continue
      }
      if (omitted) {
        state.skipped++
        continue
      }
      if (mode === "search") {
        const pos = msg.text.toLowerCase().indexOf(opts.query)
        if (pos < 0) continue
        match = { ...row, index, role: msg.role, snippet: msg.text.slice(Math.max(0, pos - 80), pos + 180) }
        continue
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
    const last = stat(safePath(root, path))
    check(
      last?.ino === current.ino &&
        last.dev === current.dev &&
        last.nlink === 1 &&
        last.size === current.size &&
        last.ctimeMs === current.ctimeMs,
      "Session changed",
    )
    if (state.skipped) budget.partial = true
    if (mode === "digest") {
      const partial = Boolean(budget.partial || firstRequest?.truncated || outcome?.truncated)
      return { ...row, firstRequest, outcome, visibleCount: index, skipped: state.skipped, partial }
    }
    if (mode === "read") {
      return { ...row, messages, visibleCount: index, skipped: state.skipped, partial: budget.partial }
    }
    return mode === "list" ? row : match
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
        else if (item.isDirectory() || item.isSymbolicLink()) budget.partial = true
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
  const { values, positionals, tokens } = parseArgs({ options, allowPositionals: true, tokens: true })
  check(
    tokens.filter((token) => token.kind === "option").length === Object.keys(values).length,
    "Duplicate session option",
  )
  const [mode] = positionals
  check(
    positionals.length === 1 &&
      ["list", "search", "read", "digest"].includes(mode) &&
      ["codex", "omo"].includes(values.source) &&
      values.root?.trim(),
    "Usage: sessions.mjs list|search|read|digest --source codex|omo --root <authorized session directory> [--query text | --path file.jsonl]",
  )
  const cwd = realpathSync(process.cwd())
  const settings = config(cwd)
  check(
    !settings.invalid && !settings.disabledSkills.includes("coding-agent-sessions"),
    "Session lookup disabled or invalid settings",
  )
  const from = values["query-file"]
  if (from !== undefined) {
    check(mode === "search" && values.query === undefined, "Supply one search input")
    values.query = queryFile(cwd, from)
  }
  const root = resolve(values.root)
  check(
    stat(root)?.isDirectory() && root !== resolve(root, "..") && realpathSync(root) === root,
    "Specify a non-linked session directory",
  )
  const opts = {
    ...values,
    cwd,
    limit: bounded(values.limit, 10, 1, 25),
    before: bounded(values.before, Infinity, 1, Number.MAX_SAFE_INTEGER),
    after: bounded(values.after, 0, 0, Number.MAX_SAFE_INTEGER),
    query: values.query?.trim().toLowerCase(),
  }
  const budget = { remaining: 256 * MiB, partial: false }
  check(!values.path || ["read", "digest"].includes(mode), "Use --path only with read or digest")
  check(!values.query || mode === "search", "Use --query only with search")
  if (mode === "read" || mode === "digest") {
    if (mode === "digest") {
      check(
        Object.keys(values).every((key) => ["source", "root", "path"].includes(key)),
        "Digest takes one exact session path",
      )
    }
    check(values.path && opts.before > opts.after, "Supply --path and a valid range")
    const row = inspect(root, values.path, mode, opts, budget)
    check(row, "Session does not belong to this source and current workspace")
    return project(row, mode, values.pick)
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
  return project({ results, partial: budget.partial }, mode, values.pick)
}

try {
  console.log(JSON.stringify(main()))
} catch (error) {
  console.error(
    error.code || /[/\\]/.test(error.message)
      ? "Cannot inspect session. Check arguments and use a regular, unlinked path."
      : error.message,
  )
  process.exitCode = 1
}
