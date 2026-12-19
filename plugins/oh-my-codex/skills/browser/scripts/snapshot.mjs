import { config } from "../../../lib/config.mjs"
import { readSource } from "../../../lib/mcp/read.mjs"
import { check, digest, string } from "../../../lib/storage.mjs"
import { webContent } from "../../../lib/web-content.mjs"

// Only read a supplied workspace export. Never fetch URLs, run scripts or write a receipt.
export function snapshot(skill, search) {
  try {
    const [path, phrase, expected, ...extra] = process.argv.slice(2)
    check(path && !extra.length, "Supply a relative export path, search phrase and optional revision")
    const query = string(phrase, "search phrase", 256).toLowerCase()
    const root = process.cwd()
    const settings = config(root)
    check(!settings.warnings.length, "Check Oh My Codex settings before reading supplied material")
    check(!settings.disabledSkills.includes(skill), "Disabled OMO skill")
    let page
    let text = ""
    for (let i = 0; i < 8; i++) {
      page = readSource({ root }, { path, offset: page?.nextOffset, revision: page?.revision }, settings)
      text += page.text
      if (!page.nextOffset) break
    }
    check(!page.nextOffset, "Split the export into smaller sections before searching")
    const revision = digest(JSON.stringify([skill, path, query, text]))
    check(expected === undefined || expected === revision, "Stale export or query. Restart the inspection.")
    const matches = search(text, query)
    console.log(
      JSON.stringify({
        live: false,
        ...webContent(text),
        revision,
        matches: matches.slice(0, 20),
        truncated: matches.length > 20,
      }),
    )
  } catch (error) {
    console.error(error instanceof SyntaxError ? "Invalid export JSON" : error.message)
    process.exitCode = 1
  }
}
