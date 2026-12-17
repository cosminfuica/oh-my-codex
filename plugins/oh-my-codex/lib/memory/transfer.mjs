import { check, digest, string } from "../storage.mjs"
import { candidate, snapshot, stale } from "./note.mjs"

// Only data the destination can independently check travels. Never carry grants,
// startup pins, project identity, Git history or outstanding decisions.
function pack(ctx, note) {
  const { key, kind, text, tags, sources, ttlDays, updated } = note
  check(sources.length && !stale(ctx.root, note), "Transfer requires current public project sources")
  const data = {
    version: 1,
    key,
    kind,
    text,
    tags,
    sources: sources.map(({ path, hash }) => ({ path, hash })),
    ttlDays,
    updated: ttlDays ? new Date(updated).toISOString() : undefined,
  }
  check(
    text.length <= 900 &&
      [text, ...tags, ...sources.map((s) => s.path)].every(
        (v) => !/[\r\n]|```|(?:\/Users\/|\/home\/|[A-Z]:[\\/]Users[\\/])|[\w.+-]+@[\w.-]+\.[a-z]+/i.test(v),
      ),
    "Transfer only short public facts without private paths, email addresses or logs",
  )
  return JSON.stringify(data)
}

export function exportNote(ctx, all, args, turn) {
  check(
    Object.keys(args).every((k) => k === "action" || k === "key"),
    "Export only one note",
  )
  const key = string(args.key, "memory key", 80)
  check(turn.decision === "export " + digest(key), "Send export memory <key> to select one note")
  const note = all.find((n) => n.key === key)
  check(note && !note.unsafe, "Unknown or unsafe memory key")
  for (const { path } of note.sources) snapshot(ctx.root, path, true)
  const bundle = pack(ctx, note)
  const checksum = digest(bundle)
  return {
    bundle,
    checksum,
    selection: "preview transfer " + checksum + " " + JSON.stringify(note.sources.map((s) => s.path)),
    guidance:
      "Review this unencrypted snapshot locally before making it available to the destination Lead. Verify matching source paths and send the selection separately. No permissions or future updates travel.",
  }
}

export function unpack(ctx, bundle, turn) {
  let data
  try {
    data = JSON.parse(string(bundle, "transfer bundle", 16_384))
  } catch {
    throw new Error("Expected a bounded JSON transfer bundle")
  }
  check(
    data?.version === 1 && Array.isArray(data.sources) && data.sources.length > 0 && data.sources.length <= 4,
    "Invalid transfer format or sources",
  )
  const sources = data.sources.map((s) => s?.path)
  check(
    turn.selected === "transfer:" + digest(digest(bundle) + ":" + JSON.stringify(sources)),
    "Select this exact transfer checksum and source array in a direct user message",
  )
  const { key, text, kind, tags, ttlDays, updated } = data
  const note = candidate(ctx, { action: "preview", key, text, kind, tags, ttlDays, sources }, false)
  if (ttlDays) {
    check(typeof updated === "string" && Date.parse(updated) <= Date.now(), "Invalid transfer lifetime")
    note.updated = updated
  }
  check(pack(ctx, note) === bundle, "Stale transfer sources or invalid transfer metadata")
  return note
}
