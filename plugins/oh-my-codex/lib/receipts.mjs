import { classifyClaims } from "./native/claim-receipt/classify.mjs"
import { invokedKinds } from "./native/claim-receipt/invocations.mjs"
import { shellSegments } from "./native/claim-receipt/shell-words.mjs"
import { isRelevantPath, judgeStructured } from "./native/claim-receipt/signatures.mjs"
import { isFlagged, matchClaims } from "./native/claim-receipt/match.mjs"
import { gateFlagsBlock, nudgeText } from "./native/claim-receipt/verdict.mjs"
import { read } from "./storage.mjs"
import { verifierRoles } from "./roles.mjs"

// Read each decision before JSON.parse can discard a duplicate key. Convert
// XML, Markdown and JSON labels to the same form before checking for vetoes.
function approved(reply) {
  const text = reply
    .replaceAll(/<(verdict|recommendation|status)\b[^>]*>/gi, "$1:")
    .replaceAll(/["'*`_]/g, " ")
    .replaceAll(/\b(verdict|recommendation|status)\s*[:=|—–-]\s*/gi, "\n$1:")
  const veto =
    /^(?:reject(?:ed)?|not approved|request[ -]changes|changes requested|needs[ -](?:fix|human[ -]review)|false[ -]positive|inconclusive)\b/i
  // A test that rejected an input can be evidence for approval.
  const observation = /^(?:Rejected|rejected)\s+(?:an?\s+\p{L}|[\p{L} -]+ as expected\b)/u
  for (const part of text.split(/[\r\n.!?;|,{}]+/)) {
    const line = part.replace(/^\P{L}+/u, "")
    const field = /^(verdict|recommendation|status):/i.exec(line)
    const value = field ? line.slice(field[0].length).replace(/^\P{L}+/u, "") : line
    if (field?.[1].toLowerCase() === "verdict" && !/^(?:APPROVED?|CONFIRMED)\b/i.test(value)) return false
    if (veto.test(value) && (field || !observation.test(value))) return false
  }
  if (!reply.startsWith("{")) {
    return /^(?:APPROVE|CONFIRMED|<verdict>APPROVE<\/verdict>)(?:$|\r?\n|\.(?:\s|$))/.test(reply)
  }
  try {
    const { verdict, recommendation, AdversarialVerify } = JSON.parse(reply)
    const votes = [
      verdict,
      recommendation,
      AdversarialVerify?.verdict,
      AdversarialVerify?.recommendation,
    ].filter((v) => v !== undefined)
    return votes.length > 0 && votes.every((v) => v === "confirmed" || v === "APPROVE")
  } catch (error) {
    if (error instanceof SyntaxError) return false
    throw error
  }
}

// Named launches use a handle, while the stop event identifies the child by UUID.
// Retain the decision only. A second stop cannot turn a rejection into approval.
export function observeVerifier(state, job, event) {
  const matches = (r) => r.worker === event.agent_id || r.child === event.agent_id
  const verifier = job ?? state.verifierSpawns?.findLast(matches) ?? state.verifierStarts?.findLast(matches)
  if (!verifierRoles.has(verifier?.role)) return
  const reply = event.last_assistant_message?.trim() ?? ""
  verifier.approved = verifier.approved !== false && !state.interrupted && approved(reply)
}

// Current Codex reports plain combined output on Bash PostToolUse. Some
// hosts send a structured result. Never infer exit 0 from silence alone.
export function completedResult(response) {
  const code = response?.exit_code ?? response?.exitCode ?? response?.metadata?.exit_code
  const text = typeof response === "string" ? response : String(response?.output ?? response?.stdout ?? "")
  const output = text.slice(0, 32_000) + text.slice(32_000).slice(-32_000)
  const failed =
    (typeof code === "number" && code !== 0) ||
    response?.isError === true ||
    /^(?:sandbox-exec:|[^:\n]{1,80}: .*?(?:no such file or directory|permission denied|operation not permitted|command not found)\b|(?:failed to apply patch|apply_patch verification failed)\b)/im.test(
      output,
    )
  return { code, output, failed }
}

function diagnostics(response, result) {
  if (result === "failed") return result
  try {
    const report = JSON.parse(response)
    if (report.action !== "diagnostics" || !Array.isArray(report.result)) return "unknown"
    if (report.result.some((d) => d?.severity === 1)) return "failed"
    if (report.result.some((d) => ![2, 3, 4].includes(d?.severity))) return "unknown"
    return "passed"
  } catch {
    return "unknown"
  }
}

// Convert completed Codex tool events into the same inputs the native matcher
// expects. The on-disk window contains check kinds and outcomes, never shell
// commands, transcripts, or terminal output.
export function observe(ctx, state, event, files) {
  if (event.tool_name === "Bash" && event.turn_id !== state.turn) return
  const timeline = (state.timeline ??= { clock: 0, checks: [], edits: [] })
  const at = ++timeline.clock
  const entryId = String(at)
  if (files?.length) {
    timeline.edits.push({
      at,
      entryId,
      paths: files.slice(0, 6).map((f) => f.slice(0, 256)),
      relevant: files.some(isRelevantPath),
      leadEdit:
        !event.agent_id &&
        event.turn_id === state.turn &&
        files.length <= 6 &&
        files.every((path) => path.length <= 240),
    })
    timeline.edits = timeline.edits.slice(-32)
    return
  }
  if (event.tool_name === "omo_read") {
    timeline.checks.push({ at, entryId, kind: "lookup", outcome: "passed" })
    timeline.checks = timeline.checks.slice(-128)
    return
  }
  if (event.tool_name === "lsp_diagnostics") {
    const report = { action: "diagnostics", result: event.tool_response.map((severity) => ({ severity })) }
    timeline.checks.push({
      at,
      entryId,
      kind: "lsp",
      outcome: diagnostics(JSON.stringify(report), "unknown"),
    })
    timeline.checks = timeline.checks.slice(-128)
    return
  }
  if (event.tool_name !== "Bash") return
  const command = event.tool_input?.command
  if (typeof command !== "string") return
  let hasCheckScript = false
  if (/\bbun\s+check\b/.test(command)) {
    try {
      hasCheckScript = Boolean(JSON.parse(read(ctx.root, "package.json", 1_048_576))?.scripts?.check)
    } catch {
      /* No readable local script definition. */
    }
  }
  const line = command.slice(0, 32_768)
  const kinds = invokedKinds(line, { hasCheckScript })
  if (
    line.includes("lsp.mjs") &&
    shellSegments(line).some(
      ([exe, script, action]) =>
        /(?:^|\/)node$/.test(exe) && /(?:^|\/)lsp\.mjs$/.test(script) && action === "diagnostics",
    )
  ) {
    kinds.push("lsp")
  }
  if (!kinds.length) return
  const { code, output, failed } = completedResult(event.tool_response)
  // Node's test runner uses both spec (ℹ) and TAP (#) summaries. A zero
  // count means an empty suite, even if the command itself exited cleanly.
  const empty = /^\s*(?:ℹ|#)\s+tests\s+0\s*$/m.test(output)
  const result =
    empty && !failed ? "unknown" : judgeStructured(failed, output + (code === 0 ? "\nexit code: 0" : ""))
  for (const kind of kinds) {
    timeline.checks.push({
      at,
      entryId,
      kind,
      outcome: kind === "lsp" ? diagnostics(output, result) : result,
    })
  }
  timeline.checks = timeline.checks.slice(-128)
}

function verdicts(state, text) {
  const timeline = state.timeline ?? { clock: 0, checks: [], edits: [] }
  const claims = classifyClaims(text.slice(0, 64_000))
  return matchClaims(timeline, claims, timeline.clock + 1)
}

// Native records verdicts even when its optional nudge is off. Retain the
// kind and reason only, never sentences or another copy of a conversation.
export function recordClaims(state, text, surface) {
  const entries = verdicts(state, text)
  state.claimReceipts = entries
    .slice(-20)
    .map(({ claim, status, reason }) => ({ kind: claim.kind, rule: claim.rule, status, reason }))
  const flags = entries.filter(isFlagged).slice(0, 5)
  return surface && flags.length ? nudgeText(flags) : ""
}

export function unsupported(state, text, reviewer = false) {
  const flags = verdicts(state, text).filter(isFlagged).slice(0, 5)
  return flags.length ? (reviewer ? gateFlagsBlock(flags) : nudgeText(flags)) : ""
}
