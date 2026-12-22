import { basename, relative, resolve, sep } from "node:path"
import { shellSegments } from "./native/claim-receipt/shell-words.mjs"
import { evaluateInvocationGuard, PLAN_GATED_AGENT_NAMES } from "./native/agents/invocation-guard.mjs"
import { completedResult } from "./receipts.mjs"
import { read } from "./storage.mjs"
import { dispatchKey, spawn } from "./dispatch-name.mjs"
import { rememberRole } from "./worker-claim.mjs"
import { patchBody, patchHeader } from "./rules.mjs"
import { hostFailure } from "./worker-lifecycle.mjs"

const plan = /^\.oh-my-codex\/plans\/[\w.-]+\.md$/
export const normalized = (root, path) => relative(root, resolve(root, path.trim())).split(sep).join("/")

export function validPlan(root, path) {
  try {
    return plan.test(path) && Boolean(read(root, path, 2_097_152)?.trim())
  } catch {
    return false
  }
}

const readers = new Set([
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "rg",
  "grep",
  "sed",
  "awk",
  "tee",
  "bat",
  "nl",
])
// A successful exit proves every pipeline ran only when all of them are joined
// by && or all by ;. Otherwise only the first is certain: `a || b` can skip b.
function surelyRun(cmd, complete) {
  const ops = []
  let quote = null,
    first = cmd.length
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i],
      at = i
    let op
    if (quote) {
      if (c === quote) quote = null
      else if (c === "\\" && quote === '"') i++
    } else if (c === "'" || c === '"') quote = c
    else if (c === "\\") i++
    else if ((c === "&" || c === "|") && cmd[i + 1] === c) op = c + cmd[++i]
    else if (c === "|" && cmd[i + 1] === "&") i++
    else if (c === ";" || c === "\n") op = ";"
    else if (c === "&" && !/[<>]/.test(cmd[i - 1] ?? "") && cmd[i + 1] !== ">") op = "&"
    if (!op) continue
    if (!ops.length) first = at
    ops.push(op)
  }
  const all = complete && (ops.every((op) => op === "&&") || ops.every((op) => op === ";"))
  return all ? cmd : cmd.slice(0, first)
}

function planAccess(ctx, state, cmd, response, add) {
  if (!/(?:\.oh-my-codex\/plans\/|scaffold-plan\.mjs|ulw-execute\/SKILL\.md)/.test(cmd)) return
  // Match executable and argument tokens, never paths mentioned in echo,
  // comments, a heredoc or an inline script. Use only successful observations.
  const ran = surelyRun(cmd.slice(0, 32_768), cmd.length <= 32_768)
  for (const [command, ...args] of shellSegments(ran)) {
    const exe = basename(command)
    if (
      exe === "node" &&
      args[0] &&
      basename(args[0]) === "scaffold-plan.mjs" &&
      /^[a-z0-9][a-z0-9-]{0,79}$/.test(args[1] ?? "") &&
      !args.includes("--draft-only")
    ) {
      add(`.oh-my-codex/plans/${args[1]}.md`)
    }
    if (!readers.has(exe) || (response === "" && exe !== "tee")) continue
    // The first operand of a search command is its expression.
    const operands = args.filter((arg) => arg && !arg.startsWith("-"))
    if (["rg", "grep", "sed", "awk"].includes(exe)) operands.shift()
    for (const file of operands) {
      if (/(?:^|\/)skills\/ulw-execute\/SKILL\.md$/.test(file)) state.executing = true
      if (file.endsWith(".md")) add(file)
    }
  }
}

// Native requires user intent AND actual plan access. A model reading a skill
// or a .oh-my-codex/plans entry already on disk is insufficient. Store paths only.
export function observePlanning(ctx, state, event) {
  if (spawn.test(event.tool_name)) {
    const name = dispatchKey(event)
    const match = (item) => item.name === name && (!item.toolId || item.toolId === event.tool_use_id)
    const verifier = name && state.verifierStarts?.findLast(match)
    const start = name && state.workerStarts?.findLast(match)
    if (name && (start || verifier || state.reviewTargets?.includes(name))) {
      let output = event.tool_response
      if (typeof output === "string") {
        try {
          output = JSON.parse(output)
        } catch {
          return
        }
      }
      const id = output?.agent_id ?? output?.task_name
      if (output?.isError || (output?.task_name && output.task_name !== "/root/" + name)) return
      if (typeof id === "string" && id.length && id.length <= 128) {
        if (start) {
          rememberRole(state, { worker: id, role: start.role, category: start.category, at: start.at })
          state.workerStarts = state.workerStarts.filter((item) => item !== start)
        }
        if (verifier) {
          state.verifierSpawns = [...(state.verifierSpawns ?? []), { ...verifier, worker: id }].slice(-256)
          state.verifierStarts = state.verifierStarts.filter((item) => item !== verifier)
          return
        }
        if (!state.reviewTargets?.includes(name)) return
        registerReviewTarget(state, id)
        const pending = state.reviewStarts?.findLast(match)
        if (pending) {
          state.reviewSpawns = [...(state.reviewSpawns ?? []), { ...pending, worker: id }].slice(-64)
          state.reviewStarts = state.reviewStarts.filter((item) => item.name !== name)
        }
      }
    }
    return
  }
  const input = event.tool_input ?? {}
  if (
    state.executing ||
    state.interrupted ||
    state.hostVeto ||
    state.ended ||
    state.startTurn ||
    (state.turn && state.turn !== event.turn_id) ||
    hostFailure(event) ||
    completedResult(event.tool_response).failed
  ) {
    return
  }
  const paths = new Set()
  function add(file) {
    if (typeof file !== "string" || paths.size >= 30) return
    const path = normalized(ctx.root, file)
    if (!paths.has(path) && validPlan(ctx.root, path)) paths.add(path)
  }
  if (event.tool_name === "apply_patch") {
    const body = patchBody(input)
    if (body) for (const [, file] of body.matchAll(patchHeader)) add(file)
  } else if (["Edit", "Write"].includes(event.tool_name)) {
    add(input.file_path ?? input.filePath ?? input.path)
  } else if (event.tool_name === "Bash") {
    const files = event.tool_response?.details?.writtenFiles?.files
    if (Array.isArray(files)) for (const file of files) add(file)
    if (typeof input.command === "string") planAccess(ctx, state, input.command, event.tool_response, add)
  }
  if (!paths.size) return
  const refs = new Map((state.planRefs ?? []).map((ref) => [ref.path, ref]))
  for (const path of paths) {
    const count = (refs.get(path)?.count ?? 0) + 1
    refs.delete(path)
    refs.set(path, { path, count, lastTouchedAt: (state.planClock = (state.planClock ?? 0) + 1) })
  }
  state.planRefs = [...refs.values()].slice(-30)
  state.plans = state.planRefs.map((ref) => ref.path)
}

export function registerReviewTarget(state, name) {
  state.reviewTargets = [...new Set([...(state.reviewTargets ?? []), name])].slice(-256)
}

export function roleGuard(root, state, role) {
  if (!PLAN_GATED_AGENT_NAMES.has(role)) return
  const result = evaluateInvocationGuard(role, {
    hasInvoked: (name) => name === "ulw-execute" && Boolean(state.executing),
    hasUserRequested: (name) => name === "ulw-plan" && Boolean(state.planning),
    hasPlanArtifact: () => state.plans?.some((path) => validPlan(root, path)) ?? false,
  })
  if (result.kind === "deny") return result.message
}
