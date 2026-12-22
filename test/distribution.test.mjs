import assert from "node:assert/strict"
import { test } from "node:test"
import { once } from "node:events"
import { createInterface } from "node:readline"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { appendFileSync, cpSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs"
import { execFileSync, spawn } from "node:child_process"
import { fixture, plugin } from "./fixture.mjs"
import { desktop, reader } from "./worker-fixture.mjs"
import { distribution } from "../plugins/oh-my-codex/lib/distribution.mjs"
import { compare } from "../scripts/verify-installed.mjs"

test("restart distinguishes a live worker, terminal wait, final stop and changed install", (t) => {
  const f = desktop(t)
  const startup = distribution()
  const check = (args = {}, ctx = {}) =>
    f.call("status", { detail: "restart", ...args }, { ...f.bound(), startup, ...ctx })
  assert.equal(check().reason, "already_current")
  assert.equal(check({}, { startup: null }).reason, "unknown_runtime")
  assert.throws(() => check({}, { child: true }), /lead/)
  assert.throws(() => check({ key: "foreign" }), /arguments/)
  const launch = f.pre(reader)
  assert.equal(check().reason, "workers_active")
  f.post(launch)
  f.start(reader, "reader")
  assert.equal(check().reason, "workers_active")
  f.fire("PostToolUse", {
    tool_name: "collaborationlist_agents",
    tool_response: { agents: [{ agent_name: "/root/" + reader, agent_status: "completed" }] },
  })
  assert.equal(check().reason, "stop_pending")
  f.fire("SubagentStop", { agent_id: "reader", last_assistant_message: "PRIVATE_TEXT" })
  assert.equal(check().reason, "already_current")
  const changed = check({}, { startup: { ...startup, digest: "old" } })
  assert.equal(changed.reason, "reopen_required")
  assert.equal(changed.restarted, false)
  assert.doesNotMatch(JSON.stringify(changed), /PRIVATE_TEXT/)
})

test("a retired cache preserves restart holds and cannot be mistaken for a fresh startup", async (t) => {
  const f = desktop(t)
  const copy = join(f.temp, "installed")
  cpSync(plugin, copy, { recursive: true })
  const running = await import(pathToFileURL(join(copy, "lib/distribution.mjs")))
  const startup = running.distribution()
  const check = () => running.restartCheck({ ...f.bound(), startup })
  writeFileSync(join(copy, "plugin.json"), "invalid")
  assert.throws(check, SyntaxError)
  renameSync(copy, join(f.temp, "retired"))
  assert.throws(() => running.distribution(), { code: "ENOENT" })
  const gone = check()
  assert.equal(gone.reason, "cache_unavailable")
  assert.equal(gone.plugin.current, false)
  assert.equal(gone.startup.digest, startup.digest)
  assert.match(gone.next, /verify the replacement/)
  assert(!JSON.stringify(gone).includes(f.temp))
  f.pre(reader)
  assert.equal(check().reason, "workers_active")
})

test("the public stdio identity distinguishes a running process from a changed cache without binding a project", async (t) => {
  const f = fixture(t)
  const copy = join(f.temp, "installed")
  cpSync(plugin, copy, { recursive: true })
  const launch = compare(copy)
  const server = spawn(process.execPath, [join(copy, "bin/server.mjs")], {
    cwd: f.root,
    env: { PATH: "", HOME: f.home, PLUGIN_DATA: f.data, PLUGIN_ROOT: copy },
  })
  t.after(() => server.kill())
  const exit = once(server, "close")
  const replies = createInterface({ input: server.stdout })[Symbol.asyncIterator]()
  let id = 0
  const call = async (name, args) => {
    server.stdin.write(
      JSON.stringify({ id: ++id, jsonrpc: "2.0", method: "tools/call", params: { name, arguments: args } }) +
        "\n",
    )
    const row = JSON.parse((await replies.next()).value)
    assert.equal(row.id, id)
    return row.result
  }
  const probe = async () => {
    const r = await call("omo_status", { detail: "runtime" })
    assert(!r.isError, r.content[0].text)
    return JSON.parse(r.content[0].text)
  }
  const result = await probe()
  assert.equal(result.stale, false)
  assert.deepEqual(result.startup, launch.identity.cache)
  assert.equal(result.digest, result.startup.digest)
  assert.equal(result.files, launch.compared)
  assert.equal(result.skills, 30)
  assert.equal(result.hooks.length, 12)
  assert.equal(result.servers.length, 4)
  assert.equal(result.localTools, 16)
  assert(!JSON.stringify(result).includes(f.temp))
  for (const [tool, args] of [
    ["omo_status", { detail: "runtime", key: "work" }],
    ["omo_status", { detail: "overview" }],
    ["omo_read", { path: "demo.txt" }],
    ["omo_role", { role: "executor", task_name: "try", task: "Change settings" }],
  ]) {
    assert.equal((await call(tool, args)).isError, true)
  }
  appendFileSync(join(copy, "NOTICE.md"), "\n")
  const after = await probe()
  assert.equal(after.stale, true)
  assert.deepEqual(after.startup, result.startup)
  assert.equal(after.digest, compare(copy).identity.cache.digest)
  assert.notEqual(after.digest, result.digest)
  const retired = join(f.temp, "retired")
  renameSync(copy, retired)
  const gone = await probe()
  assert.equal(gone.stale, true)
  assert.equal(gone.unavailable, true)
  assert.equal(gone.digest, null)
  assert.deepEqual(gone.startup, result.startup)
  assert(!JSON.stringify(gone).includes(f.temp))
  renameSync(retired, copy)
  assert.deepEqual(await probe(), after)
  server.stdin.end()
  assert.deepEqual(await exit, [0, null])
  assert.deepEqual(readdirSync(f.root), [])
  assert.deepEqual(readdirSync(f.data), [])
})

test("offline marketplace archives reproduce exactly and extract a byte-identical standalone plugin", (t) => {
  const f = fixture(t)
  const build = (dir) =>
    execFileSync(process.execPath, [resolve("scripts/package.mjs"), dir], {
      cwd: f.root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 20_000,
    })
  const a = JSON.parse(build(f.home))
  const b = JSON.parse(build(f.data))
  assert.deepEqual(a, b)
  const file = join(f.home, a.output)
  assert(readFileSync(file).equals(readFileSync(join(f.data, b.output))))
  execFileSync("tar", ["-xzf", file, "-C", f.root], { timeout: 10_000 })
  const extracted = join(f.root, "plugins/oh-my-codex")
  const check = compare(extracted)
  assert.deepEqual(check.mismatches, [])
  assert.deepEqual(check.unexpected, [])
  assert.equal(check.compared + 1, a.entries)
  assert.equal(check.identity.cache.digest, a.plugin)
  assert.deepEqual(
    readFileSync(join(f.root, ".agents/plugins/marketplace.json")),
    readFileSync(".agents/plugins/marketplace.json"),
  )
  const probe = JSON.parse(
    execFileSync(process.execPath, [join(extracted, "bin/omc.mjs"), "status", '{"detail":"runtime"}'], {
      cwd: f.root,
      env: { HOME: f.home, PATH: "" },
      encoding: "utf8",
    }),
  )
  assert.equal(probe.digest, a.plugin)
  writeFileSync(file, "unrelated")
  assert.throws(() => build(f.home), /overwrite/)
  assert.equal(readFileSync(file, "utf8"), "unrelated")
})
