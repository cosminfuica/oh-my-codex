import { config, routingFile, switches } from "./config.mjs"
import { withWriter } from "./execution.mjs"
import { leadTarget } from "./model-profiles.mjs"
import { lock } from "./run-store.mjs"
import { check, digest, safePath, stat, write } from "./storage.mjs"

const mode = (enabled) => (enabled ? "weighted" : "inherit")

export function controls(settings) {
  const keys = [...switches, "memory", "recall", "activity", "githubReminder", "claimReceiptNudge"]
  return {
    routing: mode(settings.modelRouting),
    projectRouting: settings.projectRouting ?? null,
    inherited: mode(settings.inheritedRouting),
    models: [...settings.catalog()].map(([id, efforts]) => ({ id, efforts })),
    restricted: settings.restricted,
    profile: settings.profile,
    invalid: Boolean(settings.invalid),
    features: Object.fromEntries(keys.map((key) => [key, settings[key]])),
    disabledSkills: settings.disabledSkills,
    concurrency: settings.concurrency,
    retentionDays: settings.retention ? settings.retentionDays : 0,
    taskLimits: settings.taskLimits,
    warnings: settings.warnings.length,
    revision: settings.revision,
  }
}

function preview(ctx, { routing, modelProfile }, settings) {
  check(!settings.invalid, "Invalid settings. Repair before configuring project routing.")
  check(
    (routing === undefined) !== (modelProfile === undefined),
    "Choose exactly one of routing or modelProfile",
  )
  const choice = modelProfile ?? routing
  check(settings.profiles || choice === "reset", "Project profile selection disabled")
  const lead = modelProfile !== undefined
  const proposed = lead
    ? modelProfile === "reset"
      ? (settings.modelProfile ?? null)
      : modelProfile
    : routing === "reset"
      ? mode(settings.inheritedRouting && settings.profiles)
      : routing
  const target = lead && modelProfile !== "reset" ? leadTarget(settings, modelProfile) : undefined
  if (target) check(target.kind === "resolved", "Lead profile " + target.kind + ". Check available routes.")
  return {
    current: lead
      ? (settings.projectModelProfile ?? settings.modelProfile ?? null)
      : mode(settings.modelRouting),
    proposed,
    ...(target && { target }),
    file: routingFile,
    revision: digest(
      JSON.stringify([
        ctx.root,
        ctx.session,
        ctx.turn,
        ctx.inputId,
        settings.revision,
        routing,
        modelProfile,
        target,
      ]),
    ),
    applied: false,
  }
}

export function configure(ctx, args, settings) {
  check(
    args.configuration && Object.keys(args).length === 2,
    "Unexpected configuration fields. Supply only action and configuration.",
  )
  const selection = args.configuration
  if (!selection.apply) return preview(ctx, selection, settings)
  check(ctx.permission !== "read-only", "Cannot configure a read-only workspace")
  check(!ctx.hostBound || ctx.turn, "Submit a user prompt before configuring this project")
  return withWriter(ctx, lock, args.action, (live, authorize) => {
    const before = config(live.root, ctx.home, live.model)
    const current = preview(live, selection, before)
    check(
      current.revision === selection.revision,
      "Missing or stale preview revision. Preview this routing choice again.",
    )
    const file = stat(safePath(live.root, routingFile))
    check(!file || file.nlink === 1, "Refusing linked project routing file")
    authorize()
    const lead = selection.modelProfile !== undefined
    write(live.root, routingFile, {
      version: 1,
      routing: selection.routing ?? before.projectRouting ?? "reset",
      modelProfile:
        selection.modelProfile === "reset"
          ? undefined
          : (selection.modelProfile ?? before.projectModelProfile),
    })
    const after = config(live.root, ctx.home, live.model)
    const effective = lead
      ? (after.projectModelProfile ?? after.modelProfile ?? null)
      : mode(after.modelRouting)
    check(
      !after.invalid && effective === current.proposed,
      "Project routing changed during update. Check effective settings.",
    )
    return { ...current, applied: true, effective, revision: after.revision }
  })
}
