import { normalize } from "node:path"
import { stripVTControlCharacters } from "node:util"
import { classifyClaims } from "./native/claim-receipt/classify.mjs"
import { invokedKinds } from "./native/claim-receipt/invocations.mjs"
import { shellSegments } from "./native/claim-receipt/shell-words.mjs"
import { isRelevantPath, judgeStructured } from "./native/claim-receipt/signatures.mjs"
import { isFlagged, matchClaims } from "./native/claim-receipt/match.mjs"
import { gateFlagsBlock, nudgeText } from "./native/claim-receipt/verdict.mjs"
import { read } from "./storage.mjs"
import { reviewRevision } from "./execution.mjs"
import { getRun, reviewPrefix } from "./run-store.mjs"
import { spawn } from "./dispatch-name.mjs"
import { loopReviewRevision } from "./loop.mjs"
import { verifierRoles } from "./roles.mjs"

const passed = (value) => typeof value === "string" && /^(?:ok|passed|success|completed)$/i.test(value)

const veto =
  /^(?:reject(?:ed)?|not approved|do not (?:approve|merge)|request[ -]changes|changes requested|needs[ -](?:fix|human[ -]review)|false[ -]positive|inconclusive)\b/i

// A test that rejected an input can be evidence for approval.
const observation = /^(?:Rejected|rejected)\s+(?:an?\s+\p{L}|[\p{L} -]+ as expected\b)/u

