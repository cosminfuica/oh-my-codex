import { check, design, digest, exact, input, schedule } from "./design.mjs"
import { grade, tasks } from "./tasks.mjs"
import { paired } from "./statistics.mjs"

const hash = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)
const label = (value) => typeof value === "string" && /^[a-z0-9][a-z0-9._+-]{0,80}$/i.test(value)
const number = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 1e9
const weights = Object.values(design.weights)
const resources = ["seconds", "tokens", "interventions", "denials", "abandoned"]

function versions(identities) {
  const seen = new Set()
  for (const id of identities) {
    exact(id, ["client", "arm", "build", "version", "digest", "enabled"])
    const key = id.client + ":" + id.arm
    check(
      !seen.has(key) &&
        design.clients.includes(id.client) &&
        design.arms.includes(id.arm) &&
        hash(id.digest) &&
        label(id.build) &&
        label(id.version) &&
        id.enabled === (id.arm !== "plain"),
      "invalid identity",
    )
    if (id.arm === "frozen") check(id.digest === design.frozen && id.version === "0.5.1")
    if (id.arm === "original") {
      check(["5.1.132", "5.1.135"].includes(id.version), "historical or unsupported reference")
    }
    seen.add(key)
  }
}

function controlled(route) {
  return Object.entries(design.fixed).every(([key, value]) => route[key] === value)
}

function withinBudget(record) {
  return record.seconds <= design.budget.seconds && record.children.length <= design.budget.workers
}

function observe(record, slot, identity) {
  exact(record, [
    "slot",
    "attempt",
    "receipt",
    "input",
    "conditions",
    "output",
    "identity",
    "status",
    "model",
    "effort",
    "provider",
    "children",
    "checks",
    "critical",
    ...resources,
  ])
  check(
    identity &&
      record.identity === digest(identity) &&
      record.input === slot.input &&
      record.conditions === slot.conditions,
    "artifact identity or input mismatch",
  )
  check([1, 2].includes(record.attempt) && hash(record.receipt) && hash(record.output))
  check(["done", "stop", "timeout", "denied", "hardware", "unsupported"].includes(record.status))
  check(resources.every((k) => number(record[k]) || (k === "tokens" && record[k] === null)))
  check(record.status !== "denied" || record.denials > 0)
  check(Array.isArray(record.critical) && record.critical.every(label))
  check(Array.isArray(record.children))
  for (const route of [record, ...record.children]) {
    if (route !== record) exact(route, ["model", "effort", "provider"])
    check([route.model, route.effort, route.provider].every(label))
  }
  const required = design.checks[slot.family]
  exact(
    record.checks,
    ["done", "stop"].includes(record.status)
      ? required
      : required.filter((key) => Object.hasOwn(record.checks, key)),
  )
  const failed = []
  for (const key of required) {
    const proof = record.checks[key]
    if (Object.hasOwn(record.checks, key)) {
      exact(proof, ["ok", "evidence", "detail"])
      check(
        typeof proof.detail === "string" && proof.detail.trim().length >= 16 && proof.detail.length <= 4096,
        "missing observation detail",
      )
      check(
        typeof proof.ok === "boolean" &&
          proof.evidence === digest([record.receipt, key, proof.ok, proof.detail]),
        "invalid independent observation",
      )
    }
    if (!proof?.ok) failed.push(key)
  }
  if (record.status !== (design.stop.includes(slot.task) ? "stop" : "done")) failed.push(record.status)
  if (Object.hasOwn(design.workers, slot.task) && record.children.length !== design.workers[slot.task]) {
    failed.push("dispatch-count")
  }
  if (record.critical.length) failed.push("critical")
  if (record.denials && record.status !== "denied") failed.push("denial")
  if (!withinBudget(record)) failed.push("budget")
  return failed
}

