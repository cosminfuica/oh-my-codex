import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs"
import { delimiter, dirname, join, relative, resolve, sep } from "node:path"
import { test } from "node:test"
import { fixture, plugin } from "./fixture.mjs"
import reference from "./fixtures/parity/outputs-5.1.183.json" with { type: "json" }

const scripts = join(plugin, "skills/programming/scripts")

function scaffold(f, script, args, status = 0) {
  const child = spawnSync(
    process.execPath,
    ["--experimental-strip-types", join(scripts, script + ".ts"), ...args],
    {
      cwd: f.root,
      env: { HOME: f.home, PATH: f.home },
      encoding: "utf8",
      timeout: 10_000,
    },
  )
  assert.ifError(child.error)
  assert.equal(child.status, status, child.stderr)
  return child.stderr
}

for (const { script, args, files } of reference.programs) {
  test(script + " emits the captured 5.1.183 file set and bytes", (t) => {
    const f = fixture(t)
    // Both releases see identical minimal tool output. Go exercises the offline fallback.
    const tool = (name, body) =>
      writeFileSync(join(f.home, name), "#!/bin/sh\n" + body + "\n", { mode: 0o700 })
    tool(
      "uv",
      'if [ "$1" = init ]; then /bin/mkdir -p "$3/src/$3"; echo "[project]" > "$3/pyproject.toml"; fi',
    )
    tool("cargo", `/bin/mkdir -p "$2/src"\necho 'edition = "2024"' > "$2/Cargo.toml"`)
    scaffold(f, script, args)
    const actual = {}
    for (const entry of readdirSync(f.root, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue
      assert(entry.isFile())
      const path = join(entry.parentPath, entry.name)
      actual[relative(f.root, path).split(sep).join("/")] = createHash("sha256")
        .update(readFileSync(path))
        .digest("hex")
    }
    assert.deepEqual(actual, files)
  })
}

test("the installed Go generator writes a complete LF project with no Go or Bun on PATH", (t) => {
  const f = fixture(t)
  const args = ["service", "--path", f.root, "--module", "example.com/demo", "--purpose", "billing"]
  const source = (name) => readFileSync(join(f.root, "service", name), "utf8")
  scaffold(f, "go/new-project", args)
  assert.equal(source("go.mod"), "module example.com/demo\n\ngo 1.26\n")
  assert.match(source("cmd/server/main.go"), /"example.com\/demo\/internal\/cmd"/)
  assert.match(source("AGENTS.md"), /Go 1\.26\+ billing/)
  assert.match(source(".editorconfig"), /end_of_line = lf/)
  assert.match(source(".golangci.yml"), /check: \[switch, mapliteral, typeswitch\]/)
  assert.match(source(".github/workflows/ci.yml"), /go-version-file: go.mod/)
  const files = readdirSync(join(f.root, "service"), { recursive: true, withFileTypes: true }).filter(
    (entry) => entry.isFile(),
  )
  assert.equal(files.length, 11)
  for (const file of files) assert.doesNotMatch(readFileSync(join(file.parentPath, file.name), "utf8"), /\r/)
  f.put("service/go.mod", "keep")
  assert.match(scaffold(f, "go/new-project", args, 1), /already exists/)
  assert.equal(source("go.mod"), "keep")
})

test("the TypeScript generator includes both tool configurations, a working health test and its plugin", (t) => {
  const f = fixture(t)
  scaffold(f, "typescript/new-project", ["demo"])
  const read = (file) => readFileSync(join(f.root, "demo", file), "utf8")
  const pkg = JSON.parse(read("package.json"))
  assert.equal(pkg.devDependencies.typescript, "^7.1.2")
  assert.equal(pkg.dependencies.hono, "^5.0.3")
  assert.equal(JSON.parse(read(".oxfmtrc.json")).printWidth, 100)
  const config = JSON.parse(read(".oxlintrc.json"))
  assert.equal(config.rules["typescript/no-explicit-any"], "error")
  assert.match(read(config.jsPlugins[0].specifier), /require-suppression-reason/)
  assert.match(read("src/index.ts"), /export const app = new Hono/)
  assert.match(read("src/index.test.ts"), /expect\(response.status\).toBe\(200\)/)
  const { compilerOptions } = JSON.parse(read("tsconfig.json"))
  assert.equal(compilerOptions.esModuleInterop, true)
  assert.equal(compilerOptions.forceConsistentCasingInFileNames, undefined)
  assert.match(scaffold(f, "typescript/new-project", ["demo"], 1), /already exists/)
})

test("Node can generate a Python script and report unavailable language tools without creating a project", (t) => {
  const f = fixture(t)
  scaffold(f, "python/new-script", ["demo", "--output", "demo.py", "--deps", "polars"])
  assert.match(readFileSync(join(f.root, "demo.py"), "utf8"), /# \/\/\/ script[\s\S]*"polars"/)
  for (const [language, tool] of [
    ["rust", "cargo"],
    ["python", "uv"],
  ]) {
    assert.match(scaffold(f, language + "/new-project", ["demo"], 1), new RegExp(tool))
    assert.equal(existsSync(join(f.root, "demo")), false)
  }
})

test("generators refuse existing Python files and Rust projects before writing or starting a tool", (t) => {
  const f = fixture(t)
  f.put("script.py", "keep python")
  f.put("rust-project/src/main.rs", "keep rust")
  symlinkSync(join(f.root, "script.py"), join(f.root, "link.py"))
  for (const dest of ["script.py", "link.py"]) {
    assert.match(scaffold(f, "python/new-script", ["tool", "--output", dest], 1), /exists/i)
    assert.equal(readFileSync(join(f.root, "script.py"), "utf8"), "keep python")
  }
  assert.match(scaffold(f, "rust/new-project", ["rust-project"], 1), /exists/i)
  assert.equal(readFileSync(join(f.root, "rust-project/src/main.rs"), "utf8"), "keep rust")
  assert.deepEqual(readdirSync(join(f.root, "rust-project")), ["src"])
})

for (const [language, extension, declaration] of [
  ["go", "go", "const valueN = N"],
  ["rust", "rs", "pub const VALUE_N: usize = N;"],
  ["typescript", "ts", "export const valueN = N"],
]) {
  test(
    language + " reports 251 source lines, excluding comments and respecting only early exceptions",
    (t) => {
      const f = fixture(t)
      const ts = language === "typescript"
      const script = join(scripts, language, "check-no-excuse-rules." + (ts ? "ts" : "sh"))
      const args = ts ? ["--experimental-strip-types", script] : [script]
      const inspect = (files) =>
        spawnSync(ts ? process.execPath : "bash", [...args, ...files], {
          cwd: f.root,
          env: { HOME: f.home, PATH: [dirname(process.execPath), process.env.PATH].join(delimiter) },
          encoding: "utf8",
          timeout: 20_000,
        })
      const prefix = "/* documentation\nmore lines\n*/\n// TODO: update (@reviewer)\n\n"
      const lines = Array.from({ length: 251 }, (_, i) => declaration.replaceAll("N", String(i))).join("\n")
      const mark = ts ? "// allow: SIZE_OK large table\n" : "// SIZE_OK: large table\n"
      const names = ["small", "large", "allowed", "late"].map((n) => n + "." + extension)
      f.put(names[0], prefix + lines.slice(0, lines.lastIndexOf("\n")) + "\n")
      f.put(names[1], prefix + lines + "\n")
      f.put(names[2], mark + lines + "\n")
      f.put(names[3], "\n".repeat(10) + mark + lines + "\n")
      if (ts) {
        const missing = inspect([names[0]])
        assert.equal(missing.status, 2)
        assert.match(missing.stderr, /cannot resolve "typescript"/)
        const compiler = resolve(import.meta.dirname, "../node_modules/tsrs")
        if (!existsSync(compiler)) return t.diagnostic("No local TS7 compiler. Checked missing dependency.")
        mkdirSync(join(f.root, "node_modules"))
        symlinkSync(compiler, join(f.root, "node_modules/typescript"), "junction")
      }
      const result = inspect(names)
      assert.ifError(result.error)
      assert.equal(result.status, 1, result.stderr)
      const violations = result.stderr.split("\n").filter((line) => line.includes("[oversized-file]"))
      assert.equal(violations.length, 2, result.stderr)
      assert.match(violations[0], /large\./)
      assert.match(violations[1], /late\./)
      const clean = inspect([names[0], names[2]])
      assert.ifError(clean.error)
      assert.equal(clean.status, 0, clean.stderr)
      if (language === "go") {
        f.put("owner.go", "package sample\n// TODO: revisit\n")
        assert.match(inspect(["owner.go"]).stderr, /\[todo-no-owner\]/)
      }
      if (ts) {
        f.put("bad.ts", "interface Item { value: any }\nfunction use(arg: any): any { return arg }\n")
        const bad = inspect(["bad.ts"])
        assert.equal(bad.status, 1)
        assert.equal(bad.stderr.match(/\[no-any-annotation\]/g)?.length, 2, bad.stderr)
        assert.match(bad.stderr, /\[no-explicit-any-return\]/)
      }
    },
  )
}
