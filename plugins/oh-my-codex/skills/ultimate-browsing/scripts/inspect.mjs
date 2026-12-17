import { snapshot } from "../../browser/scripts/snapshot.mjs"
import { parseHtml, PROSE_BREAKS } from "../../ulw-research/scripts/html-lite.mjs"
import { check } from "../../../lib/storage.mjs"

const skip = new Set(["script", "style", "svg", "template", "head", "noscript"])
const targets = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "a", "button", "p", "li", "tr", "label"])

snapshot("ultimate-browsing", (html, query) => {
  const matches = []
  function visit({ attrs, children, tag, line, text }, depth) {
    check(depth < 128, "HTML nesting too deep")
    if (tag === "#text") return text
    if (skip.has(tag) || Object.hasOwn(attrs, "hidden") || attrs["aria-hidden"] === "true") return ""
    const body = children.map((child) => visit(child, depth + 1)).join("")
    // Keep individual row matches out of enclosing rows and list items.
    if (tag === "table") return " "
    if (targets.has(tag)) {
      const label = body.replaceAll(/\s+/g, " ").trim()
      if (label.toLowerCase().includes(query)) matches.push({ tag, line, text: label })
    }
    return PROSE_BREAKS.has(tag) ? " " + body + " " : body
  }
  visit(parseHtml(html), 0)
  return matches
})
