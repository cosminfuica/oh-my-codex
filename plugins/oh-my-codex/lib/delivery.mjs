import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { devNull } from "node:os"
import { isDeepStrictEqual } from "node:util"
import { gitExecutable } from "./memory/store.mjs"
import { check, digest, interrupted, json, sessionFile, slug } from "./storage.mjs"

export const operations = ["push", "pr", "merge", "send", "delete", "desktop", "browser"]
export const stages = [
  "intent",
  "pending",
  "unknown",
  "verified",
  "absent",
  "local_failure",
  "device_unavailable",
  "unsupported",
  "denied",
  "revoked",
]

// A reservation stays outstanding across withdrawal and failures until a
// receipt resolves it. Undefined means the proposed transition is invalid.
function outstanding(previous, stage) {
  if (stage === "intent") return previous?.unresolved ? undefined : false
  if (!previous) return
  if (stage === "pending") return previous.stage === "intent" ? true : undefined
  if (stage === "verified" || stage === "absent") {
    const refresh = previous.stage === "verified" && previous.operation === "pr" && stage === "verified"
    return previous.unresolved || refresh ? false : undefined
  }
  if (previous.unresolved) return true
  if (previous.stage === "intent" && stage !== "unknown") return false
}

const identity = ["operation", "target", "worktree", "base", "branch", "baseHead", "head"]

export function validDelivery(run) {
  let prior
  for (const event of run.ledger) {
    if (event?.event !== "delivery") continue
    const d = event.delivery
    if (
      !d ||
      !operations.includes(d.operation) ||
      !stages.includes(d.stage) ||
      d.source !== "reported" ||
      typeof d.target !== "string" ||
      !d.target ||
      typeof d.revision !== "string" ||
      !d.revision ||
      typeof d.unresolved !== "boolean" ||
      d.unresolved !== outstanding(prior, d.stage)
    ) {
      return false
    }
    if (d.stage === "intent") {
      if (
        ["pr", "push", "merge"].includes(d.operation) &&
        !identity.every((k) => typeof d[k] === "string" && d[k])
      ) {
        return false
      }
    } else if (identity.some((k) => d[k] !== prior[k]) || (prior.pr && d.pr !== prior.pr)) {
      return false
    }
    if (
      (d.stage === "revoked" || d.stage === "denied" || (d.stage !== "intent" && prior.withdrawn)) &&
      d.withdrawn !== true
    ) {
      return false
    }
    const merge = d.operation === "merge"
    const created = d.operation === "pr" && d.stage === "verified"
    if (merge || created) {
      if (!Number.isSafeInteger(d.pr) || d.pr < 1) return false
    } else if (d.pr !== undefined) return false
    if (created || (merge && (d.unresolved || d.stage === "verified" || d.stage === "absent"))) {
      if (!["pending", "failed", "passed", "unknown"].includes(d.ci)) return false
      if (!["open", "closed", "merged", "unknown"].includes(d.merge)) return false
      if (d.stage === "pending" && (d.ci !== "passed" || d.merge !== "open")) return false
      if (d.stage === "absent" && !["open", "closed"].includes(d.merge)) return false
      if (d.stage === "verified" && (merge || prior.merge === "merged") && d.merge !== "merged") return false
    } else if (d.ci !== undefined || d.merge !== undefined) return false
    prior = d
  }
  return isDeepStrictEqual(run.delivery, prior)
}

export function deliveryView(ctx, run) {
  if (!ctx || ctx.child || run.session !== ctx.session) return
  if (!validDelivery(run)) return { invalid: true, unresolved: true }
  if (!run.delivery) return
  const { binding: _binding, ...delivery } = run.delivery
  if (delivery.base) {
    try {
      delivery.localState = current(ctx.root, delivery) ? "current" : "changed"
    } catch {
      delivery.localState = "unavailable"
    }
  }
  return delivery
}

