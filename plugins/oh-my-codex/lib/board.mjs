import { check, digest, now, slug } from "./storage.mjs"
import { teamPage } from "./team.mjs"

// Project the DAG onto public identifiers and closed states. Never embed raw records in the page.
function tasks(ctx, run, settings) {
  const rows = []
  let cursor, revision
  let edges = 0
  do {
    const page = teamPage(ctx, { key: run.key, detail: "dag", cursor, revision }, settings.concurrency)
    check(
      page.status === run.status && page.ready.length === run.ready,
      "Run changed. Regenerate the snapshot.",
    )
    revision = page.revision
    for (const { id, status, attempt, dependsOn, dependencyOffset } of page.items) {
      if (!dependencyOffset) {
        check(Number.isSafeInteger(attempt) && attempt >= 0, "Invalid task attempt")
        rows.push({
          id: slug(id),
          status: page.ready.includes(id) ? "ready" : status,
          attempt,
          deps: [],
          count: 0,
        })
      }
      const row = rows.at(-1)
      check(
        row.id === id && row.count === dependencyOffset && Array.isArray(dependsOn),
        "Invalid dependencies",
      )
      row.count += dependsOn.length
      check(row.count <= 1000, "Too many dependencies")
      edges += dependsOn.length
      const limit = edges <= 8192 ? dependsOn.length : Math.max(0, 8 - row.deps.length)
      row.deps.push(...dependsOn.slice(0, limit).map((dep) => slug(dep)))
    }
    cursor = page.nextCursor
  } while (cursor !== null)
  return rows
}

const holds = new Map([
  ["blocked", "Inspect blocked or failed tasks before retrying"],
  ["completed", "No further tasks"],
  ["cancelled", "No further work scheduled"],
  ["paused", "Wait for the run to resume"],
])

function nextStep({ next, pendingStops }) {
  const text = next.id ? next.action + " " + next.id : (holds.get(next.hold) ?? next.hold)
  return (
    text.replaceAll("&", "&amp;").replaceAll("<", "&lt;") +
    (pendingStops ? " · Verify worker stops (" + pendingStops + ")" : "")
  )
}

function badge(status) {
  return `<span class="badge ${status}">${status}</span>`
}

function cells(row) {
  if (row.key) {
    return `<td data-label="Done">${row.completed} / ${row.total}</td>
      <td>${row.running} running · ${row.ready} ready · ${row.blocked} blocked</td><td data-label="Next step">${nextStep(row)}</td>`
  }
  const deps = row.deps.slice(0, 8).join(", ") + (row.count > 8 ? " and " + (row.count - 8) + " more" : "")
  return `<td data-label="Attempt">${row.attempt || "—"}</td><td data-label="Depends on">${deps || "None"}</td>`
}

function dependencyMap(rows, next) {
  const count = rows.reduce((n, row) => n + row.count, 0)
  if (!count) return ""
  if (count > 8192) {
    return "<p>This run exceeds the map limit of 8,192 dependencies. Use the DAG pages in omo_status for the complete list.</p>"
  }
  const ids = new Map(rows.map(({ id }, index) => [id, index]))
  const edges = rows.map((row) => row.deps.map((id) => ids.get(id)))
  const index = ids.get(next.id) ?? rows.findIndex((row) => row.count)
  return `<section class="panel map" hidden aria-label="Explore dependencies" data-edges='${JSON.stringify(edges)}' data-index="${index}">
<div><h2>Depends on</h2><div class="links"></div></div>
<div class="selected"><label>Selected task<select></select></label><span aria-live="polite"></span></div>
<div><h2>Unlocks</h2><div class="links"></div></div>
</section>`
}

const filters = `
const form = document.querySelector("form")
const rows = document.querySelectorAll("tbody tr")
function filter(query = "", state = "") {
  let count = 0
  for (const row of rows) {
    row.hidden = (state && row.dataset.state !== state) || !row.cells[0].textContent.toLowerCase().includes(query)
    if (!row.hidden) count++
  }
  document.querySelector("output").textContent = count ? count + " of " + rows.length : "No matches"
}
form.addEventListener("submit", event => event.preventDefault())
form.addEventListener("input", () => filter(form.elements.query.value.trim().toLowerCase(), form.elements.state.value))
form.addEventListener("reset", () => filter())
form.hidden = false
filter()
const map = document.querySelector(".map")
if (map) {
  const edges = JSON.parse(map.dataset.edges)
  const children = edges.map(() => [])
  edges.forEach((deps, i) => deps.forEach(parent => children[parent].push(i)))
  const select = map.querySelector("select")
  const [before, after] = map.querySelectorAll(".links")
  function button(i, status) {
    const node = document.createElement("button")
    node.type = "button"
    node.textContent = select.options[i].text
    node.className = "jump"
    if (status) node.append(" ", rows[i].cells[1].firstElementChild.cloneNode(true))
    node.addEventListener("click", () => { show(i); select.focus() })
    return node
  }
  function show(i) {
    select.selectedIndex = i
    map.querySelector("[aria-live]").replaceChildren(rows[i].cells[1].firstElementChild.cloneNode(true))
    for (const [group, indexes] of [[before,edges[i]], [after,children[i]]]) {
      group.replaceChildren(...(indexes.length ? indexes.map(index => button(index,true)) : ["None"]))
      group.scrollTop = 0
    }
  }
  rows.forEach((row,i) => {
    select.add(new Option(row.cells[0].textContent))
    row.cells[0].replaceChildren(button(i))
  })
  select.addEventListener("change", () => show(select.selectedIndex))
  show(Number(map.dataset.index))
  map.hidden = false
}
`

