import { dirname, relative, resolve, sep } from "node:path"
import { list, read } from "./storage.mjs"

function matches(pattern, file, budget) {
  // Bounded glob matching. A project-supplied run of wildcards cannot cause
  // regex backtracking. The row at i describes matches ending before file[i].
  if (!pattern || pattern.length > 200 || file.length > 1024) return false
  const cost = pattern.length * file.length
  if (cost > budget.remaining) return false
  budget.remaining -= cost
  const tokens = pattern.match(/\*\*\/|\*\*|\*|\?|./g)
  let prev = new Uint8Array(file.length + 1),
    next = prev.slice()
  prev[0] = 1
  for (const token of tokens) {
    const star = token === "*" || token === "**"
    const dirs = token === "**/"
    next[0] = star || dirs ? prev[0] : 0
    let seen = prev[0]
    for (let i = 1; i <= file.length; i++) {
      const ch = file[i - 1]
      if (dirs) next[i] = prev[i] || (ch === "/" && seen)
      else if (star) next[i] = prev[i] || ((token === "**" || ch !== "/") && next[i - 1])
      else next[i] = prev[i - 1] && (token === "?" ? ch !== "/" : ch === token)
      seen ||= prev[i]
    }
    ;[prev, next] = [next, prev]
  }
  return Boolean(prev[file.length])
}

function scopedRule(text, files, budget) {
  if (!/^---\r?\n/.test(text)) return files ? "" : text
  const header = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!header) return ""
  const field = header[1].match(/^(?:paths|globs):[ \t]*([^\r\n]*(?:\r?\n\s+-[^\r\n]*)*)/m)
  const always = /^alwaysApply:\s*true\s*$/im.test(header[1])
  const patterns = field?.[1]
    .replaceAll(/[[\]"']/g, "")
    .split(/,|\r?\n/)
    .map((x) => x.trim().replace(/^-\s+/, ""))
    .filter(Boolean)
  const include =
    always || !patterns?.length
      ? !files
      : files?.some((f) => patterns.slice(0, 32).some((p) => matches(p, f, budget)))
  return include ? text.slice(header[0].length) : ""
}

export function projectRules(root, files) {
  const entries = []
  // Share the dynamic-programming cell limit across both rule extensions.
  const budget = { remaining: 8_000_000 }
  function add(file, scoped = false) {
    try {
      const text = read(root, file, 32_768)
      const content = scoped && text ? scopedRule(text, files, budget) : text
      if (content?.trim()) entries.push({ file, text: content.trim().slice(0, 2500) })
    } catch {
      /* Ignore oversized or linked files. */
    }
  }
  if (!files) add("CONTEXT.md")
  else {
    const dirs = new Set()
    for (const file of files) {
      let dir = dirname(file)
      while (dir !== "." && dirs.size < 10) {
        dirs.add(dir)
        dir = dirname(dir)
      }
    }
    for (const dir of dirs) add(dir + "/CONTEXT.md")
  }
  for (const ext of [".md", ".mdc"]) {
    let names
    try {
      names = list(root, ".oh-my-codex/rules", ext)
    } catch {
      // Optional rules may be inaccessible or linked. Keep context and edit receipts.
      break
    }
    for (const name of names.slice(0, 25)) {
      add(`.oh-my-codex/rules/${name}${ext}`, true)
    }
  }
  return entries
}

export function patchInfo(root, command, input = {}) {
  const files = new Set(),
    warnings = new Set()
  const add = (name) => {
    if (typeof name !== "string" || /[\0\r\n]/.test(name)) return
    const path = relative(root, resolve(root, name.trim())).split(sep).join("/")
    if (path && path !== ".." && !path.startsWith("../") && !path.startsWith(".oh-my-codex/")) files.add(path)
  }
  for (const file of [input.path, input.file_path, input.filePath]) add(file)
  for (const list of [input.paths, input.filePaths]) if (Array.isArray(list)) list.slice(0, 32).forEach(add)
  for (const list of [input.files, input.changes]) {
    if (Array.isArray(list)) {
      for (const item of list.slice(0, 32)) {
        if (typeof item === "string") add(item)
        else for (const path of [item?.path, item?.filePath, item?.movePath]) add(path)
      }
    }
  }
  if (!command && typeof input.input === "string") command = input.input
  if (!command && files.size) {
    const text = input.new_string ?? input.newString ?? input.content
    if (typeof text === "string") command = "+" + text.slice(0, 65_536).replaceAll("\n", "\n+")
  }
  for (const line of command.split(/\r?\n/)) {
    const match = line.match(/^\*\*\* (?:Update File|Add File|Move to|Delete File): (.+)/)
    if (match) add(match[1])
    if (!line.startsWith("+")) continue
    if (
      /^\+.*(?:@ts-(?:ignore|nocheck)|eslint-disable|#\s*type:\s*ignore|noqa\b|\.skip\(|\.only\()/.test(line)
    ) {
      warnings.add(
        "Review new suppressions or skipped/focused tests. Fix the cause or justify the exception.",
      )
    }
    if (/^\+\s*(?:\/\/|#|\/\*|<!--)\s*(?:TODO|FIXME|HACK|removed\b|added\b|updated\b)/i.test(line)) {
      warnings.add("Check new placeholder or change-log comments. Keep explanations of enduring constraints.")
    }
    if (/^\+\s*(?:<{7} |={7}$|>{7} )/.test(line)) {
      warnings.add("Check the patch for unresolved conflict markers.")
    }
  }
  return { files: [...files].slice(0, 32), warnings: [...warnings] }
}
