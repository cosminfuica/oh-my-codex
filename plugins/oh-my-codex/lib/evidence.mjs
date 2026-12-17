import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync, realpathSync } from "node:fs"
import { dirname, posix, relative, sep } from "node:path"
import { overlaps } from "./graph.mjs"
import { check, digest, now, safePath, stat, string } from "./storage.mjs"

function tree(root) {
  const result = spawnSync("git", ["--no-pager", "rev-parse", "--verify", "HEAD^{tree}"], {
    cwd: root,
    encoding: "utf8",
    timeout: 2000,
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0" },
  })
  return result.status === 0 ? result.stdout.trim() : null
}

export function fileStamp(root, name) {
  const info = stat(safePath(root, name))
  return info ? [info.ino, info.ctimeMs, info.mode & 0o111].join("/") : null
}

function fingerprint(root, name, required, budget = { files: 0, bytes: 0 }) {
  const file = safePath(root, name)
  const info = stat(file)
  const stamp = budget.review && info ? [info.ino, info.ctimeMs] : []
  if (!required && !info) return null
  if (!required && info?.isDirectory()) {
    const entries = readdirSync(file).sort()
    check(entries.length <= 4096, "Declare narrower write scopes to fingerprint a large directory")
    const children = []
    for (const child of entries) {
      const path = name + "/" + child
      if (budget.exclude?.has(path)) continue
      const output = fingerprint(root, path, false, budget)
      if (output) children.push([child, output])
    }
    // A later writer may need new directories, but only its declared files are exempt.
    if (!children.length && budget.parents?.has(name)) return null
    const contents = digest(JSON.stringify(children))
    return ["directory", info.mode & 0o111, contents, ...stamp]
  }
  check(info?.isFile(), `Missing or non-file artifact: ${name}`)
  check(!required || info.size > 0, `Empty evidence file: ${name}`)
  budget.bytes += info.size
  check(
    ++budget.files <= 4096 && budget.bytes <= 128 * 1024 * 1024,
    "Declare narrower write scopes for evidence snapshots",
  )
  check(info.size <= 64 * 1024 * 1024, `Use a smaller evidence file for ${name} (maximum 64 MiB)`)
  const contents = digest(readFileSync(file))
  return required
    ? { name, sha256: contents, execute: info.mode & 0o111 }
    : ["file", info.mode & 0o111, contents, ...stamp]
}

export function snapshot(root, task, artifacts = [], review = false) {
  const budget = { files: 0, bytes: 0, review }
  return {
    tree: tree(root),
    outputs: task.writes.map((name) => fingerprint(root, name, false, budget)),
    artifacts: artifacts.map((name) => fingerprint(root, name, true, budget)),
  }
}

export function evidence(root, task, args, rigorous = false) {
  const index = args.criterion ?? 1
  check(
    Number.isInteger(index) && index >= 1 && index <= task.criteria.length,
    "Unknown criterion number (starts at 1)",
  )
  const result = args.result ?? "pass"
  check(["pass", "fail", "blocked"].includes(result), "Invalid evidence result")
  const text = string(args.evidence, "observation")
  const artifacts = args.artifacts ?? []
  check(Array.isArray(artifacts) && artifacts.length <= 10, "Supply up to 10 artifact paths")
  const proof = { index, result, text, at: now(), ...snapshot(root, task, artifacts) }
  if (rigorous && result === "pass") {
    check(artifacts.length, "Ultrawork requires a captured real-surface artifact for each passing criterion")
    proof.surface = string(args.surface, "actual surface", 72)
    proof.invocation = string(args.invocation, "literal QA invocation")
    check(
      !/(?:^|\s)--dry-run(?:\s|$)/.test(proof.invocation),
      "A dry run does not exercise the requested surface",
    )
    proof.cleanup = string(args.cleanup, "QA cleanup and read-back")
  }
  task.proofs[index - 1] = proof
  return proof
}

