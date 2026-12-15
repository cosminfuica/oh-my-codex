import test from "node:test"
import assert from "node:assert/strict"
import { chmodSync, existsSync, linkSync, readFileSync, symlinkSync } from "node:fs"
import { join } from "node:path"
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
  const fmt = (action, path = file) =>
    spawnSync(process.execPath, [join(plugin, "bin/format.mjs"), action, path], {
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
[ "$#" = 2 ] || exit 4
case "$1" in
  --write) printf 'verified\\n' > "$2";;
  --check) read -r line < "$2"; [ "$line" = "verified" ] || exit 1;;
  *) exit 2;;
esac
`,
  )
  chmodSync(join(root, "node_modules/.bin/prettier"), 0o755)
  assert.equal(fmt("check").status, 1)
  assert.equal(readFileSync(join(root, file), "utf8"), "old")
  assert.equal(fmt("write").status, 0)
  assert.equal(fmt("check").status, 0)
  symlinkSync(join(root, file), join(root, "indirect.js"))
  assert.equal(fmt("write", "indirect.js").status, 1)
  linkSync(join(root, file), join(root, "hard.js"))
  assert.equal(fmt("write", "hard.js").status, 1)
  assert.equal(fmt("write", "../parent.js").status, 1)
  assert.equal(fmt("write", "node_modules/.bin/prettier").status, 1)
})
