#!/usr/bin/env node
// Thin CLI over the detect SDK (index.ts). Usage:
//   node --experimental-strip-types cli.ts [--json] [--reflow] [--playwright] [--config <file.json>] <file-or-dir-or-url>...
// Exit 0 no error or warning findings, 1 findings that fail the gate, 2 usage or render failure.
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { collectFiles } from "../perfection/collect-files.ts"
import { SCRIPT_ERROR_PROBE } from "./snapshot/collect.ts"
import { capture } from "./render/webview.ts"
import {
  type DetectConfig,
  detectFiles,
  detectPage,
  type Finding,
  formatFindingsText,
  hasFailures,
  parseConfig,
  RenderError,
  type Renderer,
  sortFindings,
} from "./index.ts"

type Args = {
  readonly json: boolean
  readonly reflow: boolean
  readonly playwright: boolean
  readonly config: DetectConfig
  readonly targets: readonly string[]
}

function readConfig(path: string): DetectConfig | string {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, "utf8"))
  } catch (error) {
    // no-excuse-ok: catch (CLI boundary: an unreadable or malformed config file is a usage error reported as exit 2)
    if (error instanceof Error) return error.message
    throw error
  }
  return parseConfig(raw)
}

function parseArgs(argv: readonly string[]): Args | string {
  let json = false
  let reflow = false
  let playwright = false
  let config: DetectConfig = {}
  const targets: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? ""
    if (a === "--json") json = true
    else if (a === "--reflow") reflow = true
    else if (a === "--playwright") playwright = true
    else if (a === "--config") {
      const path = argv[++i]
      if (!path) return "--config needs a file"
      const parsed = readConfig(path)
      if (typeof parsed === "string") return `${path}: ${parsed}`
      config = parsed
    } else targets.push(a)
  }
  return targets.length === 0 ? "no targets" : { json, reflow, playwright, config, targets }
}

// Only --playwright may load executable code from the caller's project.
async function projectRenderer(): Promise<Renderer> {
  try {
    const project = createRequire(resolve("package.json"))
    const browser = await project("playwright").chromium.launch({ headless: true })
    return {
      async render({ target, viewport, contentStress }) {
        if (target.kind !== "url") throw new RenderError("CLI", "Expected a file or URL")
        try {
          const page = await browser.newPage({ viewport })
          try {
            await page.addInitScript({ content: SCRIPT_ERROR_PROBE })
            await page.goto(target.url, { timeout: 15_000 })
            return await capture((script) => page.evaluate(script), contentStress)
          } finally {
            await page.close()
          }
        } catch (error) {
          throw new RenderError(target.url, error)
        }
      },
      close: () => browser.close(),
    }
  } catch (error) {
    throw new RenderError("project Playwright Chromium", error)
  }
}

async function main(argv: readonly string[]): Promise<number> {
  const args = parseArgs(argv)
  if (typeof args === "string") {
    process.stderr.write(
      `frontend-detect: ${args}\nusage: cli.ts [--json] [--reflow] [--playwright] [--config <file.json>] <file-or-dir-or-url>...\n`,
    )
    return 2
  }
  const urls = args.targets.filter((t) => /^https?:\/\//.test(t))
  const { paths, missing } = collectFiles(args.targets.filter((t) => !urls.includes(t)))
  if (missing.length > 0) {
    process.stderr.write(`frontend-detect: cannot read ${missing.join(", ")}\n`)
    return 2
  }
  const pages = urls.length || paths.some((path) => /\.html?$/i.test(path))
  const renderer = args.playwright && pages ? await projectRenderer() : undefined
  try {
    const options = { config: args.config, reflow: args.reflow, ...(renderer && { renderer }) }
    const findings: Finding[] = [...(await detectFiles(paths, options))]
    for (const url of urls) findings.push(...(await detectPage({ kind: "url", url }, { ...options, file: url })))
    const sorted = sortFindings(findings)
    process.stdout.write(args.json ? `${JSON.stringify(sorted, null, 2)}\n` : formatFindingsText(sorted))
    return hasFailures(sorted) ? 1 : 0
  } finally {
    await renderer?.close()
  }
}

try {
  process.exitCode = await main(process.argv.slice(2))
} catch (error) {
  // no-excuse-ok: catch (CLI boundary: a render failure is reported as exit 2, anything else propagates)
  if (!(error instanceof RenderError)) throw error
  process.stderr.write(`frontend-detect: ${error.message}\n`)
  process.exitCode = 2
}
