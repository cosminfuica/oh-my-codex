import test from "node:test"
import assert from "node:assert/strict"
import { chmodSync, existsSync, linkSync, readFileSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { fixture, plugin } from "./fixture.mjs"
import { planEdits } from "../plugins/oh-my-codex/lib/post-edit.mjs"
import { config } from "../plugins/oh-my-codex/lib/config.mjs"
import { write } from "../plugins/oh-my-codex/lib/storage.mjs"

test("Native marker selection and language filters operate on edited sources only", t => {
  for (const [marker, file, name] of [
    ["Cargo.toml", "lib.rs", "rustfmt"], ["go.mod", "main.go", "gofmt"],
    ["pyproject.toml", "main.py", "ruff"], ["biome.jsonc", "main.ts", "biome"],
    [".prettierrc.json", "main.ts", "prettier"],
  ]) {
    const { root, home, put } = fixture(t)
    put(file, "sample\n")
    put(marker, marker === "pyproject.toml" ? "[tool.ruff]\n" : "{}")
    const plan = () => planEdits(root, [file, "gone.ts", file], config(root, home))
    assert.equal(plan().length, 1)
    assert.equal(plan()[0].format.tool, name)
    const language = file.endsWith(".ts") ? "typescript" : file.endsWith(".py") ? "python" : file.split(".").pop()
    put(".oh-my-codex/settings.json", { "[native]": { formatOnMutation: { languages: { [language]: false } } } })
    assert.equal(plan()[0].format, undefined)
    assert.equal(plan()[0].diagnostics, true)
    write(home, ".codex/oh-my-codex/settings.json", { "[native]": { oh_my_codex: { diagnostics: false } } })
    assert.deepEqual(plan(), [])
  }
})

test("post-edit hook normalizes structured moves and input patches without running tooling", t => {
  const { put, fire, root } = fixture(t)
  put("biome.json", "{}")
  put("src/a.ts", "export {}")
  put("src/b.ts", "export {}")
  put("node_modules/.bin/biome", "#!/bin/sh\ntouch ran")
  chmodSync(join(root, "node_modules/.bin/biome"), 0o755)
  const edit = tool_input => fire("PostToolUse", { tool_name: "apply_patch", tool_input }).hookSpecificOutput?.additionalContext ?? ""
  assert.match(edit({ changes: [{ path: "old.ts", movePath: "src/a.ts" }] }), /biome.+format\.mjs.+diagnostics/)
  assert.equal(edit({ filePaths: ["src/a.ts"] }), "")
  assert.match(edit({ input: "*** Begin Patch\r\n*** Update File: src/b.ts\r\n*** End Patch" }), /src\/b\.ts/)
  assert.equal(existsSync(join(root, "ran")), false)
})

test("formatter check and write pass an exact argv element and reject links, traversal and missing binaries", t => {
  const { put, root, home } = fixture(t)
  const file = "src/file with spaces.js"
  const fmt = (action, path = file) => spawnSync(process.execPath, [join(plugin, "bin/format.mjs"), action, path],
    { cwd: root, env: { HOME: home, PATH: root }, encoding: "utf8" })
  put(".prettierrc", "{}")
  put(".oh-my-codex/settings.json", { formatOnMutation: { mode: "required" } })
  put(file, "old")
  assert.equal(JSON.parse(fmt("inspect").stdout).results[0].mode, "required")
  assert.equal(fmt("check").status, 1)
  assert.equal(JSON.parse(fmt("check").stdout).results[0].status, "missing")
  put("node_modules/.bin/prettier", `#!/bin/sh
[ "$#" = 2 ] || exit 4
case "$1" in
  --write) printf 'verified\\n' > "$2";;
  --check) read -r line < "$2"; [ "$line" = "verified" ] || exit 1;;
  *) exit 2;;
esac
`)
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
