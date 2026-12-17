#!/usr/bin/env node
import { config } from "../lib/config.mjs"
import { formatFile, planEdits } from "../lib/post-edit.mjs"
import { check } from "../lib/storage.mjs"

try {
  const [action, ...files] = process.argv.slice(2)
  check(
    files.length && ["inspect", "check", "write"].includes(action),
    "Usage: node bin/format.mjs inspect|check|write <relative file> [...]",
  )
  const root = process.cwd()
  const settings = config(root)
  const plan = planEdits(root, files, settings).filter((row) => row.format)
  const results = plan.map((row) => (action === "inspect" ? row : formatFile(root, row, action, settings)))
  const skipped = files.filter((file) => !plan.some((row) => row.name === file))
  console.log(JSON.stringify({ action, results, skipped }, null, 2))
  if (action !== "inspect" && (skipped.length || !results.length || results.some((r) => r.status !== "ok"))) {
    process.exitCode = 1
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
