import { spawnSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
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

function fingerprint(root, name, required, budget = { files: 0, bytes: 0 }) {
  const file = safePath(root, name)
  const info = stat(file)
  if (!required && !info) return null
  if (!required && info?.isDirectory()) {
    const entries = readdirSync(file).sort()
    check(entries.length <= 4096, "Declare narrower write scopes to fingerprint a large directory")
    const contents = digest(
      JSON.stringify(entries.map((child) => [child, fingerprint(root, name + "/" + child, false, budget)])),
    )
    return ["directory", info.mode & 0o111, contents]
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
  return required ? contents : ["file", info.mode & 0o111, contents]
}

function snapshot(root, task, artifacts) {
  return {
    tree: tree(root),
    outputs: task.writes.map((name) => fingerprint(root, name, false)),
    artifacts: artifacts.map((name) => ({ name, sha256: fingerprint(root, name, true) })),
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

export function verifyArtifacts(root, task) {
  for (const proof of task.proofs) {
    for (const { name, sha256 } of proof.artifacts) {
      check(fingerprint(root, name, true) === sha256, `Changed artifact for ${task.id}: ${name}`)
    }
  }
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
