import { join } from "node:path"
import { fixture } from "./fixture.mjs"
import { sessionContext, write } from "../plugins/oh-my-codex/lib/storage.mjs"

const model = "gpt-6.3-astra"
const command = "collaborationspawn_agent"
const opaque = "Opaque host assignment which must survive unchanged"
const reviewer = "omo_gate_reviewer__deep__audit"
const reader = "omo_explore__quick__paths"
const executor = "omo_executor__deep__change"

function desktop(t) {
  const f = fixture(t)
  f.fire("SessionStart", { source: "startup", model })
  f.fire("UserPromptSubmit", { prompt: "Check a change", model })
  const bound = () => sessionContext(f.data, f.ctx.session)
  const pre = (task_name, fields = {}) => {
    const event = {
      tool_name: command,
      tool_use_id: "call_" + task_name,
      tool_input: { task_name, message: opaque, fork_turns: "none", ...fields },
    }
    const result = f.fire("PreToolUse", event).hookSpecificOutput
    return { ...event, result, tool_input: result?.updatedInput ?? event.tool_input }
  }
  const post = (call, response = { task_name: "/root/" + call.tool_input.task_name }) =>
    f.fire("PostToolUse", { ...call, tool_response: JSON.stringify(response) })
  function start(name, id, fields = {}) {
    const file = "sessions/2026/12/15/rollout-2026-12-15T10-17-47-" + id + ".jsonl"
    const payload = {
      id,
      session_id: f.ctx.session,
      parent_thread_id: f.ctx.session,
      agent_path: "/root/" + name,
    }
    const header = JSON.stringify({ type: "session_meta", payload: { ...payload, ...fields } })
    write(f.home, ".codex/" + file, header + '\n{"type":"response_item","payload":"DO-NOT-READ"}\n')
    return (
      f.fire("SubagentStart", {
        agent_id: id,
        agent_type: "default",
        model,
        transcript_path: join(f.home, ".codex", file),
      }).hookSpecificOutput?.additionalContext ?? ""
    )
  }
  const edit = (agent_id, path = "source.mjs") =>
    f.fire("PreToolUse", {
      tool_name: "Write",
      tool_input: { path },
      agent_id,
      agent_type: "default",
    }).hookSpecificOutput?.permissionDecision
  return { ...f, pre, post, start, edit, bound }
}

const parent = model
const sol = "gpt-6.2-sol"
const luna = "gpt-6-luna"
const all = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]
function setup(t, settings) {
  const f = fixture(t)
  const models = [parent, sol, luna, "gpt-5.4", "gpt-6-hidden"].map((slug) => ({
    slug,
    visibility: slug.endsWith("-hidden") ? "hide" : "list",
    supported_reasoning_levels: (slug === parent ? all : all.slice(0, slug === sol ? 6 : 5)).map(
      (effort) => ({ effort }),
    ),
  }))
  write(f.home, ".codex/models_cache.json", { models })
  const save = (cfg) => write(f.home, ".codex/oh-my-codex/settings.jsonc", cfg)
  save(settings)
  f.fire("UserPromptSubmit", { prompt: "Check configured dispatch", model: parent })
  const ctx = () => sessionContext(f.data, f.ctx.session)
  const role = (role, fields = {}) => f.call("role", { role, ...fields }, ctx())
  const pre = (input) =>
    f.fire("PreToolUse", {
      tool_name: "collaborationspawn_agent",
      tool_use_id: "c" + input.task_name,
      tool_input: { message: "check", fork_turns: "none", ...input },
    }).hookSpecificOutput
  return { ...f, save, ctx, role, pre }
}

export { desktop, setup, command, reader, executor, reviewer, opaque, model, parent, sol, luna }
