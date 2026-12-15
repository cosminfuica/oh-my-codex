import { spawnSync } from "node:child_process"
import { devNull } from "node:os"
import { check, locked, safePath, slug, stat, string } from "./storage.mjs"

// A private bare repository keeps each note as a Markdown blob. No checkout,
// project hooks, user Git identity, remote, or write to the user's index.
function repository(ctx, create) {
  check(ctx.data, "Memory requires Codex plugin data")
  const dir = safePath(ctx.data, `memory/${ctx.project}.git`, create)
  function git(args, input, allowMissing = false) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")))
    const result = spawnSync(
      "git",
      ["--no-pager", "-c", `core.hooksPath=${devNull}`, "--git-dir", dir, ...args],
      {
        env: {
          ...env,
          GIT_CONFIG_GLOBAL: devNull,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_AUTHOR_NAME: "OMO",
          GIT_COMMITTER_NAME: "OMO",
          GIT_AUTHOR_EMAIL: "omo@localhost",
          GIT_COMMITTER_EMAIL: "omo@localhost",
        },
        input,
        encoding: "utf8",
        timeout: 3000,
        maxBuffer: 2 * 1024 * 1024,
      },
    )
    if (allowMissing && result.status === 1) return ""
    check(
      result.status === 0,
      `Memory Git operation failed: ${result.error?.message ?? result.stderr?.trim()}`,
    )
    return result.stdout.trimEnd()
  }
  if (!stat(dir)) {
    if (!create) return null
    git(["init", "--bare", "--template=", "--initial-branch=main", dir])
  }
  const head = git(["rev-parse", "--verify", "--quiet", "refs/heads/main"], undefined, true)
  const entries = new Map()
  if (head) {
    for (const row of git(["ls-tree", head]).split("\n").filter(Boolean)) {
      const match = row.match(/^100644 blob ([a-f0-9]+)\t([A-Za-z0-9._-]+)\.md$/)
      check(match, "Unexpected file in OMO memory")
      entries.set(match[2], match[1])
    }
  }
  return { git, head, entries }
}

function tokens(text) {
  return new Set(
    text
      .toLowerCase()
      .match(/[\p{L}\d]{3,}/gu)
      ?.filter(
        (s) =>
          ![
            "with",
            "the",
            "and",
            "use",
            "this",
            "you",
            "for",
            "from",
            "ulw",
            "please",
            "that",
            "into",
          ].includes(s),
      ) ?? [],
  )
}

function search(repo, query, limit) {
  if (!repo?.head) return []
  const terms = tokens(query)
  if (!terms.size) return []
  const rows = [...repo.entries]
  if (!rows.length) return []
  const contents = repo.git(["cat-file", "--batch"], rows.map(([, h]) => h + "\n").join(""))
  const batch = Buffer.from(contents)
  let offset = 0
  return rows
    .map(([key]) => {
      const end = batch.indexOf(10, offset)
      const length = Number(batch.toString("utf8", offset, end).split(" ").at(-1))
      const text = batch.toString("utf8", end + 1, end + 1 + length).trim()
      offset = end + length + 2
      const words = tokens(key + " " + text)
      const score = [...terms].filter((t) => words.has(t)).length
      return { key, score, text: text.slice(0, 900) }
    })
    .filter((r) => r.score)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
}

export function recall(ctx, prompt) {
  return search(repository(ctx, false), prompt, 3)
}

export function memory(ctx, args, settings) {
  check(settings.memory && ctx.data, "Project memory is disabled or no plugin data directory is available")
  const { action } = args
  if (action === "remember" || action === "forget") {
    const key = slug(args.key, "memory key")
    return locked(ctx.data, `memory/${ctx.project}.lock`, () => {
      const { git, head, entries } = repository(ctx, true)
      if (action === "forget") {
        check(entries.delete(key), "Unknown memory key")
      } else {
        const text = string(args.text, "memory text", 3000)
        check(
          !/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[a-zA-Z0-9_-]{20,}|gh[pousr]_\w{20,})|\b(?:password|api[_-]?key|token)\s*[:=]\s*\S{6,})/i.test(
            text,
          ),
          "Remove credentials before saving memory",
        )
        const hash = git(["hash-object", "-w", "--stdin"], text + "\n")
        if (entries.get(key) === hash) return { key, head, changed: false }
        entries.set(key, hash)
      }
      check(entries.size <= 128, "Consolidate old notes before adding more than 128")
      const tree = git(["mktree"], [...entries].map(([k, h]) => `100644 blob ${h}\t${k}.md\n`).join(""))
      const revision = git(["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", `${action} ${key}`])
      git(["update-ref", "refs/heads/main", revision, head])
      return { key, head: revision, changed: true }
    })
  }
  const repo = repository(ctx, false)
  switch (action) {
    case "list":
      return { keys: [...(repo?.entries.keys() ?? [])], head: repo?.head }
    case "search":
      return { matches: search(repo, string(args.query, "query"), 10) }
    case "history":
      return {
        changes: repo?.head ? repo.git(["log", "-25", "--format=%h %cs %s", repo.head]).split("\n") : [],
      }
    case "read": {
      const key = slug(args.key, "memory key")
      const blob = repo?.entries.get(key)
      check(blob, "Unknown memory key")
      return { key, text: repo.git(["cat-file", "blob", blob]) }
    }
    default:
      throw new Error("Unknown memory action")
  }
}