// Let the filesystem resolve case and Unicode aliases. Preserve the spelling
// of a missing suffix and keep distinct files distinct on case-sensitive disks.
function spelling(root, name) {
  const file = safePath(root, name)
  let base = file
  while (base !== root && !stat(base)) base = dirname(base)
  const resolved = realpathSync.native(base) + file.slice(base.length)
  return relative(realpathSync.native(root), resolved).split(sep).join("/")
}

// A later writer takes over only its declared paths. For a nested write, seal
// the rest of the verified directory before the new worker can change it.
export function verifyOutputs(root, task, writes) {
  for (const [i, original] of task.writes.entries()) {
    const prior = task.handoffs?.[i]
    if (prior === null) continue
    const candidates = writes?.filter((path) => overlaps(original, path))
    if (writes && !candidates.length) continue
    const name = candidates || prior ? spelling(root, original) : original
    const targets = candidates?.map((path) => spelling(root, path))
    // A previously missing file may only resolve to an alias after the later write.
    const exclude = new Set(prior?.exclude.map((path) => spelling(root, path)))
    const owns = (path) => path === name || name.startsWith(path + "/")
    if ([...exclude].some(owns)) continue
    const parents = new Set(prior?.parents.map((path) => spelling(root, path)))
    const expected = prior ? prior.output : task.proofs[0].outputs[i]
    const current = () => fingerprint(root, name, false, { files: 0, bytes: 0, exclude, parents })
    check(JSON.stringify(current()) === JSON.stringify(expected), `Stale output for ${task.id}: ${name}`)
    if (targets) {
      if (targets.some(owns)) {
        ;(task.handoffs ??= {})[i] = null
        continue
      }
      for (const target of targets) {
        for (const path of exclude) if (path.startsWith(target + "/")) exclude.delete(path)
        for (const path of parents) if (path.startsWith(target + "/")) parents.delete(path)
        exclude.add(target)
        let parent = posix.dirname(target)
        while (parent !== "." && !stat(safePath(root, parent))) {
          parents.add(parent)
          parent = posix.dirname(parent)
        }
      }
      ;(task.handoffs ??= {})[i] = { exclude: [...exclude], parents: [...parents], output: current() }
    }
  }
}

export function verifyArtifacts(root, task) {
  // Checked rows imported from Markdown have no recorded attempt or proofs.
  const completed = task.status === "completed" && task.attempt !== 0
  if (completed) {
    check(
      task.criteria.length &&
        task.proofs?.length === task.criteria.length &&
        task.proofs.every(
          (proof, i) =>
            proof?.index === i + 1 &&
            proof.result === "pass" &&
            Array.isArray(proof.artifacts) &&
            Array.isArray(proof.outputs) &&
            proof.outputs.length === task.writes.length,
        ),
      `Stale or missing passing evidence for ${task.id}`,
    )
  }
  for (const proof of task.proofs ?? []) {
    if (!proof && ["blocked", "failed"].includes(task.status)) continue
    for (const { name, sha256, execute } of proof.artifacts) {
      const actual = fingerprint(root, name, true)
      check(
        actual.sha256 === sha256 && actual.execute === execute,
        actual.sha256 === sha256 && execute === undefined
          ? `Legacy artifact for ${task.id}: ${name}. The capture omitted executable bits. Recheck independently before reuse.`
          : `Changed artifact for ${task.id}: ${name}`,
      )
    }
  }
  if (completed) verifyOutputs(root, task)
}

export function verify(root, task) {
  for (const [i, criterion] of task.criteria.entries()) {
    const proof = task.proofs[i]
    check(proof?.result === "pass", `Missing passing evidence for criterion ${i + 1}: ${criterion}`)
    const actual = snapshot(
      root,
      task,
      proof.artifacts.map((a) => a.name),
    )
    check(
      proof.tree === actual.tree &&
        JSON.stringify(actual.outputs) === JSON.stringify(proof.outputs) &&
        JSON.stringify(actual.artifacts) === JSON.stringify(proof.artifacts),
      `Stale evidence for criterion ${i + 1}. Re-run the check and record the observation again.`,
    )
  }
}
