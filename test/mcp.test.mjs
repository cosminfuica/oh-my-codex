import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
  statSync,
  symlinkSync,
} from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { ast, binary } from "../plugins/oh-my-codex/lib/mcp/ast.mjs"
import { liveCatalog, remoteCall, remotes } from "../plugins/oh-my-codex/lib/mcp/remote.mjs"
import {
  interruptFile,
  json,
  sessionContext,
  sessionFile,
  write,
} from "../plugins/oh-my-codex/lib/storage.mjs"
import { fixture, plugin } from "./fixture.mjs"

const query = { pattern: "oldName($X)", language: "javascript", paths: ["src"] }
const rewrite = { ...query, rewrite: "newName($X)" }
const scan = {
  paths: ["src"],
  inlineRules:
    "id: change\nlanguage: javascript\nrule:\n  pattern: oldName($X)\nfix: nextName($X)\nseverity: warning",
}
function project(t, prompt = "ulw update") {
  const f = fixture(t)
  f.put("src/test file.js", "oldName(41)\noldName('hello')\n")
  f.fire("UserPromptSubmit", { prompt })
  const ctx = sessionContext(f.data, f.ctx.session)
  const read = () => readFileSync(join(f.root, "src/test file.js"), "utf8")
  const state = () => json(f.data, sessionFile(ctx.session))
  return { ...f, ctx, read, state }
}
const message = (id, method, params = {}) => ({ jsonrpc: "2.0", id, method, params })
function stdio(f, server, packets, env = {}) {
  const policy = "globalThis.fetch=()=>process.exit(97);"
  const noNetwork = "data:text/javascript," + encodeURIComponent(policy)
  const output = execFileSync(
    process.execPath,
    ["--import", noNetwork, join(plugin, "bin/server.mjs"), server],
    {
      cwd: f.root,
      env: {
        HOME: f.home,
        USERPROFILE: f.home,
        CODEX_HOME: join(f.home, ".codex"),
        PLUGIN_DATA: f.data,
        PATH: "",
        ...env,
      },
      timeout: 10_000,
      encoding: "utf8",
      input: packets.map((msg) => JSON.stringify(msg) + "\n").join(""),
    },
  )
  return output
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .sort((a, b) => a.id - b.id)
}

test("all three Native catalogs, invalid calls and disabled integrations work with no network or executable", (t) => {
  const f = project(t)
  const options = {}
  for (const [server, names] of [
    ["_ast_grep", ["search", "rewrite", "scan"]],
    ["context7", ["resolve-library-id", "query-docs"]],
    ["grep_app", ["searchGitHub"]],
  ]) {
    const packets = [
      message(1, "initialize", { protocolVersion: "2025-06-18" }),
      message(undefined, "notifications/initialized"),
      message(2, "tools/list"),
      message(3, "tools/call", { name: names[0], arguments: {} }),
    ]
    const [init, list, bad] = stdio(f, server, packets)
    assert.equal(init.result.protocolVersion, "2025-06-18")
    assert.equal(init.result.serverInfo.name, server)
    assert.deepEqual(
      list.result.tools.map((tool) => tool.name),
      names,
    )
    assert.equal(bad.result.isError, true)
    assert.match(
      bad.result.content[0].text,
      server === "_ast_grep" ? /Missing Codex thread/ : /Missing query/,
    )
    options[server] = { enabled: false }
    write(f.home, ".codex/oh-my-codex/settings.jsonc", { "[codex]": { mcpServers: options } })
    const [, empty, disabled] = stdio(f, server, packets)
    assert.deepEqual(empty.result.tools, [])
    assert.match(disabled.result.content[0].text, /Disabled/)
  }
})

test("the selected personal profile can narrow the live catalog before any project binding", (t) => {
  const f = project(t)
  const list = () => stdio(f, "context7", [message(1, "tools/list")])[0].result.tools
  const profiles = { offline: { "[codex]": { mcpServers: { context7: { enabled: false } } } } }
  f.put(".oh-my-codex/settings.jsonc", { oh_my_codex: { profile: "online" } })
  write(f.home, ".codex/oh-my-codex/settings.jsonc", { profiles, oh_my_codex: { profile: "offline" } })
  assert.deepEqual(list(), [])
  write(f.home, ".codex/oh-my-codex/settings.jsonc", { profiles })
  assert.equal(list().length, 2)
})

