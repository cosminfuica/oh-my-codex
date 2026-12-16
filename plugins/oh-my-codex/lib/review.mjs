// Plan-review transitions follow the Native ulw-plan full-workflow contract.
// The durable record is separate from prose so a draft edit cannot approve a round.
import { randomUUID } from "node:crypto"
import { realpathSync } from "node:fs"
import { check, digest, json, locked, now, read, sessionFile, slug, string, write } from "./storage.mjs"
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

export function review(ctx, args, settings) {
  const { root, session } = ctx
  const plan = slug(args.plan, "plan name")
  const target = `.oh-my-codex/plans/${plan}.md`
  const file = `.oh-my-codex/reviews/${plan}.json`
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
    function mayContinue(number) {
      if (number <= limit) return true
      const state = ctx.data && json(ctx.data, sessionFile(session))
      const boundary = rounds[Math.floor((number - 1) / limit) * limit - 1]
      return (
        ctx.turn &&
        state?.cwd === root &&
        state.turn === ctx.turn &&
        state.reviewContinuation >= (boundary.ended ?? boundary.created) &&
        !state.interrupted
      )
    }
    const summary = () => {
      const current = rounds.at(-1)
      const stale = current && current.revision !== revision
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
        mayContinue(current.number) &&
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
      check(
        !previous || previous.revision !== revision || !active.has(previous.status),
        "A round is already active for this revision",
      )
      check(
        !previous || previous.revision !== revision || previous.status !== "approved",
        "This revision is already approved",
      )
      const number = previous?.number + 1 || 1
      if (number > limit) {
        check(
          mayContinue(number) &&
            ((number - 1) % limit !== 0 ||
              (ctx.turn !== previous.turn && args.continueAfterApproval === true)),
          "Review round limit reached. Present the ledger and wait for an explicit user reply to continue.",
        )
      }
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
        status: "pending",
        created: now(),
      })
    } else {
      check(
        previous &&
          previous.round === args.round &&
          previous.revision === revision &&
          previous.lead === session,
        "Stale review round, digest or lead session",
      )
      const current = previous
      check(active.has(current.status), "Review already terminal")
      if (args.action === "launch") {
        check(current.status === "pending", "Review is not pending")
        check(mayContinue(current.number), "Review round limit reached. Wait for explicit user approval.")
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
            const receipt = ctx.reviewSpawns?.findLast(
              (r) =>
                r.worker === current.worker &&
                r.launch === current.launch &&
                r.revision === revision &&
                r.target === target &&
                r.round === current.round,
            )
            const job = receipt?.delivery
              ? ctx.dispatches?.findLast(
                  (r) =>
                    r.review?.launch === current.launch &&
                    r.delivery === receipt.delivery &&
                    r.handle === args.worker,
                )
              : receipt
            check(
              job?.stopped &&
                (!receipt.delivery || job.confirmed) &&
                !job.failure &&
                job.verdict === args.verdict,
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
            check(
              ctx.reviewSpawns?.some(
                (receipt) =>
                  receipt.worker === worker &&
                  receipt.launch === current.launch &&
                  receipt.round === current.round &&
                  receipt.revision === revision &&
                  receipt.target === target,
              ),
              "Missing matching Codex reviewer spawn receipt. Use the exact returned worker handle. Interrupt a lost launch.",
            )
            const receipt = ctx.reviewSpawns.findLast(
              (r) => r.worker === worker && r.launch === current.launch,
            )
            if (receipt.delivery) current.delivery = receipt.delivery
            current.worker = worker
            current.status = "in_flight"
          }
        }
      }
    }
    check(liveHash(root, target) === revision, "Plan changed during review. Inspect the current revision.")
    const result = summary()
    write(root, file, record)
    if (args.action === "launch" && result.spawn && ctx.data) registerRound(ctx, result)
    return result
  }
  return inspect ? transition() : locked(root, file + ".lock", transition)
}
