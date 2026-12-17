import { digest } from "./storage.mjs"

// Startup can announce work but only a user prompt can activate it.
export const hostTurn = (state) => state.startTurn ?? state.turn

export function staleInput(state, { hook_event_name, turn_id: id, source }) {
  const prompt = hook_event_name === "UserPromptSubmit"
  const current = state && hostTurn(state)
  if (id === undefined) return prompt && Boolean(current || state?.ended)
  if (typeof id !== "string" || !id || id.trim() !== id || state?.pastTurns?.includes(digest(id))) {
    return true
  }
  if (!prompt) return source === "compact" && current && id !== current
  return id === current && (state.ended || state.startHeld)
}

const editable = new Set(["default", "acceptEdits", "dontAsk", "bypassPermissions"])

export function leadInput(state, { hook_event_name, turn_id: id, permission_mode: mode, source }) {
  const prompt = hook_event_name === "UserPromptSubmit"
  if (!prompt && source !== "resume" && !state.turn) state.awaitingPrompt = true
  if (prompt && id) delete state.awaitingPrompt
  const prior = hostTurn(state)
  const fresh = id && id !== prior
  if (fresh) {
    // Opaque ids have no trusted ordering. Store only digests of superseded turns.
    if (prior) {
      state.pastTurns ??= []
      state.pastTurns.push(digest(prior))
    }
    delete state.startHeld
    delete state.startRestricted
    delete state.ended
    if (!prompt) {
      state.startTurn = id
      if (prior) state.interrupted = true
    }
  }

  // Compaction, late callbacks and steering can tighten but never relax access.
  const allowed = prompt && id && id !== state.turn && !state.startRestricted
  const restricted = mode === "plan" || mode === "read-only"
  if (restricted) {
    if (state.permission !== "plan" || allowed) state.permission = mode
    if (!prompt && state.startTurn) state.startRestricted = true
  } else if (editable.has(mode) && (allowed || !state.permission)) state.permission = mode
  if (prompt) {
    delete state.startTurn
    delete state.startRestricted
  }
}

export function projectSession(old, { root: cwd, session }) {
  if (!old) return { cwd, session }
  if (old.cwd === cwd) return old
  // Rebinding a thread never transfers work or authority to another project.
  const { turn, startTurn, startHeld, startRestricted, pastTurns, permission, ended, hostVeto } = old
  return {
    cwd,
    session,
    turn,
    startTurn,
    startHeld,
    startRestricted,
    awaitingPrompt: old.awaitingPrompt,
    pastTurns,
    permission,
    ended,
    hostVeto,
    interrupted: true,
  }
}