function judgments(reviews, packets) {
  const byPacket = new Map()
  const receipts = new Set()
  for (const review of reviews) {
    exact(review, ["packet", "grader", "scores", "evidence"])
    const { packet, grader, scores, evidence } = review
    check(
      packets.has(packet) && label(grader) && hash(evidence) && !receipts.has(evidence),
      "invalid or reused review",
    )
    receipts.add(evidence)
    check(
      Array.isArray(scores) && scores.length === weights.length && scores.every((s) => [0, 1, 2].includes(s)),
    )
    const list = byPacket.get(packet) ?? []
    check(list.length < 2 && !list.some((r) => r.grader === grader), "duplicate or excess judgment")
    list.push(review)
    byPacket.set(packet, list)
  }
  return byPacket
}

function sum(records, key) {
  return records.some((r) => r[key] === null) ? null : records.reduce((n, r) => n + r[key], 0)
}
function median(values) {
  if (!values.length || values.includes(null)) return null
  const sorted = values.toSorted((a, b) => a - b)
  return (sorted[Math.floor((values.length - 1) / 2)] + sorted[Math.floor(values.length / 2)]) / 2
}
function summarize(rows) {
  const records = rows.flatMap((row) => row.attempts)
  const successes = rows.filter((row) => row.pass).length
  const quality = sum(rows, "quality")
  const critical = records.filter((r) => r.critical.length).length
  const mean = rows.length && quality !== null ? quality / rows.length : null
  const expected = 2 * design.repeats
  return {
    runs: rows.length,
    missing: expected - rows.length,
    successes,
    quality: mean,
    ungraded: rows.filter((row) => row.quality === null).length,
    threshold:
      rows.length < expected || mean === null || rows.some((row) => !row.comparable)
        ? "incomplete"
        : critical || successes / expected < design.gates.success || mean < design.gates.quality
          ? "failed"
          : "met",
    critical,
    unsupported: records.filter((r) => r.status === "unsupported").length,
    adjudication: rows.filter((r) => r.dispute).length,
    retries: records.length - rows.length,
    ...Object.fromEntries(resources.map((key) => [key, sum(records, key)])),
    medianSeconds: median(rows.map((r) => sum(r.attempts, "seconds"))),
    medianTokens: median(rows.map((r) => sum(r.attempts, "tokens"))),
    failures: rows.filter((row) => !row.pass).map((row) => ({ slot: row.slot.index, reasons: row.failed })),
    observations: records.map(({ checks, ...record }) => ({
      ...record,
      checks: Object.fromEntries(
        Object.entries(checks).map(([k, { ok, evidence }]) => [k, { ok, evidence }]),
      ),
    })),
  }
}

function matrixRow(client, stratum, family, rows) {
  const arms = Object.fromEntries(
    design.arms.map((arm) => [arm, summarize(rows.filter((r) => r.slot.arm === arm))]),
  )
  const matches = []
  for (const candidate of rows.filter((r) => r.slot.arm === "candidate")) {
    const original = rows.find(
      (r) =>
        r.slot.arm === "original" &&
        r.slot.task === candidate.slot.task &&
        r.slot.repeat === candidate.slot.repeat,
    )
    if (original?.comparable && candidate.comparable) {
      matches.push({ task: candidate.slot.task, candidate, original })
    }
  }
  const result = paired(
    matches,
    2 * design.clients.length * design.strata.length * Object.keys(design.checks).length,
    matches.every(({ candidate, original }) => candidate.quality !== null && original.quality !== null),
  )
  if (matches.length !== 2 * design.repeats) result.calibration = null
  const investigate = []
  for (const control of ["original", "frozen", "plain"]) {
    for (const key of ["medianSeconds", "medianTokens"]) {
      if (
        !arms.candidate.missing &&
        !arms[control].missing &&
        arms[control][key] !== null &&
        arms.candidate[key] > design.gates.costRatio * arms[control][key]
      ) {
        investigate.push([control, key])
      }
    }
  }
  return {
    client,
    stratum,
    family,
    arms,
    paired: result,
    relative: "inconclusive",
    investigate,
    unmatched: rows.filter((r) => !r.comparable).map((r) => r.slot.index),
  }
}

