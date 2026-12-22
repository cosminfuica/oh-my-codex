import { readFileSync } from "node:fs"
import { pathToFileURL } from "node:url"

// Keep the size check lexical. A comment can end before code on the same line.
export function oversized(source, language) {
  const marker = language === "typescript" ? /^\s*allow:\s*SIZE_OK\b/ : /\bSIZE_OK\s*[-:]\s*\S/
  let count = 0
  let block = 0
  let quote
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    let code = Boolean(quote)
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      const next = line[i + 1]
      if (block) {
        if (ch === "*" && next === "/") {
          block--
          i++
        } else if (language === "rust" && ch === "/" && next === "*") {
          block++
          i++
        }
      } else if (quote) {
        if (ch === quote) quote = undefined
        else if (ch === "\\" && !(language === "go" && quote === "`")) i++
      } else if (ch === "/" && next === "/") {
        if (index < 10 && marker.test(line.slice(i + 2))) return 0
        break
      } else if (ch === "/" && next === "*") {
        block++
        i++
      } else if (!/\s/.test(ch)) {
        code = true
        if (ch === '"' || ch === "`" || (ch === "'" && language !== "rust")) quote = ch
      }
    }
    if (code) count++
    if (quote !== "`" && language !== "rust") quote = undefined
  }
  return count > 250 ? count : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(oversized(readFileSync(process.argv[3], "utf8"), process.argv[2]))
}