const branchName = (name) =>
  typeof name === "string" &&
  name.length <= 255 &&
  /^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(name) &&
  !name.includes("..") &&
  !name.includes("//")

// Resolve only local branch names. Never run a status scan, fetch or user command.
function checkout(root, base) {
  check(branchName(base), "Supply a local base branch")
  const git = gitExecutable(root)
  check(git, "An external Git executable is required")
  function refs(...args) {
    const result = spawnSync(git, ["--no-pager", "-c", "core.hooksPath=" + devNull, "rev-parse", ...args], {
      cwd: root,
      timeout: 2000,
      killSignal: "SIGKILL",
      maxBuffer: 8192,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env: {
        PATH: process.env.PATH,
        GIT_NO_LAZY_FETCH: "1",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: devNull,
      },
    })
    check(result.status === 0, "Git branch or base unavailable")
    return result.stdout.trimEnd().split(/\r?\n/)
  }
  const [worktree, ref, extra] = refs("--show-toplevel", "--symbolic-full-name", "HEAD")
  const branch = ref?.match(/^refs\/heads\/(.+)$/)?.[1]
  check(
    !extra && branchName(branch) && root === worktree,
    "Expected an attached branch at the workspace root",
  )
  const [head, baseHead, tip] = refs("HEAD", "refs/heads/" + base, ref)
  check(
    tip === head && [head, baseHead].every((sha) => /^(?:[\da-f]{40}|[\da-f]{64})$/.test(sha)),
    "Invalid head or base revision",
  )
  return { worktree, branch, head, base, baseHead }
}

function current(root, delivery) {
  return Object.entries(checkout(root, delivery.base)).every(([key, value]) => delivery[key] === value)
}

function sameEffect(a, b) {
  if (!a || a.target !== b.target) return false
  if (b.operation === "merge" && a.merge === "merged" && a.pr === b.pr) return true
  if (a.operation !== b.operation) return false
  if (a.operation === "merge") return a.pr === b.pr
  if (a.operation === "pr") return a.branch === b.branch && a.base === b.base
  if (a.operation === "push") return a.branch === b.branch && a.head === b.head
  return true
}

export function checkDelivery(run, proposal, turnStartedAt) {
  check(validDelivery(run), "Delivery ledger mismatch")
  if (!proposal) return
  check(
    !run.delivery?.unresolved || !sameEffect(run.delivery, proposal),
    "Another run has an unresolved delivery",
  )
  // Absence settles an attempt. Only a later bound turn can renew permission.
  for (const { event, delivery, at } of run.ledger) {
    if (event !== "delivery" || !sameEffect(delivery, proposal)) continue
    check(delivery.stage !== "verified", "Effect already recorded")
    if (delivery.stage === "denied" || delivery.stage === "revoked") {
      check(
        proposal.binding &&
          proposal.binding !== delivery.binding &&
          typeof at === "string" &&
          Date.parse(turnStartedAt) > Date.parse(at),
        "Withdrawal requires fresh permission in a new bound turn",
      )
    }
  }
}

function propose(root, { operation, target, base, pr }) {
  check(operations.includes(operation), "Missing delivery operation")
  const git = ["push", "pr", "merge"].includes(operation)
  const parts = target?.split("/")
  check(parts?.length === (git ? 2 : 1), "Expected a public delivery target")
  for (const part of parts) slug(part, "target")
  check((operation === "merge") === (pr !== undefined), "Supply a PR number only for a merge intent")
  if (!git) {
    check(base === undefined, "Unexpected base")
    return { operation, target }
  }
  return { operation, target: target.toLowerCase(), ...checkout(root, base), pr }
}