test("bound calls honor workspace opt-outs, invalid settings and host denials before any network or binary", (t) => {
  const f = project(t)
  const calls = [
    ["_ast_grep", "search", query],
    ["_ast_grep", "rewrite", rewrite],
    ["_ast_grep", "scan", scan],
    ["context7", "query-docs", { query: "test", libraryId: "/repo" }],
    ["grep_app", "searchGitHub", { query: "test" }],
  ]
  function invoke([server, name, args]) {
    const [reply] = stdio(f, server, [
      message(1, "tools/call", { name, arguments: args, _meta: { threadId: f.ctx.session } }),
    ])
    assert.equal(reply.result.isError, true)
    return reply.result.content[0].text
  }
  for (const entry of calls) {
    f.put(".oh-my-codex/settings.jsonc", {})
    if (entry[0] === "_ast_grep") assert.match(invoke(entry), /BINARY_NOT_FOUND/)
    f.put(".oh-my-codex/settings.jsonc", { oh_my_codex: { ast: false, remote: false } })
    assert.match(invoke(entry), /Disabled/)
  }
  f.put(".oh-my-codex/settings.jsonc", "{")
  assert.match(invoke(calls.at(-1)), /Disabled/)
  f.put(".oh-my-codex/settings.jsonc", {})
  write(f.data, sessionFile(f.ctx.session), { ...f.state(), hostVeto: true })
  assert.match(invoke(calls.at(-1)), /veto/i)
  for (const entry of calls.slice(0, 3)) assert.match(invoke(entry), /veto/i)
})

test("a local write waiting for another writer still answers ping and honors cancellation", {
  timeout: 10_000,
}, async (t) => {
  const f = project(t, "mass ulw fix this")
  f.workflow("start", { nodes: [{ id: "a", prompt: "Check" }] }, f.ctx)
  const lock = join(f.root, ".oh-my-codex/write.lock")
  mkdirSync(lock)
  const child = spawn(process.execPath, [join(plugin, "bin/server.mjs")], {
    cwd: f.root,
    env: { HOME: f.home, CODEX_HOME: join(f.home, ".codex"), PLUGIN_DATA: f.data, PATH: "" },
    stdio: ["pipe", "pipe", "ignore"],
  })
  t.after(() => child.kill())
  const order = [],
    waiting = new Map()
  createInterface({ input: child.stdout }).on("line", (line) => {
    const reply = JSON.parse(line)
    order.push(reply.id)
    waiting.get(reply.id)?.(reply)
  })
  const answer = (id) =>
    new Promise((resolve) => {
      waiting.set(id, resolve)
    })
  const send = (msg) => child.stdin.write(JSON.stringify(msg) + "\n")
  const [init, claim, ping] = [answer(0), answer(1), answer(2)]
  send(message(0, "initialize", { protocolVersion: "2025-06-18" }))
  await init
  const args = { key: "work", action: "claim" }
  send(message(1, "tools/call", { name: "omo_task", arguments: args, _meta: { threadId: f.ctx.session } }))
  send(message(2, "ping"))
  await ping
  assert.deepEqual(order, [0, 2], "ping is answered while the claim waits for the writer")
  send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } })
  const cancelled = await claim
  assert.equal(cancelled.result.isError, true)
  assert.match(cancelled.result.content[0].text, /abort/i)
  rmdirSync(lock)
  assert.equal(f.status().counts.running, undefined, "a cancelled claim must not start the node")
})

test("remote validation never sends unknown or extra data", async () => {
  let calls = 0
  const options = {
    fetch: async () => {
      calls++
    },
  }
  for (const [server, tool, args] of [
    ["other", "searchGitHub", { query: "x" }],
    ["grep_app", "find", { query: "x" }],
    ["context7", "query-docs", { query: "hello", libraryId: "/repo", url: "https://example.org" }],
    ["grep_app", "searchGitHub", { query: "x", matchCase: "true" }],
    ["grep_app", "searchGitHub", { query: "x", language: ["Java", true] }],
    ["grep_app", "searchGitHub", { query: " " }],
    ["grep_app", "searchGitHub", { query: "word", _meta: { threadId: "private" } }],
  ]) {
    await assert.rejects(async () => remoteCall(server, tool, args, options))
  }
  assert.equal(calls, 0)
})

