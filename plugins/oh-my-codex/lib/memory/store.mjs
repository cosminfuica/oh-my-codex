import { spawnSync } from "node:child_process"
import { accessSync, constants } from "node:fs"
import { devNull } from "node:os"
import { delimiter, join } from "node:path"
import { externalFile } from "../mcp/workspace.mjs"
import { check, digest, read, safePath, slug, stat } from "../storage.mjs"
import { decode, encode } from "./note.mjs"

const maxNotes = 256
const maxBlob = 16_384

export function gitExecutable(root) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const file = join(dir, process.platform === "win32" ? "git.exe" : "git")
    if (!externalFile(root, file)) continue
    try {
      accessSync(file, constants.X_OK)
      return file
    } catch (error) {
      if (!["EACCES", "ENOENT"].includes(error.code)) throw error
    }
  }
}

// Only the committed main tree is visible. The working project's index,
// remote, hooks, identity, templates and environment are never used.
// Hook reads give up quickly to stay within Codex's 2-5 s hook limit. Tool
// calls ("tool", or "create" to start the repository) wait out a slow Git so a
// loaded machine does not fail a write.
export function repository(ctx, mode = "hook") {
  const create = mode === "create"
  const hook = mode === "hook" || mode === "snapshot"
  const path = "memory/" + ctx.project + ".git"
  const dir = safePath(ctx.data, path, create)
  const exists = stat(dir)
  if (!exists && !create) return null
  const executable = gitExecutable(ctx.root)
  check(executable, "An external Git executable is needed for memory")
  function git(args, input, allowMissing = false) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")))
    const timeout = hook ? Math.min(1500, Math.floor((ctx.deadline ?? Infinity) - performance.now())) : 10_000
    check(timeout > 0, "Memory hook deadline reached")
    const result = spawnSync(
      executable,
      ["--no-pager", "-c", `core.hooksPath=` + devNull, "-c", "gc.auto=0", "--git-dir", dir, ...args],
      {
        env: {
          ...env,
          GIT_CONFIG_GLOBAL: devNull,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_NO_REPLACE_OBJECTS: "1",
          GIT_NO_LAZY_FETCH: "1",
          GIT_OPTIONAL_LOCKS: "0",
          GIT_TERMINAL_PROMPT: "0",
          GIT_AUTHOR_NAME: "OMO",
          GIT_COMMITTER_NAME: "OMO",
          GIT_AUTHOR_EMAIL: "omo@localhost",
          GIT_COMMITTER_EMAIL: "omo@localhost",
        },
        input,
        timeout,
        killSignal: "SIGKILL",
        maxBuffer: (maxBlob + 128) * maxNotes,
      },
    )
    if (allowMissing && result.status === 1) return ""
    check(result.status === 0, "Memory Git operation failed. Check Git and the private note repository.")
    if (args[0] === "cat-file") return result.stdout
    const value = result.stdout.toString("utf8").trimEnd()
    if (["rev-parse", "hash-object", "mktree", "commit-tree"].includes(args[0])) {
      check(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(value), "Missing or invalid memory Git revision")
    }
    return value
  }
  if (!exists) {
    git(["init", "--bare", "--template=", "--initial-branch=main", dir])
  }
  const main = "refs/heads/main"
  const current = () => git(["rev-parse", "--verify", "--quiet", main], undefined, true)
  const tree = (ref = main) => {
    const entries = new Map()
    for (const row of git(["ls-tree", ref]).split("\n").filter(Boolean)) {
      const match = row.match(/^100644 blob ([a-f0-9]{40,64})\t([A-Za-z0-9._-]+)\.md$/)
      check(match, "Unexpected file in OMO memory")
      entries.set(slug(match[2]), match[1])
    }
    check(entries.size <= maxNotes, "Too many OMO notes")
    return entries
  }
  // A slow Git process can return an answer computed before a concurrent write.
  // Compare opaque bytes around the call. Only Git resolves the branch and tree.
  function stamp() {
    const root = safePath(ctx.data, path)
    // Git uses a file at refs/heads for reftable stores. Its table list
    // changes when the immutable stack changes, including compaction.
    const tables = read(root, "reftable/tables.list", 1_048_576)
    if (stat(safePath(root, "refs/heads"))?.isFile()) {
      check(tables, "Missing memory ref table list")
      return digest("reftable:" + tables)
    }
    check(tables === null, "Ambiguous memory ref storage")
    const loose = read(root, main, 128)
    check(!loose?.startsWith("ref:"), "Expected a direct memory branch")
    return digest(JSON.stringify([loose, read(root, "packed-refs", 1_048_576)]))
  }
  if (exists) stamp()
  // Automatic recall only needs blob identities. Writers still need the exact parent commit.
  const head = mode === "snapshot" ? undefined : current()
  const entries = mode === "snapshot" ? tree() : head ? tree(head) : new Map()
  function observe(load) {
    const before = stamp()
    return { value: load(), valid: () => before === stamp() }
  }
  const changed = () => {
    const latest = observe(current)
    return latest.value !== head || !latest.valid()
  }
  return { git, head, entries, guard: ctx.guard, changed, snapshot: () => observe(tree) }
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

export function commit(repo, key, note, mergeFrom) {
  const { git, head, entries } = repo
  repo.guard?.(note)
  if (mergeFrom !== undefined) {
    check(note && mergeFrom !== key && entries.has(key) && entries.delete(mergeFrom), "Invalid merge target")
  }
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
  repo.guard?.(note)
  git(["update-ref", "refs/heads/main", revision, head])
  return { key, head: revision, changed: true }
}
