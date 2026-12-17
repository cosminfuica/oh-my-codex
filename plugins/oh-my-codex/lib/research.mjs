import { withRunWriter } from "./run-store.mjs"
import { check, json, now, slug, string, write } from "./storage.mjs"

function verdict(claim, observations) {
  const sources = observations.filter((o) => o.claim === claim.id)
  const supporting = sources.filter((o) => o.stance === "supports")
  const contrary = sources.filter((o) => o.stance === "contradicts")
  const groups = new Set(supporting.map((s) => s.group))
  const reasons = []
  if (!supporting.length) reasons.push("no support")
  if (groups.size < 2 && (!claim.exception || claim.highRisk)) reasons.push("needs independent corroboration")
  if (claim.highRisk && !supporting.some((o) => o.primary)) reasons.push("needs a primary source")
  if (!claim.counterSearch) reasons.push("missing counter-search")
  if (contrary.length && !claim.resolution) reasons.push("unresolved counterevidence")
  return {
    id: claim.id,
    statement: claim.statement,
    eligible: !reasons.length && !claim.withdrawn,
    reasons,
    withdrawn: claim.withdrawn,
    sources: sources.map((o) => o.id),
  }
}

function report(book) {
  const claims = book.claims.map((c) => verdict(c, book.observations))
  return {
    claims,
    ready: claims.length > 0 && claims.every((c) => c.eligible || c.withdrawn),
    sources: new Set(book.observations.map((o) => o.source)).size,
    observations: book.observations.length,
  }
}

export function research(ctx, args) {
  const file = `.oh-my-codex/research/${slug(args.key)}.json`
  if (args.action === "audit") {
    const book = json(ctx.root, file)
    check(book, "Unknown research key")
    return { ...report(book), ...(args.detail ? { book } : null) }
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
      })
    } else {
      check(claim, "Unknown claim")
      if (args.action === "observe") {
        check(["supports", "contradicts"].includes(args.stance), "Choose supports or contradicts")
        const source = string(args.source, "source path or URL")
        const group = string(args.group, "source independence group", 128)
        check(
          !book.observations.some((o) => o.source === source && o.group !== group),
          "A repeated source cannot count as a second independent group",
        )
        book.observations.push({
          id: `O${book.observations.length + 1}`,
          claim: id,
          source,
          group,
          anchor: string(args.anchor, "source locator"),
          evidence: string(args.evidence, "observation"),
          primary: args.primary === true,
          stance: args.stance,
          at: now(),
        })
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
    return report(book)
  })
}