export function compatibleReport(body) {
  const text = body.trim()
  if (text.startsWith("{")) return approved(text, true)
  // Test observations may quote failed cases. Look for decision lines
  // and explicit report fields, including headings and front matter.
  for (const [raw] of text.matchAll(/[^\r\n]+/g)) {
    const trimmed = raw.trim()
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      if (!approved(trimmed, true)) return false
      continue
    }
    const line = raw
      .replaceAll(/<(verdict|recommendation|status)\b[^>]*>/gi, "$1:")
      .replaceAll(/["'*`_#]/g, " ")
      .trim()
      .replace(/^[-+|{[]\s*/, "")
    const field = /^(?:final )?(verdict|recommendation|status)\s*[:=|—–-]\s*(.*)/i.exec(line)
    if (field) {
      const value = field[2].split(/[|<},.]/, 1)[0].trim()
      const valid =
        field[1].toLowerCase() === "status" ? passed(value) : /^(?:approved?|confirmed|okay)\b/i.test(value)
      if (!valid) return false
    } else if (
      (veto.test(line) && !observation.test(line)) ||
      /^(?:denied|blocked|failed|cancelled)$/i.test(line)
    ) {
      return false
    }
  }
  return true
}

function approvedText(reply) {
  const header = /^(?:APPROVE|CONFIRMED|<verdict>APPROVE<\/verdict>)(?:$|\r?\n|\.(?:\s|$))/.exec(reply)
  if (!header) return false
  const text = reply
    .slice(header[0].length)
    .replaceAll(/<(verdict|recommendation|status)\b[^>]*>/gi, "$1:")
    .replaceAll(/["'*`_]/g, " ")
    .replaceAll(/\b(verdict|recommendation|status)\s*[:=|—–-]\s*/gi, "\n$1:")
  let status = false
  for (const part of text.split(/[\r\n.!?;|,{}]+/)) {
    const line = part.replace(/^\P{L}+/u, "").trimEnd()
    const field = /^(verdict|recommendation|status):/i.exec(line)
    const value = field ? line.slice(field[0].length) : line
    const label = field?.[1].toLowerCase()
    if (label === "verdict" || /^(?:approve|confirmed)$/i.test(line)) return false
    if (label === "status") {
      if (status || !passed(value)) return false
      status = true
    }
    // Reviewers also use Recommendation for prose suggestions.
    if (label === "recommendation" && !/^\p{Ll}\p{L}+\s+\p{Ll}/u.test(value)) return false
    if (veto.test(value) && (field || !observation.test(value))) return false
  }
  return true
}

function approved(reply, witness = false) {
  try {
    // Decode decision keys before JSON.parse can discard duplicates. A text
    // verdict and an embedded JSON decision cannot both be authoritative.
    const fields = new Set()
    for (const [, key, colon] of reply.matchAll(/("(?:\\.|[^"\\])*")(\s*:)?/g)) {
      if (!colon) continue
      const field = JSON.parse(key)
      if (!/^(?:verdict|recommendation|status|AdversarialVerify)$/i.test(field)) continue
      if (fields.has(field)) return false
      fields.add(field)
    }
    if (!reply.startsWith("{")) return fields.size === 0 && approvedText(reply)
    const report = JSON.parse(reply)
    const decision = fields.delete("AdversarialVerify") ? report.AdversarialVerify : report
    if (fields.delete("status") && !passed(report.status ?? decision?.status)) return false
    if (witness && fields.size === 0) return true
    if (fields.size !== 1) return false
    const [field] = fields
    if (field !== "verdict" && field !== "recommendation") return false
    return decision?.[field] === "confirmed" || decision?.[field] === "APPROVE"
  } catch (error) {
    if (error instanceof SyntaxError) return false
    throw error
  }
}

export function bindVerifier(state, event) {
  if (!spawn.test(event.tool_name) || event.agent_id || !event.tool_use_id) return
  const job =
    state.dispatches?.findLast((j) => j.tool === event.tool_use_id) ??
    state.verifierStarts?.findLast((v) => v.toolId === event.tool_use_id)
  if (!verifierRoles.has(job?.role) || job.claimed || job.checkpointAt) return
  const name = job.name.split("__").at(-1)
  const selector = /^verify_(?:[0-9a-f]{12}|loop)_/.exec(name)?.[0]
  job.category ??= state.workerStarts?.findLast((s) => s.toolId === event.tool_use_id)?.category
  job.checkpointAt = performance.timeOrigin + performance.now()
  try {
    const candidates = []
    const keys = new Set([
      ...(state.active ?? []),
      ...(state.claims ?? []).filter((c) => c.active).map((c) => c.key),
      ...(state.key ? [state.key] : []),
    ])
    for (const key of keys) {
      const run = getRun(state.cwd, key)
      if (
        run?.session !== state.session ||
        run.status !== "active" ||
        !(run.goal?.independentReview || run.profile === "standard")
      ) {
        continue
      }
      for (const node of run.nodes) {
        if (node.status !== "running" || (selector && reviewPrefix(run, node) !== selector)) continue
        candidates.push(() => reviewRevision(state.cwd, run, node))
      }
    }
    if (job.role === "gate-reviewer" && (selector === "verify_loop_" || (!selector && state.loop))) {
      candidates.push(() => loopReviewRevision(state))
    }
    if (candidates.length === 1) job.checkpoint = candidates[0]()
    if (candidates.length > 1) {
      return "Ambiguous review. Use the running task reviewPrefix or verify_loop_ as the start of a fresh reviewer name."
    }
  } catch {
    return "Unable to snapshot the active checkpoint. Record evidence and dispatch a fresh reviewer after checking paths and size."
  }
}

// Named launches use a handle, while the stop event identifies the child by UUID.
// Retain the decision only. A second stop cannot turn a rejection into approval.
export function observeVerifier(state, job, event) {
  const matches = (r) => r.worker === event.agent_id || r.child === event.agent_id
  const verifier = job ?? state.verifierSpawns?.findLast(matches) ?? state.verifierStarts?.findLast(matches)
  if (!verifierRoles.has(verifier?.role)) return
  const reply = event.last_assistant_message
  if (verifier.approved !== undefined) return
  verifier.approved = !state.interrupted && typeof reply === "string" && approved(reply.trim())
  if (verifier.approved) verifier.approvedAt = performance.timeOrigin + performance.now()
}

// Current Codex reports plain combined output on Bash PostToolUse. Some
// hosts send a structured result. Never infer exit 0 from silence alone.
export function completedResult(response) {
  const code = response?.exit_code ?? response?.exitCode ?? response?.metadata?.exit_code
  const text = typeof response === "string" ? response : (response?.output ?? response?.stdout)
  const output = typeof text === "string" ? text.slice(0, 32_000) + text.slice(32_000).slice(-32_000) : ""
  const failed =
    (typeof code === "number" && code !== 0) ||
    response?.isError === true ||
    response?.success === false ||
    response?.ok === false ||
    Boolean(
      response?.error || response?.denied || response?.aborted || response?.cancelled || response?.canceled,
    ) ||
    /^(?:denied|rejected|cancelled|canceled|aborted|failed|error)$/i.test(response?.status) ||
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
    if (report.incomplete || report.result.some((d) => ![2, 3, 4].includes(d?.severity))) return "unknown"
    return "passed"
  } catch {
    return "unknown"
  }
}

function testEvidence(command, output, outcome) {
  if (/^\s*[ℹ#]\s+(?:tests|pass)\s+0\s*$/m.test(output)) return "empty"
  const passes = /^\s*([ℹ#])\s+pass\s+(\d+)\s*$/m.exec(output)
  if (!passes) return /\bnode\b/.test(command) && /--test\b/.test(command) ? "unknown" : outcome
  // Node counts a file wrapper as a pass when its filter selects no cases.
  // Without a filter the same row can represent a script of plain assertions.
  if (!/--test-(?:(?:name|skip)-pattern|only)\b/.test(command)) return outcome
  // TAP reports the empty plan directly. Spec only shows the filename.
  const count = Number(passes[2])
  if (passes[1] === "#") {
    if ((output.match(/^1\.\.0\r?$/gm)?.length ?? 0) >= count) return "empty"
    return /^\s*ok \d+\b/m.test(output) ? outcome : "unknown"
  }
  const files = new Set()
  const globs = []
  const args = shellSegments(command).find((argv) => argv.includes("--test")) ?? []
  const lastFlag = args.findLastIndex((arg) => arg.startsWith("-"))
  const flag = args[lastFlag]
  const inputs = args.slice(lastFlag + 1)
  // A lone operand may be an option value. Keep discovery possible in that case.
  const discovery = !inputs.length || (inputs.length === 1 && !/^(?:--|--test|--test-only)$|=/.test(flag))
  if (/^(?:--test-(?:name-pattern|skip-pattern|reporter)|--import|--require|-r|--loader)$/.test(flag)) {
    inputs.shift()
  }
  for (const arg of inputs) {
    // Keep only literal bounds. Never expand shell patterns or run a user regex in the hook.
    const parts = normalize(arg).split(/[*?[\]{}]/)
    if (parts.length === 1) files.add(parts[0])
    else globs.push([parts[0], parts.at(-1)])
  }
  // Node accepts any matching name pattern. Only literal alternatives can all be ruled out here.
  const patterns = []
  for (const [i, arg] of args.entries()) {
    if (arg === "--") break
    if (arg === "--test-name-pattern") patterns.push(args[i + 1])
    else if (arg.startsWith("--test-name-pattern=")) patterns.push(arg.slice("--test-name-pattern=".length))
  }
  const literals = patterns.length > 0 && patterns.every((pattern) => pattern && /^[\w-]+$/.test(pattern))
  // Spec marks suites successful too, but only tests and file wrappers count toward pass.
  const rows = /^▶ (.+)(?=\r?\n )|^( *)([✔﹣✖]) (.+) \([\d.]+ms\)( #.*)?$/gm
  let group
  let successes = 0
  let wrappers = 0
  for (const [, heading, indent, mark, name, note] of output.matchAll(rows)) {
    if (heading) {
      group = heading
      continue
    }
    const success = mark === "✔" && !note
    if (success) successes++
    if (indent) continue
    // Even a TODO or skipped group closes before a same-named file wrapper.
    const closing = name === group
    group = undefined
    if (!success || closing) continue
    const path = normalize(name)
    const selected =
      files.has(path) ||
      globs.some(([start, end]) => path.startsWith(start) && path.endsWith(end)) ||
      (discovery && /\.[cm]?[jt]sx?$/.test(path) && /(?:^|\/)test[-/]|(?:^|[/._-])test\.[^.]+$/.test(path))
    if (selected || (literals && !patterns.some((pattern) => name.includes(pattern)))) {
      wrappers++
    }
  }
  if (wrappers >= count) return "empty"
  return successes >= count ? outcome : "unknown"
}

// Convert completed Codex tool events into the same inputs the native matcher
// expects. The on-disk window contains check kinds and outcomes, never shell
// commands, transcripts, or terminal output.
export function observe(ctx, state, event, files) {
  if (event.tool_name === "Bash" && event.turn_id !== state.turn) return
  const timeline = (state.timeline ??= { clock: 0, checks: [], edits: [] })
  const at = ++timeline.clock
  const entryId = String(at)
  if (files?.length || event.incompleteEdit) {
    timeline.edits.push({
      at,
      entryId,
      paths: files.slice(0, 6).map((f) => f.slice(0, 256)),
      relevant: Boolean(event.incompleteEdit) || files.some(isRelevantPath),
      leadEdit:
        !event.incompleteEdit &&
        !event.agent_id &&
        event.turn_id === state.turn &&
        files.length <= 6 &&
        files.every((path) => path.length <= 240),
    })
    timeline.edits = timeline.edits.slice(-32)
    return
  }
  if (event.tool_name === "omo_read") {
    timeline.checks.push({ at, entryId, kind: "lookup", turn: state.turn, outcome: "passed" })
    timeline.checks = timeline.checks.slice(-128)
    return
  }
  if (event.tool_name === "lsp_diagnostics") {
    const report = {
      action: "diagnostics",
      incomplete: event.incomplete,
      result: event.tool_response.map((severity) => ({ severity })),
    }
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
  const text = kinds.includes("test") ? stripVTControlCharacters(output) : output
  const result = judgeStructured(failed, text + (code === 0 ? "\nexit code: 0" : ""))
  for (const kind of kinds) {
    const outcome = kind === "lsp" ? diagnostics(output, result) : result
    const check = { at, entryId, kind, outcome }
    if (kind === "test" && !failed && result !== "failed") {
      check.outcome = testEvidence(line, text, result)
      if (check.outcome === "empty") {
        check.outcome = "unknown"
        check.empty = true
      }
    }
    timeline.checks.push(check)
  }
  timeline.checks = timeline.checks.slice(-128)
}

function verdicts(state, text) {
  const timeline = state.timeline ?? { clock: 0, checks: [], edits: [] }
  const claims = classifyClaims(text.slice(0, 64_000))
  const entries = matchClaims(timeline, claims, timeline.clock + 1)
  const last = timeline.checks.findLast((check) => check.kind === "test")
  if (!last?.empty) return entries
  // An observed empty run warrants a reminder. Missing output alone does not.
  for (const entry of entries) {
    if (entry.claim.kind !== "test" || entry.receipt?.entryId !== last.entryId) continue
    entry.status = "unsupported"
    entry.receipt.outcome = "showed no passing test cases"
  }
  return entries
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
