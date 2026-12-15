import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { context, write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { invoke } from "../plugins/oh-my-codex/lib/tools.mjs"
import { hook } from "../plugins/oh-my-codex/lib/hooks.mjs"

export const plugin = resolve(import.meta.dirname, "../plugins/oh-my-codex")
export const cli = join(plugin, "bin/omc.mjs")
export function fixture(t) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "omo-test-")))
  t.after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3 }))
  const root = join(temp, "project dir"),
    home = join(temp, "home"),
    data = join(temp, "plugin data")
  for (const dir of [root, home, data]) mkdirSync(dir)
  const ctx = { ...context(root, "thread-1", data), home }
  const input = { cwd: root, session_id: ctx.session, turn_id: "turn-1", permission_mode: "default" }
  const call = (name, args, overrides = {}) => invoke({ ...ctx, ...overrides }, "omo_" + name, args)
  const fire = (type, fields = {}) =>
    hook({ ...input, hook_event_name: type, ...fields }, { data, plugin, home })
  return {
    ctx,
    root,
    home,
    data,
    temp,
    input,
    call,
    fire,
    put: (name, body) => write(root, name, body),
    workflow: (action, opts = {}, overrides) => call("workflow", { key: "work", action, ...opts }, overrides),
    task: (action, opts = {}, overrides) => call("task", { key: "work", action, ...opts }, overrides),
    status: (opts = {}) => call("status", { key: "work", ...opts }),
  }
}
