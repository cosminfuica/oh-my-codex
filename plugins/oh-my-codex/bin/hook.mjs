import { enableCompileCache } from "node:module"

// Codex starts a new process for every hook event. Reuse compiled modules.
enableCompileCache()
const { hook } = await import("../lib/hooks.mjs")

try {
  let input = ""
  process.stdin.setEncoding("utf8")
  for await (const chunk of process.stdin) {
    input += chunk
    if (input.length > 4 * 1024 * 1024) throw new Error("Oversized hook input")
  }
  const result = hook(JSON.parse(input), { data: process.env.PLUGIN_DATA, plugin: process.env.PLUGIN_ROOT })
  console.log(JSON.stringify(result))
} catch (error) {
  // A corrupt note or run must never suppress a user prompt or trap a turn.
  console.log(
    JSON.stringify({ systemMessage: "Oh My Codex skipped this hook: " + error.message.slice(0, 240) }),
  )
}
