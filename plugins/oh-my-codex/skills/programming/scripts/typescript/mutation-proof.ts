#!/usr/bin/env node
/**
 * Prove that a test can fail: apply one exact-match edit to a production file, run each test
 * command against the mutated owner, then restore the original bytes and verify their hash.
 *
 * Usage:
 *   node --experimental-strip-types scripts/typescript/mutation-proof.ts --file <path> --find <text> --replace <text> \
 *     --test '<label>=<argv...>' [--test ...] [--cwd <dir>] [--json]
 *
 *   --test takes "label=command words"; the command is split on spaces and quoting is not
 *   supported, so select a test by a pattern without spaces or run the whole file.
 *
 * Use a disposable workspace. Red means a nonzero test exit. Inspect the failure before attributing it.
 * Exit codes: 0 ran and restored, 1 error, 2 usage, 130/143 interrupted.
 * Never restore over a superseding change. Discard the isolated copy after an interrupted or failed run.
 * Read references/testing/junk-classes.md "Proof rule" for how to read a candidate/keeper pair.
 */

import { execFile } from "node:child_process"
import { isUtf8 } from "node:buffer"
import { readFileSync, realpathSync, statSync } from "node:fs"
import { relative, resolve } from "node:path"
import process from "node:process"
import { parseArgs } from "node:util"
import { editableFile } from "../../../../lib/mcp/workspace.mjs"
import { check, digest, write } from "../../../../lib/storage.mjs"

export type MutationTest = { readonly label: string; readonly command: readonly string[] }

export type MutationOutcome = {
  readonly label: string
  readonly command: readonly string[]
  readonly exitCode: number
  readonly verdict: "red" | "green"
  readonly outputTail: string
}

export type MutationResult = {
  readonly file: string
  readonly find: string
  readonly replace: string
  readonly originalSha256: string
  readonly restoredSha256: string
  readonly outcomes: readonly MutationOutcome[]
}

export class MutationError extends Error {
  readonly kind: "FIND_EMPTY" | "FIND_NOT_UNIQUE" | "NO_CHANGE" | "RESTORE_MISMATCH"

  constructor(kind: MutationError["kind"], message: string) {
    super(message)
    this.kind = kind
    this.name = "MutationError"
  }
}

async function runCaptured(
  command: readonly string[],
  cwd: string,
  signal: AbortSignal,
): Promise<{ readonly exitCode: number; readonly outputTail: string }> {
  const [file, ...args] = command
  if (!file) throw new TypeError("Missing test command")
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { cwd, signal, timeout: 300_000, killSignal: "SIGKILL" }, (err, stdout, stderr) => {
      if (err && (typeof err.code !== "number" || err.killed || err.signal)) return reject(err)
      const lines = `${stdout}${stderr}`.trimEnd().split("\n")
      resolve({ exitCode: typeof err?.code === "number" ? err.code : 0, outputTail: lines.slice(-30).join("\n") })
    })
    child.stdin?.end()
  })
}

