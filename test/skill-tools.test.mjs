import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { crc32, deflateSync } from "node:zlib"
import { join } from "node:path"
import { readFileSync, writeFileSync } from "node:fs"
import { fixture, plugin } from "./fixture.mjs"
import { DapFrameParser } from "../plugins/oh-my-codex/skills/debugging/references/scripts/dap.mjs"

function run({ root, home }, script, args, { input, cwd = root, pass = true } = {}) {
  const cmd = join(plugin, "skills", script)
  const { status, signal, stdout, stderr, error } = spawnSync(process.execPath, [cmd, ...args], {
    cwd,
    input,
    env: { HOME: home, SESSION_DIR: root, PATH: process.env.PATH },
    timeout: 10_000,
    encoding: "utf8",
  })
  assert.ifError(error)
  assert.equal(signal, null)
  assert.equal(status === 0, pass, [script, args, status, stdout, stderr].join("\n"))
  return pass ? stdout : stdout + stderr
}

test("DAP session reaches a breakpoint, reports frames and scopes, then disconnects", (t) => {
  const info = fixture(t)
  const cwd = join(plugin, "skills/debugging/references")
  const input = [
    "attach example.invalid:1234",
    "launch scripts/fixture-adapter.mjs demo.py",
    "break demo.py:12",
    "continue",
    "stack",
    "scopes",
    "threads",
    "terminate",
    "quit",
    "",
  ].join("\n")
  const reply = run(info, "debugging/references/scripts/dap.mjs", [], { cwd, input })
  assert.match(
    reply,
    /adapter-failed.*READY: launch.*reason=breakpoint.*42\tmain.*Locals\t7.*EXIT: terminated/s,
  )
})

test("DAP uses byte lengths across split UTF-8 frames with bounded headers and bodies", () => {
  const parser = new DapFrameParser()
  const event = { type: "event", event: "stopped", body: { name: "試験" } }
  const payload = JSON.stringify(event)
  const frame = Buffer.from("Content-Length: " + Buffer.byteLength(payload) + "\r\n\r\n" + payload)
  assert.deepEqual(parser.push(frame.subarray(0, -5)), [])
  assert.deepEqual(parser.push(Buffer.concat([frame.subarray(-5), frame])), [event, event])
  assert.throws(() => parser.push("Content-Length: 16777217\r\n\r\n"), /oversized DAP frame/)
  assert.throws(() => new DapFrameParser().push("a".repeat(8193)), /oversized DAP header/)
})

// Tiny lossless test vectors with known pixel values, no renderer required.
function pixels(red) {
  function int(n) {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(n)
    return b
  }
  function chunk(name, data) {
    const body = Buffer.concat([Buffer.from(name), data])
    return Buffer.concat([int(data.length), body, int(crc32(body))])
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.concat([int(2), int(1), Buffer.from([8, 6, 0, 0, 0])])),
    chunk("IDAT", deflateSync(Buffer.from([0, red, 0, 0, 255, 0, 0, 0, 0]))),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

test("visual QA measures ANSI/CJK overflow and pinpoints the changed pixel", (t) => {
  const info = fixture(t)
  const visual = (...args) => JSON.parse(run(info, "visual-qa/scripts/visual-qa.mjs", args))
  info.put("capture.txt", "\u001b[31mabc\u001b[0m\n你好abc\n")
  const check = visual("tui-check", "capture.txt", "--cols", "5")
  assert.equal(check.hasAnsi, true)
  assert.deepEqual(check.lineWidths, [3, 7])
  assert.deepEqual(check.overflowLines, [{ line: 2, width: 7 }])
  for (const value of [0, 255]) writeFileSync(join(info.root, value + ".png"), pixels(value))
  assert.equal(visual("image-diff", "0.png", "0.png").similarityScore, 100)
  const diff = visual("image-diff", "0.png", "255.png")
  assert.equal(diff.diffPixels, 1)
  assert.equal(diff.similarityScore, 50)
  assert.equal(diff.hotspots.length, 1)
})

test("research pipeline blocks an incomplete report and catches a silently changed number", (t) => {
  const info = fixture(t)
  const report = (args, pass = true) => run(info, "ulw-research/scripts/report-tools.mjs", args, { pass })
  report([
    "outcome",
    "init",
    "--promised",
    "md",
    "--lane",
    "template-vibe",
    "--started-at",
    new Date().toISOString(),
  ])
  assert.match(report(["outcome", "verify"], false), /pending|incomplete|not_run|failed/i)
  info.put("source.txt", "Observed 12 tasks.\n")
  report(["source", "snapshot", "--id", "S1", "--raw", join(info.root, "source.txt")])
  report(["fact", "add", "--source", "S1", "--find", "Observed", "--label", "task_count"])
  info.put("draft.md", "Observed {{F1:task_count}} tasks.\n")
  const fill = ["fact", "fill", "draft.md", "--out", "report.md"]
  assert.match(report(fill, false), /brief|fidelity/i)
  info.put(
    "brief.md",
    `## Fidelity
as of: latest at run start, 2026-10-23 (answered_by: default)
meaning check: off (answered_by: default)
source floor: standard (answered_by: default)
derived numbers: none (answered_by: default)
languages: report en; sources en; quotes original (answered_by: default)
identifier classes: version strings, package names, commit ids (answered_by: default)
fallback: block-quote (answered_by: default)
`,
  )
  report(fill)
  const file = readFileSync(join(info.root, "report.md"), "utf8")
  assert.match(file, /Observed 12 tasks/)
  report(["fact", "verify", "report.md"])
  info.put("report.md", file.replace("12", "13"))
  assert.match(report(["fact", "verify", "report.md"], false), /defect|mismatch|13|failed/i)
})
