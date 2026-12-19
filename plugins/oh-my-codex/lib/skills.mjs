import { fileURLToPath } from "node:url"
import { readdirSync, readFileSync } from "node:fs"
import { dirname } from "node:path"
import { skillCommand, userRequests } from "./keywords.mjs"
import { check, digest, read, safePath, slug, stat } from "./storage.mjs"

const root = fileURLToPath(new URL("../skills/", import.meta.url))
export const skillAlias = (name) => (name === "git-master" ? "git" : name)

export function skillTips(disabledSkills) {
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !disabledSkills.includes(entry.name))
    .map(({ name: id }) => {
      const text = read(root, slug(id, "skill") + "/SKILL.md", 131_072)
      const description = text?.match(/^description: (".*")\r?$/m)?.[1]
      check(description, "Missing bundled skill description: " + id)
      return { id, text: "$oh-my-codex:" + id + " — " + JSON.parse(description) }
    })
}

// Codex owns its slash-command menu. Handle Native spellings only when the
// host delivers the command as user text, never an embedded path or example.
export function commandSkill(prompt) {
  return commandSkills(userRequests(prompt))[0]
}

export function commandSkills(requests) {
  const found = new Set()
  let budget = 16
  for (const request of requests) {
    const match = skillCommand.exec(request)
    if (!match) continue
    const name = skillAlias(match[1])
    const text = read(root, name + "/SKILL.md", 131_072)
    if (text?.startsWith("---\nname: " + name + "\n")) found.add(name)
    if (--budget === 0) break
  }
  return [...found]
}

// Hash exact bytes, including nested references and helper scripts. A worker
// can inspect this index on demand without embedding hundreds of file names.
const referenceBudget = () => ({ entries: 2048, bytes: 16 * 1024 * 1024 })
function references(name, budget = referenceBudget()) {
  const dir = safePath(root, slug(name, "skill"))
  const files = []
  function scan(folder, prefix = "") {
    const entries = readdirSync(folder, { withFileTypes: true })
    budget.entries -= entries.length
    check(budget.entries >= 0, "Too many bundled skill references")
    for (const entry of entries) {
      const path = prefix + entry.name
      if (entry.name === ".DS_Store" || path === "SKILL.md") continue
      const file = safePath(folder, entry.name)
      if (entry.isDirectory()) scan(file, path + "/")
      else {
        check(entry.isFile(), "Expected a regular skill reference")
        budget.bytes -= stat(file).size
        check(budget.bytes >= 0, "Bundled skill references too large")
        files.push([path, digest(readFileSync(file))])
      }
    }
  }
  scan(dir)
  const sorted = Object.fromEntries(files.sort(([a], [b]) => (a < b ? -1 : 1)))
  return { files: sorted, sha256: digest(JSON.stringify(sorted)) }
}

if (process.argv[1] === import.meta.filename) {
  const index = references(process.argv[2])
  check(index.sha256 === process.argv[3], "Skill references changed since dispatch")
  process.stdout.write(JSON.stringify(index.files, null, 2) + "\n")
}

function hashes(name, text, budget) {
  const lines = ["sha256: " + digest(text)]
  const index = references(name, budget)
  if (Object.keys(index.files).length) {
    lines.push(
      "references sha256: " + index.sha256,
      "For relative paths and file hashes run Node with arguments " +
        JSON.stringify([import.meta.filename, name, index.sha256]),
    )
  }
  return lines.join("\n")
}

// Only package-owned files are safe to expand in an installed hook. A
// repository or a caller cannot substitute an arbitrary file or override a
// reviewer. Other skills stay with the host's discovery and trust mechanism.
export function resolveSkills(names = [], { disabledSkills = [], enabledSkills } = {}) {
  check(Array.isArray(names) && names.length <= 16, "Supply up to 16 skill names")
  const budget = referenceBudget()
  const loaded = [],
    missing = []
  for (const raw of new Set(names.map(skillAlias))) {
    const name = slug(raw, "skill")
    check(
      !disabledSkills.includes(name) && (!enabledSkills || enabledSkills.includes(name)),
      "Disabled OMO skill: " + name,
    )
    const file = name + "/SKILL.md"
    const text = read(root, file, 131_072)
    if (text === null) {
      missing.push(name)
      continue
    }
    check(text.match(/^---\r?\nname: ([a-z0-9-]+)\r?\n/)?.[1] === name, "Invalid bundled skill name: " + name)
    const content = text
      .replaceAll(/\r\n?/g, "\n")
      .match(/^---\n[\s\S]*?\n---\n([\s\S]*)$/)?.[1]
      .trim()
    check(content, "Malformed or empty bundled skill: " + name)
    const location = safePath(root, file)
    const details = hashes(name, text, budget)
    loaded.push({
      name,
      content,
      location,
      sha256: digest(content),
      details,
      source: location + " " + details,
    })
  }
  return { loaded, missing }
}

export function assignmentSkills(assignment, settings) {
  if (!assignment.startsWith("[skills:")) return assignment
  const tag = assignment.match(/^\[skills:([^\]\r\n]{1,1400})\]\s*/)
  check(tag, "Malformed skills marker. Use [skills:programming,debugging]")
  const task = assignment.slice(tag[0].length).trim()
  check(task, "Supply the task after the skills marker")
  const { loaded, missing } = resolveSkills(
    tag[1].split(",").map((n) => n.trim()),
    settings,
  )
  const hint = missing.length
    ? `Host skills requested: ${missing.join(", ")}. Use authorized Codex skill discovery for these names and disclose any missing skill.\n\n`
    : ""
  // Only inline bodies spend this budget. Role, task, constraints, verification
  // and paths are mandatory even when a large assignment exhausts it.
  let remaining = 10_240
  const blocks = loaded.map((skill) => {
    const inline = skill.content.length <= remaining
    if (inline) remaining -= skill.content.length
    return [
      `<skill name="${skill.name}" location="${skill.location}">`,
      `References are relative to ${dirname(skill.location)}.`,
      skill.details,
      "",
      inline
        ? skill.content
        : "Body omitted for space. Read the indicated SKILL.md in full before working. Report any missing or changed input.",
      "</skill>",
    ].join("\n")
  })
  return [...blocks, hint + task].join("\n\n")
}
