import { basename, relative, resolve, sep } from "node:path"
import { shellSegments } from "./native/claim-receipt/shell-words.mjs"
import { evaluateInvocationGuard, PLAN_GATED_AGENT_NAMES } from "./native/agents/invocation-guard.mjs"
import { completedResult } from "./receipts.mjs"
import { read } from "./storage.mjs"
import { dispatchKey, spawn } from "./dispatch-name.mjs"

export const patchHeader = /^\*\*\* (?:Add File|Update File|Move to|Delete File): (.+)$/gm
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
function planAccess(ctx, state, cmd, response, add) {
  if (!/(?:\.oh-my-codex\/plans\/|scaffold-plan\.mjs|ulw-execute\/SKILL\.md)/.test(cmd)) return
  // Match executable and argument tokens, never paths mentioned in echo,
  // comments, a heredoc or an inline script. Use only successful observations.
  for (const [command, ...args] of shellSegments(cmd.slice(0, 32_768))) {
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
          state.workerRoles = [
            ...(state.workerRoles ?? []),
            { worker: id, role: start.role, category: start.category, at: start.at },
          ].slice(-256)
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
  const cmd = input.command ?? input.patch ?? input.input ?? ""
  if (typeof cmd !== "string" || state.executing || completedResult(event.tool_response).failed) return
  const paths = new Set()
  function add(file) {
    if (typeof file !== "string" || paths.size >= 30) return
    const path = normalized(ctx.root, file)
    if (!paths.has(path) && validPlan(ctx.root, path)) paths.add(path)
  }
  if (event.tool_name === "apply_patch") {
    for (const [, file] of cmd.matchAll(patchHeader)) add(file)
  } else if (["Edit", "Write"].includes(event.tool_name)) {
    add(input.file_path ?? input.filePath ?? input.path)
  } else if (event.tool_name === "Bash") {
    planAccess(ctx, state, cmd, event.tool_response, add)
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