function service(reply, key, callback) {
  const calls = []
  return {
    calls,
    options: {
      env: { CONTEXT7_API_KEY: key, PRIVATE_KEY: "never-send-this" },
      fetch: async (url, settings) => {
        const body = settings.body && JSON.parse(settings.body)
        calls.push({ url, settings, body })
        if (settings.method === "DELETE") return new Response(null, { status: 204 })
        if (body.method === "initialize") {
          return Response.json(
            { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } },
            { headers: { "mcp-session-id": "abc" } },
          )
        }
        if (body.method === "notifications/initialized") return new Response(null, { status: 202 })
        callback?.(body)
        return reply()
      },
    },
  }
}
test("a session with split SSE, comments and progress forwards only explicit arguments to the fixed service", async () => {
  const text = "sample ü 雪"
  const data =
    ': waiting\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n' +
    'event: message\r\ndata: {"jsonrpc":"2.0",\r\ndata: "id":2,"result":{"content":[{"type":"text","text":"' +
    text +
    '"},{"type":"image","data":"ignored"}],"_meta":{"marker":"private"}}}\r\n\r\n'
  const { calls, options } = service(
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (const byte of new TextEncoder().encode(data)) controller.enqueue(Uint8Array.of(byte))
            // Deliberately leave this stream open.
          },
        }),
        { headers: { "content-type": "text/event-stream; charset=utf-8" } },
      ),
    "example-key",
  )
  const args = { query: "useEffect(", matchCase: false, language: ["TypeScript"] }
  const result = await remoteCall("grep_app", "searchGitHub", args, options)
  assert.deepEqual(result, { content: [{ type: "text", text }], isError: false })
  assert.deepEqual(
    calls.map((c) => c.body?.method),
    ["initialize", "notifications/initialized", "tools/call", undefined],
  )
  assert.equal(calls.at(-1).settings.method, "DELETE")
  assert.equal(calls[0].settings.headers["mcp-session-id"], undefined)
  assert.deepEqual(calls[2].body.params, { name: "searchGitHub", arguments: args })
  for (const { url, settings } of calls) {
    assert.equal(url, "https://mcp.grep.app")
    assert.equal(settings.redirect, "error")
    assert.equal(settings.credentials, "omit")
    assert.equal(settings.headers.authorization, undefined)
  }
  for (const { settings } of calls.slice(1)) {
    assert.equal(settings.headers["mcp-session-id"], "abc")
    assert.equal(settings.headers["mcp-protocol-version"], "2025-06-18")
  }
  assert.doesNotMatch(JSON.stringify(calls), /never-send-this|example-key|threadId/)
})
test("Context7 uses optional bearer authentication only and returns service errors without echoing the key", async () => {
  for (const key of [undefined, "<YOUR_API_KEY>", " your-api-key ", "real-test-key"]) {
    const { calls, options } = service(
      () =>
        Response.json({
          jsonrpc: "2.0",
          id: 2,
          result: { content: [{ type: "text", text: "error real-test-key" }], isError: true },
        }),
      key,
    )
    const result = await remoteCall(
      "context7",
      "resolve-library-id",
      { query: "test", libraryName: "test" },
      options,
    )
    assert.equal(result.isError, true)
    const hasKey = key === "real-test-key"
    if (hasKey) assert.doesNotMatch(result.content[0].text, /real-test-key/)
    for (const { url, settings } of calls) {
      assert.equal(url, "https://mcp.context7.com/mcp")
      assert.equal(settings.headers.authorization, hasKey ? "Bearer real-test-key" : undefined)
      assert.doesNotMatch(settings.body ?? "", /real-test-key|never-send-this/)
    }
  }
})
test("remote calls reject malformed or oversized replies, unrelated ids and transport failures", async () => {
  const content = [{ type: "text", text: "success" }]
  for (const [reply, reason] of [
    [
      () => Response.json({ id: 2, jsonrpc: "2.0", result: { content, isError: "true" } }),
      /Invalid MCP error/,
    ],
    [
      () =>
        Response.json({
          id: 2,
          jsonrpc: "2.0",
          result: { content: [...content, { type: "text", text: 42 }] },
        }),
      /Invalid MCP result/,
    ],
    [() => Response.json({ id: 2, jsonrpc: "2.0", result: { content }, error: false }), /rejected tools/],
    [
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error("private"))
            },
          }),
          { headers: { "content-type": "application/json" } },
        ),
      /^Error: MCP response stream failed$/,
    ],
    [() => Response.json({ id: 9, jsonrpc: "2.0", result: {} }), /Unexpected/],
    [() => Response.json({ id: 2, jsonrpc: "2.0", error: { message: "private" } }), /rejected tools/],
    [() => new Response("bad", { headers: { "content-type": "application/json" } }), /Invalid JSON/],
    [() => new Response("rate limit", { status: 429 }), /HTTP 429/],
    [() => new Response("abc"), /Unsupported/],
    [
      () =>
        new Response("x".repeat(4 * 1024 * 1024 + 1), { headers: { "content-type": "application/json" } }),
      /too large/,
    ],
    [
      () => {
        throw new Error("private")
      },
      /connection failed/,
    ],
  ]) {
    const { calls, options } = service(reply)
    await assert.rejects(
      remoteCall("context7", "query-docs", { query: "test", libraryId: "/repo" }, options),
      reason,
    )
    assert.equal(calls.at(-1).settings.method, "DELETE")
  }
  assert.equal(remotes.size, 2)
})

