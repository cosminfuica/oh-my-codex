import test from "node:test"
import assert from "node:assert/strict"
import {
  chmodSync,
  existsSync,
  linkSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from "node:fs"
import { dirname, join } from "node:path"
import { spawnSync } from "node:child_process"
import { fixture, plugin } from "./fixture.mjs"
import { planEdits } from "../plugins/oh-my-codex/lib/post-edit.mjs"
import { config } from "../plugins/oh-my-codex/lib/config.mjs"
import { write } from "../plugins/oh-my-codex/lib/storage.mjs"

test("Native marker selection and language filters operate on edited sources only", (t) => {
  for (const [marker, file, name] of [
    ["Cargo.toml", "lib.rs", "rustfmt"],
    ["go.mod", "main.go", "gofmt"],
    ["pyproject.toml", "main.py", "ruff"],
    ["biome.jsonc", "main.ts", "biome"],
    [".prettierrc.json", "main.ts", "prettier"],
  ]) {
    const { root, home, put } = fixture(t)
    put(file, "sample\n")
    put(marker, marker === "pyproject.toml" ? "[tool.ruff]\n" : "{}")
    const plan = () => planEdits(root, [file, "gone.ts", file], config(root, home))
    assert.equal(plan().length, 1)
    assert.equal(plan()[0].format.tool, name)
    const language = file.endsWith(".ts")
      ? "typescript"
      : file.endsWith(".py")
        ? "python"
        : file.split(".").pop()
    put(".oh-my-codex/settings.json", {
      "[native]": { formatOnMutation: { languages: { [language]: false } } },
    })
    assert.equal(plan()[0].format, undefined)
    assert.equal(plan()[0].diagnostics, true)
    write(home, ".codex/oh-my-codex/settings.json", { "[native]": { oh_my_codex: { diagnostics: false } } })
    assert.deepEqual(plan(), [])
  }
})

test("post-edit hook normalizes structured moves and input patches without running tooling", (t) => {
  const { put, fire, root } = fixture(t)
  put("biome.json", "{}")
  put("src/a.ts", "export {}")
  put("src/b.ts", "export {}")
  put("node_modules/.bin/biome", "#!/bin/sh\ntouch ran")
  chmodSync(join(root, "node_modules/.bin/biome"), 0o755)
  const edit = (tool_input) =>
    fire("PostToolUse", { tool_name: "apply_patch", tool_input }).hookSpecificOutput?.additionalContext ?? ""
  assert.match(
    edit({ changes: [{ path: "old.ts", movePath: "src/a.ts" }] }),
    /biome.+format\.mjs.+diagnostics/,
  )
  assert.equal(edit({ filePaths: ["src/a.ts"] }), "")
  assert.match(edit({ input: "*** Begin Patch\r\n*** Update File: src/b.ts\r\n*** End Patch" }), /src\/b\.ts/)
  assert.equal(existsSync(join(root, "ran")), false)
})

test("comment checker receives only an actual edit and deduplicates positive reports per turn", {
  skip: process.platform === "win32",
}, (t) => {
  const { put, root, fire, home } = fixture(t)
  const checker = join(home, "checker")
  const received = join(home, "payload")
  const sample = "const x=1\n// explain x"
  const patch =
    "*** Begin Patch\n*** Update File: first.js\n*** Move to: next.js\n-const x = 1\n+const x=1\n+// explain x\n*** Delete File: old.js\n*** End Patch"
  const edit = (tool_response = {}) =>
    fire("PostToolUse", { tool_name: "apply_patch", tool_input: { command: patch }, tool_response })
      .hookSpecificOutput?.additionalContext ?? ""
  put("next.js", sample)
  const setup = (comment_checker_path) => ({ oh_my_codex: { comment_checker_path } })
  write(
    home,
    "checker",
    '#!/bin/sh\n[ "$1" = check ] || exit 1\n/bin/cat > payload\necho \'<comment line-number="2">untrusted output</comment>\' >&2\nexit 2\n',
  )
  chmodSync(checker, 0o700)
  put(".oh-my-codex/settings.json", setup(checker))
  assert.doesNotMatch(edit(), /comment-checker/)
  assert.ok(!existsSync(received))
  write(home, ".codex/oh-my-codex/settings.json", setup(checker))
  assert.doesNotMatch(edit({ isError: true }), /comment-checker/)
  assert.doesNotMatch(edit({ status: "denied" }), /comment-checker/)
  assert.ok(!existsSync(received))
  const first = edit({ stdout: "sensitive tool output" })
  assert.match(first, /comment-checker found issues in "next.js" at added-text lines 2/)
  assert.doesNotMatch(first, /untrusted output/)
  const body = readFileSync(received, "utf8")
  assert.doesNotMatch(body, /sensitive tool output/)
  assert.deepEqual(JSON.parse(body).tool_input, {
    file_path: join(root, "next.js"),
    old_string: "const x = 1\n",
    new_string: sample + "\n",
  })
  assert.doesNotMatch(edit(), /comment-checker/)
  put("next.js", sample + " again")
  assert.match(edit(), /comment-checker/)
  assert.doesNotMatch(edit(), /comment-checker/)
  fire("UserPromptSubmit", { prompt: "Continue the edit" })
  assert.match(edit(), /comment-checker/)
  put("checker", "#!/bin/sh\ntouch should-not-run")
  chmodSync(join(root, "checker"), 0o700)
  symlinkSync(join(root, "checker"), join(home, "alias"))
  write(home, ".codex/oh-my-codex/settings.json", setup(join(home, "alias")))
  assert.match(edit(), /comment-checker unavailable/)
  assert.doesNotMatch(edit(), /comment-checker unavailable/)
  assert.ok(!existsSync(join(root, "should-not-run")))
})

test("formatter check and write pass an exact argv element and reject links, traversal and missing binaries", (t) => {
  const { put, root, home } = fixture(t)
  const file = "src/file with spaces.js"
  const fmt = (action, path = file, ...extra) =>
    spawnSync(process.execPath, [join(plugin, "bin/format.mjs"), action, path, ...extra], {
      cwd: root,
      env: { HOME: home, PATH: root },
      encoding: "utf8",
    })
  put(".prettierrc", "{}")
  put(".oh-my-codex/settings.json", { formatOnMutation: { mode: "required" } })
  put(file, "old")
  assert.equal(JSON.parse(fmt("inspect").stdout).results[0].mode, "required")
  assert.equal(fmt("check").status, 1)
  assert.equal(JSON.parse(fmt("check").stdout).results[0].status, "missing")
  put(
    "node_modules/.bin/prettier",
    `#!/bin/sh
case "$1" in
  "--stdin-filepath=src/file with spaces.js") [ "$#" = 1 ] || exit 4; printf 'verified\\n';;
  --check) [ "$#" = 2 ] || exit 4; read -r line < "$2"; [ "$line" = "verified" ] || exit 1;;
  *) exit 2;;
esac
`,
  )
  chmodSync(join(root, "node_modules/.bin/prettier"), 0o755)
  assert.equal(fmt("check").status, 1)
  assert.equal(readFileSync(join(root, file), "utf8"), "old")
  assert.equal(fmt("write").status, 0)
  assert.equal(fmt("check").status, 0)
  assert.equal(fmt("check", file, "absent.js").status, 1)
  put(file, "unformatted")
  assert.equal(fmt("check").status, 1)
  symlinkSync(join(root, file), join(root, "indirect.js"))
  assert.equal(fmt("write", "indirect.js").status, 1)
  linkSync(join(root, file), join(root, "hard.js"))
  assert.equal(fmt("write", "hard.js").status, 1)
  assert.equal(fmt("write", "../parent.js").status, 1)
  assert.equal(fmt("write", "node_modules/.bin/prettier").status, 1)
  put("other.js", "old")
  put(".oh-my-codex/settings.json", { formatOnMutation: { timeoutMs: 100 } })
  put("node_modules/.bin/prettier", "#!/bin/sh\nwhile :; do :; done\n")
  const timedOut = fmt("check", "other.js")
  assert.equal(timedOut.status, 1)
  assert.match(JSON.parse(timedOut.stdout).results[0].detail, /ETIMEDOUT/)
})

test("formatter input respects project paths and never sends an ignored file under another name", (t) => {
  for (const [tool, marker, name, args] of [
    ["prettier", ".prettierrc", "a file.ts", "--stdin-filepath=src/a file.ts"],
    ["biome", "biome.json", "a file.ts", "format --stdin-file-path=src/a file.ts"],
    ["ruff", "ruff.toml", "a file.py", "format --stdin-filename=src/a file.py -"],
    ["rustfmt", "rustfmt.toml", "main.rs", ""],
  ]) {
    const { root, home, put } = fixture(t)
    const script = "node_modules/.bin/" + tool
    const file = "src/" + name
    put(marker, "")
    put(file, "original")
    put("src/helper.rs", "untouched")
    put(
      script,
      `#!/bin/sh
[ "$*" = "${args}" ] || exit 2
${tool === "rustfmt" ? "[ -f helper.rs ] || exit 3" : ""}
[ "$(/bin/cat)" = original ] || exit 4
printf formatted
`,
    )
    chmodSync(join(root, script), 0o755)
    const result = spawnSync(process.execPath, [join(plugin, "bin/format.mjs"), "write", file], {
      cwd: root,
      env: { HOME: home, PATH: "" },
      encoding: "utf8",
    })
    assert.equal(result.status, 0, result.stderr + result.stdout)
    assert.equal(readFileSync(join(root, file), "utf8"), "formatted")
    assert.equal(readFileSync(join(root, "src/helper.rs"), "utf8"), "untouched")
  }
})

test("formatter failures, timeouts and intervening edits cannot replace the original file", (t) => {
  const { root, home, put } = fixture(t)
  const name = "src/a file.go"
  const target = join(root, name)
  put("go.mod", "module fixture\n")
  put(name, "original")
  chmodSync(target, 0o751)
  const run = (script, timeoutMs = 3000) => {
    put(".oh-my-codex/settings.jsonc", { formatOnMutation: { timeoutMs } })
    put("node_modules/.bin/gofmt", "#!/bin/sh\n" + script + "\n")
    chmodSync(join(root, "node_modules/.bin/gofmt"), 0o755)
    const result = spawnSync(process.execPath, [join(plugin, "bin/format.mjs"), "write", name], {
      cwd: root,
      env: { HOME: home, PATH: "/usr/bin:/bin" },
      encoding: "utf8",
      timeout: 5000,
    })
    assert.ifError(result.error)
    assert.deepEqual(readdirSync(join(root, "src")), ["a file.go"])
    return result
  }
  const content = () => readFileSync(target, "utf8")
  assert.equal(run('printf partial > "$2"; exit 1').status, 1)
  assert.equal(content(), "original")
  assert.equal(run('printf partial > "$2"; while :; do :; done', 120).status, 1)
  assert.equal(content(), "original")
  const conflict = run('printf "new edit" > "src/a file.go"; printf stale > "$2"')
  assert.equal(conflict.status, 1)
  assert.match(conflict.stdout, /changed/i)
  assert.equal(content(), "new edit")
  assert.equal(run('printf formatted > "$2"').status, 0)
  assert.equal(content(), "formatted")
  assert.equal(statSync(target).mode & 0o777, 0o751)
  const same = statSync(target)
  assert.equal(run("exit 0").status, 0)
  assert.equal(statSync(target).ino, same.ino)
  assert.equal(run('rm "$2" && ln -s "$HOME/private" "$2"').status, 1)
  assert.equal(content(), "formatted")
})

test("a replacement during formatter, mutation or restoration flush survives publication", (t) => {
  const { root, home, put } = fixture(t)
  put(".prettierrc", "{}")
  put("node_modules/.bin/prettier", "#!/bin/sh\nprintf formatted\n")
  chmodSync(join(root, "node_modules/.bin/prettier"), 0o755)
  put(
    "during.mjs",
    `import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
const flush = fs.fsyncSync
let calls = 0
fs.fsyncSync = (fd) => {
  flush(fd)
  if (++calls !== Number(process.env.REPLACE_AT)) return
  fs.writeFileSync("new.ts", "new edit")
  fs.renameSync("new.ts", "src/a.ts")
}
syncBuiltinESMExports()
`,
  )
  const mutation = [
    "--experimental-strip-types",
    join(plugin, "skills/programming/scripts/typescript/mutation-proof.ts"),
    "--file",
    "src/a.ts",
    "--find",
    "original",
    "--replace",
    "edited",
    "--test",
    "example=node --version",
  ]
  for (const [at, args] of [
    [1, [join(plugin, "bin/format.mjs"), "write", "src/a.ts"]],
    [1, mutation],
    [2, mutation],
  ]) {
    put("src/a.ts", "original")
    const result = spawnSync(process.execPath, ["--import", "./during.mjs", ...args], {
      cwd: root,
      env: { HOME: home, PATH: dirname(process.execPath), REPLACE_AT: String(at) },
      encoding: "utf8",
    })
    assert.ifError(result.error)
    assert.equal(readFileSync(join(root, "src/a.ts"), "utf8"), "new edit", result.stderr)
    assert.equal(result.status, 1)
    assert.match(result.stderr + result.stdout, /changed/i)
    assert.deepEqual(readdirSync(join(root, "src")), ["a.ts"])
  }
})

test("files without a formatter or diagnostic need no Git probe or content read", (t) => {
  const f = fixture(t)
  f.put(".git/config", "")
  f.put("plain.txt", "untouched")
  f.put("pyproject.toml", "x".repeat(140_000))
  const result = spawnSync(process.execPath, [join(plugin, "bin/format.mjs"), "inspect", "plain.txt"], {
    cwd: f.root,
    env: { HOME: f.home, PATH: "" },
    encoding: "utf8",
  })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout).skipped, ["plain.txt"])
})

