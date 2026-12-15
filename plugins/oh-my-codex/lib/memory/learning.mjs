import { check, digest, json, locked, sessionFile, write } from "../storage.mjs"
import { getRun } from "../run-store.mjs"
import { verify } from "../evidence.mjs"
import { scope } from "./identity.mjs"
import { normalized, snapshot, stale } from "./note.mjs"
import { change } from "./review.mjs"

const instruction =
  'Before finishing verified work, use omo_memory action "reflect" once. Distill one reusable, verified project lesson with a stable key, short text, useful search tags and optional relative sources. Check existing notes first, use conflictsWith for conflicting guidance. Use workers only for roles that need it. Never save prompts, personal details, secrets, logs or transient status. If nothing durable was learned, call reflect with just the action. Report any pending correction for user review.'
const privateTurn =
  /\b(?:do not|don['’]t|never|avoid|skip|no|without)\s+(?:use |using |save |saving |recall |reading |write to )?(?:project |omo )?(?:memor(?:y|ies)|remember(?:ing)?|retain(?:ing)?|sav(?:e|ing) (?:this|anything)|stor(?:e|ing) (?:this|anything))\b/i

const fingerprint = (state, text) => digest(JSON.stringify([state.session, state.turn, normalized(text)]))

export function beginMemory(state, event, settings) {
  delete state.memoryTurn
  if (!settings.memory || state.interrupted || event.agent_id || !state.turn) return
  const prompt = event.prompt ?? ""
  const match = prompt.trim().match(/^(approve|reject) memory ([a-f0-9]{16})[.!]?$/i)
  state.memoryTurn = {
    start: state.timeline?.clock ?? 0,
    disabled: privateTurn.test(prompt),
    decision:
      match && (match[1].toLowerCase() === "approve" ? "accept " : "reject ") + match[2].toLowerCase(),
  }
  if (eligible(state, settings)) state.memoryTurn.input = fingerprint(state, prompt)
  if (match && !state.planOnly && state.permission !== "plan") {
    const [action, id] = state.memoryTurn.decision.split(" ")
    return (
      'Use omo_memory with action "' +
      action +
      '" and id "' +
      id +
      '" for the requested memory review. Apply only that decision and report its result.'
    )
  }
}

function eligible(state, settings) {
  return (
    settings.memory &&
    settings.memoryPolicy.learning !== "manual" &&
    state.turn &&
    state.memoryTurn &&
    !state.memoryTurn.disabled &&
    !state.memoryTurn.done &&
    !state.interrupted &&
    !state.planOnly &&
    !state.active?.length &&
    state.permission !== "plan" &&
    !state.modes?.includes("ulw-research") &&
    !state.memoryTurn.decision
  )
}

function latest(state) {
  const turn = state.memoryTurn
  const edits = state.timeline?.edits ?? []
  const lastEdit = edits.at(-1)?.at ?? 0
  // Reads such as cat and rg are recorded as lookups, often with no exit
  // status. They neither prove a change nor invalidate an earlier check.
  const checks = (state.timeline?.checks ?? []).filter((c) => c.kind !== "lookup")
  const after = Math.max(turn.start, lastEdit)
  const outcomes = new Map(checks.filter((c) => c.at > after).map((c) => [c.kind, c.outcome]))
  const failing = [...outcomes.values()].some((outcome) => outcome !== "passed")
  return { lastEdit, edits, checks, failing }
}

// This is called only after a lead's completed shell event has been classified.
// Bind the observation to current file contents, never to the shell transcript.
export function observeCheck(ctx, state, event, settings) {
  if (!eligible(state, settings) || !settings.checks || event.turn_id !== state.turn) return
  const { lastEdit, edits, checks, failing } = latest(state)
  const turn = state.memoryTurn
  const last = checks.at(-1)
  if (
    !last ||
    last.at !== state.timeline.clock ||
    failing ||
    last.at <= lastEdit ||
    !["test", "typecheck", "lint", "build"].includes(last.kind)
  ) {
    return
  }
  const recent = edits.filter((e) => e.at > turn.start && e.relevant)
  if (recent.some((e) => !e.leadEdit)) return
  const paths = new Set(recent.flatMap((e) => e.paths))
  if (!paths.size || paths.size > 16) return
  try {
    const target = scope(ctx, settings)
    if (!eligible(state, target.settings)) return
    const sources = [...paths].map((path) => snapshot(ctx.root, path))
    turn.proof = { at: last.at, sources, project: target.project }
    if (!turn.hinted) {
      turn.hinted = true
      return instruction
    }
  } catch {
    // Deletions, secret paths and inaccessible files are not learning evidence.
  }
}

function provenNode(ctx, proof) {
  const run = getRun(ctx.root, proof.key)
  if (run?.session !== ctx.session || run.status !== "completed") return
  const node = run.nodes.find((n) => n.id === proof.id && n.attempt === proof.attempt)
  if (
    node?.status !== "completed" ||
    !node.proofs.length ||
    !node.proofs.every((p) => p?.result === "pass" && p.artifacts?.length)
  ) {
    return
  }
  return node
}

export function observeCompletion({ ctx, state, settings }, result, args) {
  if (
    args?.action !== "complete" ||
    result.status !== "completed" ||
    !ctx.hostBound ||
    !eligible(state, settings)
  ) {
    return
  }
  try {
    const target = scope(ctx, settings)
    if (!eligible(state, target.settings)) return
    const proof = {
      key: result.key,
      id: args.id,
      attempt: args.attempt,
      at: state.timeline?.clock ?? 0,
      project: target.project,
    }
    const node = provenNode(ctx, proof)
    if (!node || latest(state).failing) return
    state.memoryTurn.proof = { ...proof, hash: digest(JSON.stringify(node.proofs)) }
    result.memory = instruction
  } catch {
    delete state.memoryTurn.proof
    result.warning = "Work saved. Project memory or supporting evidence could not be opened for reflection."
  }
}

function validated(target, state) {
  const proof = state.memoryTurn.proof
  if (!proof || proof.project !== target.project) return false
  const { lastEdit, failing } = latest(state)
  if (lastEdit > proof.at || failing) return false
  if (proof.sources) return target.settings.checks && !stale(target.root, proof)
  const node = provenNode(target, proof)
  if (!node || digest(JSON.stringify(node.proofs)) !== proof.hash) return false
  verify(target.root, node)
  return true
}

export function memoryReminder(ctx, state, settings) {
  if (!eligible(state, settings) || !state.memoryTurn.proof) return
  try {
    const target = scope(ctx, settings)
    if (eligible(state, target.settings) && validated(target, state)) return instruction
  } catch {
    // Missing evidence can never prevent the lead from stopping.
  }
}

export function updateMemory(target, args) {
  const { action } = args
  const { data, session, settings } = target
  const reflection = action === "reflect"
  if (!target.hostBound) {
    check(["remember", "forget"].includes(action), "An active Codex lead turn is required")
    return change(target, args)
  }
  const file = sessionFile(session)
  return locked(data, file + ".lock", () => {
    const state = json(data, file)
    check(
      state?.cwd === target.root && state.turn === target.turn && !state.interrupted,
      "No active lead turn or interrupted",
    )
    check(!state.memoryTurn?.disabled, "Memory disabled for this turn")
    check(state.permission !== "plan" && !state.planOnly, "OMO mutations are disabled in Codex Plan mode")
    if (!reflection) return change(target, args, state.memoryTurn?.decision)
    check(settings.memoryPolicy.learning !== "manual", "Automatic learning is disabled in manual mode")
    check(!state.memoryTurn?.done, "Reflection already handled for this turn")
    check(
      eligible(state, settings) && validated(target, state),
      "Reflection requires verified work in the active lead turn",
    )
    check(
      !args.text || state.memoryTurn.input !== fingerprint(state, args.text),
      "Distill the lesson without copying the user prompt",
    )
    const result = Object.keys(args).length === 1 ? { skipped: true } : change(target, args)
    state.memoryTurn.done = true
    delete state.memoryTurn.proof
    delete state.memoryTurn.input
    write(data, file, state)
    return result
  })
}
