import { write, sessionContext } from "../plugins/oh-my-codex/lib/storage.mjs"
import { fixture } from "./fixture.mjs"

export function project(t, settings = {}, make = fixture) {
  const f = make(t)
  const configure = (memory) => write(f.home, ".codex/oh-my-codex/settings.jsonc", { memory })
  configure(settings)
  const bound = () => sessionContext(f.data, f.ctx.session)
  const memory = (action, opts = {}, env = {}) => f.call("memory", { action, ...opts }, env)
  let turn_id = "turn-1"
  const prompt = (prompt, turn = "turn-1") => {
    turn_id = turn
    return f.fire("UserPromptSubmit", { prompt, turn_id }).hookSpecificOutput?.additionalContext ?? ""
  }
  const edit = (name = "src/token.js") => {
    f.put(name, "export const version = 1")
    f.fire("PostToolUse", {
      turn_id,
      tool_name: "apply_patch",
      tool_input: {
        command:
          "*** Begin Patch\n*** Update File: " + name + "\n@@\n+export const version = 1\n*** End Patch",
      },
      tool_response: "Success",
    })
  }
  const verify = (ok = true) =>
    f.fire("PostToolUse", {
      turn_id,
      tool_name: "Bash",
      tool_input: { command: "node --test" },
      tool_response: { exit_code: ok ? 0 : 1, output: ok ? "ℹ tests 3\nℹ pass 3\nℹ fail 0" : "ℹ fail 1" },
    })
  const stop = (extra = {}) => f.fire("Stop", { turn_id, last_assistant_message: "Work complete.", ...extra })
  return { ...f, configure, bound, memory, prompt, editFile: edit, verify, stop }
}

export const lesson = {
  key: "session-rotation",
  text: "Rotate the session nonce after authentication. Check the cookie integration suite.",
  tags: ["login", "refresh"],
}
