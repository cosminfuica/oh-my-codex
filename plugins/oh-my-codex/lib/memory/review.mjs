import { check, digest, json, locked, now, slug, write } from "../storage.mjs"
import { candidate, decode, encode, equivalent, normalized, stale } from "./note.mjs"
import { similar } from "./rank.mjs"
import { preview, expiredPreview } from "./onboarding.mjs"
import { bindClone } from "./identity.mjs"
import { commit, notes, repository } from "./store.mjs"

const file = (ctx) => "memory/" + ctx.project + ".reviews.json"
const keyHash = (key) => digest("key:" + key.toLowerCase())
const textHash = (text) => digest("text:" + normalized(text))
const reviewId = (ctx, r) =>
  digest(
    JSON.stringify([ctx.project, r.target, r.base, r.candidate, ...(r.preview ? [r.preview] : [])]),
  ).slice(0, 16)

export function reviewQueue(ctx, repo, prune = false) {
  const data = json(ctx.data, file(ctx)) ?? { version: 1, pending: [], suppressed: [] }
  check(
    data.version === 1 &&
      Array.isArray(data.pending) &&
      data.pending.length <= 32 &&
      Array.isArray(data.suppressed) &&
      data.suppressed.every((x) => /^[a-f0-9]{64}$/.test(x)),
    "Invalid OMO review queue",
  )
  const count = data.pending.length
  data.pending = data.pending.filter((row) => {
    check(row.id === reviewId(ctx, row), "Corrupt memory proposal")
    const proposal = decode(slug(row.candidate.key), "", encode(row.candidate))
    check(!proposal.unsafe, "Unsafe memory proposal")
    return (
      Date.parse(row.preview?.created ?? proposal.updated) > Date.now() - 30 * 86_400_000 &&
      (repo?.entries.get(slug(row.target)) ?? null) === row.base
    )
  })
  if (prune && count !== data.pending.length) save(ctx, data)
  return data
}

function save(ctx, queue, target) {
  if (target) queue.pending = queue.pending.filter((r) => r.target !== target && r.candidate.key !== target)
  queue.suppressed = [...new Set(queue.suppressed)].slice(-2048)
  write(ctx.data, file(ctx), queue)
}

function propose({ ctx, queue }, note, existing, proposal) {
  const target = existing?.key ?? note.key
  const previous = queue.pending.find(
    (r) => r.target === target && r.preview?.id === proposal?.id && equivalent(r.candidate, note),
  )
  const row = previous ?? { target, base: existing?.revision ?? null, candidate: note, preview: proposal }
  row.id = reviewId(ctx, row)
  if (!previous) {
    check(queue.pending.length < 32, "Review pending OMO notes before adding more")
    ctx.guard(note)
    queue.pending.push(row)
    save(ctx, queue)
  }
  return {
    key: note.key,
    changed: false,
    pending: row.id,
    target,
    reason: existing ? "conflict" : "review",
    guidance:
      "Show the user both versions. Wait for their exact message ‘approve memory " +
      row.id +
      "’ or ‘reject memory " +
      row.id +
      "’.",
  }
}

