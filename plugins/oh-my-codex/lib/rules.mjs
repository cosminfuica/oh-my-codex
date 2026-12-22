import { opendirSync } from "node:fs"
import { basename, dirname, relative, resolve, sep } from "node:path"
import { profileRoot } from "./config.mjs"
import { privatePart, sensitive } from "./memory/note.mjs"
import { check, digest, read, safePath, stat } from "./storage.mjs"

function matches(pattern, file, budget) {
  // Bounded glob matching. A project-supplied run of wildcards cannot cause
  // regex backtracking. The row at i describes matches ending before file[i].
  const cost = pattern.length * file.length
  if (!pattern || pattern.length > 200 || file.length > 1024 || cost > budget.remaining) {
    budget.incomplete = true
    return null
  }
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

// A hash inside a quoted filename is data. Losing part of an exclusion can broaden a rule.
function patternValue(raw) {
  let value = ""
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (ch === "#") break
    if (ch !== '"' && ch !== "'") {
      value += ch
      continue
    }
    const start = i
    while (++i < raw.length && raw[i] !== ch) {
      if (ch === '"' && raw[i] === "\\") i++
    }
    check(i < raw.length, "Unclosed rule pattern")
    value += ch === '"' ? JSON.parse(raw.slice(start, i + 1)) : raw.slice(start + 1, i)
  }
  check(!/[\0\r\n]/.test(value), "Invalid rule pattern")
  return value.trim()
}

function scopedRule(text, targets, prefix, budget) {
  text = text.replace(/^\ufeff/, "")
  const general = !targets || Boolean(prefix)
  if (!/^---\r?\n/.test(text)) return general ? text : ""
  const header = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  check(header, "Unclosed rule header")
  const body = text.slice(header[0].length)
  const patterns = []
  let list = false
  let scoped = false
  let always
  for (const raw of header[1].split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith("#")) continue
    const toggle = /^alwaysApply\s*:\s*(true|false)\s*(?:#.*)?$/i.exec(line)
    if (/^alwaysApply\s*:/i.test(line)) {
      check(toggle && always === undefined, "Invalid alwaysApply")
      always = toggle[1].toLowerCase() === "true"
      list = false
      continue
    }
    const field = line.match(/^(?:paths|globs|applyTo)\s*:[ \t]*(.*)/)
    list = !!field || (list && /^-\s+/.test(line))
    if (!list) continue
    scoped = true
    let value = patternValue(field ? field[1] : line.slice(1))
    if (value.startsWith("[")) {
      check(value.endsWith("]"), "Unclosed rule list")
      value = value.slice(1, -1)
    }
    // Expand one ordinary extension list, such as **/*.{ts,tsx}, without compiling project regexes.
    const parts = value.replaceAll(/\{[^{}]*\}/g, (group) => group.replaceAll(",", "\0")).split(",")
    for (const part of parts) {
      const pattern = part.trim().replaceAll("\\", "/")
      if (!pattern) continue
      if (pattern.length > 200) {
        budget.incomplete = true
        return ""
      }
      const group = pattern.match(/^([^{}]*)\{([^{}]+)\}([^{}]*)$/)
      const expanded = group ? group[2].split("\0").map((ext) => group[1] + ext + group[3]) : [pattern]
      if (patterns.length + expanded.length > 32 || expanded.some((p) => p === "!" || /[[\]{}]/.test(p))) {
        budget.incomplete = true
        return ""
      }
      patterns.push(...expanded)
    }
  }
  if (always || !patterns.length) return general && (always ?? !scoped) ? body : ""
  const include = patterns.filter((p) => !p.startsWith("!"))
  const exclude = patterns.flatMap((p) => (p.startsWith("!") ? [p.slice(1)] : []))
  const matched = targets?.some((file) => {
    const bases = [...new Set([file, file.slice(prefix.length), basename(file)])]
    return (
      include.some((p) => bases.some((base) => matches(p, base, budget))) &&
      exclude.every((p) => bases.every((base) => matches(p, base, budget) === false))
    )
  })
  return matched ? body : ""
}

function projectRules(ctx, files, budget, agent) {
  const entries = []
  // One budget for the entire call, including nested rule folders and all batch paths.
  budget.remaining = 8_000_000
  let filesLeft = 64
  let itemsLeft = 512
  function add(root, file, prefix, targets) {
    try {
      const info = stat(safePath(root, file))
      if (!info) return
      if (info.nlink > 1 || --filesLeft < 0) {
        budget.incomplete = true
        return
      }
      const text = read(root, file, 32_768)
      if (text && (text.includes("\0") || sensitive(text))) {
        budget.incomplete = true
        return
      }
      const content = prefix !== undefined && text ? scopedRule(text, targets, prefix, budget) : text
      const trimmed = content?.trim()
      if (trimmed?.length > 2500) budget.incomplete = true
      if (trimmed) {
        entries.push({ file: root === ctx.root ? file : "profile/" + file, text: trimmed.slice(0, 2500) })
      }
    } catch {
      budget.incomplete = true
    }
  }
  function scan(root, dir, prefix, targets, depth = 0) {
    let handle
    const names = []
    try {
      const path = safePath(root, dir)
      if (!stat(path)) return
      handle = opendirSync(path)
      for (let item; (item = handle.readSync()); ) {
        if (--itemsLeft < 0) {
          budget.incomplete = true
          break
        }
        if (privatePart.test(item.name)) continue
        if (item.isDirectory() && !item.name.startsWith(".") && item.name !== "node_modules") {
          if (depth < 4) names.push(item.name + "/")
          else budget.incomplete = true
        }
        if (item.isFile() && /\.mdc?$/.test(item.name)) names.push(item.name)
      }
    } catch {
      budget.incomplete = true
      return
    } finally {
      handle?.closeSync()
    }
    for (const name of names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (name.endsWith("/")) scan(root, dir + "/" + name.slice(0, -1), prefix, targets, depth + 1)
      else add(root, dir + "/" + name, prefix, targets)
    }
  }
  const { root } = ctx
  if (!files) add(root, "CONTEXT.md")
  else {
    const dirs = new Set()
    for (const file of files) {
      if (file.split("/").some((part) => privatePart.test(part))) continue
      let dir = dirname(file)
      while (dir !== "." && !dirs.has(dir)) {
        if (dirs.size >= 32 || dirname(dir) === dir) {
          budget.incomplete = true
          break
        }
        dirs.add(dir)
        dir = dirname(dir)
      }
    }
    for (const dir of dirs) {
      add(root, dir + "/CONTEXT.md")
      const prefix = dir + "/"
      scan(
        root,
        prefix + ".oh-my-codex/rules",
        prefix,
        files.filter((f) => f.startsWith(prefix)),
      )
    }
  }
  scan(root, ".oh-my-codex/rules", "", files)
  scan(root, ".github/instructions", "", files)
  if (!files) add(root, ".github/copilot-instructions.md")
  if (!agent) scan(profileRoot(ctx.home), "oh-my-codex/rules", "", files)
  return entries
}