test("pre-edit rules, post-edit overflow and rechecking the same path", (t) => {
  const { put, fire, root } = fixture(t)
  put("src/CONTEXT.md", "Use stable keys")
  put(".oh-my-codex/rules/types.mdc", "---\npaths: [src/**/*.ts]\n---\nKeep strict types")
  const paths = Array.from({ length: 64 }, (_, i) => `src/${i}.ts`)
  for (const path of paths) put(path, "export {}")
  const event = (type, tool_input) =>
    fire(type, { tool_name: "apply_patch", tool_input }).hookSpecificOutput?.additionalContext ?? ""
  assert.match(event("PreToolUse", { paths }), /Use stable keys.*Keep strict types/)
  put("src/CONTEXT.md", "Keep keys unchanged")
  assert.match(event("PreToolUse", { paths }), /Keep keys unchanged/)
  put(".oh-my-codex/evidence/run/note.md", "---\npaths: [src/**/*.ts]\n---\nPrivate marker")
  linkSync(join(root, ".oh-my-codex/evidence/run/note.md"), join(root, ".oh-my-codex/rules/linked.md"))
  const partial = event("PreToolUse", { paths: [paths[0]] })
  assert.match(partial, /incomplete/)
  assert.doesNotMatch(partial, /Private marker/)
  for (const count of [11, 33, 64]) {
    const input = { paths: paths.slice(0, count) }
    const hint = event("PostToolUse", input)
    assert.match(hint, /incomplete|partial|omitted/i)
    assert.match(hint, /omo_status/)
  }
  put(paths[0], "export const x = 1")
  assert.match(event("PostToolUse", { paths: [paths[0]] }), /diagnostics/)
})

