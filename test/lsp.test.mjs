import { test } from "node:test"
import assert from "node:assert/strict"
import { chmodSync, readFileSync, symlinkSync, watch } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { execFileSync, spawnSync } from "node:child_process"
import { fixture, plugin } from "./fixture.mjs"
import { json, sessionContext, sessionFile, write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { language } from "../plugins/oh-my-codex/lib/mcp/lsp.mjs"

const position = { filePath: "src/a.ts", line: 1, character: 6 }
function setup(t) {
  const f = fixture(t)
  f.put(position.filePath, "const oldName = 1\r\n")
  f.put("src/b.ts", "void oldName\n")
  f.fire("UserPromptSubmit", { prompt: "ulw verify" })
  const ctx = sessionContext(f.data, f.ctx.session)
  const ask = (name, args, request) => language(ctx, "lsp_" + name, args, undefined, request)
  const state = () => json(f.data, sessionFile(ctx.session))
  return { ...f, ctx, ask, state }
}

test("language tools translate Native coordinates, options and bounded symbol queries", async (t) => {
  const { root, ask } = setup(t)
  const server = async (dir, { file, line, column, includeDeclaration }) => {
    assert.equal(dir, root)
    assert.equal(file, position.filePath)
    assert.equal(line, 1)
    assert.equal(column, 7)
    assert.equal(includeDeclaration, false)
    return { result: Array.from({ length: 203 }, (_, i) => i) }
  }
  const refs = await ask("find_references", { ...position, includeDeclaration: false }, server)
  assert.equal(refs.truncated, true)
  assert.equal(refs.total, 203)
  assert.equal(refs.result.length, 200)
  const symbols = await ask(
    "symbols",
    { filePath: position.filePath, scope: "workspace", query: "old", limit: 1 },
    async (dir, params) => {
      assert.equal(params.scope, "workspace")
      assert.equal(params.query, "old")
      return { result: ["oldName", "oldName2"] }
    },
  )
  assert.deepEqual(symbols.result, ["oldName"])
  await assert.rejects(
    ask("goto_definition", { ...position, filePath: "../a.ts" }, server),
    /escaped workspace/,
  )
})

test("directory diagnostics cannot turn filtered errors into a clean receipt", async (t) => {
  const { ask, state, put, root, fire } = setup(t)
  put("src/node_modules/invalid.ts", "???")
  symlinkSync(root, join(root, "src/link"), "dir")
  const report = await ask("diagnostics", { filePath: "src", severity: "warning" }, async (_, args) => ({
    result: args.file === "src/a.ts" ? [{ severity: 1, message: "never stored in receipts" }] : [],
  }))
  assert.deepEqual(report.files, ["src/a.ts", "src/b.ts"])
  assert.equal(report.totalDiagnostics, 0)
  assert.equal(state().timeline.checks.at(-1).outcome, "failed")
  assert.doesNotMatch(JSON.stringify(state()), /never stored/)
  await ask("diagnostics", { filePath: "src/a.ts" }, async () => ({ result: [] }))
  assert.equal(state().timeline.checks.at(-1).outcome, "passed")
  await ask("diagnostics", { filePath: "src/a.ts" }, async () => {
    fire("PostToolUse", { tool_name: "Edit", tool_input: { file_path: "src/a.ts" } })
    return { result: [] }
  })
  assert.equal(state().timeline.checks.length, 2)
  await assert.rejects(
    ask("diagnostics", { filePath: "src/a.ts" }, async () => ({})),
    /Missing/,
  )
  assert.equal(state().timeline.checks.length, 2)
})

const change = (start, end, newText = "better") => ({
  newText,
  range: { start: { line: 0, character: start }, end: { line: 0, character: end } },
})
test("rename validates every workspace edit before applying, including scope, positions, flags, and links", async (t) => {
  const { ask, root, state, put, fire } = setup(t)
  const uri = (path) => pathToFileURL(join(root, path)).href
  const get = (path) => readFileSync(join(root, path), "utf8")
  const first = uri("src/a.ts"),
    second = uri("src/b.ts")
  const edits = { [first]: [change(6, 13)], [second]: [change(5, 12)] }
  const rename = (result, apply = true) =>
    ask("rename", { ...position, newName: "better", apply }, async () => ({ result }))
  put(".codex/control.ts", "void oldName")
  put("other.txt", "unchanged")
  symlinkSync(join(root, "other.txt"), join(root, "link.ts"))
  assert.deepEqual((await rename({ changes: edits }, false)).applied, [])
  for (const [result, reason] of [
    [{ changes: { ...edits, [uri("../outside")]: [] } }, /escaped workspace/],
    [{ changes: { ...edits, [uri(".codex/control.ts")]: [change(5, 12)] } }, /control files/],
    [{ changes: { ...edits, [uri("link.ts")]: [change(5, 12)] } }, /symlink/],
    [{ changes: { ...edits, [second]: [change(0, 5), change(4, 8)] } }, /Overlapping/],
    [{ changes: { ...edits, [second]: [change(5, 95)] } }, /position/],
    [{ documentChanges: [{ kind: "delete", uri: first }] }, /resource operation/],
  ]) {
    await assert.rejects(rename(result), reason)
    assert.equal(get("src/a.ts"), "const oldName = 1\r\n")
    assert.equal(get("src/b.ts"), "void oldName\n")
  }
  await assert.rejects(
    ask("rename", { ...position, newName: "better", apply: true }, async () => {
      put("src/b.ts", "void newItem\n")
      return { result: { changes: edits } }
    }),
    /changed/,
  )
  assert.equal(get("src/a.ts"), "const oldName = 1\r\n")
  assert.equal(get("src/b.ts"), "void newItem\n")
  put("src/b.ts", "void oldName\n")
  const saved = await rename({ changes: edits })
  assert.deepEqual(saved.applied, ["src/a.ts", "src/b.ts"])
  assert.equal(get("src/a.ts"), "const better = 1\r\n")
  assert.equal(get("src/b.ts"), "void better\n")
  assert.deepEqual(state().timeline.edits.at(-1).paths, saved.applied)
  fire("UserPromptSubmit", { prompt: "ulw-plan this change" })
  const guard = fire("PreToolUse", {
    tool_name: "mcp__oh_my_codex__lsp_rename",
    tool_input: { ...position, apply: true },
  })
  assert.equal(guard.hookSpecificOutput.permissionDecision, "deny")
  await assert.rejects(rename({ changes: edits }), /planning/)
})

test("rename records files outside its first snapshot and asks the server again before applying", async (t) => {
  const { ask, root, put } = setup(t)
  const uri = (path) => pathToFileURL(join(root, path)).href
  const get = (path) => readFileSync(join(root, path), "utf8")
  put("vendor/c.ts", "void oldName\n")
  put("vendor/d.ts", "void oldName\n")
  const edits = { [uri("src/a.ts")]: [change(6, 13)], [uri("vendor/c.ts")]: [change(5, 12)] }
  const rename = (server) => ask("rename", { ...position, newName: "better", apply: true }, server)
  let calls = 0
  await assert.rejects(
    rename(async () => {
      if (++calls === 2) put("vendor/c.ts", "void newItem\n")
      return { result: { changes: edits } }
    }),
    /vendor\/c\.ts changed/,
  )
  assert.equal(get("src/a.ts"), "const oldName = 1\r\n")
  assert.equal(get("vendor/c.ts"), "void newItem\n")
  put("vendor/c.ts", "void oldName\n")
  calls = 0
  const added = { ...edits, [uri("vendor/d.ts")]: [change(5, 12)] }
  await assert.rejects(
    rename(async () => ({ result: { changes: ++calls === 1 ? edits : added } })),
    /vendor\/d\.ts was not recorded/,
  )
  assert.equal(get("vendor/c.ts"), "void oldName\n")
  const saved = await rename(async () => ({ result: { changes: edits } }))
  assert.deepEqual(saved.applied, ["src/a.ts", "vendor/c.ts"])
  assert.equal(get("src/a.ts"), "const better = 1\r\n")
  assert.equal(get("vendor/c.ts"), "void better\n")
})

for (const failure of ["cancellation", "transport error"]) {
  test(`language server exit is awaited after ${failure}`, { timeout: 8000 }, async (t) => {
    const { ctx, root, home, put } = setup(t)
    put("main.go", "package main\n")
    const cancel = failure === "cancellation"
    write(
      home,
      "gopls",
      `#!${process.execPath}
process.on("SIGTERM", () => {})
setTimeout(() => process.exit(1), 12000)
process.stdin.once("data", () => {
  const fs = require("node:fs")
  fs.writeFileSync("starting", String(process.pid))
  fs.renameSync("starting", "pid")
  if (!${cancel}) process.stdout.write("Content-Length: invalid\\r\\n\\r\\n")
})
`,
    )
    chmodSync(join(home, "gopls"), 0o700)
    const controller = new AbortController()
    const watcher = watch(root, (_, path) => {
      if (cancel && path === "pid") controller.abort()
    })
    const original = process.env.PATH
    process.env.PATH = home
    try {
      await assert.rejects(
        language(ctx, "lsp_symbols", { filePath: "main.go", scope: "document" }, controller.signal),
        cancel ? { name: "AbortError" } : /Invalid LSP response size/,
      )
      const pid = Number(readFileSync(join(root, "pid"), "utf8"))
      assert.ok(Number.isSafeInteger(pid) && pid > 1)
      // Kill a leaked fixture on red; on green the child must already be gone.
      assert.throws(() => process.kill(pid, "SIGKILL"), { code: "ESRCH" }, failure)
    } finally {
      process.env.PATH = original
      watcher.close()
    }
  })
}

const version = spawnSync("tsc", ["--version"], { encoding: "utf8", timeout: 2500 })
const ts7 = /^Version (?:[7-9]|\d\d+)\./.test(version.stdout ?? "")
test("all six language tools via stdio on an installed TypeScript 7 compiler", {
  skip: ts7 ? false : "TypeScript 7 unavailable",
}, (t) => {
  const { data, root, ctx, home, put } = setup(t)
  put("src/a.ts", "const oldName = 1\nexport const value = oldName\n")
  put("tsconfig.json", { compilerOptions: { strict: true }, files: ["src/a.ts"] })
  const call = (name, args) => {
    const msg = {
      jsonrpc: "2.0",
      method: "tools/call",
      id: 1,
      params: { name: "lsp_" + name, arguments: args, _meta: { threadId: ctx.session } },
    }
    const raw = execFileSync(process.execPath, [join(plugin, "bin/server.mjs")], {
      cwd: home,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        USERPROFILE: home,
        CODEX_HOME: home,
        PLUGIN_DATA: data,
      },
      input: JSON.stringify(msg) + "\n",
      encoding: "utf8",
      timeout: 30_000,
    })
    const { result } = JSON.parse(raw)
    assert.ok(!result.isError, JSON.stringify(result.content))
    return JSON.parse(result.content[0].text)
  }
  const { filePath } = position
  assert.ok(call("goto_definition", { filePath, line: 2, character: 22 }).result.length)
  assert.ok(call("find_references", position).result.length >= 2)
  assert.ok(call("symbols", { filePath, scope: "document" }).result.some((s) => s.name === "value"))
  assert.ok(call("prepare_rename", position).result)
  assert.deepEqual(call("rename", { ...position, newName: "newName", apply: true }).applied, [filePath])
  assert.equal(
    readFileSync(join(root, filePath), "utf8"),
    "const newName = 1\nexport const value = newName\n",
  )
  assert.equal(call("diagnostics", { filePath }).totalDiagnostics, 0)
  put(filePath, "const broken: string = 42\n")
  assert.ok(call("diagnostics", { filePath, severity: "error" }).totalDiagnostics > 0)
})
