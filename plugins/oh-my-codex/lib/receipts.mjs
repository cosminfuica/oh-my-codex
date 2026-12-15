import { classifyClaims } from "./native/claim-receipt/classify.mjs"
import { invokedKinds } from "./native/claim-receipt/invocations.mjs"
import { shellSegments } from "./native/claim-receipt/shell-words.mjs"
import { isRelevantPath, judgeStructured } from "./native/claim-receipt/signatures.mjs"
import { isFlagged, matchClaims } from "./native/claim-receipt/match.mjs"
import { gateFlagsBlock, nudgeText } from "./native/claim-receipt/verdict.mjs"
import { read } from "./storage.mjs"

// Current Codex reports plain combined output on Bash PostToolUse. Some
// hosts send a structured result. Never infer exit 0 from silence alone.
export function completedResult(response) {
  const code = response?.exit_code ?? response?.exitCode ?? response?.metadata?.exit_code
  const text = typeof response === "string" ? response : String(response?.output ?? response?.stdout ?? "")
  const output = text.slice(0, 32000) + text.slice(32000).slice(-32000)
  const failed = (typeof code === "number" && code !== 0) || response?.isError === true ||
    /^(?:sandbox-exec:|[^:\n]{1,80}: .*?(?:no such file or directory|permission denied|operation not permitted|command not found)\b|(?:failed to apply patch|apply_patch verification failed)\b)/im.test(output)
  return { code, output, failed }
}

function diagnostics(response, result) {
  if (result === "failed") return result
  try {
    const report = JSON.parse(response)
    if (report.action !== "diagnostics" || !Array.isArray(report.result)) return "unknown"
    if (report.result.some(d => d?.severity === 1)) return "failed"
    if (report.result.some(d => ![2, 3, 4].includes(d?.severity))) return "unknown"
    return "passed"
  } catch { return "unknown" }
}

// Convert completed Codex tool events into the same inputs the native matcher
// expects. The on-disk window contains check kinds and outcomes, never shell
// commands, transcripts, or terminal output.
export function observe(ctx, state, event, files) {
  const timeline = state.timeline ??= { clock: 0, checks: [], edits: [] }
  const at = ++timeline.clock
  const entryId = String(at)
  if (files?.length) {
    timeline.edits.push({ at, entryId, paths: files.slice(0, 6).map(f => f.slice(0, 256)), relevant: files.some(isRelevantPath) })
    timeline.edits = timeline.edits.slice(-32)
    return
  }
  if (event.tool_name !== "Bash") return
  const command = event.tool_input?.command
  if (typeof command !== "string") return
  let hasCheckScript = false
  if (/\bbun\s+check\b/.test(command)) {
    try { hasCheckScript = Boolean(JSON.parse(read(ctx.root, "package.json", 1048576))?.scripts?.check) }
    catch { /* No readable local script definition. */ }
  }
  const line = command.slice(0, 32768)
  const kinds = invokedKinds(line, { hasCheckScript })
  if (line.includes("lsp.mjs") && shellSegments(line).some(([exe, script, action]) =>
    /(?:^|\/)node$/.test(exe) && /(?:^|\/)lsp\.mjs$/.test(script) && action === "diagnostics")) kinds.push("lsp")
  if (!kinds.length) return
  const { code, output, failed } = completedResult(event.tool_response)
  // Node's test runner uses both spec (ℹ) and TAP (#) summaries. A zero
  // count means an empty suite, even if the command itself exited cleanly.
  const empty = /^\s*(?:ℹ|#)\s+tests\s+0\s*$/m.test(output)
  const result = empty && !failed ? "unknown" : judgeStructured(failed, output + (code === 0 ? "\nexit code: 0" : ""))
  for (const kind of kinds) timeline.checks.push({ at, entryId, kind, outcome: kind === "lsp" ? diagnostics(output, result) : result })
  timeline.checks = timeline.checks.slice(-128)
}

export function unsupported(state, text, reviewer = false) {
  const timeline = state.timeline ?? { clock: 0, checks: [], edits: [] }
  const claims = classifyClaims(text.slice(0, 64000))
  const flags = matchClaims(timeline, claims, timeline.clock + 1).filter(isFlagged).slice(0, 5)
  return flags.length ? (reviewer ? gateFlagsBlock(flags) : nudgeText(flags)) : ""
}