test("scope compares bytes across dirty files, shell writes, both rename sides, deletions and untracked files", (t) => {
  const { call, put, root, fire } = fixture(t)
  put("src/dirty.ts", "unsaved work")
  put("src/old.ts", "move")
  put("src/gone.ts", "remove")
  put("src/modified.ts", "old")
  put("src/.env", "private")
  const paths = ["src", "dest"]
  const { baseline } = call("status", { detail: "baseline", paths })
  renameSync(join(root, "src/old.ts"), join(root, "dest"))
  unlinkSync(join(root, "src/gone.ts"))
  put("src/modified.ts", "new")
  put("src-other/ignored.ts", "other")
  const command = "printf new > src/new.ts"
  assert.equal(spawnSync("sh", ["-c", command], { cwd: root }).status, 0)
  fire("PostToolUse", { tool_name: "Bash", tool_input: { command }, tool_response: { exit_code: 0 } })
  const inventory = call("status", { detail: "changes", baseline })
  assert.deepEqual(
    inventory.items.map(({ name, change }) => [name, change]),
    [
      ["dest", "added"],
      ["src/gone.ts", "deleted"],
      ["src/modified.ts", "modified"],
      ["src/new.ts", "added"],
      ["src/old.ts", "deleted"],
    ],
  )
  assert.equal(inventory.complete, false)
  assert.doesNotMatch(JSON.stringify(inventory), /private|unsaved work|\.env/)
  assert.throws(() => call("status", { detail: "changes", baseline }, { child: true }), /lead|worker/i)
  assert.throws(() => call("status", { detail: "baseline", paths: ["../"] }), /path/i)
  symlinkSync(root, join(root, "src/link"))
  assert.throws(() => call("status", { detail: "changes", baseline }), /link/i)
})