test("remote catalog drift and a stalled stream are errors, while fresh local replies still work", async () => {
  const rpc = (result) => Response.json({ id: 2, jsonrpc: "2.0", result })
  await assert.rejects(
    liveCatalog("context7", service(() => rpc({ tools: [{ name: "new" }] })).options),
    /Invalid MCP catalog/,
  )
  const call = (options) =>
    remoteCall("context7", "query-docs", { query: "test", libraryId: "/repo" }, options)
  const controller = new AbortController()
  const stopped = service(
    () =>
      new Response(
        new ReadableStream({
          start() {
            setImmediate(() => controller.abort())
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
  )
  await assert.rejects(call({ ...stopped.options, signal: controller.signal }), /cancelled/)
  assert.equal(stopped.calls.at(-1).settings.method, "DELETE")
  const result = await call(service(() => rpc({ content: [{ type: "text", text: "docs" }] })).options)
  assert.equal(result.content[0].text, "docs")
})

test("AST scope, validation and planning errors occur before binary lookup", async (t) => {
  const { ctx, root, fire, data, put, read } = project(t)
  const old = read()
  let calls = 0
  const runner = () => {
    calls++
    throw Error("unavailable")
  }
  symlinkSync(root, join(root, "link"), "dir")
  put("rules.yml", scan.inlineRules)
  for (const [name, args] of [
    ["other", query],
    ["rewrite", { ...rewrite, apply: "true" }],
    ["search", { ...query, extra: true }],
    ["search", { ...query, paths: [".."] }],
    ["search", { ...query, workdir: "../" }],
    ["search", { ...query, paths: ["link"] }],
    ["search", { ...query, followSymlinks: true }],
    ["scan", { ...scan, ruleFile: "rules.yml" }],
    ["scan", { paths: ["src"], ruleFile: "../bad.yml" }],
  ]) {
    const result = await ast(ctx, name, args, undefined, runner)
    assert.equal(result.error.code, "INVALID_ARGUMENT")
  }
  fire("UserPromptSubmit", { prompt: "ulw-plan this change" })
  const denied = await ast(
    sessionContext(data, ctx.session),
    "rewrite",
    { ...rewrite, apply: true },
    undefined,
    runner,
  )
  assert.match(denied.error.message, /planning/)
  const guard = fire("PreToolUse", {
    tool_name: "mcp___ast_grep__scan",
    tool_input: { ...scan, apply: true },
  })
  assert.equal(guard.hookSpecificOutput.permissionDecision, "deny")
  assert.equal(calls, 0)
  assert.equal((await ast(ctx, "search", query, undefined, runner)).error.code, "BINARY_NOT_FOUND")
  assert.equal(read(), old)
})

test("PATH lookup skips workspace binaries and aliases to them before even invoking --version", {
  skip: process.platform === "win32",
}, (t) => {
  const { root, put, home } = fixture(t)
  const marker = join(root, "started")
  put("bin/ast-grep", "#!/bin/sh\n: > '" + marker + "'\necho 'ast-grep 1.0.0'\n")
  const file = join(root, "bin/ast-grep")
  chmodSync(file, 0o700)
  symlinkSync(file, join(home, "ast-grep"))
  for (const PATH of [join(root, "bin"), home]) {
    assert.throws(() => binary({ PATH, XDG_CACHE_HOME: home }, root), /Install ast-grep/)
  }
  assert.equal(existsSync(marker), false)
})

let installed
try {
  installed = binary()
} catch {
  /* Real execution needs a host binary. */
}
const optional = { skip: installed ? false : "Install ast-grep to exercise the local executable" }
test(
  "real search, rewrite and scan produce Native match ranges and explicit two-pass changes",
  optional,
  async (t) => {
    const { ctx, read, put, state } = project(t)
    const old = read()
    put("sgconfig.yml", "this: [is intentionally invalid")
    const result = await ast(ctx, "search", query)
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.counts.returnedMatches, 2)
    assert.equal(result.matches[0].path, "src/test file.js")
    assert.equal(result.matches[0].metavariables.single.X, "41")
    assert.deepEqual(result.matches[0].range.start, { line: 1, column: 0, byteOffset: 0 })
    assert.equal((await ast(ctx, "rewrite", rewrite)).applied, false)
    assert.equal((await ast(ctx, "scan", scan)).matches[0].rule.ruleId, "change")
    assert.equal((await ast(ctx, "rewrite", { ...rewrite, rewrite: "next($UNKNOWN)" })).ok, false)
    for (const [tool, params] of [
      ["rewrite", rewrite],
      ["scan", scan],
    ]) {
      const truncated = await ast(ctx, tool, { ...params, apply: true, maxMatches: 1 })
      assert.equal(truncated.error?.code, "PREVIEW_TRUNCATED", JSON.stringify(truncated))
    }
    assert.equal(read(), old)
    assert.equal(state().timeline?.edits.length ?? 0, 0)
    const edited = await ast(ctx, "rewrite", { ...rewrite, apply: true })
    assert.equal(edited.applied, true, JSON.stringify(edited))
    assert.equal(read(), old.replaceAll("oldName", "newName"))
    assert.equal(state().timeline.edits.length, 1)
    put("rules.yml", scan.inlineRules.replace("oldName", "newName"))
    const scanned = await ast(ctx, "scan", {
      paths: ["."],
      ruleFile: "../rules.yml",
      workdir: "src",
      apply: true,
    })
    assert.equal(scanned.applied, true, JSON.stringify(scanned))
    assert.equal(read(), old.replaceAll("oldName", "nextName"))
    assert.equal(state().timeline.edits.length, 2)
  },
)
test(
  "AST ignores new files outside preview, rejects linked writes, protected paths, stale turns and cancellation",
  optional,
  async (t) => {
    const { root, ctx, fire, read, put } = project(t)
    const old = read()
    put("excluded.js", old)
    const result = await ast(ctx, "rewrite", {
      ...rewrite,
      paths: ["."],
      globs: ["src/**/*.js"],
      apply: true,
    })
    assert.equal(result.applied, true, JSON.stringify(result))
    assert.equal(readFileSync(join(root, "excluded.js"), "utf8"), old)
    put(".codex/config.js", old)
    const apply = (path) => ast(ctx, "rewrite", { ...rewrite, paths: [path], apply: true })
    assert.match((await apply(".codex/config.js")).error.message, /control files/)
    linkSync(join(root, "excluded.js"), join(root, "duplicate.js"))
    assert.match((await apply("duplicate.js")).error.message, /hard links/)
    fire("UserPromptSubmit", { turn_id: "another", prompt: "ulw new task" })
    put("new.js", old)
    assert.match((await apply("new.js")).error.message, /Thread changed/)
    assert.equal(readFileSync(join(root, "new.js"), "utf8"), old)
    assert.equal((await ast(ctx, "search", query, AbortSignal.abort())).error.code, "ABORTED")
  },
)

test("AST cancellation, timeout, malformed records and a lying second pass cannot write", {
  skip: process.platform === "win32",
}, async (t) => {
  const f = project(t)
  const old = f.read()
  const file = join(f.home, "ast-grep")
  const run = async (script, name, args, signal) => {
    write(f.home, "ast-grep", "#!" + process.execPath + "\n" + script)
    chmodSync(file, 0o700)
    return ast(f.ctx, name, args, signal, () => file)
  }
  const stalled = "setInterval(()=>{},1000)"
  const timed = await run(stalled, "search", { ...query, timeoutMs: 1000 })
  assert.equal(timed.error.code, "TIMEOUT")
  const controller = new AbortController()
  const running = run(stalled, "scan", scan, controller.signal)
  controller.abort()
  assert.equal((await running).error.code, "ABORTED")
  assert.equal((await run('console.log("not JSON")', "search", query)).error.code, "OUTPUT_PARSE_FAILED")
  const record = {
    text: "oldName(41)",
    file: "src/test file.js",
    replacement: "newName(41)",
    replacementOffsets: { start: 0, end: 11 },
    range: { byteOffset: { start: 0, end: 11 }, start: { line: 0, column: 0 }, end: { line: 0, column: 11 } },
  }
  const liar =
    'if(!process.argv.includes("--update-all"))console.log(' + JSON.stringify(JSON.stringify(record)) + ")"
  const result = await run(liar, "rewrite", { ...rewrite, apply: true })
  assert.match(result.error.message, /differs from preview/)
  write(f.data, interruptFile(f.state()), "")
  assert.match((await run(liar, "rewrite", { ...rewrite, apply: true })).error.message, /interrupted/)
  assert.equal(f.read(), old)
  assert.equal(f.state().timeline?.edits.length ?? 0, 0)
})

for (const [name, args] of [
  ["rewrite", rewrite],
  ["scan", scan],
]) {
  test("stdio " + name + " binds preview to contents, options and file mode", optional, (t) => {
    const f = project(t)
    const source = join(f.root, "src/test file.js")
    const old = f.read()
    const invoke = (extra = {}) => {
      const [reply] = stdio(
        f,
        "_ast_grep",
        [
          message(1, "tools/call", {
            name,
            arguments: { ...args, ...extra },
            _meta: { threadId: f.ctx.session },
          }),
        ],
        { OH_MY_CODEX_AST_GREP_SG_PATH: installed, TMPDIR: f.temp },
      )
      return JSON.parse(reply.result.content[0].text)
    }
    const { revision } = invoke()
    assert.ok(revision)
    const apply = { apply: true, revision }
    const changed =
      name === "scan"
        ? { inlineRules: scan.inlineRules.replace("nextName", "other") }
        : { rewrite: "other($X)" }
    assert.match(invoke({ ...apply, ...changed }).error.message, /stale/i)
    f.put("src/test file.js", old + "// new change\n")
    assert.match(invoke(apply).error.message, /stale/i)
    assert.equal(f.read(), old + "// new change\n")
    f.put("src/test file.js", old)
    f.fire("UserPromptSubmit", { prompt: "Review before making another change." })
    assert.match(invoke(apply).error.message, /stale/i)
    const mask = process.umask(0o077)
    try {
      if (process.platform !== "win32") {
        chmodSync(source, 0o755)
        assert.match(invoke(apply).error.message, /stale/i)
      }
      assert.equal(f.read(), old)
      const result = invoke({ apply: true, revision: invoke().revision })
      assert.equal(result.applied, true, JSON.stringify(result))
      assert.equal(f.read(), old.replaceAll("oldName", name === "scan" ? "nextName" : "newName"))
      if (process.platform !== "win32") assert.equal(statSync(source).mode & 0o777, 0o755)
    } finally {
      process.umask(mask)
    }
  })
}

test("concurrent AST approvals cannot overwrite a newer result", optional, async (t) => {
  const f = project(t)
  const old = f.read()
  const apply = async (args) => {
    const { revision } = await ast(f.ctx, "rewrite", args)
    assert.ok(revision)
    return { ...args, apply: true, revision }
  }
  const first = await apply(rewrite)
  const second = await apply({ ...rewrite, rewrite: "other($X)" })
  const results = await Promise.all([first, second].map((args) => ast(f.ctx, "rewrite", args)))
  const winner = results.findIndex((result) => result.applied)
  assert.ok(winner >= 0)
  assert.match(results[1 - winner].error.message, /stale|changed/i)
  assert.equal(f.read(), old.replaceAll("oldName", winner === 0 ? "newName" : "other"))
  assert.equal(f.state().timeline.edits.length, 1)
})