function observe(previous, input) {
  const { stage, observed, head, baseHead, pr, ci, merge } = input
  check(observed, "Inspect the host and report a fresh observation")
  check(
    previous.head === head && previous.baseHead === baseHead,
    "Check the original head and base revisions",
  )
  const created = previous.operation === "pr" && stage === "verified"
  check(created && !previous.pr ? pr : previous.pr === pr, "Check the PR number")
  if (previous.operation === "merge") {
    if (stage === "pending") check(ci === "passed" && merge === "open", "Require passing CI and an open PR")
    if (stage === "verified") check(merge === "merged", "Confirm the PR actually merged")
    if (stage === "absent") check(["open", "closed"].includes(merge), "Confirm the PR was not merged")
  } else if (!created) check(!ci && !merge, "Unexpected PR state")
  if (!pr) return {}
  check(previous.merge !== "merged" || merge === "merged", "Cannot reopen a merged PR")
  return { pr, ci: ci ?? previous.ci ?? "unknown", merge: merge ?? previous.merge ?? "unknown" }
}

export function checkDeliverySession(ctx, stage) {
  const state = ctx.data && json(ctx.data, sessionFile(ctx.session))
  if (!ctx.hostBound && !state) return
  check(
    ctx.hostBound &&
      ctx.turn &&
      state?.turn === ctx.turn &&
      state.cwd === ctx.root &&
      !interrupted(ctx.data, state) &&
      !state.hostVeto &&
      !state.planOnly &&
      state.permission !== "plan",
    "Requires a current bound lead without interruption or veto",
  )
  if (stage === "intent" || stage === "pending") {
    check(state.delivery !== "keep local", "Keep work local. Check the current user request.")
    return state.turnStartedAt
  }
}

// A reported permission check is never authority for a later turn. Pending
// means the caller may already have acted, even after a timeout or withdrawal.
export function recordDelivery(ctx, run, input) {
  check(ctx.session === run.session, "An owned run is required")
  check(input, "Supply delivery details")
  const previous = run.delivery
  const { stage, operation, target, base, permission, revision, observed, head, baseHead, pr, ci, merge } =
    input
  checkDelivery(run)
  check(revision === previous?.revision, "Stale delivery revision. Inspect the latest status.")
  const intent = stage === "intent"
  const pending = stage === "pending"
  check(intent || previous, "Record a delivery intent first")
  check(
    intent || (operation === undefined && target === undefined && base === undefined),
    "Delivery identity is fixed",
  )
  check(intent || pending || permission === undefined, "Unexpected permission field")
  const receipt = stage === "verified" || stage === "absent"
  if (!pending && !receipt) {
    check(
      [observed, head, baseHead, ci, merge].every((v) => v === undefined) && (intent || !pr),
      "Unexpected delivery observation",
    )
  }
  const binding = ctx.hostBound && ctx.turn ? digest(JSON.stringify([ctx.session, ctx.turn])) : undefined
  const unresolved = outstanding(previous, stage)
  check(
    unresolved !== undefined,
    previous?.unresolved
      ? "Reconcile the previous attempt before another delivery"
      : "Invalid delivery transition. Check intent and pending attempt.",
  )
  const update = { stage, revision: randomUUID(), source: "reported", unresolved }
  if (intent || pending) {
    check(
      ["active", "completed"].includes(run.status),
      "Cannot advance a paused, blocked or cancelled delivery",
    )
    check(permission, "Check current user and host permission")
    check(!previous?.binding || binding, "Use the bound lead to continue this delivery")
    if (intent) {
      check(
        !previous?.withdrawn || (binding && binding !== previous.binding),
        "Withdrawal requires fresh permission in a new bound turn",
      )
      return { ...propose(ctx.root, input), ...update, binding }
    }
    check(binding === previous.binding, "Record fresh delivery intent for this turn")
    check(!previous.base || current(ctx.root, previous), "Checkout changed. Inspect and record fresh intent.")
  }
  const next = { ...previous, ...update }
  if (pending || receipt) Object.assign(next, observe(previous, input))
  if (stage === "revoked" || stage === "denied") {
    next.withdrawn = true
    next.binding = binding ?? previous.binding
  }
  return next
}
