import { check, interrupted, read, locked, write } from "../storage.mjs"
import { hostFailure } from "../worker-lifecycle.mjs"
import { bindClone, scope } from "./identity.mjs"

const guide = {
  workspace:
    "Check omo_status against the open workspace. Use omo_role with explore and task_name onboarding for a launch preview only.",
  privacy:
    "Check readiness. Explain local storage, learning and worker access. For a private turn say ‘Do not use memory for this request.’",
  workflow:
    "Show one project example for ulw-plan and one for ulw. Explain how to inspect a run with omo_status. Do not start a run.",
  knowledge:
    "Offer browse for local topics or preview memory <public file> for one fact. Only proceed on separate user selection. Proposal and approval are separate decisions.",
}
const stages = Object.keys(guide)
const file = (ctx) => "memory/" + ctx.project + ".onboarding.json"

function load(ctx) {
  const raw = read(ctx.data, file(ctx), 1024)
  const state = raw === null ? { version: 1, status: "new", answers: [] } : JSON.parse(raw)
  check(
    state?.version === 1 &&
      ["new", "active", "stopped", "complete"].includes(state.status) &&
      Array.isArray(state.answers) &&
      state.answers.length <= stages.length &&
      state.answers.every((a) => a === "done" || a === "skipped") &&
      (state.status !== "new" || !state.answers.length) &&
      (state.status !== "complete" || state.answers.length === stages.length),
    "Invalid onboarding progress. Check the private state before continuing.",
  )
  return state
}

export function onboardingHint(ctx, state, settings, event) {
  if (
    !ctx.data ||
    !settings.memory ||
    !settings.recall ||
    settings.disabledSkills.includes("onboarding") ||
    event.agent_id ||
    event.source === "fork" ||
    event.source === "compact" ||
    state.hostVeto ||
    state.memoryTurn?.disabled ||
    state.memoryTurn?.decision ||
    hostFailure(event)
  ) {
    return
  }
  try {
    const target = scope(ctx, settings)
    const policy = target.settings
    if (
      policy.memory &&
      policy.recall &&
      policy.memoryPolicy.valid &&
      load(target).status === "active" &&
      !interrupted(ctx.data, state)
    ) {
      return "An optional project walkthrough is in progress. On request use omo_memory action onboarding to resume or explain how to stop. No source was authorized by setup."
    }
  } catch {
    // Optional setup must never block session startup.
  }
}

function describe(ctx, { status, answers }) {
  const stage = stages[answers.length]
  const controls =
    status === "active"
      ? [...(stage ? ["next " + stage, "skip " + stage] : ["complete"]), "stop"]
      : status === "new"
        ? ["start"]
        : status === "stopped"
          ? ["resume"]
          : []
  if (status !== "new") controls.push("reset", "restart")
  const result = {
    status,
    scope: ctx.shared ? "shared" : "local",
    steps: stages.map((name, i) => ({ name, result: answers[i] ?? "pending" })),
    stage,
    guidance:
      status === "active" && stage
        ? guide[stage]
        : "No permissions, settings or notes changed. Use a separate message for each choice.",
    choices: controls.map((op) => "onboarding " + op),
  }
  if (status === "active" && stage === "privacy") {
    result.privacy = {
      learning: ctx.settings.memoryPolicy.learning,
      recall: ctx.settings.recall,
      workerRecall: ctx.settings.recall && ctx.settings.memoryPolicy.workerRecall,
    }
  }
  return result
}

export function walkthrough(ctx, step, decision) {
  check(!ctx.settings.disabledSkills.includes("onboarding"), "Onboarding is disabled")
  if (!step) return describe(ctx, load(ctx))
  check(decision?.split(" ")[1] === step, "Send a direct onboarding choice first")
  return locked(ctx.data, "memory/" + ctx.project + ".lock", () => {
    const state = load(ctx)
    const { choices } = describe(ctx, state)
    check(
      choices.includes(decision),
      "Send a direct onboarding choice for the current stage. Check onboarding status first.",
    )
    if (step === "next" || step === "skip") state.answers.push(step === "next" ? "done" : "skipped")
    if (step === "restart" || step === "reset") state.answers = []
    state.status = { stop: "stopped", complete: "complete", reset: "new" }[step] ?? "active"
    ctx.guard()
    bindClone(ctx)
    write(ctx.data, file(ctx), state)
    return describe(ctx, state)
  })
}
