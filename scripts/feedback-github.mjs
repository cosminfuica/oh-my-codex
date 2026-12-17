import { spawnSync } from "node:child_process"

const ownerRepo = "cosminfuica/oh-my-codex"
const repo = `github.com/${ownerRepo}`
const url = `https://${repo}`
const limit = 10_000

function gh(command, action, args, input) {
  const target = command === "repo" ? [repo] : ["--repo", repo]
  const result = spawnSync("gh", [command, action, ...target, ...args], {
    env: { ...process.env, GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" },
    encoding: "utf8",
    input,
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
  })
  if (result.error || result.status !== 0) throw new Error(`gh ${command} ${action} failed`)
  if (action === "create") return result.stdout.trim()
  try {
    return JSON.parse(result.stdout)
  } catch {
    throw new Error(`Invalid gh ${command} ${action} response`)
  }
}

function verifyIssue(issue) {
  if (
    !Number.isSafeInteger(issue?.number) ||
    issue.number < 1 ||
    issue.url !== `${url}/issues/${issue.number}` ||
    typeof issue.body !== "string"
  ) {
    throw new Error("Invalid GitHub issue")
  }
}

export function deliverIssue({ id, title, body, label, known, beforeCreate }) {
  const target = gh("repo", "view", ["--json", "nameWithOwner,url"])
  if (target?.nameWithOwner !== ownerRepo || target.url !== url) {
    throw new Error("Unexpected GitHub repository")
  }

  const marker = `<!-- omo-feedback:${id} -->`
  let number = known
  let created = false
  if (known === undefined) {
    // Scan bodies directly so hidden markers and recent issues do not depend on search indexing.
    const issues = gh("issue", "list", [
      "--state",
      "all",
      "--limit",
      String(limit),
      "--json",
      "number,url,body",
    ])
    if (!Array.isArray(issues) || issues.length >= limit) throw new Error("Incomplete GitHub issue list")
    issues.forEach(verifyIssue)
    const matches = issues.filter((issue) => issue.body.includes(marker))
    if (matches.length > 1) throw new Error("Multiple GitHub issues match this feedback")
    number = matches[0]?.number
    if (number === undefined) {
      if (!beforeCreate) throw new Error("No matching GitHub issue found")
      beforeCreate()
      const link = gh("issue", "create", ["--title", title, "--label", label, "--body-file", "-"], body)
      number = Number(link.split("/").at(-1))
      if (link !== `${url}/issues/${number}`) throw new Error("Unexpected GitHub issue URL")
      created = true
    }
  }

  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Invalid GitHub issue number")
  const issue = gh("issue", "view", [String(number), "--json", "number,url,body,labels"])
  verifyIssue(issue)
  if (
    issue.number !== number ||
    (known === undefined && !issue.body.includes(marker)) ||
    (created && !(Array.isArray(issue.labels) && issue.labels.some((entry) => entry?.name === label)))
  ) {
    throw new Error("GitHub issue verification failed")
  }
  return { number, url: issue.url, created }
}
