// Plan-review transitions follow the Native ulw-plan full-workflow contract.
// The durable record is separate from prose so a draft edit cannot approve a round.
import { randomUUID } from "node:crypto"
import { realpathSync } from "node:fs"
import {
  check,
  digest,
  json,
  locked,
  now,
  read,
  interrupted,
  sessionFile,
  slug,
  string,
  write,
} from "./storage.mjs"
import { currentLead } from "./execution.mjs"
import { fileStamp } from "./evidence.mjs"
import { roleGuard } from "./plan-observation.mjs"
import { loadPlan } from "./plans.mjs"
import { buildNodes } from "./graph.mjs"
import { reviewSpawn, registerRound } from "./plan-dispatch.mjs"

const active = new Set(["pending", "launching", "in_flight"])
const limit = 5
const liveHash = (root, target) => {
  const text = read(root, target, 1_048_576)
  return text === null ? null : digest(text)
}

export function observePlanRevision(ctx, state, before) {
  for (const ref of state.planRefs) {
    if (ref.lastTouchedAt > before) ref.stamp = fileStamp(ctx.root, ref.path)
  }
}

const reviewFile = (target) => target.replace("/plans/", "/reviews/").replace(/\.md$/, ".json")
const fingerprint = (record) => digest(JSON.stringify(record))

function mayContinue(state, target, number, revision, stamp) {
  const consent = state?.reviewContinuation
  return (
    number <= limit ||
    (consent?.target === target &&
      consent.turn === state.turn &&
      consent.revision === revision &&
      consent.stamp === stamp &&
      number <= consent.through)
  )
}

export function checkReviewLaunch(state, target) {
  check(!state.interrupted && !state.hostVeto, "The planning session was interrupted or denied.")
  const proof = state.planReviews?.find((r) => r.target === target)
  const record = json(state.cwd, reviewFile(target))
  if (!proof && !record) return
  const current = record?.rounds?.at(-1)
  check(
    current?.status === "launching" &&
      current.lead === state.session &&
      proof?.hash === fingerprint(record) &&
      current.stamp === fileStamp(state.cwd, target) &&
      mayContinue(state, target, current.number, current.revision, current.stamp),
    "Stale plan review or missing consent. Inspect the plan before dispatching.",
  )
  return current
}

export function reviewConsent(ctx, state, turn) {
  const [target] = state.plans
  const proof = state.planReviews?.find((r) => r.target === target)
  const number = proof?.number ?? json(ctx.root, reviewFile(target))?.rounds?.length
  if (!(number >= limit) || proof?.turn === turn) return
  const stamp = fileStamp(ctx.root, target)
  if (!stamp || state.planRefs?.find((r) => r.path === target)?.stamp !== stamp) return
  return {
    target,
    revision: liveHash(ctx.root, target),
    stamp,
    turn,
    through: (Math.floor(number / limit) + 1) * limit,
  }
}

function receiptFor(state, target, current, worker) {
  return state?.reviewSpawns?.findLast(
    (r) =>
      r.worker === worker &&
      r.launch === current.launch &&
      r.revision === current.revision &&
      r.target === target &&
      r.round === current.round,
  )
}

function verified(state, target, current, verdict) {
  const receipt = receiptFor(state, target, current, current.worker)
  if (!receipt || receipt.failure || receipt.delivery !== current.delivery) return false
  const job = receipt.delivery
    ? state.dispatches?.findLast(
        (r) =>
          r.review?.launch === current.launch &&
          r.delivery === receipt.delivery &&
          r.handle === current.worker,
      )
    : receipt
  return Boolean(
    job?.stopped &&
      !job.revoked &&
      !job.interrupted &&
      (!receipt.delivery || (job.confirmed && job.status === "stopped")) &&
      !job.failure &&
      job.verdict === verdict,
  )
}

