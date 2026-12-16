// OMO Native ulw-execute's verification and stop policy. The per-run JSON
// is authoritative. The Native JSONL ledger is a recoverable projection.
import { closeSync, constants, fstatSync, fsyncSync, openSync, writeFileSync } from "node:fs"
import { check, digest, now, read, safePath, stat, string } from "./storage.mjs"

export const probes = [
  "malformed_input",
  "prompt_injection",
  "cancel_resume",
  "stale_state",
  "dirty_worktree",
  "hung_commands",
  "flaky_tests",
  "misleading_success_output",
  "repeated_interruptions",
]

export function executionNodes(nodes, profile) {
  if (profile !== "light") return nodes
  const work = nodes.filter((n) => !n.final)
  const final = nodes.filter((n) => n.final)
  const checks = final.map((n) => `${n.id}. ${n.prompt} — ${n.criteria.join(" | ")}`)
  work.push({
    id: "final-verification",
    role: "qa-executor",
    final: true,
    prompt:
      "Run the plan's verification commands and real-surface QA against the integrated result.\n" +
      checks.join("\n"),
    dependsOn: work.map((n) => n.id),
    writes: [],
    criteria: ["Verify the full plan with one real-surface QA artifact and cleanup"],
    status: final.length && nodes.every((n) => n.status === "completed") ? "completed" : "pending",
  })
  return work
}

export const requiresCapture = (run, node) =>
  run.mode === "ulw" || (run.mode === "execute" && (run.profile !== "light" || node.final))

// A free-form worker string must not satisfy an independent gate on a
// hook-bound thread. The standalone CLI cannot attest a host dispatch.
export function verifyReviewer(ctx, run, node, record) {
  if (!ctx.hostBound && !ctx.turn) {
    record.reviewerSource = "reported"
    return
  }
  const receipt = ctx.verifierSpawns?.findLast(
    (r) => r.worker === record.reviewer && (run.mode !== "ulw" || r.role === "gate-reviewer"),
  )
  check(
    receipt && receipt.at >= node.claimedAt,
    "Missing fresh Codex verifier spawn receipt. Dispatch a fresh reviewer after claim using omo_role and use its returned handle.",
  )
  const job = ctx.dispatches?.findLast((r) => r.handle === receipt.worker && r.tool === receipt.toolId)
  if (job) {
    check(
      job.confirmed && !job.revoked && !job.failure && job.stopped,
      "Wait for the running reviewer and verify its response before completing this checkpoint.",
    )
  }
  check((job ?? receipt).approved, "Missing independent approval. Check the reviewer's final verdict.")
  check(
    !run.ledger.some((e) => e.reviewer === record.reviewer && e.session === ctx.session),
    "Use a fresh independent reviewer for this checkpoint",
  )
  record.reviewerSource = "codex-spawn"
  record.reviewerRole = receipt.role
}

export function checkReview(ctx, run, node, args, record) {
  if (run.profile === "light") return
  check(args.verdict === "confirmed", "Plan completion requires a confirmed verification verdict")
  record.review = string(args.review, "independent QA review")
  record.reviewer = string(args.reviewer, "independent verifier session id", 128)
  check(
    ![ctx.session, node.worker, "self", "main-session"].includes(record.reviewer),
    "Plan verification requires a different reviewer from the lead and executor",
  )
  verifyReviewer(ctx, run, node, record)
  record.commands = args.commands?.map((c) => string(c, "verification command"))
  check(record.commands?.length, "Supply the automated verification commands and results")
  record.adversarial = {}
  for (const name of probes) {
    record.adversarial[name] = string(
      args.adversarial?.[name],
      name + " observation or not-applicable reason",
    )
  }
}

