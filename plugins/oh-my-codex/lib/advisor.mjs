import { execFileSync } from "node:child_process"
import { dirname, extname } from "node:path"
import { json, read, safePath, stat, write } from "./storage.mjs"
import { gitExecutable } from "./memory/store.mjs"
import {
  CANDIDATE_MAX_DEPTH,
  CANDIDATE_MIN_FILES,
  CANDIDATE_MIN_LOC,
  COOLDOWN_DAYS,
  DAYS_SINCE_THRESHOLD,
  EXCLUDED_DIR_NAMES,
  MS_PER_DAY,
  SOURCE_EXTENSIONS,
} from "./native/init-deep-advisor/constants.mjs"
import { shouldProposeInit, shouldProposeRefresh } from "./native/init-deep-advisor/decisions.mjs"

const hash = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const source = (path) => SOURCE_EXTENSIONS.has(extname(path)) || /\.(?:[cm]js|[cm]ts)$/.test(path)

// A SessionStart hook cannot afford the unbounded recursive scan from the TUI.
// Bound total bytes, file count, Git output and elapsed time. An incomplete
// inspection must never claim a coverage gap or change workspace instructions.
function inspect(root) {
  const end = performance.now() + 550
  const executable = gitExecutable(root)
  if (!executable) throw new Error("No external Git")
  let bytes = 0
  function remaining() {
    const ms = Math.floor(end - performance.now())
    if (ms < 1) throw new Error("Advisor budget exhausted")
    return ms
  }
  function git(...args) {
    return execFileSync(
      executable,
      ["--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", ...args],
      {
        cwd: root,
        encoding: "utf8",
        timeout: remaining(),
        killSignal: "SIGKILL",
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
      },
    )
  }
  function files() {
    const files = git("ls-files", "-z").split("\0").filter(Boolean)
    if (files.length > 6000) throw new Error("Large checkout")
    return files
  }
  function lines(name, countLast = false) {
    remaining()
    const content = read(root, name, 2_097_152)
    if (content === null) return 0
    bytes += Buffer.byteLength(content)
    if (bytes > 8_388_608) throw new Error("Large checkout")
    return content.split("\n").length - Number(!countLast)
  }
  return { git, files, lines, remaining }
}

function coverage(root, probe) {
  const dirs = new Map()
  for (const file of probe.files()) {
    if (!source(file)) continue
    const dir = dirname(file)
    const parts = dir.split("/")
    if (dir === "." || parts.length > CANDIDATE_MAX_DEPTH || parts.some((p) => EXCLUDED_DIR_NAMES.has(p))) {
      continue
    }
    probe.remaining()
    if (!stat(safePath(root, file))?.isFile()) continue
    if (!dirs.has(dir)) dirs.set(dir, [])
    dirs.get(dir).push(file)
  }
  let candidates = 0,
    missing = 0
  for (const [dir, files] of dirs) {
    probe.remaining()
    if (files.length < CANDIDATE_MIN_FILES) {
      let loc = 0
      for (const file of files) {
        loc += probe.lines(file, true)
        if (loc >= CANDIDATE_MIN_LOC) break
      }
      if (loc < CANDIDATE_MIN_LOC) continue
    }
    candidates++
    let current = dir
    while (current !== "." && !stat(safePath(root, current + "/AGENTS.md"))?.isFile()) {
      current = dirname(current)
    }
    if (current === ".") missing++
  }
  return shouldProposeInit(candidates ? missing / candidates : null, false)
    ? `${missing} of ${candidates} substantial tracked source directories lack covering AGENTS.md guidance`
    : ""
}

function drift(probe, raw, head) {
  let snapshot
  try {
    snapshot = JSON.parse(raw)
  } catch {
    return { kind: "stale" }
  }
  if (
    !hash.test(snapshot?.commitSha) ||
    !["local", "committed"].includes(snapshot?.mode) ||
    ![snapshot.timestamp, snapshot.loc, snapshot.fileCount].every((n) => Number.isSafeInteger(n) && n >= 0)
  ) {
    return { kind: "stale" }
  }
  const { commitSha, timestamp } = snapshot
  const daysSince = (Date.now() - timestamp) / MS_PER_DAY
  const result = { kind: "valid", daysSince, commitsSince: 0, touchedRatio: 0, churnLocRatio: 0 }
  if (commitSha === head || daysSince >= DAYS_SINCE_THRESHOLD) return result
  try {
    if (probe.git("cat-file", "-t", commitSha).trim() !== "commit") return { kind: "stale" }
  } catch (error) {
    if (error.status === 128) return { kind: "stale" }
    throw error
  }
  result.commitsSince = Number(probe.git("rev-list", "--count", commitSha + "..HEAD"))
  const diff = probe.git(
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--find-renames",
    "--numstat",
    "-z",
    commitSha,
    "HEAD",
    "--",
    ".",
    ":(exclude)AGENTS.md",
    ":(exclude,glob)**/AGENTS.md",
    ":(exclude).oh-my-codex/init-deep.json",
  )
  const records = diff.split("\0")
  let churn = 0,
    touched = 0
  for (let i = 0; i < records.length; i++) {
    if (!records[i]) continue
    const row = records[i].match(/^(\d+|-)\t(\d+|-)\t([\s\S]*)$/)
    if (!row) throw new Error("Unknown Git diff format")
    if (!row[3]) i += 2
    if (row[1] !== "-" && row[2] !== "-") churn += Number(row[1]) + Number(row[2])
    touched++
  }
  const files = probe.files()
  result.touchedRatio = touched / Math.max(1, files.length)
  if (churn && !shouldProposeRefresh(result, head, null, 0)) {
    const loc = files.filter(source).reduce((sum, file) => sum + probe.lines(file), 0)
    result.churnLocRatio = churn / Math.max(1, loc)
  }
  return result
}

export function advice({ root, data, project }) {
  try {
    if (!stat(safePath(root, ".git"))) return ""
    const raw = read(root, ".oh-my-codex/init-deep.json", 16_384)
    if (raw === null && stat(safePath(root, "AGENTS.md"))?.isFile()) return ""
    const file = `advisor/${project}.json`
    const previous = json(data, file)
    if (previous?.until > Date.now()) return ""
    const probe = inspect(root)
    const head = probe.git("rev-parse", "--verify", "HEAD").trim()
    if (!hash.test(head) || head === previous?.head) return ""
    let reason
    if (raw === null) reason = coverage(root, probe)
    else {
      const metrics = drift(probe, raw, head)
      if (!shouldProposeRefresh(metrics, head, previous?.head, previous?.until ?? 0)) return ""
      reason =
        metrics.kind === "stale"
          ? "the init-deep snapshot is invalid"
          : metrics.daysSince >= DAYS_SINCE_THRESHOLD
            ? "the init-deep snapshot is at least 90 days old"
            : "tracked files have changed substantially since the init-deep snapshot"
    }
    if (!reason) return ""
    write(data, file, { head, until: Date.now() + COOLDOWN_DAYS * MS_PER_DAY })
    return `OMO advisory. ${reason}. Mention init-deep if project guidance is relevant. Do not start it or edit guidance unless requested.`
  } catch {
    // Guidance is optional. A large, untrusted or inaccessible checkout must
    // not suppress other hooks or add spurious warnings to the lead prompt.
    return ""
  }
}
