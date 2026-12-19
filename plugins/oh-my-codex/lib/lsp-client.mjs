import { spawn } from "node:child_process"
import { setTimeout as delay } from "node:timers/promises"
import { check } from "./storage.mjs"

// JSON-RPC over one language server's stdio, from start to a confirmed exit.
export function connect(root, [command, ...args], signal, env) {
  const child = spawn(command, args, { cwd: root, env, signal, stdio: ["pipe", "pipe", "pipe"] })
  let buffer = Buffer.alloc(0),
    serial = 0,
    closed,
    stderr = ""
  const pending = new Map(),
    diagnostics = new Map()
  function finish(error) {
    closed = error
    for (const { reject } of pending.values()) reject(error)
    pending.clear()
  }
  child.on("error", finish)
  child.stdin.on("error", finish)
  child.stdout.on("error", finish)
  child.stderr.on("error", finish)
  child.stderr.on("data", (data) => {
    stderr = (stderr + data.toString()).slice(-800)
  })
  child.once("exit", (code) => finish(new Error(`${command} exited (${code}) ${stderr}`)))
  function send(obj) {
    if (closed) throw closed
    // A project-wide push for another file may have arrived before its own didOpen.
    if (obj.method === "textDocument/didOpen") diagnostics.delete(obj.params.textDocument.uri)
    const body = JSON.stringify({ jsonrpc: "2.0", ...obj })
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
  }
  function receive({ jsonrpc, id, method, params, error, result }) {
    check(jsonrpc === "2.0", "Invalid LSP response version")
    if (method === "textDocument/publishDiagnostics") {
      diagnostics.set(params.uri, { at: Date.now(), items: params.diagnostics })
    } else if (method && id !== undefined) {
      // No server-initiated writes or command execution.
      if (method === "workspace/applyEdit") send({ id, result: { applied: false } })
      else if (method === "workspace/configuration") send({ id, result: params.items.map(() => null) })
      else if (
        [
          "client/registerCapability",
          "client/unregisterCapability",
          "window/workDoneProgress/create",
        ].includes(method)
      ) {
        send({ id, result: null })
      } else send({ id, error: { code: -32_601, message: "Unsupported method" } })
    } else if (pending.has(id)) {
      check((error === undefined) !== (result === undefined), "Invalid LSP response")
      const pair = pending.get(id)
      pending.delete(id)
      if (error) pair.reject(new Error(error.message))
      else pair.resolve(result)
    }
  }
  child.stdout.on("data", (chunk) => {
    try {
      buffer = Buffer.concat([buffer, chunk])
      while (true) {
        const end = buffer.indexOf("\r\n\r\n")
        if (end < 0) {
          check(buffer.length < 65_536, "LSP header too large")
          return
        }
        const length = Number(
          buffer.toString("ascii", 0, end).match(/^Content-Length:[ \t]*(\d+)[ \t]*$/im)?.[1],
        )
        check(Number.isSafeInteger(length) && length <= 32 * 1024 * 1024, "Invalid LSP response size")
        if (buffer.length < end + 4 + length) return
        receive(JSON.parse(buffer.toString("utf8", end + 4, end + 4 + length)))
        buffer = buffer.subarray(end + 4 + length)
      }
    } catch (error) {
      finish(error)
    }
  })
  function request(method, params, timeout = 15_000) {
    const id = ++serial
    let timer
    return new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out waiting for ${method}`)), timeout)
      pending.set(id, { resolve, reject })
      send({ id, method, params })
    }).finally(() => {
      clearTimeout(timer)
      pending.delete(id)
    })
  }
  async function published(uri) {
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (closed) throw closed
      const value = diagnostics.get(uri)
      if (value && Date.now() - value.at >= 500) return value.items
      await delay(50)
    }
    throw new Error("No diagnostic report received. Run the project's compiler to verify this file.")
  }
  async function stop() {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
    // Transport errors (including AbortError) do not mean the child exited.
    const exited = new Promise((resolve) => {
      child.once("exit", resolve)
    })
    if (closed) child.kill()
    else {
      try {
        await request("shutdown", null, 1000)
        send({ method: "exit" })
      } catch {
        child.kill()
      }
    }
    child.stdin.end()
    const kill = setTimeout(() => child.kill("SIGKILL"), 1500)
    await exited
    clearTimeout(kill)
  }
  return { send, request, published, stop, command }
}
