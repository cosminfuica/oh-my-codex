import { check, now, parts, slug, string } from "./storage.mjs"
import { expired } from "./execution.mjs"
import { profile, verifierRoles } from "./roles.mjs"
import { checkModel, grades } from "./routing.mjs"

// Use a conservative fallback on unclassified graph rows. This never changes
// an explicit category or a named specialist, including older saved plans.
export function taskCategory(task) {
  if (task.category || (task.role && task.role !== "executor")) return task.category
  const title = task.prompt?.split("\n", 1)[0].slice(0, 512) ?? ""
  if (
    /\b(?:prove|derive|disprove)\b.{0,50}\b(?:invariant|theorem|optimality|correctness|complexity)\b/i.test(
      title,
    )
  ) {
    return "ultrabrain"
  }
  if (
    /\b(?:root cause|deadlock|race condition|data race|intermittent failure|memory leak|cross[- ]module|concurrency)\b/i.test(
      title,
    )
  ) {
    return "deep"
  }
  if (new Set(task.writes?.map((file) => file.split(/[\\/]/)[0])).size > 1) return "unspecified-high"
  if (/\b(?:typos?|misspelling|spelling mistake|whitespace|punctuation)\b/i.test(title)) return "quick"
  return "unspecified-low"
}

function array(items, label, max = 256) {
  check(Array.isArray(items) && items.length <= max, `Expected an array of up to ${max} ${label}`)
  return items
}

export function buildNodes(input, mode, previous = [], personas) {
  const result = previous.slice()
  check(array(input, "nodes", 1000).length > 0, "Provide one or more task nodes")
  for (const raw of input) {
    const categoryHint = taskCategory(raw)
    const { role, category, template } = profile(raw.role, categoryHint, undefined, undefined, personas)
    if (raw.model !== undefined) checkModel(raw.model)
    if (raw.reasoning_effort !== undefined) {
      check(grades.includes(raw.reasoning_effort), "Invalid reasoning_effort")
    }
    const id = slug(raw.id, "task id")
    const prompt = string(raw.prompt, "task prompt", 12_000)
    const criteria = array(raw.criteria ?? [prompt], "criteria", 32).map((c) =>
      string(c, "criterion", 12_000),
    )
    check(criteria.length, "At least one criterion is required")
    const dependsOn =
      mode === "loop"
        ? result.slice(-1).map((n) => n.id)
        : array(raw.dependsOn ?? [], "dependencies", 1000).map((d) => slug(d, "dependency"))
    const writes = array(raw.writes ?? [], "write scopes").map((path) => {
      const file = parts(path).join("/")
      check(!/[?*[\]]/.test(file), "Write scopes must be concrete relative files or directories")
      return file
    })
    check(
      !writes.length ||
        template === "executor" ||
        (verifierRoles.has(role) && writes.every((path) => path.startsWith(".oh-my-codex/evidence/"))),
      `${role} is a read-only role outside its assigned evidence directory`,
    )
    check(
      !["plan-reviewer", "plan-consultant"].includes(role),
      "Plan roles are reserved for planning with a draft",
    )
    result.push({
      id,
      role,
      category,
      model: raw.model,
      reasoning_effort: raw.reasoning_effort,
      prompt,
      dependsOn,
      writes,
      criteria,
      skills: array(raw.skills ?? [], "skills", 16).map((s) => slug(s, "skill")),
      status: mode === "execute" ? raw.status : "pending",
      final: mode === "execute" && raw.final,
      attempt: 0,
      proofs: [],
    })
  }
  validate(result)
  return result
}

export function validate(nodes) {
  check(Array.isArray(nodes) && nodes.length && nodes.length <= 1000, "A run supports 1–1000 nodes")
  const byId = new Map(nodes.map((n) => [n.id, n]))
  check(byId.size === nodes.length, "Duplicate task id")
  const visiting = new Set(),
    done = new Set()
  function visit(id) {
    if (done.has(id)) return
    check(!visiting.has(id), `Dependency cycle involving ${id}`)
    const node = byId.get(id)
    check(node, `Unknown dependency ${id}`)
    visiting.add(id)
    for (const d of node.dependsOn) visit(d)
    visiting.delete(id)
    done.add(id)
  }
  for (const node of nodes) visit(node.id)
}

// Conservatively serialize case aliases such as ς and Σ, and ß and SS.
// The evidence check resolves actual filenames before transferring ownership.
const fold = (path) => path.normalize("NFC").toLowerCase().toUpperCase().normalize("NFC")

