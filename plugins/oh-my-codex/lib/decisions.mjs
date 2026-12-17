import { unlinkSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import {
  check,
  digest,
  interrupted,
  json,
  list,
  locked,
  safePath,
  stat,
  sessionFile,
  string,
  write,
} from "./storage.mjs"
import { fileStamp, snapshot } from "./evidence.mjs"
import { commit, findNode, getRun, lock, log } from "./run-store.mjs"
import { hostFailure, revokeClaim } from "./worker-lifecycle.mjs"
import { matchesReservation } from "./worker-claim.mjs"

// Workspace state can display a decision but cannot attest a user's answer.
// Keep only scoped identifiers, digests and outcomes under the host binding.
const file = (ctx) => `decisions/${digest(JSON.stringify([ctx.root, ctx.session]))}.json`
const gates = (ctx) => (ctx.data ? (json(ctx.data, file(ctx))?.gates ?? []) : [])
const save = (ctx, rows) => write(ctx.data, file(ctx), { gates: rows })
const hash = (value) => digest(JSON.stringify(value))

const denials = (ctx) => file(ctx) + ".denials"
const denialKey = ({ key, id, token, revision }) => hash([key, id, token, revision])
const marker = (ctx, key) => denials(ctx) + "/" + key + ".deny"
const pendingDenials = (ctx) => new Set(list(ctx.data, denials(ctx), ".deny"))

function checkWithdrawal(ctx, gate) {
  check(
    !stat(safePath(ctx.data, marker(ctx, denialKey(gate)))),
    "Decision withdrawn. Request fresh approval.",
  )
}

// Only narrow the owner's in-memory status while a hook awaits the writer.
export function showWithdrawals(ctx, run) {
  if (!ctx.hostBound || run.session !== ctx.session) return
  const pending = pendingDenials(ctx)
  for (const node of run.nodes) {
    if (
      !["pending", "running"].includes(node.status) ||
      !["pending", "approved"].includes(node.gate?.status)
    ) {
      continue
    }
    if (pending.has(denialKey({ ...node.gate, key: run.key, id: node.id }))) node.gate.status = "denied"
    else if (ctx.hostVeto || ctx.interrupted) node.gate.status = "revoked"
    else continue
    if (node.launch) node.launch.revoked = true
  }
}

function bound(ctx) {
  check(ctx.hostBound && ctx.turn && !ctx.child && !ctx.interrupted, "A decision requires a bound lead turn")
  const state = json(ctx.data, sessionFile(ctx.session))
  check(
    state?.cwd === ctx.root && state.turn === ctx.turn && !interrupted(ctx.data, state) && !state.hostVeto,
    "Decision interrupted or vetoed",
  )
}

function revision(ctx, run, node, label) {
  const { gate: _gate, ...task } = node
  return hash([
    ctx.project,
    run.key,
    run.createdAt,
    run.goal,
    run.planRevision,
    run.plan && fileStamp(ctx.root, `.oh-my-codex/plans/${run.plan}.md`),
    run.nodes.filter((n) => node.dependsOn.includes(n.id)).map((n) => [n.id, n.attempt, n.resultHash]),
    task,
    label,
    snapshot(ctx.root, node, [], true),
  ])
}

function commands({ key, id, token, revision }) {
  const scope = id ? `claim ${key}/${id}` : `remove expired evidence from ${key}`
  const target = `${scope} ${revision} ${token}`
  return { approve: "OMO approve " + target, deny: "OMO deny " + target }
}

const options = [
  { label: "Decline", description: "Do not authorize this action." },
  { label: "Approve", description: "Authorize only this action at this revision." },
]

function request(ctx, key, id, label, revision, node) {
  bound(ctx)
  const rows = gates(ctx)
  const previous = rows.find((g) => g.key === key && g.id === id)
  const scope = id ? `claim ${key}/${id}` : `evidence removal for ${key}`
  const text = `Authorize ${scope} (${label}) at revision ${revision}?`
  const same =
    previous?.revision === revision &&
    previous.question === digest(text) &&
    (!node || (node.gate?.token === previous.token && node.gate.status === previous.status))
  if (same) checkWithdrawal(ctx, previous)
  const gate =
    same && ["pending", "approved", "denied"].includes(previous.status)
      ? previous
      : {
          key,
          id,
          revision,
          token: "omo_" + randomUUID().replaceAll("-", ""),
          question: digest(text),
          status: "pending",
        }
  if (gate !== previous) {
    const others = rows.filter((g) => g !== previous)
    check(others.length < 4096, "Too many recorded decisions in this thread")
    save(ctx, [...others, gate])
  }
  if (node) node.gate = { token: gate.token, revision, status: gate.status, label: digest(label) }
  if (gate.status === "denied") return { revision, status: gate.status }
  const question = { id: gate.token, header: "Approval", question: text, options: structuredClone(options) }
  return { question, ...commands(gate), revision, status: gate.status }
}

export function requestDecision(ctx, run, args) {
  const node = findNode(run, args.id)
  check(node.status === "pending", "Only pending claims can request a decision")
  const label = string(args.actionLabel, "public action label", 160)
  check(!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label), "Use a single-line public action label")
  return request(ctx, run.key, node.id, label, revision(ctx, run, node, digest(label)), node)
}

