import { spawnSync } from "node:child_process"
import { opendirSync, readFileSync, readlinkSync, realpathSync, unlinkSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path"
import { config } from "./config.mjs"
import { consumeRetention, requestRetention } from "./decisions.mjs"
import { getRun, lock } from "./run-store.mjs"
import { check, digest, read, safePath, slug, stat } from "./storage.mjs"

const state = ".oh-my-codex"
const evidence = state + "/evidence"
const stale = "Evidence or references changed. Preview retention again."

// Bound traversal before sorting. Never return a partial removal list.
function entries(root, name, budget) {
  const dir = opendirSync(safePath(root, name))
  const names = []
  try {
    for (let item; (item = dir.readSync()); ) {
      check(--budget.entries >= 0 && name.length < 512, "Retention scan too large")
      check(!/[\\:\p{C}]/u.test(item.name), "Unsafe retention path")
      names.push(item.name)
    }
  } finally {
    dir.closeSync()
  }
  return names.sort((a, b) => a.localeCompare(b, "en"))
}

function tracked(root, scope) {
  const result = spawnSync("git", ["ls-files", "-z", "--", ":(icase)" + scope], {
    cwd: root,
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
    encoding: "utf8",
    timeout: 2000,
  })
  if (
    result.status === 128 &&
    !stat(join(root, ".git")) &&
    result.stderr.startsWith("fatal: not a git repository")
  ) {
    return new Set()
  }
  check(result.status === 0, "Cannot verify tracked evidence")
  return new Set(result.stdout.toLowerCase().split("\0"))
}

function parseState(raw) {
  let value
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Error("Invalid JSON in retention reference state")
  }
  check(value && typeof value === "object", "Invalid workspace state")
  return value
}

// Check the full history, including retired proofs, loop revisions and plan notes.
function references(root, key, revision) {
  const refs = new Set()
  const files = []
  const scope = evidence + "/" + key
  let scopedEntries = 0
  const budget = { entries: 4096, bytes: 64 * 1024 * 1024, references: 131_072 }
  function record(ref) {
    check(--budget.references >= 0, "Retention scan too large")
    refs.add(ref.replace(/[./]$/, ""))
  }
  function visit(dir) {
    const captures = dir === evidence || dir.startsWith(evidence + "/")
    const parent = safePath(root, dir)
    for (const name of entries(root, dir, budget)) {
      const path = dir + "/" + name
      if (path === lock) continue
      check(name !== ".state.lock" && !name.endsWith(".tmp"), "Workspace state is busy")
      const file = join(parent, name)
      const info = stat(file)
      check(info, stale)
      const scoped = path.startsWith(scope + "/")
      if (scoped) check(++scopedEntries <= 512, "Retention scan too large")
      if (info.isDirectory()) {
        visit(path)
        continue
      }
      if (scoped) files.push({ path, info })
      if (captures && info.isSymbolicLink()) {
        const target = resolve(dirname(file), readlinkSync(file))
        const ref = relative(join(root, state), target).split(sep).join("/").toLowerCase()
        refs.add(!ref || ref === ".." ? "evidence" : ref)
        continue
      }
      check(!info.isSymbolicLink(), "Refusing symlink in workspace state")
      // Other attempts can point into this one. Inspect only their structured
      // receipts and notes, never follow a link or read unrelated capture bodies.
      const markdown = /\.(?:mdx?|markdown)$/i.test(name)
      if (captures && !markdown && !/\.jsonl?$/i.test(name)) continue
      check(
        info?.isFile() && info.nlink === 1 && (budget.bytes -= info.size) >= 0,
        "Uncertain workspace state",
      )
      const raw = read(root, path)
      check(raw !== null && !/[\0\uFFFD]/.test(raw), "Unreadable workspace state")
      revision.push([path, identity(info), digest(raw)])
      let text = raw
      if (dir === state + "/runs") {
        check(name.endsWith(".json"), "Unexpected run state")
        const run = getRun(root, name.slice(0, -5))
        check(
          run &&
            run.ledger.length &&
            run.nodes.every((n) => Array.isArray(n.writes) && Array.isArray(n.proofs)),
          "Incomplete run state",
        )
        if (run.key !== key && [run.key, run.plan].some((s) => s?.toLowerCase() === key.toLowerCase())) {
          refs.add("evidence/" + key.toLowerCase())
        }
        text = JSON.stringify(run)
      } else if (/\.json$/i.test(name)) {
        const value = parseState(raw)
        if (path === state + "/boulder.json") {
          check(value.schema_version === 2 && value.works, "Invalid Boulder state")
          for (const work of Object.values(value.works)) {
            if (work.plan_name?.toLowerCase() === key.toLowerCase() && work.status !== "completed") {
              refs.add("evidence/" + key.toLowerCase())
            }
          }
        }
        text = JSON.stringify(value)
      } else if (/\.jsonl$/i.test(name)) {
        text = raw
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.stringify(parseState(line)))
          .join("\n")
      }
      // Capture names are ASCII. Resolve escaped punctuation and URI bytes
      // before splitting links at titles, fragments or Markdown delimiters.
      if (markdown) text = text.replaceAll(/\\([._-])/g, "$1")
      text = text
        .replaceAll(/%([\da-f]{2})/gi, (_, code) => String.fromCharCode(Number.parseInt(code, 16)))
        .normalize("NFC")
        .toLowerCase()
        .replaceAll("\\", "/")
        .replaceAll(/\/{2,}/g, "/")
      // Nested escapes or entities make link destinations ambiguous.
      if (text.includes('".oh-my-codex"') || /%[\da-f]{2}|&#?\w+;/.test(text)) refs.add("evidence")
      for (const [ref] of text.matchAll(/\bevidence(?:\/[a-z\d._-]+)+|(?<=\/)evidence\b/g)) {
        record(posix.normalize(ref))
      }
      if (captures) {
        const base = dir.slice(state.length + 1).toLowerCase()
        for (const [ref] of text.matchAll(/[a-z\d._/-]+/g)) {
          if (/[a-z\d/]/.test(ref)) record(posix.join(base, ref))
        }
      }
    }
  }
  visit(state)
  return { refs, files }
}

