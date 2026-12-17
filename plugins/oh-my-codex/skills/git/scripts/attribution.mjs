#!/usr/bin/env node
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { devNull } from "node:os"
import { config } from "../../../lib/config.mjs"
import { check } from "../../../lib/storage.mjs"

function git(args, options) {
  const result = spawnSync("git", args, { encoding: "utf8", ...options })
  check(result.status === 0, `Cannot run git ${args[0]} in this worktree`)
  return result.stdout
}

// --parse disables trailer commands but still rewrites configured aliases. Read literal keys.
function trailers(message) {
  return git(["interpret-trailers", "--parse", "--no-divider"], {
    input: message,
    env: { PATH: process.env.PATH, GIT_DIR: devNull, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" },
  })
}

function main([action, identity, ...extra]) {
  const add = action === "--add-co-author"
  check(
    (add || action === "--verify-co-author") && identity && !extra.length,
    'Usage: attribution.mjs (--add-co-author | --verify-co-author) "Name <email>" < message',
  )
  const match = /^([^<>]+) <([^<>\s@]+@[^<>\s@]+)>$/u.exec(identity)
  check(
    match && match[1] === match[1].trim() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(identity),
    "Expected one single-line co-author name and email",
  )
  const root = git(["rev-parse", "--show-toplevel"]).replace(/\r?\n$/, "")
  const settings = config(root)
  check(!settings.invalid && settings.attribution, "Attribution disabled or invalid settings")

  const message = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(0))
  const eol = message.includes("\r\n") ? "\r\n" : "\n"
  const lines = message.split(eol)
  const end = lines.findLastIndex((line) => line.trim()) + 1
  check(end && !lines.some((line) => /[\r\n\0]/.test(line)), "Expected a nonempty LF or CRLF message")

  const before = trailers(message)
  const email = `<${match[2]}>`.toLowerCase()
  const matches = before
    .split("\n")
    .filter((line) => /^co-authored-by:/i.test(line) && line.toLowerCase().includes(email))
  if (matches.length || !add) {
    check(
      matches.length === 1 && matches[0].replace(/^co-authored-by: /i, "") === identity,
      "Missing, conflicting or duplicate co-author trailer",
    )
    if (add) process.stdout.write(message)
    return
  }

  // Git normalizes spacing on output. Insert into the original and compare the parsed trailers.
  const line = `Co-authored-by: ${identity}`
  lines.splice(end, 0, ...(before ? [] : [""]), line)
  const candidate = lines.join(eol)
  check(trailers(candidate) === before + line + "\n", "Cannot preserve and verify trailers")
  process.stdout.write(candidate)
}

try {
  main(process.argv.slice(2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