const ownerFile = (ctx, run) => `ownership/${hash([ctx.root, run.key])}.json`

// A returning lead must not regain its pre-transfer claims from a restored run.
export function recordTransfer(ctx, run) {
  if (!ctx.data) return
  run.transfer = randomUUID()
  write(ctx.data, ownerFile(ctx, run), { session: run.session, transfer: run.transfer })
}

function checkOwner(ctx, run) {
  const owner = ctx.data && json(ctx.data, ownerFile(ctx, run))
  if (!owner && !run.transfer) return
  check(
    owner?.session === run.session && owner.transfer && owner.transfer === run.transfer,
    "Stale assignment ownership. Inspect the latest transfer before continuing.",
  )
}

// A successful transition syncs every claim, even when retry is checking
// another lead's stop or the restored node is already pending.
export function checkCurrentAttempts(ctx, run) {
  checkOwner(ctx, run)
  if (!ctx.data) return
  const attempts = new Map(run.nodes.map((n) => [n.id, n.attempt]))
  const newer = (r) => r.key === run.key && r.attempt > (attempts.get(r.id) ?? 0)
  for (const session of new Set([ctx.session, run.session])) {
    const state = json(ctx.data, sessionFile(session))
    if (state?.cwd !== ctx.root) continue
    const claim = state.claims?.find(newer)
    check(
      !claim && !state.dispatches?.some(newer),
      claim?.decisionRevision
        ? "Stale decision. This assignment already consumed its approval."
        : "Run predates a current assignment",
    )
  }
}

// A restored run can omit the launch or rename the dispatch. Check the
// private reservation for this task before treating it as lead-only.
export function checkWorkerResult(ctx, run, node, mode) {
  const { launch, dispatchName, id, attempt } = node
  const error = "Missing current assignment or observed delivery, or revoked worker decision"
  let session = ctx.session
  if (mode === "retry" && launch && launch.session !== session) {
    // After takeover only the original lead can attest the stop.
    const original = run.ledger.findLast((e) => e.event === "claimed" && e.id === id && e.attempt === attempt)
    check(launch.revoked && original?.session === launch.session, error)
    session = launch.session
  }
  const state = ctx.data && json(ctx.data, sessionFile(session))
  const matches = (r) => r.name === dispatchName || (r.key === run.key && r.id === id && r.attempt >= attempt)
  const claims = state?.claims?.filter(matches)
  const claim = claims?.[0]
  // A new owner has no private copy. A recorded launch can only block,
  // never authorize, an attempt whose public launch was removed.
  if (!claim && !launch) {
    check(!run.ledger.some((e) => e.id === id && e.attempt === attempt && e.launch), error)
  }
  if (launch || claims?.some((c) => c.tool) || state?.dispatches?.some(matches)) {
    check(
      state?.cwd === ctx.root &&
        state.session === session &&
        launch?.session === session &&
        claims?.length === 1 &&
        claim.key === run.key &&
        claim.name === dispatchName &&
        ["id", "attempt", "role", "category"].every((key) => claim[key] === node[key]) &&
        matchesReservation(state, claim, launch, mode),
      error,
    )
  }
  return claim
}