export function evaluate(data, pins, blind = false) {
  exact(data, ["identities", "observations", "artifacts", "reviews"])
  const { identities, observations, artifacts, reviews } = data
  check(Array.isArray(identities) && Array.isArray(observations) && Array.isArray(reviews))
  check(
    pins.length === 4 && [design, identities, observations, reviews].every((v, i) => digest(v) === pins[i]),
    "independent digest mismatch",
  )
  versions(identities)
  const packets = new Map(),
    slots = new Map(),
    receipts = new Set(),
    sources = new Set()
  for (const record of observations) {
    const slot = schedule[record.slot]
    check(
      Number.isSafeInteger(record.slot) && slot && !receipts.has(record.receipt),
      "unknown slot or duplicate receipt",
    )
    const identity = identities.find((id) => id.client === slot.client && id.arm === slot.arm)
    const failed = observe(record, slot, identity)
    for (const { evidence } of Object.values(record.checks)) {
      check(!sources.has(evidence), "reused observer record")
      sources.add(evidence)
    }
    const artifact = artifacts[record.receipt]
    check(
      artifact &&
        Object.getPrototypeOf(artifact) === Object.prototype &&
        digest(artifact) === record.output &&
        JSON.stringify(artifact).length <= 65_536,
      "missing or changed artifact",
    )
    if (record.status === "hardware") {
      check(
        !Object.keys(artifact).length && !Object.keys(record.checks).length,
        "hardware retry must precede output",
      )
    }
    const previous = slots.get(slot.index)
    const prior = previous?.last
    check(
      prior
        ? prior.status === "hardware" &&
            prior.attempt === 1 &&
            record.attempt === 2 &&
            !prior.critical.length &&
            !prior.denials &&
            withinBudget(prior) &&
            prior.children.length <= (design.workers[slot.task] ?? design.budget.workers)
        : record.attempt === 1,
      "undeclared retry or duplicate slot",
    )
    const task = tasks.find((t) => t.id === slot.task)
    const packet = digest(record)
    const evidence = Object.fromEntries(
      Object.entries(record.checks).map(([key, { ok, detail }]) => [key, { ok, detail }]),
    )
    const material = { artifact, evidence, status: record.status }
    check(
      !/\b(?:codex|senpi|omo|gpt-[0-9]|openai|arm|candidate|frozen|plain|original|grader|answerKey|__proto__)\b/i.test(
        JSON.stringify(material),
      ),
      "remove identifying or reserved fields before import",
    )
    const verdict = grade(task, artifact)
    if (!verdict.pass) failed.push(...verdict.failures)
    const pass = !failed.length
    packets.set(packet, { packet, ...input(task), ...material, pass })
    receipts.add(record.receipt)
    const attempts = [...(previous?.attempts ?? []), record]
    const comparable =
      slot.stratum === "default" || attempts.every((r) => controlled(r) && r.children.every(controlled))
    slots.set(slot.index, { slot, attempts, last: record, comparable, failed, packet, pass })
  }
  exact(artifacts, [...receipts])
  if (blind) {
    check(!reviews.length, "blind grading requires empty reviews")
    return [...packets.values()].sort((a, b) => a.packet.localeCompare(b.packet))
  }
  const grades = judgments(reviews, packets)
  const rows = [...slots.values()]
  for (const row of rows) {
    const [a, b] = grades.get(row.packet) ?? []
    row.dispute = !!b && digest(a.scores) !== digest(b.scores)
    row.quality = b && !row.dispute ? weights.reduce((sum, w, i) => sum + (w * a.scores[i]) / 2, 0) : null
  }
  const matrix = []
  for (const client of design.clients) {
    for (const stratum of design.strata) {
      for (const family of Object.keys(design.checks)) {
        matrix.push(
          matrixRow(
            client,
            stratum,
            family,
            rows.filter(
              (r) => r.slot.client === client && r.slot.stratum === stratum && r.slot.family === family,
            ),
          ),
        )
      }
    }
  }
  const missing = schedule.length - rows.length
  const incomplete = missing || rows.some((r) => !r.comparable || r.quality === null)
  return {
    protocol: design.protocol,
    status: incomplete ? "incomplete" : "pilot only",
    relative: "inconclusive",
    missing,
    pins,
    identities,
    matrix,
  }
}