function identity(info) {
  return [info.dev, info.ino, info.ctimeMs, info.mtimeMs, info.size, info.mode, info.nlink].join(":")
}

// Called under the workflow lock. The preview digest is a selector, never authority.
export function retention(ctx, args, settings, home, authorize) {
  const { root } = ctx
  const days = settings.retentionDays
  for (const dir of new Set([home, homedir(), process.env.HOME, process.env.USERPROFILE])) {
    if (!dir) continue
    const path = relative(root, realpathSync(dir))
    check(isAbsolute(path) || path === ".." || path.startsWith(".." + sep), "Cannot sweep a home directory")
  }
  const key = slug(args.key)
  check(
    Object.keys(args).every((k) => ["key", "action", "remove"].includes(k)),
    "Unexpected retention argument",
  )
  check(key.toLowerCase() !== "ulw", "Reserved loop evidence")
  const run = getRun(root, key)
  check(run, "Unknown run")
  const scope = evidence + "/" + key
  const manifest = [ctx.project, key, days, settings.revision]
  const indexed = tracked(root, scope)
  const { refs, files } = references(root, key, manifest)
  const eligible = [],
    protectedFiles = []
  let bytes = 0
  const cutoff = Date.now() - days * 86_400_000
  const settled =
    run.status === "completed" &&
    run.nodes.every(
      (n) =>
        n.status === "completed" &&
        !n.unresolved &&
        ((!n.launch && !n.worker) || n.launch?.terminal === true),
    )

  function reason(path, info) {
    if (info.isSymbolicLink() || info.nlink !== 1) return "linked"
    if (!settled) return "active or unresolved"
    const [id, attempt, ...rest] = path.slice(scope.length + 1).split("/")
    if (
      !rest.length ||
      !/^[1-9]\d*$/.test(attempt) ||
      !rest.every((s) => /^[a-z\d][a-z\d._-]*$/i.test(s)) ||
      !/\.(?:txt|log|jsonl?|md|csv|png|jpe?g|webp|webm|mp4)$/i.test(path) ||
      !run.nodes.some((n) => n.id === id && n.attempt === Number(attempt)) ||
      !run.ledger.some((e) => e.id === id && e.attempt === Number(attempt) && e.event === "complete")
    ) {
      return "unknown capture"
    }
    if (indexed.has(path.toLowerCase())) return "tracked"
    for (let part = path.slice(state.length + 1).toLowerCase(); part !== "."; part = posix.dirname(part)) {
      if (refs.has(part)) return "referenced"
    }
    if (info.mtimeMs >= cutoff) return "recent"
    if (!info.isFile() || !info.size || info.size > 16 * 1024 * 1024) return "unsupported"
  }

  for (const { path, info } of files) {
    const why = reason(path, info)
    if (why) protectedFiles.push({ path, bytes: info.size, reason: why })
    else {
      bytes += info.size
      check(bytes <= 64 * 1024 * 1024, "Retention preview exceeds 64 MiB")
      const hash = digest(readFileSync(safePath(root, path)))
      eligible.push({ path, bytes: info.size, reason: "expired", hash, identity: identity(info) })
    }
  }
  check(
    Buffer.byteLength(JSON.stringify([eligible, protectedFiles])) <= 44_000,
    "Retention preview too large",
  )
  const revision = digest(JSON.stringify([manifest, eligible, protectedFiles]))
  const current = config(root, home, ctx.model)
  check(current.retention && current.revision === settings.revision && current.retentionDays === days, stale)
  authorize()
  const summary = {
    key,
    days,
    revision,
    eligible: eligible.map(({ path, bytes, reason }) => ({ path, bytes, reason })),
    protected: protectedFiles,
    bytes,
  }
  if (args.remove === undefined) {
    if (eligible.length && run.session === ctx.session) {
      summary.decision = requestRetention(
        ctx,
        key,
        `Remove ${eligible.length} expired evidence files (${bytes} bytes)`,
        revision,
      )
    }
    return summary
  }
  check(run.session === ctx.session, "Retention requires the owning thread")
  consumeRetention(ctx, key, args.remove)
  check(args.remove === revision && eligible.length, stale)
  const removed = []
  for (const item of eligible) {
    authorize()
    const file = safePath(root, item.path)
    const info = stat(file)
    check(info && identity(info) === item.identity, stale)
    unlinkSync(file)
    removed.push(item.path)
  }
  return { key, revision, removed, bytes }
}
