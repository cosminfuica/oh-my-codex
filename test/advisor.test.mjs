import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, symlinkSync } from "node:fs"
import { delimiter, join } from "node:path"
import { fixture, plugin } from "./fixture.mjs"
import { json } from "../plugins/oh-my-codex/lib/storage.mjs"
import { shouldProposeRefresh } from "../plugins/oh-my-codex/lib/native/init-deep-advisor/decisions.mjs"

function checkout(t) {
  const f = fixture(t)
  const opts = {
    cwd: f.root,
    encoding: "utf8",
    env: { ...process.env, HOME: f.home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  }
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=local@example.test", ...args], opts).trim()
  git("init", "--quiet")
  const commit = () => {
    git("add", ".")
    git("commit", "--quiet", "-m", "fixture")
  }
  function advice(fields) {
    return (
      f.fire("SessionStart", { source: "startup", ...fields }).hookSpecificOutput?.additionalContext ?? ""
    )
  }
  const snapshot = () =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [join(plugin, "skills/init-deep/scripts/inventory.mjs"), "--snapshot", "local"],
        opts,
      ),
    )
  return { ...f, git, commit, advice, snapshot }
}

test("advisor reports uncovered directories at the native threshold once and only to a lead", (t) => {
  const f = checkout(t)
  for (let i = 0; i < 8; i++) f.put("src/" + i + ".js", "export {}")
  f.put("pkg/test/a.py", "x = 0\n".repeat(501))
  f.put("pkg/AGENTS.md", "# Guide")
  f.put("vendor/b.py", "y = 0\n".repeat(501))
  f.commit()
  assert.equal(f.advice({ agent_id: "worker" }), "")
  assert.equal(f.advice({ source: "compact" }), "")
  assert.match(f.advice(), /1 of 2 substantial/)
  assert.equal(f.advice({ session_id: "second" }), "")
  assert.equal(f.git("status", "--porcelain"), "")
  assert.equal(existsSync(join(f.root, ".oh-my-codex")), false)
})

test("advisor honors parent guidance, cooldown options and inaccessible sources", (t) => {
  const f = checkout(t)
  f.put("src/a.ts", "x\n".repeat(501))
  f.commit()
  f.put("AGENTS.md", "# Root")
  assert.equal(f.advice(), "")
  const g = checkout(t)
  g.put("src/a.ts", "x\n".repeat(501))
  g.put(".oh-my-codex/settings.json", { "[codex]": { oh_my_codex: { advisor: false } } })
  g.commit()
  assert.equal(g.advice(), "")
  const h = checkout(t)
  symlinkSync(h.home, join(h.root, "src.js"))
  h.put("lib/a.ts", "x\n".repeat(501))
  symlinkSync(h.home, join(h.root, "lib/b.ts"))
  h.commit()
  assert.equal(h.advice(), "")
})

test("startup advice never runs a checkout's Git executable", (t) => {
  const f = checkout(t)
  f.put("lib/main.js", "export {}\n".repeat(501))
  f.commit()
  f.put("git", "#!/bin/sh\ntouch unexpected\nexit 0\n")
  chmodSync(join(f.root, "git"), 0o755)
  const path = process.env.PATH
  process.env.PATH = f.root + delimiter + path
  try {
    assert.match(f.advice(), /1 of 1 substantial/)
    assert.ok(!existsSync(join(f.root, "unexpected")))
  } finally {
    process.env.PATH = path
  }
})

test("inventory writes a native snapshot and committed churn triggers a refresh", (t) => {
  const f = checkout(t)
  f.put("lib/example.py", "pass\n".repeat(80))
  f.commit()
  const capture = f.snapshot()
  assert.equal(capture.loc, 80)
  assert.equal(capture.commitSha, f.git("rev-parse", "HEAD"))
  assert.equal(f.advice(), "")
  f.put("AGENTS.md", "doc\n".repeat(100))
  f.commit()
  assert.equal(f.advice(), "")
  f.put("lib/example.py", "pass\n".repeat(60))
  f.commit()
  assert.match(f.advice(), /changed substantially/)
  assert.equal(json(f.root, ".oh-my-codex/init-deep.json").commitSha, capture.commitSha)
})

test("old, malformed and missing-object snapshots suggest review without running untrusted Git args", (t) => {
  for (const { update, expected } of [
    { update: { timestamp: 0 }, expected: /90 days/ },
    { update: { commitSha: "--help" }, expected: /invalid/ },
    { update: { commitSha: "1".repeat(40) }, expected: /invalid/ },
  ]) {
    const f = checkout(t)
    f.put("a.py", "pass\n")
    f.commit()
    f.snapshot()
    f.put(".oh-my-codex/init-deep.json", { ...json(f.root, ".oh-my-codex/init-deep.json"), ...update })
    assert.match(f.advice(), expected)
  }
  const metrics = { kind: "valid", commitsSince: 30, touchedRatio: 0.15, daysSince: 0, churnLocRatio: 0 }
  assert.equal(shouldProposeRefresh(metrics, "new", null, 0), true)
  assert.equal(shouldProposeRefresh({ ...metrics, commitsSince: 29 }, "new", null, 0), false)
  assert.equal(shouldProposeRefresh(metrics, "new", "new", 0), false)
  assert.equal(shouldProposeRefresh(metrics, "new", null, Date.now() + 10_000), false)
})