function signature(summary) {
  return summary
    .split(/\r?\n/)
    .slice(0, 2)
    .join("\n")
    .replaceAll(/(?:\/private)?\/(?:tmp|var\/folders)\/\S+/g, "<temp>")
    .replaceAll(/\b\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?Z?\b/gi, "<date>")
    .replaceAll(/\b(?:run|pid|process|job)[-_ #:=]*\d+\b/gi, "<run>")
    .replaceAll(/\b\d+(?:\.\d+)?\s*(?:ms|seconds?|mins?|minutes?|s)\b/gi, "<duration>")
    .replaceAll(/\s+/g, " ")
    .trim()
}

export const expired = (node) => node.opened && Date.now() - Date.parse(node.opened) >= 4 * 3_600_000

export function failed(run, node, args, record, summary) {
  const prior = run.ledger.filter((e) => e.id === node.id && e.event === "fail")
  record.signature = signature(summary)
  record.failureClass = args.failureClass ?? "product"
  if (args.verdict) record.verdict = args.verdict
  if (run.plan && record.failureClass === "harness") {
    const repeated = prior.some((e) => e.failureClass === "harness")
    record.repairNeeded = repeated
    return repeated || expired(node) ? "blocked" : "failed"
  }
  const failures = prior.filter((e) => e.failureClass !== "harness")
  return failures.length >= 2 ||
    failures.at(-1)?.signature === record.signature ||
    (run.plan && expired(node))
    ? "blocked"
    : "failed"
}

export function expireCheckpoints(run) {
  if (!run.plan || run.status !== "active") return
  for (const node of run.nodes) {
    if (!["running", "pending"].includes(node.status) || !expired(node)) continue
    node.status = "blocked"
    node.outcome =
      "Four-hour checkpoint limit reached. Stop any running worker and inspect the last evidence."
    run.updatedAt = now()
    run.ledger.push({
      event: "block",
      session: run.session,
      at: run.updatedAt,
      id: node.id,
      attempt: node.attempt,
      summary: node.outcome,
      worker: node.worker,
      status: "blocked",
    })
  }
}

function projection(run, entry, index) {
  const start = entry.event === "started"
  const node = run.nodes.find((n) => n.id === entry.id)
  if (
    run.profile === "light" &&
    !start &&
    (!node?.final || !["complete", "block", "fail"].includes(entry.event))
  ) {
    return
  }
  if (!start && !node) return
  const event = start
    ? "run-start"
    : run.profile === "light"
      ? "final-verification"
      : entry.status === "blocked"
        ? "unmet"
        : entry.event === "complete"
          ? "task-completed"
          : entry.event
  const proof = entry.proof
  return {
    projection_id: digest([run.key, run.createdAt, index].join("/")),
    event,
    run: run.key,
    profile: run.profile,
    at: entry.at,
    plan: `.oh-my-codex/plans/${run.plan}.md`,
    task: entry.id ?? null,
    attempt: entry.attempt,
    checkpoint_opened_at: entry.opened ?? node?.opened,
    session_id: "codex:" + entry.session,
    commands: entry.commands ?? (proof?.invocation ? [proof.invocation] : []),
    artifact: proof?.artifacts?.map((a) => a.name) ?? [],
    adversarial_classes: entry.adversarial ?? {},
    cleanup: proof?.cleanup ?? "",
    evidence: entry.summary ?? proof?.text ?? entry.text,
    reviewer: entry.reviewer,
    worker: entry.worker,
    review: entry.review,
    status: entry.status,
    signature: entry.signature,
    failure_class: entry.failureClass,
    repair_needed: entry.repairNeeded,
  }
}

export function mirrorLedger(root, run, recovery) {
  const name = ".oh-my-codex/ulw-execute/ledger.jsonl"
  const start = recovery ? 0 : (run.mirrored ?? 0)
  const entries = run.ledger
    .slice(start)
    .map((entry, i) => projection(run, entry, start + i))
    .filter(Boolean)
  const file = safePath(root, name, true)
  if (!entries.length) return
  let pending = entries
  if (recovery) {
    const ids = new Set(
      (read(root, name, 67_108_864) ?? "")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line).projection_id),
    )
    pending = entries.filter((row) => !ids.has(row.projection_id))
    if (!pending.length) return
  }
  const current = stat(file)
  check(
    !current || (current.isFile() && current.nlink === 1),
    "Expected an unlinked regular execution ledger",
  )
  const fd = openSync(
    file,
    constants.O_WRONLY |
      constants.O_APPEND |
      constants.O_CREAT |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
    0o600,
  )
  try {
    const info = fstatSync(fd)
    check(info.isFile() && info.nlink === 1, "Expected an unlinked regular execution ledger")
    writeFileSync(fd, pending.map((row) => JSON.stringify(row) + "\n").join(""))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
