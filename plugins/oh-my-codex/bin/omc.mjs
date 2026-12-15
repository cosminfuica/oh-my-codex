#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { config, profileRoot } from "../lib/config.mjs"
import { context } from "../lib/storage.mjs"
import { invoke, tools } from "../lib/tools.mjs"

const configured = (dir) => ["settings.jsonc", "settings.json"].some((name) => existsSync(join(dir, name)))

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
          commands: ["doctor", ...tools.map((t) => t.name.replace(/^omo_/, ""))],
        }
    if (!result) throw new Error("Unknown tool")
  } else if (command === "doctor") {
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
    result = await invoke(ctx, name, JSON.parse(input === "-" ? readFileSync(0, "utf8") : (input ?? "{}")))
  }
  console.log(JSON.stringify(result, null, 2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