test("changes pages stop on a stale tree and never credit an inventory as a passing check", (t) => {
  const { call, home, put, fire } = fixture(t)
  write(home, ".codex/oh-my-codex/settings.json", { oh_my_codex: { claim_receipt_nudge: true } })
  fire("UserPromptSubmit", { prompt: "ulw verify" })
  const { baseline } = call("status", { detail: "baseline", paths: ["src"] })
  const changes = (page = {}) =>
    call("status", { detail: "changes", baseline, ...page }, { hostBound: true, turn: "turn-1" })
  for (let i = 1; i <= 64; i++) {
    put(
      "src/" + String(i).padStart(2, "0") + ".ts",
      i === 64 ? "// @ts-ignore\nexport const x: number = 'private text'" : "export {}",
    )
  }
  const { revision, nextCursor, items, total } = changes()
  assert.equal(total, 64)
  assert.equal(items.length, 32)
  const page = { revision, cursor: nextCursor }
  const rest = changes(page)
  assert.equal(rest.items.length, 32)
  assert.equal(rest.nextCursor, undefined)
  assert.equal(rest.items.at(-1).name, "src/64.ts")
  assert.equal(rest.items.at(-1).checked, false)
  assert.match(JSON.stringify(rest.items.at(-1)), /suppression/)
  assert.doesNotMatch(JSON.stringify(rest), /private text/)
  fire("PostToolUse", {
    tool_name: "Bash",
    tool_input: { command: "npm test" },
    tool_response: { exit_code: 0 },
  })
  put("src/64.ts", "export const x = 42")
  assert.throws(() => changes(page), /stale/i)
  assert.notEqual(changes().revision, revision)
  assert.equal(fire("Stop", { last_assistant_message: "Tests passed." }).decision, "block")
})

test("a workspace Git executable cannot run from a post-edit hook", {
  skip: process.platform === "win32",
}, (t) => {
  const { root, data, home, put, input } = fixture(t)
  put(".git/config", "")
  put("git", "#!/bin/sh\n: > ran\nexit 0")
  chmodSync(join(root, "git"), 0o755)
  put("file.ts", "export {}")
  const result = spawnSync(process.execPath, [join(plugin, "bin/hook.mjs")], {
    cwd: root,
    env: { HOME: home, PLUGIN_ROOT: plugin, PLUGIN_DATA: data, PATH: root },
    input: JSON.stringify({
      ...input,
      hook_event_name: "PostToolUse",
      tool_name: "Write",
      tool_input: { path: "file.ts" },
    }),
    encoding: "utf8",
    timeout: 5000,
  })
  assert.equal(result.status, 0)
  assert.equal(existsSync(join(root, "ran")), false)
  assert.match(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, /incomplete/)
})