function resolve(transaction, args, decision) {
  const { ctx, repo, all, queue } = transaction
  const id = slug(args.id, "review id")
  const row = queue.pending.find((r) => r.id === id)
  check(row, "Unknown or stale pending memory proposal")
  check(decision === args.action + " " + id, "A direct user decision is required for this memory proposal")
  queue.pending = queue.pending.filter((r) => r !== row)
  if (args.action === "reject") {
    queue.suppressed.push(textHash(row.candidate.text))
    save(ctx, queue)
    return { rejected: true, id }
  }
  const current = all.find((n) => n.key === row.target)
  const note = { ...row.candidate, key: row.target, origin: "approved", updated: now() }
  if (row.preview) {
    check(
      !expiredPreview(transaction, row),
      "Stale memory preview. Reject and review the current scope and notes.",
    )
    if (row.preview.operation !== "import" && note.ttlDays) note.updated = row.candidate.updated
  }
  check(
    !stale(ctx.root, row.candidate),
    "Stale memory source. Reject this proposal and check the new version.",
  )
  // Approval can correct an agreement, never silently downgrade its protection
  // or widen its worker audience during an automatic update.
  if (current?.kind === "agreement") note.kind = "agreement"
  if (current?.pinned) note.pinned = true
  if (current && row.candidate.origin === "verified") note.workers = current.workers
  const retired = row.preview?.mergeFrom
  const result = commit(repo ?? repository(ctx, "create"), row.target, note, retired)
  if (retired) {
    queue.suppressed.push(keyHash(retired), textHash(all.find((n) => n.key === retired).text))
    queue.pending = queue.pending.filter((r) => r.target !== retired && r.candidate.key !== retired)
  }
  save(ctx, queue, row.target)
  return result
}

function store(transaction, note, args) {
  const { ctx, repo, all, queue } = transaction
  const verified = note.origin === "verified"
  const key = note.key
  const current = all.find((n) => n.key === key)
  const nothing = { key, head: repo?.head, changed: false }
  if (
    (current && equivalent(current, note) && !stale(ctx.root, current)) ||
    (!current && all.some((n) => normalized(n.text) === normalized(note.text) && !stale(ctx.root, n)))
  ) {
    return nothing
  }
  const fingerprints = new Set([keyHash(key), textHash(note.text)])
  if (verified && queue.suppressed.some((v) => fingerprints.has(v))) return { ...nothing, suppressed: true }
  const named = args.conflictsWith && all.find((n) => n.key === args.conflictsWith)
  check(
    !args.conflictsWith || (named && (!current || current === named)),
    "Use a single existing conflict target",
  )
  const conflict = current ?? named ?? (verified ? all.find((n) => similar(n, note)) : undefined)
  const refresh =
    current &&
    !verified &&
    current.sources.length === note.sources.length &&
    current.sources.every((s, i) => s.path === note.sources[i].path) &&
    equivalent({ ...current, sources: note.sources }, note)
  if ((conflict && !refresh) || (verified && ctx.settings.memoryPolicy.learning === "review")) {
    return propose(transaction, note, conflict)
  }
  const result = commit(repo ?? repository(ctx, "create"), key, note)
  if (queue.pending.length || queue.suppressed.length) {
    queue.suppressed = queue.suppressed.filter((x) => !fingerprints.has(x))
    save(ctx, queue, key)
  }
  return result
}

export function change(ctx, args, turn) {
  const { action } = args
  // Check input before creating a directory or acquiring the write lock.
  const item = ["remember", "reflect"].includes(action)
    ? candidate(ctx, args, action === "reflect")
    : undefined
  return locked(ctx.data, "memory/" + ctx.project + ".lock", () => {
    const repo = repository(ctx, "tool")
    const all = notes(repo)
    ctx.guard()
    const queue = reviewQueue(ctx, repo, Boolean(item))
    const transaction = { ctx, repo, all, queue }
    if (action === "propose") {
      const { id, operation, mergeFrom, candidate: note, current } = preview(transaction, args, turn)
      check(args.id === id, "Stale or changed memory preview. Request a new preview.")
      bindClone(ctx)
      return propose(transaction, note, current, {
        id,
        operation,
        mergeFrom,
        nonce: turn.previous,
        created: now(),
      })
    }
    if (item) bindClone(ctx)
    if (item) return store(transaction, item, args)
    if (action === "forget") {
      const key = slug(args.key, "memory key")
      const prior = all.find((n) => n.key === key)
      check(prior, "Unknown memory key")
      const result = commit(repo, key, null)
      queue.suppressed.push(keyHash(key), textHash(prior.text))
      save(ctx, queue, key)
      return result
    }
    return resolve(transaction, args, turn?.decision)
  })
}