export function board(ctx, settings, runs, key, unreadable) {
  for (const run of runs) {
    check(
      ["active", "completed", "cancelled", "paused", "blocked"].includes(run.status),
      "Invalid run status",
    )
    check(
      [run.total, run.completed, run.ready, run.running, run.blocked].every(Number.isSafeInteger),
      "Invalid run counts",
    )
  }
  const rows = key ? tasks(ctx, runs[0], settings) : runs
  const states = new Map()
  for (const { status } of rows) {
    if (key) {
      check(
        ["pending", "running", "ready", "completed", "blocked", "failed", "cancelled", "stopping"].includes(
          status,
        ),
        "Invalid task status",
      )
    }
    states.set(status, (states.get(status) ?? 0) + 1)
  }
  if (key) {
    check(
      rows.length === runs[0].total && (states.get("completed") ?? 0) === runs[0].completed,
      "Run changed. Regenerate the snapshot.",
    )
  }
  const headings = key
    ? ["Task", "State", "Attempt", "Depends on"]
    : ["Run", "State", "Done", "Tasks", "Next step"]
  const total = runs.reduce((n, r) => n + r.total, 0)
  const done = runs.reduce((n, r) => n + r.completed, 0)
  const percent = total ? Math.floor((100 * done) / total) : 0
  const hash = Buffer.from(digest(filters), "hex").toString("base64")
  const time = now().slice(0, 16).replace("T", " ") + " UTC"
  const title = key || "Run overview"
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Oh My Codex</title>
<style>${styles}</style></head>
<body><main>
<header><strong><svg aria-hidden="true" width="32" height="32" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#133b38"/><path d="M8 10l6 6-6 6m8-1h8" fill="none" stroke="#baf99a" stroke-width="2.5"/></svg>Oh My Codex</strong>
<span>Offline snapshot · ${time}</span></header>
<section class="hero">
<div><small>${key ? "Run" : "Current thread"}</small>
<h1>${title}</h1>
${key ? `<div class="next">${badge(runs[0].status)} Next step · ${nextStep(runs[0])}</div>` : "Runs owned by this thread"}
</div>
${total ? `<div class="meter"><div class="ring" style="--pct:${percent}%"><b>${percent}%</b></div>${done} of ${total} ${total === 1 ? "task" : "tasks"} complete</div>` : ""}
</section>
${unreadable ? `<p>Unreadable run records omitted · ${unreadable}</p>` : ""}
${key ? dependencyMap(rows, runs[0].next) : ""}
${
  rows.length
    ? `
<form hidden role="search">
<label>Find by ID<input type="search" name="query" placeholder="Search ${key ? "tasks" : "runs"}" autocomplete="off"></label>
<label>State<select name="state"><option value="">All states</option>
${[...states].map(([state, count]) => `<option value="${state}">${state} (${count})</option>`).join("")}</select></label>
<button type="reset">Reset</button><output aria-live="polite"></output>
</form>
<div class="panel"><table aria-label="${key ? "Task dependencies" : "Owned runs"}">
<thead><tr>${headings.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead>
<tbody>${rows.map((r) => `<tr data-state="${r.status}"><th scope="row">${r.id ?? r.key}</th><td>${badge(r.status)}</td>${cells(r)}</tr>`).join("\n")}</tbody>
</table></div>
<script>${filters}</script>`
    : "<p>No runs owned by this thread.</p>"
}
<footer>Read-only snapshot · Regenerate with <code>dashboard ${key ? key + " " : ""}--html</code> to refresh.</footer>
</main></body></html>`
}

const styles = `
* { box-sizing:border-box }
body { margin:0; color:#163631; background:#f4f6f4; font:15px/1.5 system-ui,sans-serif; font-variant-numeric:tabular-nums }
main { width:min(1100px,94%); margin:auto; overflow-wrap:anywhere }
header, header strong, .hero, form:not([hidden]) { display:flex; align-items:center; gap:12px }
header, .hero { justify-content:space-between }
header { padding:24px 0; flex-wrap:wrap }
header strong { font-size:18px; letter-spacing:-.03em }
header span, output, footer { font-size:14px; color:#526662 }
.hero { background:#103834; color:#d5eae2; padding:32px 38px; border-radius:18px; gap:24px }
small, thead th { font-size:12px; font-weight:700; letter-spacing:.1em; text-transform:uppercase }
small { color:#baf99a }
h1 { margin:6px 0 16px; font-size:clamp(28px,4vw,44px); letter-spacing:-.034em; line-height:1.13; color:white }
.next .badge { margin-right:12px }
.meter { text-align:center; font-size:14px; flex:none }
.ring,.ring b { display:grid; place-items:center; border-radius:50% }
.ring { width:104px; height:104px; margin:0 auto 10px; background:conic-gradient(#baf99a var(--pct),#39605c 0) }
.ring b { background:#103834; width:86px; height:86px; font-size:25px; color:white }
form { margin:26px 0 18px; flex-wrap:wrap }
form:not([hidden]) { align-items:end }
label { display:grid; gap:5px; font-size:13px; font-weight:600 }
input,select,button { color:inherit; font:inherit; font-size:16px; font-weight:400; border-radius:9px; border:1px solid #becbc7; background:white; padding:0 12px; height:44px }
input { width:260px; max-width:100% }
button,select { cursor:pointer }
button:hover { background:#e4efe8 }
:focus-visible { outline:3px solid #2164b7; outline-offset:2px }
output { margin-left:auto; padding-bottom:11px }
.panel { background:white; overflow:hidden; border:1px solid #d6dfdb; border-radius:14px }
.map:not([hidden]) { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:44px; margin-top:20px; padding:22px; align-items:center }
.map h2,.selected label { font-size:14px; font-weight:600; color:#526662; margin:0 0 6px }
.selected { padding:16px; border-radius:12px; background:#edf6f1; position:relative }
.selected select { width:100%; min-width:0; color:#163631; font-weight:600 }
.selected::before,.selected::after { content:"→"; color:#517c6d; font-size:24px; position:absolute; top:50%; transform:translate(-50%,-50%); left:-22px }
.selected::after { left:calc(100% + 22px) }
.links { max-height:192px; overflow:auto; color:#526662 }
.jump { color:#176153; border:0; height:auto; font-size:15px; font-weight:600; padding:4px 0; text-align:left; overflow-wrap:anywhere; text-decoration:underline; text-underline-offset:3px }
.links .jump { display:flex; align-items:center; justify-content:space-between; gap:6px; width:100%; padding:7px; text-decoration:none; border-top:1px solid #e1e9e5; border-radius:0 }
.links .badge { flex:none }
.links :focus-visible { outline-offset:-3px }
table { width:100%; text-align:left; border-spacing:0 }
th,td { padding:15px 20px; vertical-align:middle }
thead { background:#e8eeea; color:#475e58 }
tbody :is(td,th) { border-top:1px solid #e1e9e5 }
tbody th { width:25%; font-weight:600 }
tbody tr:hover { background:#f7faf8 }
.badge { display:inline-block; padding:4px 11px; font-size:13px; font-weight:600; color:#495864; background:#eef1f4; border-radius:10px; text-transform:capitalize }
.completed { color:#146043; background:#def5e9 }
.running,.active { color:#164e92; background:#e2eeff }
.blocked,.failed { color:#972e23; background:#ffe5df }
.ready { color:#623ca3; background:#efe6ff }
.stopping,.paused { color:#77420a; background:#ffedd2 }
footer { margin:22px 0 36px }
@media(max-width:780px) {
  .map:not([hidden]) { grid-template-columns:minmax(0,1fr); padding:18px; gap:32px }
  .selected::before,.selected::after { content:"↓"; top:-16px; left:50% }
  .selected::after { top:calc(100% + 16px) }
  .hero { padding:24px; flex-direction:column; align-items:start }
  .meter { display:flex; align-items:center; gap:14px; max-width:100% }
  .ring { width:72px; height:72px; margin:0; flex:none }
  .ring b { font-size:18px; width:60px; height:60px }
  label:first-child, input { width:100%; min-width:0 }
  thead { position:absolute; clip-path:inset(50%); width:1px; height:1px; overflow:hidden }
  table, tbody { display:block }
  tbody tr:not([hidden]) { display:grid; grid-template-columns:1fr auto; gap:6px; padding:16px; border-top:1px solid #e1e9e5 }
  tbody :is(td,th) { padding:0; border:0; width:auto; align-self:center }
  td:nth-child(n+3) { grid-column:1/-1; font-size:14px }
  td[data-label]::before { color:#526662; content:attr(data-label) " · " }
}
`
