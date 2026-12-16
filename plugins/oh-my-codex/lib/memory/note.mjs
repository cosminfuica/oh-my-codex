import { readFileSync } from "node:fs"
import { check, digest, now, parts, safePath, slug, stat, string } from "../storage.mjs"

const prefix = "---\nomc-memory-v1: "
const kinds = new Set(["lesson", "fact", "agreement", "decision"])
const credentials =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[a-zA-Z0-9_-]{20,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|AKIA[A-Z0-9]{16}|xox[baprs]-[\w-]{12,})|\b(?:password|passwd|api[_-]?key|token|secret|access[_-]?token|client[_-]?secret)["']?\s*[:=]\s*(?:"(?:\\.|[^"\\]){6,}"|'(?:\\.|[^'\\]){6,}'|\S{6,})|\bbearer\s+[\w./+~-]{8,}|:\/\/[^/\s:]+:[^/\s@]+@/i
const encodedSecret =
  /\b(?:npm_[a-z\d]{28,}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|authorization:\s*basic\s+[\w+/=]{8,})/i
const transcript =
  /<(?:user_message|assistant_message|tool_response|tool_call|environment_context|system-reminder)\b|^\s*(?:user|assistant|system|tool(?: output)?)\s*:\s|(?:^|\n)\s*\{"(?:type":"(?:response_item|event_msg)|role":"(?:assistant|user|tool))"/im
export const privatePart =
  /^(?:\.env(?:\..*)?|\.git|\.ssh|\.aws|\.codex|\.oh-my-codex|\.npmrc|\.netrc|id_rsa|credentials?(?:\..*)?|secrets?(?:\..*)?|.*\.(?:key|pem|pfx|p12|log|jsonl))$/i

function clean(value) {
  check(!credentials.test(value) && !encodedSecret.test(value), "Remove credentials before saving memory")
  check(!transcript.test(value), "Do not save transcripts or tool output as memory")
  return value
}

function sourceName(path) {
  const segments = parts(clean(string(path, "source", 240)))
  check(!segments.some((part) => privatePart.test(part)), "Private or invalid memory source")
  return segments.join("/")
}

export function snapshot(root, path) {
  const file = safePath(root, sourceName(path))
  const info = stat(file)
  check(info?.isFile() && info.size <= 1_048_576, "Expected a regular memory source file up to 1 MiB")
  return { path, hash: digest(readFileSync(file)) }
}

function fields(items = [], label, limit, max) {
  check(Array.isArray(items) && items.length <= limit, "Supply up to " + limit + " " + label)
  return [...new Set(items.map((item) => clean(string(item, label, max))))].sort((a, b) => a.localeCompare(b))
}

function metadata(args) {
  const kind = args.kind ?? "fact"
  const pinned = args.pinned ?? false
  check(kinds.has(kind) && typeof pinned === "boolean", "Invalid memory kind or pin")
  const tags = fields(args.tags, "tags", 12, 64)
  const workers = fields(args.workers, "workers", 12, 48)
  check(
    workers.every((w) => /^(?:\*|(?:category:)?[a-z]+(?:-[a-z]+)*)$/.test(w) && w !== "plan-reviewer"),
    "Invalid memory worker scope",
  )
  const ttlDays = args.ttlDays
  check(
    ttlDays === undefined || (Number.isSafeInteger(ttlDays) && ttlDays >= 1 && ttlDays <= 3650),
    "Use a lifetime of 1–3650 days",
  )
  return { kind, pinned, tags, workers, ttlDays }
}

export function candidate(ctx, args, verified) {
  const key = clean(slug(args.key, "memory key"))
  const text = clean(string(args.text, "memory text", verified ? 900 : 3000))
  if (verified) {
    check(
      !args.pinned && (!args.kind || args.kind === "lesson"),
      "Reflection creates lessons only. Agreements and pins require explicit notes.",
    )
    check(
      !/```|[\r\n]|^(?:ℹ|#)\s+(?:tests|pass|fail)\s+\d+|^\$\s/.test(text),
      "Distill a short single-paragraph lesson without tool logs",
    )
  }
  const sources = fields(args.sources, "sources", 4, 240).map((path) => snapshot(ctx.root, sourceName(path)))
  const data = metadata({ ...args, kind: verified ? "lesson" : args.kind })
  return { key, text, ...data, sources, origin: verified ? "verified" : "manual", updated: now() }
}

export function encode({ key, text, revision, ...meta }) {
  return prefix + JSON.stringify(meta) + "\n---\n" + text + "\n"
}

export function decode(key, revision, raw) {
  const legacy = !raw.startsWith(prefix)
  const end = legacy ? -1 : raw.indexOf("\n---\n", prefix.length)
  check(legacy || end > 0, "Invalid OMO memory header")
  const meta = legacy ? { origin: "legacy", sources: [] } : JSON.parse(raw.slice(prefix.length, end))
  const text = string(legacy ? raw.trimEnd() : raw.slice(end + 5).trimEnd(), "memory text", 3000)
  if (!legacy) {
    check(
      ["manual", "verified", "approved"].includes(meta.origin) && Number.isFinite(Date.parse(meta.updated)),
      "Invalid OMO memory provenance",
    )
    check(Array.isArray(meta.sources) && meta.sources.length <= 4, "Invalid memory sources")
    for (const { path, hash } of meta.sources) {
      check(sourceName(path) === path && /^[a-f0-9]{64}$/.test(hash), "Invalid memory source")
    }
  }
  const unsafe = [key, text].some(
    (value) => credentials.test(value) || encodedSecret.test(value) || transcript.test(value),
  )
  return {
    key,
    revision,
    text,
    ...metadata(meta),
    origin: meta.origin,
    updated: meta.updated,
    sources: meta.sources,
    unsafe,
  }
}

export function stale(root, note, cache = new Map()) {
  if (note.unsafe || (note.ttlDays && Date.parse(note.updated) + note.ttlDays * 86_400_000 <= Date.now())) {
    return true
  }
  return note.sources.some(({ path, hash }) => {
    if (!cache.has(path)) {
      try {
        cache.set(path, snapshot(root, path).hash)
      } catch {
        cache.set(path, null)
      }
    }
    return cache.get(path) !== hash
  })
}

export function equivalent(first, second) {
  return (
    first.text === second.text &&
    JSON.stringify(metadata(first)) === JSON.stringify(metadata(second)) &&
    JSON.stringify(first.sources) === JSON.stringify(second.sources)
  )
}

export function normalized(text) {
  return text.normalize("NFKC").replaceAll(/\s+/g, " ").trim().toLowerCase()
}
