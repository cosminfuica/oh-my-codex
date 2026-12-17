import assert from "node:assert/strict"

function relay(_t, f) {
  const key = "private-work"
  const status = () => f.call("status", { key, detail: "handoff" }, f.bound())
  const record = (delivery) => f.workflow("delivery", { key, delivery }, f.bound()).delivery
  f.workflow("start", { key, nodes: [{ id: "route", prompt: "Check private-draft" }] }, f.bound())
  const draft = status()
  assert.equal(draft.localOnly, true)
  assert.deepEqual(draft.next, { action: "check_readiness", row: 1 })
  assert.equal(draft.delivery, null)
  const intent = { stage: "intent", operation: "send", target: "private-update", permission: true }
  const first = record(intent)
  const current = record({ ...intent, target: "replacement", revision: first.revision })
  const pending = { stage: "pending", permission: true, observed: true }
  assert.throws(() => record({ ...pending, revision: first.revision }), /stale/i)
  assert.throws(() => record({ ...pending, revision: current.revision, target: intent.target }), /fixed/)
  record({ stage: "unsupported", revision: current.revision })
  const report = status()
  assert.deepEqual(report.delivery, { operation: "send", stage: "unsupported" })
  assert.equal(report.localOnly, true)
  assert.equal(report.inspectEffect, false)
  assert.equal(report.next.hold, "unsupported")
  assert.doesNotMatch(JSON.stringify(report), /private|replacement|route/)
  assert.throws(() => f.call("status", { key, detail: "handoff" }, { session: "other" }), /unavailable/)
}

function browsing(_t, f, { run }) {
  const script = "ultimate-browsing/scripts/inspect.mjs"
  const args = ["page.html", "Route 6"]
  const page =
    "<script>Route 6</script><button hidden>Route 6</button>\n<tr><th>Route 6</th><td>10:15 &amp; 10:25</td></tr>"
  f.put(args[0], page)
  const snapshot = JSON.parse(run(f, script, args))
  assert.equal(snapshot.live, false)
  assert.deepEqual(snapshot.matches, [{ tag: "tr", line: 2, text: "Route 6 10:15 & 10:25" }])
  assert.deepEqual(JSON.parse(run(f, script, [...args, snapshot.revision])), snapshot)
  f.put(args[0], page.replace("10:15", "12:45"))
  assert.match(run(f, script, [...args, snapshot.revision], { pass: false }), /stale/i)
  assert.match(JSON.parse(run(f, script, args)).matches[0].text, /12:45/)
}

function search(_t, f, { run }) {
  const script = "x-search/scripts/search.mjs"
  const source = "https://x.com/rail/status/123"
  const post = { url: source + "?s=20", published: "2026-03-20T13:00:00Z", text: "Route opened today." }
  f.put("posts.json", [
    post,
    { ...post, url: "https://twitter.com/Rail/status/123" },
    { ...post, url: "https://x.com/rail/status/456", text: "Unrelated" },
  ])
  const result = JSON.parse(run(f, script, ["posts.json", "route"]))
  assert.equal(result.live, false)
  assert.deepEqual(result.matches, [{ ...post, url: source }])
  const record = (action, fields) =>
    f.call("research", { key: "rail", id: "route", action, ...fields }, f.bound())
  record("claim", { statement: "The route opened on March 20." })
  const [match] = result.matches
  const support = {
    source: match.url,
    anchor: match.published,
    evidence: match.text,
    group: "operator",
    stance: "supports",
  }
  record("observe", support)
  assert.throws(() => record("observe", { ...support, group: "copy" }), /repeated source/)
  const counter = JSON.parse(run(f, script, ["posts.json", "postponed"]))
  assert.deepEqual(counter.matches, [])
  record("review", { counterSearch: "No postponement in supplied posts. No live search." })
  assert.equal(record("audit").ready, false)
  f.put("witness.txt", "I boarded the first train on March 20.")
  const witness = f.call("read", { path: "witness.txt" }, f.bound())
  record("observe", {
    ...support,
    source: "witness.txt",
    anchor: "line 1",
    evidence: witness.text,
    group: "rider",
  })
  assert.equal(record("audit").ready, true)
  f.put("updates.json", [
    { url: "https://x.com/rail/status/789", published: "2026-03-20T13:30:00Z", text: "First trip postponed" },
  ])
  const [correction] = JSON.parse(run(f, script, ["updates.json", "postponed"])).matches
  record("observe", {
    ...support,
    source: correction.url,
    anchor: correction.published,
    evidence: correction.text,
    stance: "contradicts",
  })
  assert.deepEqual(record("audit").claims[0].reasons, ["unresolved counterevidence"])
}

export const native = {
  "omo-relay": {
    request: "Prepare a handoff for my other device",
    deliverable: "owner-only handoff with the next step and unresolved delivery status",
    requires: ["../ulw-execute/references/delivery.md"],
    negative: "a stale destination or false delivery to an unsupported device",
    grade: relay,
  },
  "ultimate-browsing": {
    request: "Find the Route 6 timetable in the supplied export",
    deliverable: "locate the decoded timetable row and recheck the same snapshot",
    requires: ["../browser/SKILL.md", "scripts/inspect.mjs"],
    negative: "a stale target or live browser claim",
    grade: browsing,
  },
  "x-search": {
    request: "Check the route opening against the supplied posts and witness report",
    deliverable: "search supplied posts and audit independent and contrary evidence",
    requires: ["scripts/search.mjs"],
    negative: "duplicate posts counted as independent sources",
    grade: search,
  },
}
