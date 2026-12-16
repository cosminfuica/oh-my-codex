import assert from "node:assert/strict"
import { existsSync, unlinkSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fixture } from "./fixture.mjs"

function delivery(t, writes) {
  const f = fixture(t)
  const nodes = writes.map((paths, i) => ({
    id: "step" + i,
    prompt: "Verify output " + i,
    writes: paths,
    dependsOn: i ? ["step" + (i - 1)] : [],
  }))
  f.workflow("start", {
    mode: "ulw",
    tier: "light",
    tierReason: "Local output checks",
    objective: "Deliver verified files",
    nodes: nodes.toReversed(),
  })
  const finish = (i) => {
    const { id } = nodes[i]
    f.put(id + ".log", "passed")
    return f.task("complete", {
      id,
      attempt: 1,
      surface: "CLI",
      invocation: "node check.mjs",
      artifacts: [id + ".log"],
      evidence: "Verified output",
      cleanup: "Exited",
      review: "Inspected all logs",
    })
  }
  return { ...f, finish }
}

test("final review catches a changed or removed earlier deliverable even when its log survives", (t) => {
  const f = delivery(t, [["out"], []])
  f.task("claim")
  f.put("out", "original")
  f.finish(0)
  f.task("claim")
  f.put("out", "changed")
  assert.throws(() => f.finish(1), /[Ss]tale.*out/)
  unlinkSync(join(f.root, "out"))
  assert.throws(() => f.finish(1), /[Ss]tale.*out/)
  f.put("out", "original")
  assert.equal(f.finish(1).status, "completed")
})

test("a later verified write replaces its own snapshot without masking sibling drift", (t) => {
  const f = delivery(t, [["src"], ["src/main.js"], ["src/main.js"], []])
  f.task("claim")
  f.put("src/helper.js", "shared")
  for (const i of [0, 1, 2]) {
    if (i) f.task("claim")
    f.put("src/main.js", String(i))
    f.finish(i)
  }
  f.task("claim")
  f.put("src/helper.js", "stale")
  assert.throws(() => f.finish(3), /[Ss]tale.*src/)
  f.put("src/helper.js", "shared")
  f.put("src/main.js", "1")
  assert.throws(() => f.finish(3), /[Ss]tale.*main\.js/)
  f.put("src/main.js", "2")
  assert.equal(f.finish(3).status, "completed")
})

test("a later writer may create the parent directories needed for its new output", (t) => {
  const f = delivery(t, [["src"], ["src/tools/new.js"]])
  f.task("claim")
  f.put("src/main.js", "shared")
  f.finish(0)
  f.task("claim")
  f.put("src/tools/new.js", "new")
  assert.equal(f.finish(1).status, "completed")
})

for (const existing of [true, false]) {
  test(`new parent directories cannot hide undeclared siblings (existing root: ${existing})`, (t) => {
    const f = delivery(t, [["src"], ["src/tools/new.js"]])
    f.task("claim")
    if (existing) f.put("src/main.js", "shared")
    f.finish(0)
    f.task("claim")
    f.put("src/tools/new.js", "new")
    f.put("src/tools/extra.js", "unverified")
    assert.throws(() => f.finish(1), /Stale output.*src/)
    unlinkSync(join(f.root, "src/tools/extra.js"))
    assert.equal(f.finish(1).status, "completed")
  })
}

test("a verified deletion must survive until final review", (t) => {
  const f = delivery(t, [["old.js"], []])
  f.put("old.js", "old")
  f.task("claim")
  unlinkSync(join(f.root, "old.js"))
  f.finish(0)
  f.task("claim")
  f.put("old.js", "returned")
  assert.throws(() => f.finish(1), /Stale output.*old\.js/)
})

test("a declared writer may restore a deleted output under another filesystem spelling", (t) => {
  const f = delivery(t, [["old.js"], ["OLD.js"]])
  f.put("old.js", "old")
  f.task("claim")
  unlinkSync(join(f.root, "old.js"))
  f.finish(0)
  f.task("claim")
  f.put("OLD.js", "restored")
  assert.equal(f.finish(1).status, "completed")
})

for (const [scope, original, next] of [
  ["out.js", "out.js", "OUT.js"],
  ["ς.js", "ς.js", "Σ.js"],
  ["ß.js", "ß.js", "SS.js"],
  ["ı.js", "ı.js", "I.js"],
  ["café.js", "café.js", "cafe\u0301.js"],
  ["src", "src/café.js", "src/cafe\u0301.js"],
]) {
  test(`handoff from ${scope} honors the filesystem's spelling of ${next}`, (t) => {
    const f = delivery(t, [[scope], [next], []])
    f.task("claim")
    f.put(original, "original")
    const same = existsSync(join(f.root, next))
    f.finish(0)
    f.task("claim")
    f.put(next, "revised")
    f.finish(1)
    f.task("claim")
    if (!same) {
      f.put(original, "drift")
      assert.throws(() => f.finish(2), /Stale output/)
      f.put(original, "original")
    }
    assert.equal(f.finish(2).status, "completed")
  })
}

test("potential Unicode aliases cannot be claimed by concurrent writers", (t) => {
  const f = fixture(t)
  f.put(".oh-my-codex/settings.jsonc", '{ "oh_my_codex": { "concurrency": 3 } }')
  const nodes = ["ς.js", "Σ.js", "other.js"].map((name, i) => ({
    id: "step" + i,
    prompt: "Write " + name,
    writes: [name],
  }))
  f.workflow("start", { nodes })
  assert.deepEqual(
    f.task("claim", { limit: 3 }).assignments.map((n) => n.id),
    ["step0", "step2"],
  )
})