export async function runMutation(options: {
  readonly cwd: string
  readonly file: string
  readonly find: string
  readonly replace: string
  readonly tests: readonly MutationTest[]
}): Promise<MutationResult> {
  if (options.find.length === 0) throw new MutationError("FIND_EMPTY", `${options.file}: find text is empty`)
  if (options.find === options.replace) throw new MutationError("NO_CHANGE", "Replacement must change the owner")
  const cwd = realpathSync(options.cwd)
  const file = relative(cwd, resolve(cwd, options.file))
  const owner = () => editableFile(cwd, file)
  const initial = statSync(owner())
  check(initial.size <= 16 * 1024 * 1024, "Mutation owner too large")
  const original = readFileSync(owner())
  check(isUtf8(original) && !original.includes(0), "Expected UTF-8 source text")
  const text = original.toString("utf8")
  const occurrences = text.split(options.find).length - 1
  if (occurrences !== 1) {
    throw new MutationError("FIND_NOT_UNIQUE", `${options.file}: find matched ${occurrences} times (need exactly 1)`)
  }
  const originalSha256 = digest(original)
  const mutation = text.replace(options.find, () => options.replace)
  const mode = initial.mode & 0o777
  const outcomes: MutationOutcome[] = []
  const controller = new AbortController()
  const interrupt = (signal: NodeJS.Signals): void => {
    process.exitCode = signal === "SIGINT" ? 130 : 143
    controller.abort()
  }
  process.on("SIGINT", interrupt)
  process.on("SIGTERM", interrupt)
  try {
    write(cwd, file, mutation, mode, () => {
      const current = statSync(owner())
      check(current.ino === initial.ino && current.ctimeMs === initial.ctimeMs &&
        readFileSync(owner()).equals(original), "Mutation owner changed before write")
    })
    const written = statSync(owner(), { bigint: true })
    const verify = () => {
      const current = statSync(owner(), { bigint: true })
      check(current.ino === written.ino && current.ctimeNs === written.ctimeNs &&
        readFileSync(owner()).equals(Buffer.from(mutation)), "Mutation owner changed. Refusing to overwrite it.")
    }
    try {
      for (const test of options.tests) {
        verify()
        const run = await runCaptured(test.command, cwd, controller.signal)
        controller.signal.throwIfAborted()
        outcomes.push({
          label: test.label,
          command: test.command,
          exitCode: run.exitCode,
          verdict: run.exitCode === 0 ? "green" : "red",
          outputTail: run.outputTail,
        })
      }
    } finally {
      write(cwd, file, text, mode, verify)
    }
  } finally {
    process.off("SIGINT", interrupt)
    process.off("SIGTERM", interrupt)
  }
  const restoredSha256 = digest(readFileSync(owner()))
  if (restoredSha256 !== originalSha256) {
    throw new MutationError("RESTORE_MISMATCH", `${options.file} not restored byte for byte`)
  }
  return { file: options.file, find: options.find, replace: options.replace, originalSha256, restoredSha256, outcomes }
}

function parseTest(spec: string): MutationTest | undefined {
  const separator = spec.indexOf("=")
  if (separator <= 0) return undefined
  const label = spec.slice(0, separator)
  const command = spec
    .slice(separator + 1)
    .split(" ")
    .filter((word) => word.length > 0)
  return command.length === 0 ? undefined : { label, command }
}

function usage(): number {
  console.error(
    "usage: mutation-proof.ts --file <path> --find <text> --replace <text> --test '<label>=<argv...>' [--test ...] [--cwd <dir>] [--json]",
  )
  return 2
}

async function main(argv: readonly string[]): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      file: { type: "string" },
      find: { type: "string" },
      replace: { type: "string" },
      test: { type: "string", multiple: true },
      cwd: { type: "string", default: process.cwd() },
      json: { type: "boolean", default: false },
    },
    strict: true,
  })
  if (
    values.file === undefined ||
    values.find === undefined ||
    values.replace === undefined ||
    values.test === undefined
  ) {
    return usage()
  }
  const tests: MutationTest[] = []
  for (const spec of values.test) {
    const parsed = parseTest(spec)
    if (parsed === undefined) return usage()
    tests.push(parsed)
  }
  try {
    const result = await runMutation({
      cwd: values.cwd ?? process.cwd(),
      file: values.file,
      find: values.find,
      replace: values.replace,
      tests,
    })
    if (values.json) {
      console.log(JSON.stringify(result, null, 2))
    } else {
      for (const outcome of result.outcomes)
        console.log(`${outcome.label}: ${outcome.verdict} (exit ${outcome.exitCode})`)
      console.log(`restored ${result.file} (sha256 ${result.restoredSha256.slice(0, 12)})`)
    }
    return 0
  } catch (error) {
    if (error instanceof MutationError) {
      console.error(`mutation-proof: ${error.kind}: ${error.message}`)
      return 1
    }
    console.error("mutation-proof:", error instanceof Error ? error.message : error)
    return process.exitCode === 130 || process.exitCode === 143 ? process.exitCode : 1
  }
}

if (import.meta.main ?? (process.argv[1] === import.meta.filename)) process.exitCode = await main(process.argv.slice(2))
