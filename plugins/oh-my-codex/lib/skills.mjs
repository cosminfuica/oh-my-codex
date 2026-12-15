import { fileURLToPath } from "node:url"
import { buildSkillPrepend, skillBody } from "./native/tools/task/skills.mjs"
import { check, digest, read, safePath, slug } from "./storage.mjs"

const root = fileURLToPath(new URL("../skills/", import.meta.url))
export const skillAlias = (name) => (name === "git-master" ? "git" : name)

// Codex owns its slash-command menu. Handle Native spellings only when the
// host delivers the command as user text, never an embedded path or example.
export function commandSkill(prompt) {
  const raw = prompt.match(/^\s*(?:\/(?:skill:)?|\$oh-my-codex:)([a-z0-9][a-z0-9-]{0,79})(?=\s|$)/)?.[1]
  if (!raw) return
  const name = skillAlias(raw)
  const text = read(root, name + "/SKILL.md", 131_072)
  if (text?.startsWith("---\nname: " + name + "\n")) return name
}

// Only package-owned files are safe to expand in an installed hook. A
// repository or a caller cannot substitute an arbitrary file or override a
// reviewer. Other skills stay with the host's discovery and trust mechanism.
export function resolveSkills(names = [], disabled = []) {
  check(Array.isArray(names) && names.length <= 16, "Supply up to 16 skill names")
  const loaded = [],
    missing = []
  for (const raw of new Set(names.map(skillAlias))) {
    const name = slug(raw, "skill")
    check(!disabled.includes(name), "Disabled OMO skill: " + name)
    const file = name + "/SKILL.md"
    const text = read(root, file, 131_072)
    if (!text || text.match(/^---\r?\nname: ([a-z0-9-]+)\r?\n/)?.[1] !== name) {
      missing.push(name)
      continue
    }
    const content = skillBody(text)
    loaded.push({ name, content, location: safePath(root, file), sha256: digest(content) })
  }
  return { loaded, missing }
}

export function assignmentSkills(assignment, disabled) {
  if (!assignment.startsWith("[skills:")) return assignment
  const tag = assignment.match(/^\[skills:([^\]\r\n]{1,1400})\]\s*/)
  check(tag, "Malformed skills marker. Use [skills:programming,debugging]")
  const task = assignment.slice(tag[0].length).trim()
  check(task, "Supply the task after the skills marker")
  const { loaded, missing } = resolveSkills(
    tag[1].split(",").map((n) => n.trim()),
    disabled,
  )
  const hint = missing.length
    ? `Host skills requested: ${missing.join(", ")}. Use authorized Codex skill discovery for these names and disclose any missing skill.\n\n`
    : ""
  return buildSkillPrepend(loaded, hint + task)
}