export function overlaps(a, b) {
  const left = fold(a)
  const right = fold(b)
  return left === right || left.startsWith(right + "/") || right.startsWith(left + "/")
}

// Select a maximal disjoint wave in declaration order. A dependent is ready
// as soon as its own producers finish, independent of other running tasks.
export function ready(run, concurrency, include) {
  if (run.status !== "active") return []
  const byId = new Map(run.nodes.map((n) => [n.id, n]))
  if (run.pool) concurrency = Math.min(concurrency, run.pool.capacity)
  const running = run.nodes.filter((n) => n.status === "running" || (n.launch && !n.launch.terminal))
  const occupied = running.flatMap((n) => n.writes)
  const selected = []
  for (const n of run.nodes) {
    if (selected.length + running.length >= concurrency) break
    if (n.status !== "pending" || (run.plan && expired(n))) continue
    if (n.gate && n.gate.status !== "approved") continue
    if (include && !include(n)) continue
    if (n.writes.some((p) => occupied.some((q) => overlaps(p, q)))) continue
    if (
      n.dependsOn.some((id) => {
        const state = byId.get(id).status
        return state !== "completed" && !(n.final && state === "blocked")
      })
    ) {
      continue
    }
    occupied.push(...n.writes)
    selected.push(n)
  }
  return selected
}

// A dependent changes without a task call of its own. Give it a progress
// position so task waits and incremental DAG reads see the same transition.
function dependencyChange(run, node, event) {
  const { id, attempt, status, outcome } = node
  run.updatedAt = now()
  run.ledger.push({ event, session: run.session, at: run.updatedAt, id, attempt, status, summary: outcome })
}

export function settle(run) {
  if (["paused", "cancelled"].includes(run.status)) {
    for (const n of run.nodes) {
      if (n.status === "pending" && n.gate) n.gate.status = "revoked"
    }
    return
  }
  const byId = new Map(run.nodes.map((n) => [n.id, n]))
  // Propagate blocked rows, but allow final review to check what actually landed.
  const clear = new Set()
  function blocked(n) {
    if (n.status === "blocked" || n.status === "cancelled") return true
    if (n.final || n.status !== "pending" || clear.has(n.id)) return false
    const cause = n.dependsOn.find((id) => blocked(byId.get(id)))
    if (!cause) {
      clear.add(n.id)
      return false
    }
    n.status = "blocked"
    n.blockedBy = cause
    n.outcome = "Blocked by " + cause
    dependencyChange(run, n, "block")
    return true
  }
  run.nodes.forEach(blocked)
  if (run.nodes.every((n) => n.status === "completed")) {
    run.status = run.pool && !run.pool.closed ? "active" : "completed"
    return
  }
  run.status = run.nodes.every((n) => ["completed", "blocked", "failed", "cancelled"].includes(n.status))
    ? "blocked"
    : "active"
  if (
    run.pool?.capacity !== 0 &&
    !run.nodes.some((n) => n.status === "running") &&
    !run.nodes.some((n) => n.status === "pending" && n.gate) &&
    !ready(run, 1).length &&
    run.status === "active"
  ) {
    run.status = "blocked"
  }
}

export function reset(node) {
  node.status = "pending"
  if (node.gate) node.gate.status = "stale"
  node.proofs = []
  delete node.blockedBy
  delete node.outcome
  delete node.decision
  delete node.unresolved
  delete node.resultHash
  delete node.worker
  delete node.delivery
  delete node.dispatchName
  delete node.launch
}

export function retry(run, node) {
  check(
    ["failed", "blocked", "running"].includes(node.status) ||
      (node.status === "completed" && node.inspection?.recapture),
    "Retry only a failed, blocked or interrupted task",
  )
  check(!node.blockedBy, `Retry the blocking dependency ${node.blockedBy} first`)
  const affected = new Set([node.id])
  let changed = true
  while (changed) {
    changed = false
    for (const other of run.nodes) {
      if (affected.has(other.id) || !other.dependsOn.some((id) => affected.has(id))) continue
      if (node.inspection?.recapture) {
        check(
          other.status === "pending" && !other.attempt,
          "Legacy dependent already started. Inspect results and use a fresh run.",
        )
      }
      check(other.status !== "running", `Resolve running dependent ${other.id} before retrying`)
      affected.add(other.id)
      changed = true
    }
  }
  for (const n of run.nodes) {
    if (n === node) reset(n)
    else if (affected.has(n.id) && (n.blockedBy || n.final)) {
      reset(n)
      dependencyChange(run, n, "reset")
    }
  }
}
