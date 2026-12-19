import { withRunWriter } from "./run-store.mjs"
import { check, digest, json, now, safePath, slug, string, write } from "./storage.mjs"
import { snapshot as capture, sourceRange } from "./mcp/read.mjs"
import { sensitive } from "./memory/note.mjs"
import { intactQuote } from "./quotes.mjs"
import { webContent } from "./web-content.mjs"
import { buildView } from "../skills/ulw-research/scripts/source-view.mjs"

function webLocator(value) {
  if (!/^https?:/i.test(value)) return
  const url = new URL(value)
  return { origin: url.origin, source: url.origin + url.pathname }
}

// Only the matching report's locator text is eligible. Keep the general reader
// closed to all workflow files, including raw captures and metadata.
function reportSource({ root, key }, path) {
  const session = /^\.oh-my-codex\/ulw-research\/([^/]+)\/sources\/(S[1-9]\d*)\/text\.txt$/.exec(path)
  if (!session) return capture(root, path)
  check(session[1] === key, "Snapshot belongs to another research session")
  const dir = safePath(root, path.slice(0, -"/text.txt".length))
  const header = capture(dir, "meta.json")
  const meta = JSON.parse(header.bytes.toString())
  const mode = meta?.text_source
  check(
    meta?.source_id === session[2] && ["html", "decoded", "declared", "converted"].includes(mode),
    "Invalid report snapshot metadata",
  )
  const text = capture(dir, "text.txt")
  const raw = mode === "converted" ? null : capture(dir, "raw.bin", true).bytes
  check(digest(raw ?? text.bytes) === meta.sha256, "Report source hash mismatch")
  if (mode === "declared") check(digest(text.bytes) === meta.text_sha256, "Report extraction hash mismatch")
  if (mode === "html" || mode === "decoded") {
    const view = buildView(mode, { raw, charset: meta.charset })
    check(view.text === text.bytes.toString(), "Report locator text mismatch")
  }
  const revision = digest(header.version() + text.version())
  return { bytes: text.bytes, version: () => revision, locator: webLocator(meta.url) }
}

function citation(session, claim, observation) {
  const snapshot = string(observation.snapshot, "snapshot path", 1024)
  const quote = string(observation.quote, "verbatim quote", 600).replaceAll("\r\n", "\n")
  const length = [...quote].length
  check(length >= 20 && length <= 300 && !sensitive(quote), "Supply a public 20–300 character quote")
  const range = /^EV-\d{3,}:([1-9]\d{0,6})-([1-9]\d{0,6})$/.exec(observation.anchor)
  check(range, "Expected an EV-001:start-end line range")
  const first = Number(range[1])
  const count = Number(range[2]) - first + 1
  check(count > 0 && count <= 100, "Invalid snapshot line range")
  const source = session.cache.get(snapshot) ?? reportSource(session, snapshot)
  check(!source.locator || source.locator.source === observation.source, "Report source URL mismatch")
  if (session.cache.size < 4) session.cache.set(snapshot, source)
  const { text, revision } = sourceRange(source, first, count)
  const excerpt = text.replaceAll("\r\n", "\n")
  check(excerpt.includes(quote), "Quote not found within the cited line range")
  check(
    intactQuote(excerpt, quote, observation.stance === "supports" ? claim.statement : ""),
    "Missing or clipped numeric value in quote",
  )
  const web = /^https?:/i.test(observation.source)
  return { snapshot, quote, revision, ...(web && { contentHash: digest(source.bytes) }) }
}

function verified(session, claim, source) {
  if (!source.revision) return false
  try {
    return citation(session, claim, source).revision === source.revision
  } catch {
    return false
  }
}

