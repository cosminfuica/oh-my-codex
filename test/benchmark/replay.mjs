// Offline replay of the four observed solutions. No model or login is used.
import { cpSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execFileSync, spawnSync } from "node:child_process"
import assert from "node:assert/strict"

const base = import.meta.dirname
const sandbox = mkdtempSync(join(tmpdir(), "omo-benchmark-"))
try {
  for (const [name, script, total, baseline] of [
    ["intervals", "grade.mjs", 15, 2],
    ["cache", "grade-cache.mjs", 18, 5],
  ]) {
    for (const source of ["baseline", "omo", "codex"]) {
      const cwd = join(sandbox, name + "-" + source)
      cpSync(join(base, name), cwd, { recursive: true })
      if (source !== "baseline") {
        execFileSync("git", ["apply", join(base, "results", name + "-" + source + ".patch")], { cwd })
      }
      const result = spawnSync(process.execPath, [join(base, script), cwd], {
        encoding: "utf8",
        cwd,
        timeout: 30_000,
      })
      assert.ok(result.status === 0 || (source === "baseline" && result.status === 1), result.stderr)
      const score = JSON.parse(result.stdout)
      console.log(`${name} / ${source}    ${score.passed}/${score.total}`)
      assert.equal(score.total, total)
      assert.equal(score.passed, source === "baseline" ? baseline : total, result.stdout)
    }
  }
} finally {
  rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 })
}
