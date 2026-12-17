import { join } from "node:path"
import { config, profileRoot } from "../plugins/oh-my-codex/lib/config.mjs"
import { inbox } from "../plugins/oh-my-codex/lib/feedback.mjs"
import { check, digest, json, locked, now, stat, write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { deliverIssue } from "./feedback-github.mjs"

const checkout = join(import.meta.dirname, "..")
const data =
  process.env.PLUGIN_DATA ||
  join(profileRoot(), "plugins/data/agent-plugins", digest("oh-my-codex\0oh-my-codex"))
const day = now().slice(0, 10)
const repository = "cosminfuica/oh-my-codex"
const decisions = new Set(["reproduced", "unconfirmed", "unrelated"])
const record = (id) => "feedback/reviews/" + id + ".json"
const usage =
  "Use list, due, review <id> <revision> reproduced|unconfirmed|unrelated, draft <id>, publish <id> <approval>, link <id> <number> or reconcile <id>"

function inspect(row) {
  const saved = json(data, record(row.id))
  const { verdict, count, reviewed, number, pending } = saved ?? {}
  if (saved) {
    check(
      decisions.has(verdict) &&
        Number.isSafeInteger(count) &&
        count > 0 &&
        count <= row.count &&
        typeof reviewed === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(reviewed) &&
        (number === undefined || (Number.isSafeInteger(number) && number > 0)) &&
        (pending === undefined || pending === true) &&
        !(number && pending),
      "Invalid feedback review",
    )
  }
  const revision = digest(JSON.stringify([row, saved])).slice(0, 24)
  const review = saved && { verdict, count, reviewed, number, pending }
  const urgent = row.impact === "critical"
  const actionable = urgent || row.confidence !== "low" || row.count >= 2
  const due =
    !number &&
    !pending &&
    actionable &&
    (!saved || (row.count > count && (reviewed !== day || urgent) && verdict !== "unrelated"))
  return { ...row, revision, review, due }
}

function queue(rows) {
  const cases = rows
    .filter((r) => r.due)
    .sort(
      (a, b) =>
        Number(b.impact === "critical") - Number(a.impact === "critical") || a.first.localeCompare(b.first),
    )
    .slice(0, 5)
  if (!cases.length) return { cases }
  const assignment = [
    "TASK: Investigate these Oh My Codex symptoms independently in this plugin checkout.",
    "Use only these fixed categories and synthetic fixtures. Never inspect the originating project, profile, transcripts or inbox.",
    "Read code and reproduce through the public entry point using disposable state. Do not edit the checkout, publish, or delegate.",
    "For each id report reproduced, unconfirmed or unrelated, the actual command, outcome and regression test to add.",
    "Repetition alone is not confirmation. Remove temporary resources. Stop after reporting to the lead.",
    JSON.stringify(cases),
  ].join("\n")
  return { cases, assignment }
}

function draft(row) {
  const verdict = row.review?.verdict
  check(
    !row.review?.number &&
      !row.review?.pending &&
      row.review?.count === row.count &&
      (verdict === "reproduced" || (verdict === "unconfirmed" && row.count >= 2)),
    "No reviewed, eligible feedback. Inspect local status before publishing.",
  )
  const label = verdict === "reproduced" ? "ready-for-agent" : "needs-triage"
  const title = `[Feedback] ${row.component} • ${row.actual.replaceAll("-", " ")}`
  const body = [
    `Oh My Codex ${row.version} • ${row.component} • ${row.model}`,
    `Observed ${row.count} time(s). Source ${row.source}. Impact ${row.impact}. Confidence ${row.confidence}.`,
    "Reported sequence\n" + row.steps.map((step, index) => `${index + 1}. ${step}`).join("\n"),
    `Expected ${row.expected}. Observed ${row.actual}. Workaround ${row.workaround}.`,
    verdict === "reproduced"
      ? "Reproduced independently. Add a failing regression test before fixing."
      : "Repeated observation. Reproduction and attribution remain open.",
    `<!-- omo-feedback:${row.id} -->`,
  ].join("\n\n")
  const issue = { repository, id: row.id, title, body, label }
  return { ...issue, approval: digest(JSON.stringify([row.revision, issue])).slice(0, 24) }
}

function run([command = "list", id, value, verdict, ...extra]) {
  const settings = config(checkout)
  check(settings.feedback && !settings.invalid, "Feedback disabled or invalid settings")
  const rows = stat(data) ? inbox(data) : []
  if (id === undefined && ["list", "due"].includes(command)) {
    const reports = rows.map(inspect)
    return command === "due" ? queue(reports) : reports
  }
  check(!extra.length && rows.some((row) => row.id === id), usage)
  return locked(data, record(id) + ".lock", () => {
    const row = inspect(inbox(data).find((item) => item.id === id))
    if (command === "draft" && !value) return draft(row)
    if (command === "review") {
      check(
        decisions.has(verdict) && value === row.revision && !row.review?.number && !row.review?.pending,
        "Expected a current unlinked revision and a review verdict",
      )
      const review = { verdict, reviewed: day, count: row.count }
      write(data, record(id), review)
      return {
        id,
        ...review,
        eligible: verdict === "reproduced" || (verdict === "unconfirmed" && row.count >= 2),
      }
    }
    check(!verdict && !row.review?.number && row.review, usage)
    let receipt
    if (command === "link" && /^[1-9]\d*$/.test(value)) {
      receipt = deliverIssue({ id, known: Number(value) })
    } else if (command === "reconcile" && !value && row.review.pending) {
      receipt = deliverIssue({ id })
    } else {
      check(command === "publish", usage)
      const issue = draft(row)
      check(value === issue.approval, "Review the current draft and explicitly authorize publication")
      receipt = deliverIssue({
        ...issue,
        beforeCreate() {
          const latest = config(checkout)
          const current = inspect(inbox(data).find((item) => item.id === id))
          check(
            latest.feedback && !latest.invalid && current.revision === row.revision,
            "Feedback changed during delivery",
          )
          // A crash or uncertain reply must never cause a second create.
          write(data, record(id), { ...row.review, pending: true })
        },
      })
    }
    write(data, record(id), { ...row.review, number: receipt.number, pending: undefined })
    return receipt
  })
}

try {
  console.log(JSON.stringify(run(process.argv.slice(2)), null, 2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