// A running claim keeps the approved revision privately. Removing the
// workspace gate and losing the decision file must not make it ungated.
export function checkDecision(ctx, run, node, workerClaim) {
  if (workerClaim) checkOwner(ctx, run)
  const claimed = node.status === "running"
  const rows = gates(ctx).filter((g) => g.key === run.key && g.id === node.id)
  const claim = workerClaim ?? (claimed && checkWorkerResult(ctx, run, node, "advance"))
  if (!node.gate && !rows.length && !claim?.decisionRevision) return
  if (!workerClaim) bound(ctx)
  const [gate] = rows
  check(
    rows.length === 1 &&
      gate.status === (claimed ? "consumed" : "approved") &&
      node.gate?.status === "approved" &&
      node.gate.token === gate.token &&
      node.gate.revision === gate.revision &&
      (claimed
        ? !claim?.decisionRevision || claim.decisionRevision === gate.revision
        : gate.revision === revision(ctx, run, node, node.gate.label)),
    claimed
      ? "Decision revoked. Inspect the work, retry the task and request a fresh approval."
      : "Missing or stale decision. Request a fresh approval for this claim.",
  )
  checkWithdrawal(ctx, gate)
  if (!workerClaim && claimed) return () => checkWithdrawal(ctx, gate)
}

// Consume only after all assignment checks, before publishing any claim.
export function consumeClaims(ctx, run, assignments) {
  if (!assignments?.length) return
  if (ctx.hostBound) {
    const active = json(ctx.data, sessionFile(ctx.session))?.claims?.filter((c) => c.active) ?? []
    check(active.length + assignments.length <= 256, "Finish an active claim before claiming more work")
  }
  const tokens = new Set(assignments.map(({ id }) => findNode(run, id).gate?.token).filter(Boolean))
  if (!tokens.size) return
  bound(ctx)
  const rows = gates(ctx)
  for (const gate of rows) {
    if (gate.key !== run.key || !tokens.has(gate.token)) continue
    checkWithdrawal(ctx, gate)
    gate.status = "consumed"
  }
  save(ctx, rows)
}

export function requestRetention(ctx, key, label, revision) {
  if (ctx.hostBound && ctx.turn) return request(ctx, key, undefined, label, revision)
}

export function consumeRetention(ctx, key, revision) {
  bound(ctx)
  const rows = gates(ctx)
  const gate = rows.find((g) => g.key === key && !g.id)
  check(
    gate?.status === "approved" && gate.revision === revision,
    "Missing or stale explicit approval for this retention preview",
  )
  checkWithdrawal(ctx, gate)
  save(
    ctx,
    rows.filter((g) => g !== gate),
  )
}

function answer(event, token) {
  if (hostFailure(event)) return "denied"
  let result
  try {
    result = JSON.parse(event.tool_response)
  } catch {
    return
  }
  if (hostFailure(result)) return "denied"
  for (const [label, status] of [
    ["Decline", "denied"],
    ["Approve", "approved"],
  ]) {
    // The host serializes this envelope directly. Parsing alone loses duplicate keys.
    if (event.tool_response === JSON.stringify({ answers: { [token]: { answers: [label] } } })) return status
  }
}

