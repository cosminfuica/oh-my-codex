#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { setTimeout as delay } from "node:timers/promises"
import { config, profileRoot } from "../lib/config.mjs"
import { check, childBinding, context, safePath, sessionContext, sessionFile, stat } from "../lib/storage.mjs"
import { invoke, tools, writerIdle } from "../lib/tools.mjs"
import { line, overview } from "../lib/overview.mjs"
import { board } from "../lib/board.mjs"
import { skillTips } from "../lib/skills.mjs"
import { leadTarget, withLaunchProfile } from "../lib/model-profiles.mjs"

const configured = (dir) => ["settings.jsonc", "settings.json"].some((name) => existsSync(join(dir, name)))
const version = () => JSON.parse(readFileSync(new URL("../plugin.json", import.meta.url), "utf8")).version

// A standalone command has no host authority. When Codex did supply a thread
// and its data store, don't lose the existing restrictions at the CLI boundary.
function operator(ctx, leadOnly = true) {
  if (!ctx.data || !process.env.CODEX_THREAD_ID) return ctx
  const child = childBinding(ctx.data, ctx.session)
  if (!child && !stat(safePath(ctx.data, sessionFile(ctx.session)))) return ctx
  const live = sessionContext(ctx.data, ctx.session)
  check(live.root === ctx.root, "Wrong project or worker binding")
  check(!leadOnly || !live.child, "Only the lead may use project controls and the dashboard")
  if (leadOnly || live.child) return live
  const { permission, interrupted, hostVeto, planOnly } = live
  return { ...ctx, permission, interrupted, hostVeto, planOnly, cliBinding: live }
}

const [command = "help", input] = process.argv.slice(2)
const name = /^(omo|lsp)_/.test(command) ? command : "omo_" + command
try {
  const ctx = context(process.cwd(), process.env.CODEX_THREAD_ID || "local", process.env.PLUGIN_DATA)
  let result
  if (command === "--version" || command === "-v") {
    console.log(version())
  } else if (command === "help" || command === "--help" || command === "-h") {
    result = input
      ? tools.find((t) => t.name === input || t.name === "omo_" + input)
      : {
          usage: "node bin/omc.mjs <tool> '<JSON>' (or - for stdin). Use help <tool> for parameters.",
          models: "node bin/omc.mjs doctor --models",
          lead: "Preview with --model-profile [name] or open the Codex terminal with launch [name] [--worktree].",
          metadata: ["--version", "--list-models [filter]", "--list-tips"],
          dashboard: "node bin/omc.mjs dashboard [key] [--html] or dashboard <key> --watch",
          commands: ["doctor", "dashboard", "launch", ...tools.map((t) => t.name.replace(/^omo_/, ""))],
        }
    if (!result) throw new Error("Unknown tool")
  } else if (command === "--model-profile" || command === "launch") {
    operator(ctx)
    const args = process.argv.slice(3)
    const worktree = command === "launch" && args.at(-1) === "--worktree"
    if (worktree) args.pop()
    check(args.length < 2 && !args[0]?.startsWith("-"), "Expected one lead profile name or model pin")
    const target = leadTarget(config(ctx.root), args[0])
    if (command === "--model-profile") result = target
    else {
      check(
        !process.env.CODEX_THREAD_ID && process.stdin.isTTY && process.stdout.isTTY,
        "Launch from a terminal outside Codex",
      )
      const child = withLaunchProfile(profileRoot(), target, (flags) =>
        spawnSync("codex", worktree ? [...flags, "--worktree"] : flags, { stdio: "inherit" }),
      )
      if (child.error) throw child.error
      process.exitCode = child.status ?? 1
    }
  } else if (command === "--list-models" || command === "--list-tips") {
    const { models, disabledSkills } = invoke(operator(ctx), "omo_status", { detail: "controls" })
    result =
      command === "--list-models"
        ? models.filter(({ id }) => id.includes(input?.toLowerCase() ?? ""))
        : skillTips(disabledSkills)
  } else if (command === "dashboard" && process.argv.at(-1) === "--watch") {
    check(process.argv.length === 5 && input && !input.startsWith("-"), "Usage: dashboard <key> --watch")
    let last
    for (;;) {
      const lead = operator(ctx)
      const [row] = overview(lead, { key: input }, config(ctx.root)).runs
      const active = row.active.length ? " · active " + row.active.join(", ") : ""
      const text = line(row) + active
      if (text !== last) console.log(text)
      if (row.status !== "active" || lead.interrupted || lead.hostVeto) break
      last = text
      await delay(500)
    }
  } else if (command === "dashboard") {
    const lead = operator(ctx)
    const settings = config(ctx.root)
    const args = process.argv.slice(3)
    const html = args.at(-1) === "--html"
    if (html) args.pop()
    const [key] = args
    check(args.length < 2 && key !== "", "Usage: dashboard [key] [--html]")
    const rows = []
    let cursor = 0,
      shown = 0,
      unreadable = 0
    do {
      const page = overview(lead, { key, cursor }, settings)
      if (html) {
        rows.push(...page.runs)
        check(rows.length <= 1000, "Too many runs for one snapshot. Supply a run key.")
      } else {
        for (const row of page.runs) console.log(line(row))
      }
      shown += page.runs.length
      unreadable += page.unreadable
      if (page.unreadable) console.error("Unreadable run records:", page.unreadable)
      cursor = page.nextCursor
    } while (cursor !== undefined)
    if (html) console.log(board(lead, settings, rows, key, unreadable))
    else if (!shown) console.log("No runs owned by this thread.")
  } else if (command === "doctor" && input === "--models") {
    result = invoke(operator(ctx), "omo_status", { detail: "routes" })
  } else if (command === "doctor") {
    operator(ctx)
    const { personas, catalog, ...settings } = config(ctx.root)
    result = {
      node: process.version,
      git: spawnSync("git", ["--version"], { encoding: "utf8" }).stdout?.trim() || "unavailable",
      plugin: version(),
      workspace: ctx.root,
      session: ctx.session,
      profileConfig: configured(join(profileRoot(), "oh-my-codex")),
      projectConfig: configured(join(ctx.root, ".oh-my-codex")),
      settings,
      workerModels: Object.fromEntries(catalog()),
      customPrompts: personas && {
        agents: Object.keys(personas.agents),
        categories: Object.keys(personas.categories),
      },
      tools: tools.map((t) => t.name),
    }
  } else {
    const args = JSON.parse(input === "-" ? readFileSync(0, "utf8") : (input ?? "{}"))
    const protectedView =
      name === "omo_feedback" ||
      (name === "omo_status" && ["controls", "overview", "routes", "restart"].includes(args?.detail)) ||
      (name === "omo_workflow" && args?.action === "configure")
    const request = operator(ctx, protectedView)
    const binding = request.cliBinding ?? request
    if (binding.hostBound) await writerIdle(binding, name, args)
    result = await invoke(request, name, args)
  }
  if (result !== undefined) console.log(JSON.stringify(result, null, 2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