function verdict(session, claim, observations) {
  const sources = observations.filter((o) => o.claim === claim.id)
  const supporting = sources.filter(
    (o) => o.stance === "supports" && (!o.snapshot || verified(session, claim, o)),
  )
  const contrary = sources.filter((o) => o.stance === "contradicts")
  const groups = new Set(supporting.map((s) => s.group.trim().normalize("NFC").toLowerCase()))
  const origins = new Set(
    supporting.map(({ source }) =>
      /^https?:/i.test(source)
        ? new URL(source).hostname.replace(/^www\./, "").replace(/\.$/, "")
        : source.replace(/^\.\//, ""),
    ),
  )
  const reasons = []
  if (!supporting.length) reasons.push("no support")
  if ((groups.size < 2 || origins.size < 2) && (!claim.exception || claim.highRisk)) {
    reasons.push("needs independent corroboration")
  }
  if (claim.highRisk && !supporting.some((o) => o.primary)) reasons.push("needs a primary source")
  const required =
    claim.highRisk && (claim.nonCode || sources.some((o) => /^https?:/i.test(o.source) || o.snapshot))
  const quoted = required && supporting.some((o) => o.snapshot)
  if (required && !quoted) reasons.push("needs a current verified snapshot quote")
  if (!claim.counterSearch) reasons.push("missing counter-search")
  if (contrary.length && !claim.resolution) reasons.push("unresolved counterevidence")
  return {
    id: claim.id,
    statement: claim.statement,
    eligible: !reasons.length && !claim.withdrawn,
    reasons,
    withdrawn: claim.withdrawn,
    sources: sources.map((o) => o.id),
    ...(required && { verifiedQuote: quoted }),
  }
}

function report(session, book) {
  const claims = book.claims.map((c) => verdict(session, c, book.observations))
  const required = claims.filter((c) => !c.withdrawn && c.verifiedQuote !== undefined)
  const verified = required.filter((c) => c.verifiedQuote).length
  const ratio = required.length ? verified / required.length : null
  const gradeCeiling =
    ratio === null
      ? null
      : ratio >= 0.9
        ? "A"
        : ratio >= 0.75
          ? "B"
          : ratio >= 0.6
            ? "C"
            : ratio >= 0.4
              ? "D"
              : "F"
  return {
    claims,
    evidence: { required: required.length, verified, ratio, gradeCeiling },
    flagged: book.observations.filter((o) => o.prompt_injection_signals?.length).map((o) => o.id),
    ready: claims.length > 0 && claims.every((c) => c.eligible || c.withdrawn),
    sources: new Set(book.observations.map((o) => o.source)).size,
    observations: book.observations.length,
  }
}

export function research(ctx, args) {
  const session = { root: ctx.root, key: slug(args.key), cache: new Map() }
  const file = `.oh-my-codex/research/${session.key}.json`
  if (args.action === "audit") {
    const book = json(ctx.root, file)
    check(book, "Unknown research key")
    return { ...report(session, book), ...(args.detail ? { book } : null) }
  }
  return withRunWriter(ctx, args.action, (live, authorize) => {
    const book = json(live.root, file) ?? { claims: [], observations: [] }
    const id = slug(args.id, "claim id")
    const claim = book.claims.find((c) => c.id === id)
    if (args.action === "claim") {
      check(!claim, "Claim id already exists")
      book.claims.push({
        id,
        statement: string(args.statement, "claim statement"),
        highRisk: args.highRisk === true,
        nonCode: args.nonCode === true,
      })
    } else {
      check(claim, "Unknown claim")
      if (args.action === "observe") {
        check(["supports", "contradicts"].includes(args.stance), "Choose supports or contradicts")
        const raw = string(args.source, "source path or URL")
        const url = webLocator(raw)
        const source = url?.source ?? raw
        check(!sensitive(source), "Use a public source locator")
        const group = string(args.group, "source independence group", 128)
        check(
          !book.observations.some((o) => o.source === source && o.group !== group),
          "A repeated source cannot count as a second independent group",
        )
        const observation = {
          id: `O${book.observations.length + 1}`,
          claim: id,
          source,
          group,
          anchor: string(args.anchor, "source locator"),
          evidence: string(args.evidence, "observation"),
          primary: args.primary === true,
          stance: args.stance,
          at: now(),
        }
        if (args.snapshot !== undefined || args.quote !== undefined) {
          Object.assign(
            observation,
            citation(session, claim, { ...observation, snapshot: args.snapshot, quote: args.quote }),
          )
          check(
            !book.observations.some(
              (o) =>
                o.group !== group &&
                (o.revision === observation.revision ||
                  (observation.contentHash && o.contentHash === observation.contentHash)),
            ),
            "The same snapshot cannot count as a second independent group",
          )
        }
        if (url) {
          check(
            !sensitive(observation.evidence) && !sensitive(observation.anchor),
            "Use public evidence and locators",
          )
          Object.assign(observation, webContent([observation.evidence, args.quote].join("\n"), url.origin))
        }
        book.observations.push(observation)
        // A new contradiction reopens the previous judgment.
        if (args.stance === "contradicts") delete claim.resolution
      } else if (args.action === "review") {
        claim.counterSearch = string(args.counterSearch, "counter-search result")
        if (args.exception) claim.exception = string(args.exception, "single-source exception")
        if (args.resolution) claim.resolution = string(args.resolution, "counterevidence resolution")
        claim.withdrawn = args.withdrawn === true
      } else throw new Error("Unknown research action")
    }
    authorize()
    write(live.root, file, book)
    return report(session, book)
  })
}