function update(gate, state, event) {
  const type = event.hook_event_name
  if (type === "Interrupt") return "revoked"
  if (type === "UserPromptSubmit") {
    const { approve, deny } = commands(gate)
    if (event.prompt === deny) return "denied"
    if (event.prompt === approve && !hostFailure(event) && !state.interrupted && !state.hostVeto) {
      return "approved"
    }
    // A changed request cannot carry unused authority into another turn.
    if (gate.status === "approved") return "revoked"
    delete gate.call
    return
  }
  const questions = event.tool_input?.questions
  if (!Array.isArray(questions) || questions.length !== 1) return
  const q = questions[0]
  if (
    q?.id !== gate.token ||
    q.header !== "Approval" ||
    typeof q.question !== "string" ||
    Object.keys(q).some((k) => !["id", "header", "question", "options", "isOther", "isSecret"].includes(k)) ||
    digest(q.question) !== gate.question ||
    !isDeepStrictEqual(q.options, options) ||
    q.isOther ||
    q.isSecret
  ) {
    return
  }
  const call = hash([event.turn_id, event.tool_name, event.tool_use_id])
  if (type === "PreToolUse") {
    if (hostFailure(event)) return "denied"
    if (gate.call === undefined && gate.status === "pending") gate.call = call
  } else if (call === gate.call) {
    const status = answer(event, gate.token)
    if (status === "denied") return status
    if (gate.status === "pending") {
      if (!status) gate.call = null
      return status
    }
  }
}

function applicable(state, event) {
  const type = event.hook_event_name
  if (event.agent_id) return
  if (type !== "Interrupt") {
    if (!event.turn_id || !state.turn) return
    if (
      type !== "UserPromptSubmit" &&
      (event.turn_id !== state.turn ||
        state.interrupted ||
        state.hostVeto ||
        !/^(?:(?:functions|message_user)[.:/]?)?request_user_input$/.test(event.tool_name) ||
        typeof event.tool_use_id !== "string" ||
        !event.tool_use_id)
    ) {
      return
    }
  }
  return true
}

const open = (gate) => ["pending", "approved", "consumed"].includes(gate.status)

// A host may end the hook before either lock clears. Publish only exact
// withdrawals here, never a grant or an uncorrelated answer.
export function publishDenial(ctx, state, event) {
  if (state?.cwd !== ctx.root || state.session !== ctx.session || !applicable(state, event)) return
  for (const gate of gates(ctx)) {
    if (open(gate) && update(gate, state, event) === "denied") {
      write(ctx.data, marker(ctx, denialKey(gate)), "")
    }
  }
}

export function observeDecision(ctx, state, event) {
  const pending = pendingDenials(ctx)
  const observe = event && applicable(state, event)
  if (!pending.size && (!observe || !gates(ctx).length)) return
  return locked(ctx.root, lock, () => {
    const rows = gates(ctx)
    const before = JSON.stringify(rows)
    const changed = []
    for (const gate of rows) {
      if (!open(gate)) continue
      const status = pending.has(denialKey(gate)) ? "denied" : observe && update(gate, state, event)
      if (!status || gate.status === status || (gate.status === "consumed" && status === "approved")) continue
      gate.status = status
      changed.push(gate)
    }
    if (before !== JSON.stringify(rows)) save(ctx, rows)
    for (const gate of changed) {
      if (!gate.id) continue
      if (gate.status !== "approved") {
        for (const claim of state.claims ?? []) {
          if (claim.active && claim.key === gate.key && claim.id === gate.id) revokeClaim(state, claim)
        }
      }
      const run = getRun(ctx.root, gate.key)
      const node = run?.nodes.find((n) => n.id === gate.id)
      if (
        run?.session !== ctx.session ||
        run.status !== "active" ||
        !["pending", "running"].includes(node?.status) ||
        node.gate?.token !== gate.token ||
        !["pending", "approved"].includes(node.gate.status)
      ) {
        continue
      }
      node.gate.status = gate.status
      if (node.launch && gate.status !== "approved") node.launch.revoked = true
      log(run, "decision", { id: node.id, status: gate.status, revision: gate.revision })
      commit(ctx, run)
    }
    for (const key of pending) {
      if (/^[0-9a-f]{64}$/.test(key)) unlinkSync(safePath(ctx.data, marker(ctx, key)))
    }
    if (changed.length) {
      return "OMO decision updated. Check the scoped status before proceeding. No publication permission is implied."
    }
  })
}
