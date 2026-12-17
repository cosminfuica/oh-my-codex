#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { config, profileRoot } from "../lib/config.mjs"
import { check, childBinding, context, safePath, sessionContext, sessionFile, stat } from "../lib/storage.mjs"
import { invoke, tools, writerIdle } from "../lib/tools.mjs"
import { line, overview } from "../lib/overview.mjs"
import { board } from "../lib/board.mjs"

const configured = (dir) => ["settings.jsonc", "settings.json"].some((name) => existsSync(join(dir, name)))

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
  if (command === "help") {
    result = input
      ? tools.find((t) => t.name === input || t.name === "omo_" + input)
      : {
          usage: "node bin/omc.mjs <tool> '<JSON>' (or - for stdin). Use help <tool> for parameters.",
          dashboard: "node bin/omc.mjs dashboard [key] [--html]",
          commands: ["doctor", "dashboard", ...tools.map((t) => t.name.replace(/^omo_/, ""))],
        }
    if (!result) throw new Error("Unknown tool")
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
  } else if (command === "doctor") {
    operator(ctx)
    const { personas, catalog, ...settings } = config(ctx.root)
    result = {
      node: process.version,
      git: spawnSync("git", ["--version"], { encoding: "utf8" }).stdout?.trim() || "unavailable",
      plugin: JSON.parse(readFileSync(new URL("../plugin.json", import.meta.url), "utf8")).version,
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
      (name === "omo_status" && ["controls", "overview"].includes(args?.detail)) ||
      (name === "omo_workflow" && args?.action === "configure")
    const request = operator(ctx, protectedView)
    const binding = request.cliBinding ?? request
    if (binding.hostBound) await writerIdle(binding, name, args)
    result = await invoke(request, name, args)
  }
  if (command !== "dashboard") console.log(JSON.stringify(result, null, 2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
