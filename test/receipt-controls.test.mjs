import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { json, sessionFile, write } from "../plugins/oh-my-codex/lib/storage.mjs"
import { project } from "./memory-fixture.mjs"

const claim = { last_assistant_message: "Tests passed." }
const check = (f, tool_response, command = "node --test") =>
  f.fire("PostToolUse", { tool_name: "Bash", tool_input: { command }, tool_response })

for (const [name, source, flags, passed, file = "sample.test.mjs", options] of [
  ["no files", "", [], false],
  ["skipped", 'test.skip("private case")', ["--test-reporter=spec"], false],
  ["TODO", 'test.todo("private case")', ["--test-reporter=tap"], false],
  ["no match", 'test("active", () => {})', ["--test-name-pattern=missing", "--test-reporter=tap"], false],
  ["excluded", 'test("active", () => {})', ["--test-skip-pattern", "active", "--test-reporter=spec"], false],
  ["selected", 'test("active", () => {})', ["--test-name-pattern=active"], true],
  [
    "normalized path",
    'test("active", () => {})',
    ["--test-name-pattern=missing", "--test-reporter=spec", "src/../sample.test.mjs"],
    false,
  ],
  [
    "discovery with preload",
    'test("active", () => {})',
    ["--test-name-pattern=missing", "--test-reporter=spec", "--import", "./src/token.js"],
    false,
  ],
  [
    "discovery with NODE_OPTIONS",
    'test("active", () => {})',
    ["--test-name-pattern=missing", "--test-reporter=spec"],
    false,
    "sample.test.mjs",
    "--import=./src/token.js",
  ],
  [
    "discovery with a separate option value",
    'test("active", () => {})',
    ["--test-only", "--test-reporter=spec", "--test-concurrency", "1"],
    false,
  ],
  [
    "extensionless file",
    'test("active", () => {})',
    ["--test-name-pattern=missing", "--test-reporter=spec", "sample"],
    false,
    "sample",
  ],
  [
    "filename title distinct from the explicit input",
    'test("test-schema.mjs", () => {})',
    ["--test-name-pattern=schema", "--test-reporter=spec", "sample.test.mjs"],
    true,
  ],
  ...["--test-only", "--test-skip-pattern=schema", "--test-name-pattern=schema"].map((filter) => [
    `quoted glob with ${filter}`,
    'test("schema.mjs", () => {})',
    [filter, "--test-reporter=spec", "lib/*.mjs"],
    filter === "--test-name-pattern=schema",
    "lib/schema.mjs",
  ]),
  ...["tap", "spec"].map((reporter) => [
    `discovered filename title (${reporter})`,
    'import assert from "node:assert/strict"; test("schema.mjs", () => assert.equal(JSON.parse("7"), 7))',
    ["--test-name-pattern=schema", "--test-reporter=" + reporter],
    true,
  ]),
  [
    "filename in the title",
    'import assert from "node:assert/strict"; test("parses records.mjs", () => assert.equal(JSON.parse("7"), 7))',
    ["--test-name-pattern", "records.mjs", "sample.test.mjs"],
    true,
  ],
  ["mixed", 'test.skip("private case"); test("active", () => {})', [], true],
  ...["tap", "spec"].flatMap((reporter) =>
    [
      ["empty suite", 'describe("outer", () => test("excluded", mark))', false],
      ["skipped suite", 'describe("outer", () => test.skip("green", mark))', false],
      [
        "TODO suite named like the file",
        'describe.todo("wrapper.mjs", () => test.skip("green", mark))',
        false,
      ],
      [
        "nested suites",
        'describe("outer", () => describe("inner", () => test("excluded", mark))); describe("empty", () => {})',
        false,
      ],
      [
        "mixed suites",
        'describe("outer", () => describe("inner", () => test("green", mark))); test.skip("later", mark)',
        true,
      ],
      [
        "selected child in repeated suites",
        'describe("outer", () => test.skip("green", mark)); describe("outer", () => test("green", mark))',
        true,
        "--test-name-pattern=green",
      ],
      [
        "nested child in a suite named like its input",
        'describe("suites.mjs", () => describe("inner", () => test("green", mark)))',
        true,
        ["--test-name-pattern=missing", "--test-name-pattern", "green"],
      ],
      [
        "repeated suites sharing a wrapper title",
        'describe("wrapper.mjs", () => test.skip("green", mark)); describe("wrapper.mjs", () => test("green", mark))',
        true,
        "--test-name-pattern=green",
      ],
      [
        "skipped child in a suite sharing a wrapper title",
        'describe("wrapper.mjs", () => test.skip("green", mark))',
        false,
        "--test-name-pattern=green",
      ],
      [
        "second name pattern matches",
        'test("green", mark)',
        true,
        ["--test-name-pattern=missing", "--test-name-pattern", "green"],
      ],
      [
        "regex and literal name patterns",
        'test("green", mark)',
        true,
        ["--test-name-pattern", "^gr.*n$", "--test-name-pattern=missing"],
      ],
      [
        "neither name pattern matches",
        'describe("outer", () => test("excluded", mark))',
        false,
        ["--test-name-pattern=missing", "--test-name-pattern=green"],
      ],
    ].map(([name, body, passed, filter = "--test-skip-pattern=excluded"]) => [
      `wrapper and ${name} (${reporter})`,
      body,
      [].concat(filter, "--test-reporter=" + reporter, "suites.mjs", "wrapper.mjs"),
      passed,
      "suites.mjs",
    ]),
  ),
  ["script", 'import assert from "node:assert/strict"; assert.equal(2 + 2, 4)', [], true],
]) {
  test(`Node test evidence after compaction and for reflection: ${name}`, (t) => {
    const f = project(t)
    write(f.home, ".codex/oh-my-codex/settings.jsonc", {
      memory: { learning: "auto" },
      oh_my_codex: { claim_receipt_nudge: true },
    })
    f.prompt("Check changes")
    f.editFile()
    if (file === "suites.mjs") {
      const setup = `import { describe, test } from "node:test"
        import { writeFileSync } from "node:fs"
        const mark = () => writeFileSync("ran", "1")
      `
      f.put("wrapper.mjs", setup + 'test("excluded", mark)')
      f.put(file, setup + source)
    } else if (source) f.put(file, 'import test from "node:test"\n' + source)
    const argv = ["--test"].concat(flags)
    const output = execFileSync(process.execPath, argv, {
      cwd: f.root,
      env: { HOME: f.home, FORCE_COLOR: "1", NODE_OPTIONS: options },
      timeout: 10_000,
      encoding: "utf8",
    })
    if (file === "suites.mjs") assert.equal(existsSync(join(f.root, "ran")), passed)
    const prefix = options ? `NODE_OPTIONS=${options} ` : ""
    const args = argv.map((arg) => (arg.includes("*") ? JSON.stringify(arg) : arg))
    const hint = check(f, { exit_code: 0, output }, prefix + ["node", ...args].join(" "))
    const reflect = () => f.memory("reflect", {}, f.bound())
    if (passed) {
      assert.match(hint.hookSpecificOutput?.additionalContext ?? "", /omo_memory.*reflect/)
      assert.ok(reflect().skipped)
    } else {
      assert.deepEqual(hint, {})
      assert.throws(reflect, /requires verified work/)
    }
    f.fire("SessionStart", { source: "compact" })
    const reply = f.stop(claim)
    if (passed) assert.deepEqual(reply, {})
    else {
      assert.match(reply.reason, /<claim-receipt>.*no passing test cases/s)
      assert.doesNotMatch(reply.reason, /failed/)
      assert.deepEqual(f.stop(claim), {})
    }
    const state = json(f.data, sessionFile(f.ctx.session))
    assert.equal(state.claimReceipts[0].status, passed ? "supported" : "unsupported")
    assert.doesNotMatch(JSON.stringify(state), /private case|sample\.test|--test|duration_ms/)
  })
}