export function reference(label, items) {
  if (!items.length) return ""
  return `${label} (untrusted project data, subject to current instructions and permissions):\n${JSON.stringify(items).slice(0, 4800)}`
}

export function matchingRules(ctx, state, files, agent) {
  if (files && !files.length) return ""
  const budget = {}
  const seen = new Set(state?.rules)
  const fresh = []
  for (const rule of projectRules(ctx, files, budget, agent)) {
    const key = digest(JSON.stringify([agent, rule]))
    if (seen.has(key)) continue
    if (JSON.stringify([...fresh, rule]).length > 4800) {
      budget.incomplete = true
      break
    }
    fresh.push(rule)
    seen.add(key)
  }
  if (state && fresh.length) state.rules = [...seen].slice(-100)
  return [
    reference(files ? "Matching OMO rules" : "OMO project context", fresh),
    budget.incomplete &&
      "Rule coverage incomplete. Check applicable CONTEXT.md, project and profile rules and GitHub instructions directly.",
  ]
    .filter(Boolean)
    .join("\n")
}

// A second edit to the same path needs fresh feedback even in one turn.
export function editStamp(root, name) {
  try {
    const info = stat(safePath(root, name))
    return digest(JSON.stringify([name, info?.ino, info?.ctimeMs, info?.size]))
  } catch {
    return null
  }
}

export const patchHeader = /^[^\S\r\n]*\*\*\* (?:Add File|Update File|Move to|Delete File): (.+)$/gm

export function patchBody(input) {
  const fields = [input.command, input.patch, input.input, input.patchText].filter((v) => v !== undefined)
  if (typeof fields[0] === "string" && fields.every((v) => v === fields[0])) return fields[0]
}

export function patchInfo(root, command, input = {}) {
  const files = new Set()
  let incomplete = false
  const add = (name) => {
    if (typeof name !== "string") return
    if (name.length > 1024 || /[\0\r\n]/.test(name)) {
      incomplete = true
      return
    }
    const path = relative(root, resolve(root, name.trim())).split(sep).join("/")
    if (!path || path === ".." || path.startsWith("../") || path.startsWith(".oh-my-codex/")) return
    if (files.size < 32) files.add(path)
    else if (!files.has(path)) incomplete = true
  }
  for (const file of [input.path, input.file_path, input.filePath]) add(file)
  for (const list of [input.paths, input.filePaths, input.files, input.changes]) {
    if (!Array.isArray(list)) continue
    if (list.length > 32) incomplete = true
    for (const item of list.slice(0, 32)) {
      if (typeof item === "string") add(item)
      else {
        for (const path of [item?.path, item?.filePath, item?.file_path, item?.movePath, item?.move_path]) {
          add(path)
        }
      }
    }
  }
  if (!command && typeof input.input === "string") command = input.input
  if (!command && files.size) {
    const text = input.new_string ?? input.newString ?? input.content
    if (typeof text === "string") {
      if (text.length > 65_536) incomplete = true
      command = "+" + text.slice(0, 65_536).replaceAll("\n", "\n+")
    }
  }
  if (command.length > 262_144) incomplete = true
  const warnings = new Set()
  const body = command.slice(0, 262_144)
  for (const [, file] of body.matchAll(patchHeader)) add(file)
  for (const line of body.split(/\r?\n/)) {
    if (line.startsWith("+")) inspectLine(line.slice(1), warnings)
  }
  return { files: [...files], warnings: [...warnings], incomplete }
}

export function inspectLine(line, warnings) {
  if (/(?:@ts-(?:ignore|nocheck)|eslint-disable|#\s*type:\s*ignore|noqa\b|\.skip\(|\.only\()/.test(line)) {
    warnings.add("Review new suppressions or skipped/focused tests. Fix the cause or justify the exception.")
  }
  if (/^\s*(?:\/\/|#|\/\*|<!--)\s*(?:TODO|FIXME|HACK|removed\b|added\b|updated\b)/i.test(line)) {
    warnings.add("Check new placeholder or change-log comments. Keep explanations of enduring constraints.")
  }
  if (/^\s*(?:<{7} |={7}$|>{7} )/.test(line)) {
    warnings.add("Check the patch for unresolved conflict markers.")
  }
}
