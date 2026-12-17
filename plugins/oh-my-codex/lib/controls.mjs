import { config, routingFile, switches } from "./config.mjs"
import { withWriter } from "./execution.mjs"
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
    restricted: settings.allowedModels !== undefined,
    invalid: Boolean(settings.invalid),
    features: Object.fromEntries(keys.map((key) => [key, settings[key]])),
    disabledSkills: settings.disabledSkills,
    concurrency: settings.concurrency,
    warnings: settings.warnings.length,
    revision: settings.revision,
  }
}

function preview(ctx, { routing }, settings) {
  check(!settings.invalid, "Invalid settings. Repair before configuring project routing.")
  check(settings.profiles || routing === "reset", "Project profile selection disabled")
  const proposed = routing === "reset" ? mode(settings.inheritedRouting && settings.profiles) : routing
  return {
    current: mode(settings.modelRouting),
    proposed,
    file: routingFile,
    revision: digest(JSON.stringify([ctx.root, ctx.session, ctx.turn, settings.revision, routing])),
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
    const current = preview(live, selection, config(live.root, ctx.home, live.model))
    check(
      current.revision === selection.revision,
      "Missing or stale preview revision. Preview this routing choice again.",
    )
    const file = stat(safePath(live.root, routingFile))
    check(!file || file.nlink === 1, "Refusing linked project routing file")
    authorize()
    write(live.root, routingFile, { version: 1, routing: selection.routing })
    const after = config(live.root, ctx.home, live.model)
    check(
      !after.invalid && mode(after.modelRouting) === current.proposed,
      "Project routing changed during update. Check effective settings.",
    )
    return { ...current, applied: true, effective: mode(after.modelRouting), revision: after.revision }
  })
}
