import { enableCompileCache } from "node:module"

// Codex starts a new process for every hook event. Reuse compiled modules.
enableCompileCache()
const { hook } = await import("../lib/hooks.mjs")

let event
try {
  let input = ""
  process.stdin.setEncoding("utf8")
  for await (const chunk of process.stdin) {
    input += chunk
    if (input.length > 4 * 1024 * 1024) throw new Error("Oversized hook input")
  }
  event = JSON.parse(input)
  const result = hook(event, { data: process.env.PLUGIN_DATA, plugin: process.env.PLUGIN_ROOT, startedAt: 0 })
  console.log(JSON.stringify(result))
} catch (error) {
  const { workerAction } = await import("../lib/guards.mjs")
  const { deny } = await import("../lib/agent-spawn.mjs")
  // An unreadable thread cannot authorize a child mutation. Keep prompts usable.
  const result = workerAction(event)
    ? deny("OMO could not verify worker scope. Stop this action and report to the lead.")
    : { systemMessage: "Oh My Codex skipped this hook: " + error.message.slice(0, 240) }
  console.log(JSON.stringify(result))
}
