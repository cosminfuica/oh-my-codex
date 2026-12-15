import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, renameSync, symlinkSync, unlinkSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { context, write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { project, lesson } from "./memory-fixture.mjs"

function linked(t) {
  const f = project(t, { auto_identity: "git" })
  const git = (root, ...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim()
  const main = join(f.root, ".git")
  const admin = join(main, "worktrees", "second")
  const folder = join(f.temp, "second")
  mkdirSync(folder)
  git(f.root, "init", "--template=", "--initial-branch=main")
  write(f.root, ".git/worktrees/second/commondir", "../..\n")
  write(admin, "HEAD", "ref: refs/heads/second\n")
  write(admin, "gitdir", join(folder, ".git") + "\n")
  write(folder, ".git", "gitdir: " + admin + "\n")
  assert.equal(resolve(folder, git(folder, "rev-parse", "--git-common-dir")), main)
  const other = context(folder, "two", f.data)
  const sibling = (action, opts) => f.memory(action, opts, other)
  return { ...f, main, admin, folder, sibling, other, git }
}

test("share only opted-in linked roots without touching run scope or importing their legacy path notes", (t) => {
  const f = linked(t)
  f.configure({ auto_identity: "path" })
  f.sibling("remember", { key: "local", text: "A prior private worktree detail." })
  f.memory("remember", lesson)
  assert.deepEqual(f.sibling("list").keys, ["local"])
  f.configure({ auto_identity: "git" })
  assert.deepEqual(f.sibling("list").keys, [lesson.key])
  assert.equal(f.sibling("status").legacyPathNotes, true)
  assert.deepEqual(f.sibling("list", { workspaceOnly: true }).keys, ["local"])
  assert.match(
    f.fire("UserPromptSubmit", { prompt: "authentication", cwd: f.folder, session_id: "two" })
      .hookSpecificOutput.additionalContext,
    /session nonce/,
  )
  f.sibling("remember", { key: "other", text: "A shared worktree decision." })
  assert.equal(f.memory("read", { key: "other" }).text, "A shared worktree decision.")
  assert.notEqual(f.ctx.project, f.other.project)
  const clone = join(f.temp, "clone")
  mkdirSync(clone)
  f.git(clone, "init", "--template=")
  for (const root of [clone, f.root]) {
    f.git(root, "remote", "add", "origin", "https://example.invalid/same.git")
  }
  assert.deepEqual(f.memory("list", {}, context(clone, "clone", f.data)).keys, [])
  f.put(".oh-my-codex/settings.json", { memory: { enabled: false } })
  assert.throws(() => f.sibling("list"), /disabled/i)
})

test("forged, asymmetric and linked admin paths fall back to the isolated workspace", (t) => {
  const f = linked(t)
  f.memory("remember", lesson)
  write(f.admin, "gitdir", join(f.temp, "unrelated/.git"))
  assert.deepEqual(f.sibling("list").keys, [])
  write(f.admin, "gitdir", join(f.folder, ".git"))
  write(f.admin, "commondir", "../../../other/.git\n")
  assert.deepEqual(f.sibling("list").keys, [])
  write(f.admin, "commondir", "../..\n")
  const alias = join(f.temp, "admin-link")
  symlinkSync(f.admin, alias)
  write(f.folder, ".git", "gitdir: " + alias)
  assert.deepEqual(f.sibling("list").keys, [])
  write(f.folder, ".git", "gitdir: " + relative(f.folder, f.admin))
  assert.deepEqual(f.sibling("list").keys, [lesson.key])
  unlinkSync(join(f.admin, "gitdir"))
  symlinkSync(join(f.admin, "HEAD"), join(f.admin, "gitdir"))
  assert.deepEqual(f.sibling("list").keys, [])
})

test("source fingerprints are checked in the requesting worktree", (t) => {
  const f = linked(t)
  f.put("pkg.js", "branch one")
  f.memory("remember", { ...lesson, sources: ["pkg.js"] })
  assert.deepEqual(f.sibling("search", { query: "authentication" }).matches, [])
  write(f.folder, "pkg.js", "branch two")
  assert.equal(f.sibling("read", { key: lesson.key }).stale, true)
  write(f.folder, "pkg.js", "branch one")
  assert.equal(f.sibling("search", { query: "authentication" }).matches[0].key, lesson.key)
})

test("a replacement clone at the same path cannot read the previous clone's active or pending memory", (t) => {
  const f = linked(t)
  f.memory("remember", lesson)
  const pending = f.memory("remember", { ...lesson, text: "Another version for the original checkout." })
  assert.ok(pending.pending)
  const old = join(f.temp, "previous-admin")
  renameSync(f.main, old)
  f.git(f.root, "init", "--template=", "--initial-branch=main")
  assert.deepEqual(f.memory("list").keys, [])
  assert.deepEqual(f.memory("review").pending, [])
  assert.deepEqual(f.memory("list", { workspaceOnly: true }).keys, [])
  assert.doesNotMatch(f.prompt("authentication"), /session nonce/)
  f.memory("remember", { key: "new", text: "A note only for the replacement checkout." })
  assert.deepEqual(f.memory("list").keys, ["new"])
  renameSync(f.main, join(f.temp, "new-admin"))
  renameSync(old, f.main)
  assert.deepEqual(f.sibling("list").keys, [lesson.key])
  assert.equal(f.memory("review").pending[0].id, pending.pending)
})

test("corresponding subfolders share notes while an independent nested repository remains isolated", (t) => {
  const f = linked(t)
  const main = join(f.root, "pkg")
  const linkedSub = join(f.folder, "pkg")
  mkdirSync(main)
  mkdirSync(linkedSub)
  const primary = context(main, "main-sub", f.data)
  const secondary = context(linkedSub, "secondary-sub", f.data)
  f.memory("remember", lesson, primary)
  assert.deepEqual(f.memory("list", {}, secondary).keys, [lesson.key])
  assert.deepEqual(f.memory("list").keys, [])
  f.git(linkedSub, "init", "--template=")
  assert.deepEqual(f.memory("list", {}, secondary).keys, [])
})
