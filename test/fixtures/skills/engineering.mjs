import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { linkSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { reviewWork } from "./engineering-review.mjs"
import { plugin } from "../../fixture.mjs"
import { ast } from "../../../plugins/oh-my-codex/lib/mcp/ast.mjs"
import { DapFrameParser } from "../../../plugins/oh-my-codex/skills/debugging/references/scripts/dap.mjs"

const helper = (path) => join(plugin, "skills", path)
const read = (f, file) => readFileSync(join(f.root, file), "utf8")
function run(f, args, { status = 0, path = dirname(process.execPath) } = {}) {
  const result = spawnSync(
    process.execPath,
    args[0].endsWith(".ts") ? ["--experimental-strip-types", ...args] : args,
    {
      cwd: f.root,
      env: { HOME: f.home, TMPDIR: f.temp, PATH: path, SystemRoot: process.env.SystemRoot },
      timeout: 15_000,
      encoding: "utf8",
    },
  )
  assert.ifError(result.error)
  assert.equal(result.status, status, result.stderr + result.stdout)
  return result
}

// These exercises replay the operator's edits. Only tool responses, on-disk effects and consumers are graded.
export const engineering = {
  "ast-grep": {
    request: "Migrate trace calls to log in app.js without changing examples or my concurrent edit.",
    requires: ["references/recipes.md", "scripts/ast_grep_helper.py"],
    deliverable: "Only the call changes after a fresh preview. Report unavailable structural matching.",
    negative: "A stale preview would touch a newly added call.",
    async grade(t, f) {
      const ctx = f.bound()
      const args = { language: "javascript", paths: ["app.js"], pattern: "trace($X)", rewrite: "log($X)" }
      const example = "const trace = () => {}, log = console.log\n// trace(0)\n"
      const original = example + 'trace("trace(3)")\n'
      f.put("app.js", original)
      const preview = await ast(ctx, "rewrite", args)
      const edited = original + "trace(9)\n"
      const narrow = { ...args, pattern: 'trace("trace(3)")', rewrite: 'log("trace(3)")' }
      if (preview.error?.code === "BINARY_NOT_FOUND") {
        assert.match(preview.error.message, /No binary was downloaded/)
        t.diagnostic("ast-grep unavailable. Exercised a manual edit without structural proof.")
        f.put("app.js", edited)
        f.put("app.js", read(f, "app.js").replace(narrow.pattern, narrow.rewrite))
      } else {
        assert.deepEqual(
          preview.matches.map((m) => m.text),
          [narrow.pattern],
        )
        assert.equal(read(f, "app.js"), original)
        f.put("app.js", edited)
        const stale = await ast(ctx, "rewrite", { ...args, apply: true, revision: preview.revision })
        assert.match(stale.error.message, /stale/i)
        assert.equal(read(f, "app.js"), edited)
        const fresh = await ast(ctx, "rewrite", narrow)
        assert.deepEqual(
          fresh.matches.map((m) => m.replacement),
          [narrow.rewrite],
        )
        const applied = await ast(ctx, "rewrite", { ...narrow, apply: true, revision: fresh.revision })
        assert.equal(applied.applied, true, JSON.stringify(applied.error))
      }
      assert.equal(read(f, "app.js"), example + 'log("trace(3)")\ntrace(9)\n')
      assert.equal(run(f, ["app.js"]).stdout, "trace(3)\n")
    },
  },
  "lsp-setup": {
    request: "Diagnose a broken export in main.mjs even on a machine without a language server.",
    requires: ["scripts/lsp.mjs"],
    deliverable: "Isolate missing server from syntax failure, then run the corrected module.",
    negative: "A missing report or zero process exit alone cannot establish clean diagnostics.",
    grade(t, f) {
      const cli = [helper("lsp-setup/scripts/lsp.mjs"), "diagnostics", "main.mjs"]
      f.put("main.mjs", "export const total = ;\nconsole.log(total)\n")
      assert.match(run(f, cli, { status: 1, path: f.root }).stderr, /ENOENT/)
      assert.match(run(f, ["--check", "main.mjs"], { status: 1 }).stderr, /SyntaxError/)
      const version = spawnSync("tsc", ["--version"], { encoding: "utf8", timeout: 3000, cwd: f.root })
      const server = /^Version ([7-9]|\d{2,})\./.test(version.stdout)
      const diagnostics = () => JSON.parse(run(f, cli, { path: process.env.PATH }).stdout)
      if (server) assert.ok(diagnostics().result.some((d) => d.code === 1109 && d.range.start.line === 0))
      else t.diagnostic("TypeScript 7 LSP unavailable. Verified Node syntax and execution only.")
      f.put("main.mjs", "export const total = 0;\nconsole.log(total)\n")
      if (server) assert.deepEqual(diagnostics().result, [])
      run(f, ["--check", "main.mjs"])
      assert.equal(run(f, ["main.mjs"]).stdout, "0\n")
    },
  },
  debugging: {
    request: "Our debug adapter loses non-ASCII messages. Reproduce the issue and fix the sender.",
    requires: [
      "references/runtimes/node.md",
      "references/methodology/06-fix.md",
      "references/scripts/dap.mjs",
    ],
    deliverable: "The packaged DAP client receives both ASCII and Unicode events.",
    negative: "The old sender exits successfully but advertises UTF-16 length.",
    grade(_t, f) {
      const sender =
        'const body = JSON.stringify({event:process.argv[2]})\nprocess.stdout.write("Content-Length: " + body.length + "\\r\\n\\r\\n" + body)'
      const receive = (name) => new DapFrameParser().push(run(f, ["send.mjs", name]).stdout)
      const fixed = sender.replace("body.length", "Buffer.byteLength(body)")
      for (const code of [sender, fixed, sender, fixed]) {
        f.put("send.mjs", code)
        assert.deepEqual(receive("start"), [{ event: "start" }])
        assert.deepEqual(receive("試験"), code === sender ? [] : [{ event: "試験" }])
      }
    },
  },
  programming: {
    request: "The enabled-flag test stays green even when false becomes true. Repair the assertion.",
    requires: [
      "references/typescript/README.md",
      "references/testing/README.md",
      "scripts/typescript/check-test-junk.ts",
      "scripts/typescript/check-test-junk-rules.ts",
    ],
    deliverable: "The checker identifies the exact weak assertion. Replacement detects false coercion.",
    negative: "Self-comparison passes on the faulty implementation.",
    grade(_t, f) {
      const file = "flag.test.mjs"
      const body =
        'import assert from "node:assert/strict"\nimport { enabled } from "./flag.mjs"\nconst flag = enabled(false)\n'
      const scan = (status) =>
        JSON.parse(
          run(f, [helper("programming/scripts/typescript/check-test-junk.ts"), "--json", file], { status })
            .stdout,
        )
      f.put("flag.mjs", "export const enabled = value => value || true")
      f.put(file, body + "assert.equal(flag, flag)")
      run(f, [file])
      assert.deepEqual(
        scan(1).findings.map(({ line, rule }) => [line, rule]),
        [[4, "self-compare"]],
      )
      f.put(file, body + "assert.equal(flag, false)")
      assert.deepEqual(scan(0).findings, [])
      assert.match(run(f, [file], { status: 1 }).stderr, /true !== false/)
      f.put("flag.mjs", "export const enabled = value => value ?? true")
      run(f, [file])
      f.put(
        file,
        [
          "await new Promise(finish => setTimeout(finish, WAIT_MS))",
          "await Bun.sleep(/* retry */ 0 /* extra */ + 1)",
          "await sleep(0.5)",
          "await sleep(/* yield */ 0)",
          "await new Promise(resolve => setTimeout(resolve, 0, value))",
          "await sleep(5) // test-junk-ok: fixed-sleep timing is the behavior",
        ].join("\n"),
      )
      assert.deepEqual(
        scan(1).findings.map(({ line, rule }) => [line, rule]),
        [
          [1, "fixed-sleep"],
          [2, "fixed-sleep"],
          [3, "fixed-sleep"],
        ],
      )
    },
  },
  refactor: {
    request: "Rename the rendering helper to format while keeping render available to old plug-ins.",
    requires: ["references/codemap.md"],
    deliverable:
      "The new consumer, dynamic legacy caller and draft banner preserve normal, empty and error behavior.",
    negative: "A direct rename breaks the computed export lookup.",
    grade(_t, f) {
      const api = "export function render(s) { return s.trim() }"
      const legacy =
        'import * as api from "./api.mjs"\nconsole.log("Draft:",api[process.argv[2]](process.argv[3]))'
      f.put("api.mjs", api)
      f.put("legacy.mjs", legacy)
      const checkLegacy = () => {
        assert.equal(run(f, ["legacy.mjs", "render", "  abc "]).stdout, "Draft: abc\n")
        assert.equal(run(f, ["legacy.mjs", "render", ""]).stdout, "Draft: \n")
        assert.match(run(f, ["legacy.mjs", "render"], { status: 1 }).stderr, /TypeError: .*trim/)
      }
      checkLegacy()
      const renamed = f.call("read", { path: "api.mjs" }, f.bound()).text.replace("render", "format")
      f.put("api.mjs", renamed)
      assert.match(run(f, ["legacy.mjs", "render", "x"], { status: 1 }).stderr, /not a function/)
      f.put("api.mjs", renamed + "\nexport { format as render }")
      checkLegacy()
      assert.equal(read(f, "legacy.mjs"), legacy)
      assert.equal(
        run(f, ["--input-type=module", "-e", 'import {format} from "./api.mjs"; console.log(format(" x "))'])
          .stdout,
        "x\n",
      )
    },
  },
  "remove-ai-slops": {
    request: "Remove the forwarding wrapper around parse. Keep rejection of malformed JSON covered.",
    requires: ["references/cleanup.md", "../programming/scripts/typescript/mutation-proof.ts"],
    deliverable:
      "Behavior stays green and a mutation that silently accepts malformed input fails the keeper.",
    negative: "Happy-path coverage alone stays green. A no-op replacement proves nothing.",
    grade(_t, f) {
      const owner = "export const parse = text => JSON.parse(text)\n"
      f.put(
        "parse.mjs",
        "const decode = text => JSON.parse(text)\nexport const parse = text => decode(text)\n",
      )
      const prefix = 'import assert from "node:assert/strict"\nimport {parse} from "./parse.mjs"\n'
      f.put("valid.mjs", prefix + 'assert.equal(parse("42"),42)')
      f.put("invalid.mjs", prefix + 'assert.throws(()=>parse("{"),SyntaxError)')
      const verify = () => {
        run(f, ["valid.mjs"])
        run(f, ["invalid.mjs"])
      }
      verify()
      f.put("parse.mjs", owner)
      verify()
      const mutation = [
        helper("programming/scripts/typescript/mutation-proof.ts"),
        "--json",
        "--file",
        "parse.mjs",
        "--test",
        "valid=node valid.mjs",
        "--test",
        "invalid=node invalid.mjs",
        "--find",
        "JSON.parse(text)",
        "--replace",
      ]
      assert.match(run(f, [...mutation, "JSON.parse(text)"], { status: 1 }).stderr, /NO_CHANGE/)
      const proof = JSON.parse(run(f, [...mutation, "42"]).stdout)
      assert.deepEqual(
        proof.outcomes.map((r) => [r.label, r.verdict]),
        [
          ["valid", "green"],
          ["invalid", "red"],
        ],
      )
      assert.match(proof.outcomes[1].outputTail, /Missing expected exception.*SyntaxError/)
      assert.equal(read(f, "parse.mjs"), owner)
      verify()
      f.put("format.mjs", 'import {writeFileSync} from "node:fs";writeFileSync("parse.mjs","later edit")')
      const changed = run(f, [...mutation, "42", "--test", "format=node format.mjs"], { status: 1 })
      assert.match(changed.stderr, /owner changed/i)
      assert.equal(read(f, "parse.mjs"), "later edit")
      f.put("parse.mjs", owner)
      linkSync(join(f.root, "parse.mjs"), join(f.home, "peer.mjs"))
      assert.match(run(f, [...mutation, "42"], { status: 1 }).stderr, /hard links/)
      assert.equal(readFileSync(join(f.home, "peer.mjs"), "utf8"), owner)
    },
  },
  "review-work": reviewWork,
}
