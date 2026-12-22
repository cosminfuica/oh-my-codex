import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, renameSync } from "node:fs"
import { delimiter, join } from "node:path"
import { write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { desktop, model, reader } from "./worker-fixture.mjs"
import { project, lesson } from "./memory-fixture.mjs"

test("a broken personal policy withholds pinned notes at startup and blocks explicit reads", (t) => {
  const f = project(t)
  f.memory("remember", { ...lesson, pinned: true })
  for (const policy of [
    "{broken",
    { memory: [] },
    { memory: { enabled: "false" } },
    { memory: { learning: "disabled" } },
    { memory: { auto_identity: ["git"] } },
    { memory: { agents: { explore: { recall: "off" } } } },
    { "[codex]": { memory: { recall: { enabled: 0 } } } },
    { oh_my_codex: { recall: "false" } },
  ]) {
    write(f.home, ".codex/oh-my-codex/settings.jsonc", policy)
    const startup = f.fire("SessionStart", { source: "startup" })
    assert.doesNotMatch(JSON.stringify(startup), /session nonce/)
    assert.throws(() => f.memory("read", { key: lesson.key }, f.bound()), /disabled|settings/i)
  }
  f.configure({ recall: false })
  assert.equal(f.memory("read", { key: lesson.key }, f.bound()).text, lesson.text)
})

test("path mode isolates replacement clones and restores the original notes and queue", (t) => {
  const f = project(t)
  const init = () => execFileSync("git", ["init", "--template=", "-q"], { cwd: f.root, timeout: 5000 })
  const marker = join(f.root, ".git")
  init()
  f.memory("remember", lesson)
  const { pending } = f.memory("remember", { ...lesson, text: "Recheck the rotation schedule." })
  assert.ok(pending)
  renameSync(marker, join(f.temp, "original"))
  init()
  assert.deepEqual(f.memory("list").keys, [])
  assert.deepEqual(f.memory("review").pending, [])
  assert.doesNotMatch(f.prompt("authentication"), /session nonce/)
  f.memory("remember", { key: "replacement", text: "New checkout." })
  renameSync(marker, join(f.temp, "replacement"))
  renameSync(join(f.temp, "original"), marker)
  assert.deepEqual(f.memory("list").keys, [lesson.key])
  assert.equal(f.memory("review").pending[0].id, pending)
})

test("the project cannot provide the Git executable for memory", (t) => {
  const f = project(t)
  f.put("git", '#!/bin/sh\ntouch "$0.ran"\nexit 0\n')
  chmodSync(join(f.root, "git"), 0o755)
  const path = process.env.PATH
  process.env.PATH = f.root + delimiter + path
  try {
    f.memory("remember", lesson)
    assert.equal(existsSync(join(f.root, "git.ran")), false)
    assert.equal(f.memory("read", { key: lesson.key }).text, lesson.text)
  } finally {
    process.env.PATH = path
  }
})

test("Git reporting success without a revision cannot make a committed store look empty", (t) => {
  const f = project(t)
  f.memory("remember", lesson)
  write(f.home, "git", "#!/bin/sh\nexit 0\n")
  chmodSync(join(f.home, "git"), 0o755)
  const path = process.env.PATH
  process.env.PATH = f.home + delimiter + path
  try {
    assert.throws(() => f.memory("list"), /Git|revision/i)
  } finally {
    process.env.PATH = path
  }
  assert.deepEqual(f.memory("list").keys, [lesson.key])
})

function revokeDuringGit(f, command, run) {
  const path = process.env.PATH
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim()
  write(
    f.home,
    "git",
    `#!/bin/sh
case " $* " in
  *" ${command} "*) echo '{"memory":false}' > "\${0%/*}/.codex/oh-my-codex/settings.jsonc" ;;
esac
exec "${real}" "$@"
`,
  )
  chmodSync(join(f.home, "git"), 0o755)
  process.env.PATH = f.home + delimiter + path
  try {
    return run()
  } finally {
    process.env.PATH = path
  }
}

test("revoking a profile during a slow write keeps the previous revision active", (t) => {
  const f = project(t)
  f.prompt("Remember the release convention")
  const { head } = f.memory("remember", lesson)
  const update = () => f.memory("remember", { key: "release", text: "Verify bundles first." }, f.bound())
  assert.throws(() => revokeDuringGit(f, "commit-tree", update), /policy|disabled|settings|changed/i)
  f.configure({})
  assert.equal(f.memory("list").head, head)
})

for (const audience of ["lead", "worker"]) {
  test("revoking a profile while reading notes withholds the " + audience + " excerpt", (t) => {
    const f = project(t, { worker_recall: true }, desktop)
    f.memory("remember", { ...lesson, workers: ["explore"] })
    assert.match(f.prompt("Inspect login"), /session nonce/)
    if (audience === "worker") f.post(f.pre(reader))
    const message = revokeDuringGit(f, "cat-file", () =>
      audience === "worker" ? f.start(reader, "late") : f.prompt("Inspect login"),
    )
    assert.doesNotMatch(message, /session nonce/)
    assert.throws(() => f.memory("list"), /disabled/)
  })
}

test("a private turn stays private through steering, compact and cached calls", (t) => {
  const f = project(t)
  f.memory("remember", { ...lesson, pinned: true })
  assert.match(f.prompt("Inspect login"), /session nonce/)
  const old = f.bound()
  assert.doesNotMatch(f.prompt("Do not consult project memory."), /session nonce/)
  assert.doesNotMatch(f.prompt("Also check login"), /session nonce/)
  assert.doesNotMatch(JSON.stringify(f.fire("SessionStart", { source: "compact" })), /session nonce/)
  assert.throws(() => f.memory("read", { key: lesson.key }, old), /disabled/i)
  assert.match(f.prompt("Inspect login", "new"), /session nonce/)
  assert.throws(() => f.memory("read", { key: lesson.key }, old), /turn|changed/i)
})

test("a current lead memory request survives compaction but cannot act after same-turn steering", (t) => {
  const f = project(t)
  f.prompt("Remember the login rule")
  const prior = f.bound()
  f.fire("SessionStart", { source: "compact" })
  assert.equal(f.memory("remember", lesson, prior).changed, true)
  f.prompt("Explain the shipping calculation instead")
  const key = lesson.key
  for (const [action, args] of [
    ["read", { key }],
    ["forget", { key }],
    ["remember", { ...lesson, key: "superseded" }],
  ]) {
    assert.throws(() => f.memory(action, args, prior), /changed/)
  }
  assert.equal(f.memory("read", { key }, f.bound()).text, lesson.text)
  assert.deepEqual(
    f.memory("list", {}, f.bound()).catalog.map((note) => note.key),
    [key],
  )
})

test("a denial on startup withholds pinned notes from the lead", (t) => {
  const f = project(t)
  f.memory("remember", { ...lesson, pinned: true })
  for (const denied of [false, true]) {
    const result = f.fire("SessionStart", { source: "startup", denied })
    assert.equal(JSON.stringify(result).includes(lesson.text), !denied)
  }
})

test("a denial on startup withholds pinned notes from a named worker", (t) => {
  for (const denied of [false, true]) {
    const f = project(t, { worker_recall: true }, desktop)
    f.memory("remember", { ...lesson, workers: ["explore"], pinned: true })
    f.prompt("Inspect login")
    f.post(f.pre(reader))
    const file = ".codex/sessions/rollout-observer.jsonl"
    const payload = {
      id: "observer",
      session_id: f.ctx.session,
      parent_thread_id: f.ctx.session,
      agent_path: "/root/" + reader,
    }
    write(f.home, file, JSON.stringify({ type: "session_meta", payload }) + "\n")
    const worker = f.fire("SubagentStart", {
      agent_id: payload.id,
      agent_type: "default",
      model,
      transcript_path: join(f.home, file),
      denied,
    })
    assert.equal(JSON.stringify(worker).includes(lesson.text), !denied)
  }
})

for (const reason of ["host denial", "turn change", "same-turn steering", "unidentified startup"]) {
  test("withhold worker excerpts after " + reason, (t) => {
    const f = project(t, { worker_recall: true }, desktop)
    f.memory("remember", { ...lesson, workers: ["explore"], pinned: true })
    f.prompt("Inspect login")
    f.post(f.pre(reader))
    if (reason === "turn change") f.prompt("Inspect another topic", "new")
    if (reason === "same-turn steering") f.prompt("Investigate the shipping rate instead")
    if (reason === "host denial") {
      f.stop({ denied: true })
      assert.doesNotMatch(JSON.stringify(f.fire("SessionStart", { source: "compact" })), /session nonce/)
    }
    const result =
      reason === "unidentified startup"
        ? JSON.stringify(
            f.fire("SubagentStart", { agent_id: "unknown", agent_type: "default", model: "gpt-6.3-astra" }),
          )
        : f.start(reader, "late")
    assert.doesNotMatch(result, /session nonce/)
  })
}

test("Native reflection, search and per-agent recall opt-outs apply even to tagged notes", (t) => {
  const f = project(t, { learning: "auto", worker_recall: true }, desktop)
  f.memory("remember", { ...lesson, workers: ["*"] })
  f.put(".oh-my-codex/settings.jsonc", {
    memory: {
      reflection: { enabled: false },
      search: { enabled: false },
      agents: { explore: { recall: { enabled: false } } },
    },
  })
  assert.equal(f.memory("status").learning, "manual")
  assert.throws(() => f.memory("search", { query: "login" }), /search.*disabled/i)
  assert.match(f.prompt("authentication"), /session nonce/)
  f.pre(reader)
  assert.doesNotMatch(f.start(reader, "worker-70"), /session nonce/)
  f.editFile()
  f.verify()
  assert.deepEqual(f.stop(), {})
  f.put(".oh-my-codex/settings.jsonc", {})
  f.configure({ worker_recall: true })
  const name = "omo_explore__quick__round"
  f.pre(name)
  f.configure({ worker_recall: true, agents: { explore: { enabled: false } } })
  assert.doesNotMatch(f.start(name, "worker-71"), /session nonce/)
})

test("a project may reduce learning to review and cannot reinstate personal opt-outs", (t) => {
  const f = project(t, { learning: "auto" })
  f.put(".oh-my-codex/settings.jsonc", { memory: { reflection: { merge: "integration" } } })
  assert.equal(f.memory("status").learning, "review")
  write(f.home, join(".codex", "oh-my-codex", "settings.jsonc"), {
    memory: { learning: "auto", reflection: { enabled: false } },
    "[codex]": { memory: { learning: "auto" } },
  })
  f.put(".oh-my-codex/settings.jsonc", {
    memory: { worker_recall: true, auto_identity: "git", reflection: { enabled: true } },
  })
  const status = f.memory("status")
  assert.equal(status.learning, "manual")
  assert.equal(status.workerRecall, false)
  assert.equal(status.autoIdentity, "path")
})

test("source removal needs review and a direct decision gives the lead an exact tool instruction", (t) => {
  const f = project(t)
  f.put("run.js", "export const x=1")
  f.memory("remember", { ...lesson, sources: ["run.js"] })
  const changed = f.memory("remember", lesson)
  assert.ok(changed.pending)
  assert.ok(f.memory("read", { key: lesson.key }).sources.length)
  const text = f.prompt("approve memory " + changed.pending)
  assert.match(text, /omo_memory/)
  assert.ok(text.includes(changed.pending) && text.includes("accept"))
  assert.ok(f.memory("accept", { id: changed.pending }, f.bound()).changed)
  assert.deepEqual(f.memory("read", { key: lesson.key }).sources, [])
})

test("rejected raw logs, credentials and quoted private material cannot enter automatic or pending notes", (t) => {
  const f = project(t, { learning: "auto" })
  const prompt = "Investigate the unexpected behavior in the disposable login fixture."
  f.prompt(prompt)
  f.editFile()
  f.verify()
  for (const text of [
    prompt,
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "npm_abcdefghijklmnopqrstuvwxyz1234567890",
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signed_key_555",
    "Authorization: Basic VXNlcjpwYXNzd29yZA==",
    "ℹ tests 3",
    "tool output: npm test has passed",
  ]) {
    assert.throws(
      () => f.memory("reflect", { ...lesson, text }, f.bound()),
      /credentials|prompt|logs|transcript/i,
    )
  }
  assert.equal(f.memory("status").pending, 0)
  assert.equal(f.memory("status").active, 0)
})

test("batch review of stale, unrelated and related notes does not change active commits", (t) => {
  const f = project(t)
  f.memory("remember", { key: "verify", text: "Use pnpm for repository checks." })
  f.memory("remember", { key: "verify-old", text: "Use npm for repository checks." })
  f.memory("remember", lesson)
  const head = f.memory("list").head
  assert.deepEqual(
    f.memory("audit").related.map((pair) => new Set(pair)),
    [new Set(["verify", "verify-old"])],
  )
  assert.equal(f.memory("list").head, head)
})
