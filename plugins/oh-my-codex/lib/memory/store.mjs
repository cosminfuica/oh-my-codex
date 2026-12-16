import { spawnSync } from "node:child_process"
import { devNull } from "node:os"
import { check, safePath, slug, stat } from "../storage.mjs"
import { decode, encode } from "./note.mjs"

const maxNotes = 256
const maxBlob = 16_384

// Only the committed main tree is visible. The working project's index,
// remote, hooks, identity, templates and environment are never used.
// Hook reads give up quickly to stay within Codex's 2-5 s hook limit. Tool
// calls ("tool", or "create" to start the repository) wait out a slow Git so a
// loaded machine does not fail a write.
export function repository(ctx, mode = "hook") {
  const create = mode === "create"
  const dir = safePath(ctx.data, `memory/` + ctx.project + ".git", create)
  function git(args, input, allowMissing = false) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")))
    const result = spawnSync(
      "git",
      ["--no-pager", "-c", `core.hooksPath=` + devNull, "-c", "gc.auto=0", "--git-dir", dir, ...args],
      {
        env: {
          ...env,
          GIT_CONFIG_GLOBAL: devNull,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_NO_REPLACE_OBJECTS: "1",
          GIT_NO_LAZY_FETCH: "1",
          GIT_TERMINAL_PROMPT: "0",
          GIT_AUTHOR_NAME: "OMO",
          GIT_COMMITTER_NAME: "OMO",
          GIT_AUTHOR_EMAIL: "omo@localhost",
          GIT_COMMITTER_EMAIL: "omo@localhost",
        },
        input,
        timeout: mode === "hook" ? 1500 : 10_000,
        maxBuffer: (maxBlob + 128) * maxNotes,
      },
    )
    if (allowMissing && result.status === 1) return ""
    check(result.status === 0, "Memory Git operation failed. Check Git and the private note repository.")
    return args[0] === "cat-file" ? result.stdout : result.stdout.toString("utf8").trimEnd()
  }
  if (!stat(dir)) {
    if (!create) return null
    git(["init", "--bare", "--template=", "--initial-branch=main", dir])
  }
  const head = git(["rev-parse", "--verify", "--quiet", "refs/heads/main"], undefined, true)
  const entries = new Map()
  if (head) {
    for (const row of git(["ls-tree", head]).split("\n").filter(Boolean)) {
      const match = row.match(/^100644 blob ([a-f0-9]{40,64})\t([A-Za-z0-9._-]+)\.md$/)
      check(match, "Unexpected file in OMO memory")
      entries.set(slug(match[2]), match[1])
    }
    check(entries.size <= maxNotes, "Too many OMO notes")
  }
  return { git, head, entries }
}

// The batch protocol counts bytes. Converting to text or stripping the final
// newline before slicing can split non-ASCII text or hide a truncated blob.
export function notes(repo) {
  if (!repo?.entries.size) return []
  const hashes = [...repo.entries.values()]
  const batch = repo.git(["cat-file", "--batch"], hashes.join("\n") + "\n")
  let offset = 0
  const result = []
  for (const [key, revision] of repo.entries) {
    const end = batch.indexOf(10, offset)
    check(end > offset, "Incomplete memory header")
    const [oid, type, bytes] = batch.toString("ascii", offset, end).split(" ")
    const size = Number(bytes)
    const next = end + 1 + size
    check(
      oid === revision && type === "blob" && size > 0 && size <= maxBlob && batch[next] === 10,
      "Invalid memory blob",
    )
    result.push(decode(key, revision, batch.toString("utf8", end + 1, next)))
    offset = next + 1
  }
  check(offset === batch.length, "Unexpected memory batch data")
  return result
}

export function commit(repo, key, note) {
  const { git, head, entries } = repo
  if (note) {
    check(entries.has(key) || entries.size < maxNotes, "Consolidate old notes before adding more than 256")
    const document = encode(note)
    check(Buffer.byteLength(document) <= maxBlob, "Shorten memory text or metadata")
    entries.set(key, git(["hash-object", "-w", "--stdin"], document))
  } else check(entries.delete(key), "Unknown memory key")
  const rows = [...entries].map(([k, h]) => "100644 blob " + h + "\t" + k + ".md\n")
  const tree = git(["mktree"], rows.join(""))
  const message = (note ? "remember " : "forget ") + key
  const revision = git(["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", message])
  git(["update-ref", "refs/heads/main", revision, head])
  return { key, head: revision, changed: true }
}
