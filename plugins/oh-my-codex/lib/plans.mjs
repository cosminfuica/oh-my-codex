import { check, digest, json, now, read, slug, write } from "./storage.mjs"

const marker = /^([-*][ \t]*\[)([ xX~])(\][ \t]+)(.+)(\r?)$/
const taskLabel = /^((?:T|F|H)?[1-9]\d*(?:\.[1-9]\d*[a-z]?)?)(?:\.\s+|\s+(?:[-—]\s+)?)(.+)$/i
const statusOf = (m) => (m === "~" ? "blocked" : m === " " ? "pending" : "completed")
const markOf = (status) => (status === "blocked" ? "~" : status === "completed" ? "x" : " ")
const finalRole = { F1: "gate-reviewer", F2: "code-reviewer", F3: "qa-executor", F4: "gate-reviewer" }
const placeholder =
  /(?:^[-*]\s*\[.\]\s+(?:\w+\.\s+)?<title>|<fill last\b|<(?:workspace-relative paths|comma-separated task ids|exact command or assertion)\b)/im

export function parsePlan(markdown) {
  check(
    !placeholder.test(markdown),
    "Unfinished plan skeleton. Fill in the task, scope and verification details first.",
  )
  const lines = markdown.split("\n")
  const rows = []
  let fence,
    section,
    current,
    structured = false
  for (const [index, raw] of lines.entries()) {
    const line = raw.trimEnd()
    if (fence) {
      if (fence.test(line)) fence = undefined
      continue
    }
    const opening = line.match(/^ {0,3}(`{3,}|~{3,})/)
    if (opening) {
      fence = new RegExp(`^ {0,3}${opening[1][0]}{${opening[1].length},}$`)
      continue
    }
    if (/^#{1,2}(?:\s|$)/.test(line)) {
      const title = line.replace(/\s+#+$/, "")
      section = /^##\s+TODOs$/i.test(title)
        ? "todo"
        : /^##\s+Final Verification Wave$/i.test(title)
          ? "final"
          : null
      if (section) structured = true
      current = undefined
      continue
    }
    const row = line.match(marker)
    if (row) {
      const label = row[4].match(taskLabel)
      current = {
        index,
        section,
        label: label?.[1],
        prompt: label?.[2] ?? row[4],
        status: statusOf(row[2]),
        criteria: [],
        writes: [],
      }
      rows.push(current)
      continue
    }
    if (!current) continue
    const text = line
      .trim()
      .replace(/^[-*]\s+/, "")
      .replaceAll("**", "")
      .replaceAll("`", "")
    const field = text.match(
      /^(depends on|dependencies|blocked by|writes|acceptance(?: criteria)?|qa scenarios|verify|category|recommended task executor category|skills|model|reasoning[ _]effort)(?:\s+\([^)]*\))?:\s*(.+)$/i,
    )
    if (/^(?:what to do|must not do|closes|references|parallelization|commit)\b/i.test(text)) {
      current.prompt += "\n" + text
      const blocking = text.match(/\bBlocked by:\s*([^|]+)/i)?.[1]?.trim()
      if (
        blocking &&
        current.dependsOn === undefined &&
        /^(?:none|(?:[TtFfHh]?\d+[, ]*)+)$/i.test(blocking)
      ) {
        current.dependsOn = /^none$/i.test(blocking) ? [] : blocking.split(/,\s*|\s+/)
      }
    }
    if (!field) continue
    const value = field[2].trim()
    const csv = value.split(",").map((x) => x.trim())
    switch (field[1].toLowerCase()) {
      case "model":
        current.model = value
        break
      case "reasoning_effort":
      case "reasoning effort":
        current.reasoning_effort = value
        break
      case "depends on":
      case "dependencies":
      case "blocked by":
        current.dependsOn = /^(none|-|n\/a)$/i.test(value) ? [] : csv
        break
      case "writes":
        current.writes = /^none$/i.test(value) ? [] : csv
        break
      case "skills":
        current.skills = /^none$/i.test(value) ? [] : csv
        break
      case "verify":
      case "acceptance":
      case "acceptance criteria":
      case "qa scenarios":
        current.criteria.push(value)
        break
      default:
        current.category = value
    }
  }
  const selected = structured ? rows.filter((r) => r.section) : rows
  check(selected.length, "Plan has no top-level tasks")
  if (structured && selected.some((r) => r.label)) {
    const unmatched = selected
      .filter((r) => !r.label || /^[FH]/i.test(r.label) !== (r.section === "final"))
      .map((r) => r.index + 1)
    check(!unmatched.length, `Missing or misplaced task labels on lines ${unmatched.join(", ")}`)
  }
  const nodes = []
  const normalized = [...lines]
  for (const r of selected) {
    const id = r.label ?? `step-${nodes.length + 1}`
    const final = r.section === "final"
    const dependsOn =
      r.dependsOn ??
      (final ? nodes.flatMap((n) => (n.final ? [] : [n.id])) : nodes.slice(-1).map((n) => n.id))
    nodes.push({
      id,
      prompt: r.prompt,
      category: r.category,
      model: r.model,
      reasoning_effort: r.reasoning_effort,
      dependsOn,
      skills: r.skills,
      writes: r.writes,
      criteria: r.criteria.length ? r.criteria : [r.prompt],
      status: r.status,
      line: r.index,
      final,
      role: final ? (finalRole[id.toUpperCase()] ?? "gate-reviewer") : "executor",
    })
    normalized[r.index] = lines[r.index].replace(marker, "$1 $3$4$5")
  }
  return { nodes, hash: digest(normalized.join("\n")), revision: digest(markdown), lines }
}

export function loadPlan(root, plan) {
  const file = `.oh-my-codex/plans/${slug(plan, "plan name")}.md`
  const body = read(root, file, 1024 * 1024)
  check(body !== null, `Missing plan: ${file}`)
  return { ...parsePlan(body), file }
}

function boulderState(root, run, file) {
  const boulder = json(root, ".oh-my-codex/boulder.json") ?? { schema_version: 2, works: {} }
  check(
    boulder.schema_version === 2 &&
      boulder.works &&
      !Array.isArray(boulder.works) &&
      typeof boulder.works === "object",
    "Boulder is not v2. Back it up and migrate it before starting a plan.",
  )
  const id = `codex-${run.key}`
  const other = Object.values(boulder.works).find(
    (w) => w.work_id !== id && (w.active_plan === file || w.plan_name === run.plan) && w.status === "active",
  )
  check(!other, "This plan already has an active Boulder work")
  const old = boulder.works[id]
  check(!old || (old.plan_name === run.plan && old.agent === "oh-my-codex"), "Boulder work id already in use")
  const state = {
    ...old,
    work_id: id,
    active_plan: file,
    plan_name: run.plan,
    agent: "oh-my-codex",
    started_at: run.createdAt,
    updated_at: run.updatedAt,
    status:
      { completed: "completed", cancelled: "abandoned", blocked: "paused", paused: "paused" }[run.status] ??
      "active",
    session_ids: [...new Set([...(old?.session_ids ?? []), "codex:" + run.session])],
  }
  if (["completed", "abandoned"].includes(state.status)) state.ended_at = now()
  boulder.works[id] = state
  // Avoid carrying over mirror-only timestamps or workers from another work.
  const {
    ended_at: _ended_at,
    elapsed_ms: _elapsed_ms,
    worktree_path: _worktree_path,
    task_sessions: _task_sessions,
    session_origins: _session_origins,
    ...base
  } = boulder
  return { ...base, ...state, active_work_id: id }
}

// The run is the durable source of truth. Render only its checkbox markers,
// preserving line endings, formatting, and the rest of the user's document.
export function planProjection(root, run, recovery = false) {
  if (!run.plan) return () => {}
  const file = `.oh-my-codex/plans/${slug(run.plan, "plan name")}.md`
  const boulder = boulderState(root, run, file)
  const saveBoulder = () => write(root, ".oh-my-codex/boulder.json", boulder)
  if (run.status === "paused" || run.status === "cancelled") return saveBoulder
  const { hash, revision, lines, nodes } = loadPlan(root, run.plan)
  const light = run.profile === "light"
  check(
    hash === run.planHash &&
      (light || nodes.length === run.nodes.length) &&
      (revision === run.planRevision || (recovery && revision === run.previousPlanRevision)),
    "The plan changed outside OMO. Pause the run and review the plan before starting a new key.",
  )
  let changed = false
  const byId = new Map(run.nodes.map((node) => [node.id, node]))
  for (const [i, row] of nodes.entries()) {
    const task = light && row.final ? byId.get("final-verification") : byId.get(row.id)
    check(task && (light || row.id === run.nodes[i]?.id), "Plan task order changed")
    if (light && row.final && row.status === "completed" && task.status !== "blocked") continue
    if (markOf(task.status) === markOf(row.status)) continue
    lines[row.line] = lines[row.line].replace(marker, `$1${markOf(task.status)}$3$4$5`)
    changed = true
  }
  const updated = lines.join("\n")
  run.previousPlanRevision = revision
  run.planRevision = digest(updated)
  return () => {
    if (changed) {
      check(digest(read(root, file)) === revision, "Plan was edited during the checkpoint")
      write(root, file, updated)
    }
    saveBoulder()
  }
}
