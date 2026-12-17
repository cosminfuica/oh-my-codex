import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { join } from "node:path"
import test from "node:test"
import { write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { fixture, plugin } from "./fixture.mjs"

const script = join(plugin, "skills/git/scripts/attribution.mjs")
const identity = "Renée O'Neil <renee+git@example.test>"
const trailer = "Co-authored-by: " + identity
const add = ["--add-co-author", identity]
const verify = ["--verify-co-author", identity]

function project(t) {
  const f = fixture(t)
  const env = {
    PATH: process.env.PATH,
    HOME: f.home,
    CODEX_HOME: f.data,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "trailer.extra.cmd",
    GIT_CONFIG_VALUE_0: "echo unexpected",
    GIT_CONFIG_KEY_1: "trailer.Thanks.key",
    GIT_CONFIG_VALUE_1: "Co-authored-by: ",
  }
  execFileSync("git", ["init", "-q"], { cwd: f.root, env })
  function run(args, input, failure, cwd = f.root) {
    const result = spawnSync(process.execPath, [script, ...args], { cwd, env, input, encoding: "utf8" })
    assert.equal(result.status, failure ? 1 : 0, result.stderr)
    if (failure) {
      assert.match(result.stderr, failure)
      assert.equal(result.stdout, "")
    } else assert.equal(result.stderr, "")
    return result.stdout
  }
  return { ...f, run }
}

test("co-author preview preserves message bytes, other trailers and line endings on repeated runs", (t) => {
  const { run } = project(t)
  const body = "Subject  \r\n\r\nA body.\r\n\r\nReviewed-by:  Sam  \r\nco-authored-by: Lee <l@example.test>"
  for (const [message, candidate] of [
    ["Subject", "Subject\n\n" + trailer],
    ["Subject\n", "Subject\n\n" + trailer + "\n"],
    [body + "\r\n\r\n", body + "\r\n" + trailer + "\r\n\r\n"],
  ]) {
    assert.equal(run(add, message), candidate)
    assert.equal(run(add, candidate), candidate)
    assert.equal(run(verify, candidate), "")
  }
})

test("verification reads Git trailers only and rejects duplicate or conflicting credit", (t) => {
  const { run } = project(t)
  const message = "Subject\n\n" + trailer
  const variant = message.replace("Co-authored-by:", "CO-AUTHORED-BY:  ")
  assert.equal(run(add, variant), variant)
  run(verify, message.replace("Co-authored-by:", "Thanks:"), /Missing/)
  run(verify, message + "\n\nBody text", /Missing/)
  run(verify, message.replace("renee+", "other+"), /Missing/)
  for (const args of [add, verify]) {
    run(args, message + "\n" + trailer, /duplicate/)
    run(args, message.replace("Renée", "Other"), /conflicting/)
  }
})

test("co-author credit requires an explicit operation, one selected identity and a plain message", (t) => {
  const { run } = project(t)
  for (const args of [[], [identity], [add[0]], [...add, identity]]) run(args, "Subject", /Usage/)
  for (const bad of ["<a@b>", "Name", "Name <bad>", identity + " <other@x>", "\n", "\r", "\u2028"]) {
    const value = bad.trim() ? bad : "Fake" + bad + "Signed-off-by: " + identity
    run([add[0], value], "Subject", /single-line/)
  }
  for (const input of ["", " \n", "Subject\0", "Subject\r\n\nBody", Buffer.of(255)]) {
    run(add, input, /message|utf-8/i)
  }
})

test("attribution respects layered settings even below the worktree root and fails closed on bad input", (t) => {
  const { run, put, root, data } = project(t)
  put("sub/file", "")
  const settings = ".oh-my-codex/settings.jsonc"
  const disabled = { oh_my_codex: { attribution: false } }
  for (const value of [disabled, "{", { oh_my_codex: { attribution: "false" } }]) {
    put(settings, value)
    run(add, "Subject", /disabled or invalid/, join(root, "sub"))
  }
  put(settings, '{"oh_my_codex":{"attribution":true,}}')
  write(data, "oh-my-codex/settings.json", { "[codex]": disabled })
  run(add, "Subject", /disabled or invalid/)
  run(verify, "Subject\n\n" + trailer, /disabled or invalid/)
})