export function review(ctx, args, settings) {
  const { root, session } = ctx
  const plan = slug(args.plan, "plan name")
  const target = `.oh-my-codex/plans/${plan}.md`
  const file = reviewFile(target)
  const thread = sessionFile(session)
  const runtime = ctx.data ? digest(realpathSync(ctx.data)) : null
  const inspect = args.action === "inspect"
  if (!inspect) {
    const denial = roleGuard(root, ctx, "plan-reviewer")
    check(!denial, denial)
    check(
      ctx.plans?.includes(target),
      `Read the complete ${target} in this planning session before requesting review`,
    )
  }
  function transition() {
    const record = json(root, file) ?? { version: 1, workspace: root, runtime, target, rounds: [] }
    check(
      record.version === 1 &&
        record.workspace === root &&
        record.runtime === runtime &&
        record.target === target &&
        Array.isArray(record.rounds),
      "Review workspace, runtime or target mismatch",
    )
    const rounds = record.rounds
    const previous = rounds.at(-1)
    const revision = liveHash(root, target)
    const stamp = fileStamp(root, target)
    const state = ctx.hostBound && ctx.data && json(ctx.data, thread)
    const bound = state?.cwd === root && state.session === session && state.turn === ctx.turn
    const live = bound && !state.hostVeto && !interrupted(ctx.data, state) && !ctx.child && !ctx.interrupted
    const proof = bound && state.planReviews?.find((r) => r.target === target)
    const fresh =
      live &&
      previous?.lead === session &&
      previous.revision === revision &&
      previous.stamp === stamp &&
      proof?.hash === fingerprint(record)
    const approved = fresh && previous.status === "approved" && verified(state, target, previous, "approved")
    const allowed = (number) => mayContinue(state, target, number, revision, stamp)
    const summary = () => {
      let current = rounds.at(-1)
      const stale = inspect && current && (!fresh || (current.status === "approved" && !approved))
      if (stale) {
        const { round, number, revision } = current
        current = { round, number, revision, status: "inconclusive", result: "Stale or unverifiable review" }
      }
      const result = {
        plan,
        target,
        revision,
        current,
        stale: Boolean(stale),
        approved: Boolean(!stale && current?.status === "approved"),
        history: rounds
          .slice(0, -1)
          .map(({ round, revision, status, worker }) => ({ round, revision, status, worker })),
      }
      if (
        ctx.turn &&
        current?.status === "launching" &&
        current.lead === session &&
        allowed(current.number) &&
        !stale &&
        !ctx.child &&
        !roleGuard(root, ctx, "plan-reviewer")
      ) {
        result.spawn = reviewSpawn(ctx, result, settings)
      }
      return result
    }
    if (inspect) return summary()
    check(
      revision && revision === args.revision,
      "Plan changed or missing. Inspect the live file and start a fresh review.",
    )
    if (args.action === "init") {
      check(
        args.round === previous?.round,
        "Stale previous round. Inspect the current review before initializing.",
      )
      check(!fresh || !active.has(previous.status), "A round is already active for this revision")
      check(!approved, "This revision is already approved")
      const number = (proof?.number ?? rounds.length) + 1
      if (number > limit) {
        check(
          live &&
            allowed(number) &&
            ((number - 1) % limit !== 0 || (ctx.turn !== proof?.turn && args.continueAfterApproval === true)),
          "Review round limit reached. Present the ledger and wait for an explicit user reply to continue.",
        )
      }
      check(live, "Review lead session changed, denied or interrupted")
      const parsed = loadPlan(root, plan)
      check(parsed.revision === revision, "Plan changed during review initialization")
      buildNodes(parsed.nodes, "execute")
      if (previous && active.has(previous.status)) {
        previous.status = "inconclusive"
        previous.result = "superseded_by_plan_change"
        previous.ended = now()
      }
      rounds.push({
        round: randomUUID(),
        number,
        lead: session,
        turn: ctx.turn,
        revision,
        stamp,
        status: "pending",
        created: now(),
      })
    } else {
      check(previous && previous.round === args.round && fresh, "Stale review round, digest or lead session")
      const current = previous
      check(active.has(current.status), "Review already terminal")
      if (args.action === "launch") {
        check(current.status === "pending", "Review is not pending")
        check(allowed(current.number), "Review round limit reached. Wait for explicit user approval.")
        current.launch = randomUUID()
        current.status = "launching"
      } else {
        check(current.launch && current.launch === args.launch, "Mismatched launch receipt")
        if (args.action === "complete") {
          check(
            current.status === "in_flight" && current.worker === args.worker,
            "No matching in-flight reviewer",
          )
          check(
            ["approved", "changes_requested", "inconclusive"].includes(args.verdict),
            "Missing review verdict",
          )
          if (args.verdict !== "inconclusive") {
            check(
              allowed(current.number) && verified(state, target, current, args.verdict),
              "Missing neutral-task acknowledgment or mismatched worker verdict. Use inconclusive when it cannot be verified.",
            )
          }
          current.status = args.verdict
          current.result = string(args.result, "review result", 16_000)
          current.ended = now()
        } else {
          check(current.status === "launching", "Review is not awaiting a receipt")
          if (args.action === "interrupt") {
            current.status = "inconclusive"
            current.result = "launch_interrupted_without_receipt"
            current.ended = now()
          } else {
            const worker =
              typeof args.worker === "string" && /^\/root(?:\/[a-z0-9_]{1,80}){1,8}$/.test(args.worker)
                ? args.worker
                : slug(args.worker, "reviewer session id")
            check(
              worker !== session && !rounds.some((r) => r.worker === worker),
              "Use a fresh independent reviewer session",
            )
            const receipt = receiptFor(state, target, current, worker)
            check(
              allowed(current.number) && receipt,
              "Missing matching Codex reviewer spawn receipt or approval. Use the exact returned worker handle. Interrupt a lost launch.",
            )
            if (receipt.delivery) current.delivery = receipt.delivery
            current.worker = worker
            current.status = "in_flight"
          }
        }
      }
    }
    check(
      liveHash(root, target) === revision && stamp === fileStamp(root, target),
      "Plan changed during review. Inspect the current revision.",
    )
    const result = summary()
    const lead = currentLead(ctx)
    check(lead.plans?.includes(target) && !roleGuard(root, lead, "plan-reviewer"), "Planning session changed")
    write(root, file, record)
    // The workspace ledger is editable. Only the latest transition for this lead can be resumed.
    state.planReviews = [
      ...(state.planReviews ?? []).filter((r) => r.target !== target),
      { target, number: result.current.number, turn: ctx.turn, hash: fingerprint(record) },
    ].slice(-30)
    if (result.current.number % limit === 0 && result.current.ended) delete state.reviewQuestion
    write(ctx.data, thread, state)
    return result
  }
  if (inspect) return transition()
  return locked(root, file + ".lock", () => {
    const result = locked(ctx.data, thread + ".lock", transition)
    if (args.action === "launch" && result.spawn) registerRound(ctx, result)
    return result
  })
}