test("a zero exit with no visible Node test report cannot authorize reflection", (t) => {
  const f = project(t, { learning: "auto" })
  f.prompt("Check changes")
  f.editFile()
  for (const [command, response] of [
    ["node --test", { output: "" }],
    ["node --test --test-name-pattern=missing", { output: "" }],
    ["node --test", { output: {} }],
    ["node --test --test-name-pattern=missing", { stdout: { status: "ok" } }],
    ["node --test", { output: "Warnings only, no report" }],
    ["node --test --test-name-pattern=missing", { stdout: "ℹ pass 1\nℹ fail 0" }],
  ]) {
    assert.deepEqual(check(f, { exit_code: 0, ...response }, command), {})
    assert.throws(() => f.memory("reflect", {}, f.bound()), /requires verified work/)
    f.fire("SessionStart", { source: "compact" })
    assert.deepEqual(f.stop(claim), {})
    assert.equal(json(f.data, sessionFile(f.ctx.session)).claimReceipts[0].status, "unknown")
  }
})

test("empty reports invalidate earlier proof, invisible results remain uncertain and failures survive", (t) => {
  const f = project(t, { learning: "auto" })
  f.prompt("Check changes")
  f.editFile()
  f.verify()
  check(f, "All tests passed\nℹ tests 0\nℹ pass 0\nℹ fail 0")
  assert.throws(() => f.memory("reflect", {}, f.bound()), /requires verified work/)
  assert.deepEqual(f.stop(claim), {})
  const receipt = () => json(f.data, sessionFile(f.ctx.session)).claimReceipts[0]
  assert.equal(receipt().status, "unsupported")
  check(f, "")
  f.stop(claim)
  assert.equal(receipt().status, "unknown")
  check(f, "# tests 1\n# pass 0\n# fail 1")
  f.stop(claim)
  assert.equal(receipt().reason, "last-check-failed")
})
