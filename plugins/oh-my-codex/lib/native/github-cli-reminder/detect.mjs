// Modified for Codex from oh-my-openagent v5.1.183, omo-senpi/src/components/github-cli-reminder/detect.ts (see NOTICE.md).
import { cellCommandLines } from "../claim-receipt/cell-commands.mjs"
import { shellSegments } from "../claim-receipt/shell-words.mjs"
const SHELL_TOOLS = new Set(["bash", "powershell", "exec_command", "shell_command"])
const MAX_DEPTH = 3
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const SHELL_KEYWORDS = new Set(["do", "then", "else", "elif", "if", "while", "until", "!", "{", "}"])
const WRAPPERS = new Set(["env", "time", "nohup", "command", "exec", "sudo", "nice", "timeout"])
const SHELLS = new Set(["bash", "sh", "zsh"])
const GITHUB_SKILL_PATH = /(?:^|[\\/])skills[\\/]github[\\/]/
const cliOnly = new Set(["alias", "completion", "config", "extension", "skill", "copilot", "agent-task"])
const localVerbs = new Map([
  ["auth", "login logout refresh switch setup-git token"],
  ["repo", "set-default"],
  ["codespace", "ssh cp code jupyter ports logs rebuild"],
  ["attestation", "verify"],
  ["release", "verify verify-asset"],
])
const basename = (path) => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1)
function skipWrapper(exe, argv) {
  let rest = argv.slice(1)
  while (rest.length > 0 && rest[0].startsWith("-")) rest = rest.slice(1)
  return exe === "timeout" ? rest.slice(1) : rest
}
const operations = new Map([
  ["pr view", "Read the pull request by number and check its base and head SHA."],
  ["pr checks", "Match each check suite and run to the current head SHA."],
  ["pr list", "List pull requests in the selected repository and follow pagination."],
  ["pr create", "Confirm the title, base and head. Check for an existing pull request before creating one."],
  ["pr merge", "Match the expected head SHA and check required reviews and the merge queue."],
  ["pr comment", "Confirm the pull request number and check for the same comment before posting."],
  ["pr edit", "Check the pull request number, current fields and intended changes."],
  ["pr ready", "Verify the pull request number and current draft state."],
  ["pr diff", "Read the diff for the current base and head SHA. Check for truncation."],
  ["pr close", "Check the pull request number, state and head SHA before closing."],
  ["pr review", "Check the head SHA, review event and whether the review is a draft or submitted."],
  ["issue view", "Read the issue by repository and issue number, including the discussion."],
  ["issue list", "Select the repository and issue state and follow pagination."],
  ["issue create", "Check for an existing issue before submitting the title and body."],
  ["issue comment", "Verify the issue number and check for an existing comment before posting."],
  ["issue edit", "Verify the issue number and preserve unrelated fields and labels."],
  ["issue close", "Check the issue number and current state before closing."],
  ["run view", "Inspect the run ID, attempt and commit before reading job logs."],
  ["run list", "Filter runs by workflow and commit and follow pagination."],
  ["run rerun", "Verify the run ID and attempt. Check for a newer attempt before retrying."],
  ["run watch", "Wait for the exact run ID and attempt and check its final conclusion."],
  ["run cancel", "Verify the run ID and attempt before cancellation. Confirm the final state."],
  ["run download", "Match the artifact and run ID and check the local destination."],
  ["workflow run", "Match the workflow, ref and inputs before dispatch. Reconcile any pending run first."],
  ["release view", "Check the release tag and target commit in the selected repository."],
  ["release list", "List releases and check pagination, draft and prerelease status."],
  ["release create", "Check the tag and commit and look for an existing release before publishing."],
  ["repo view", "Confirm the owner, repository and default branch."],
  ["repo clone", "Confirm the remote and choose an unused local destination."],
  ["search issues", "Scope the query to issues and check pagination."],
  ["search prs", "Scope the query to pull requests and check pagination."],
  ["search code", "Scope code search to the repository and verify matches at the target revision."],
  ["api", "Confirm the REST method, path and repository. Check pagination."],
  ["api graphql", "Check the GraphQL operation, variables and response errors."],
  ["label list", "Read the full label list for the repository."],
  ["label create", "Check for an existing label by name before creating one."],
  ["secret set", "Use the approved secret input flow. Never echo values or include them in chat."],
  ["variable set", "Confirm the repository, environment and variable name before changing it."],
])
const groups = new Set([...operations.keys()].map((key) => key.split(" ")[0]))

function invocation(argv, depth) {
  let rest = argv
  while (rest.length > 0) {
    const word = rest[0]
    if (/^(?:GH_TOKEN|GITHUB_TOKEN)=/.test(word)) return
    if (ASSIGNMENT.test(word) || SHELL_KEYWORDS.has(word)) {
      rest = rest.slice(1)
      continue
    }
    const exe = basename(word)
    if (WRAPPERS.has(exe)) {
      rest = skipWrapper(exe, rest)
      continue
    }
    if (SHELLS.has(exe)) {
      const flagIndex = rest.findIndex((arg, index) => index > 0 && /^-[a-z]*c$/.test(arg))
      const script = flagIndex === -1 ? undefined : rest[flagIndex + 1]
      if (script !== undefined && depth < MAX_DEPTH) return firstInvocation(script, depth + 1)
      return
    }
    if (exe !== "gh" && exe !== "gh.exe") return
    const [group, verb] = rest.slice(1).filter((arg) => !arg.startsWith("-"))
    if (!cliOnly.has(group) && !localVerbs.get(group)?.split(" ").includes(verb)) return { group, verb }
    return
  }
}

function firstInvocation(line, depth = 0) {
  if (!depth && GITHUB_SKILL_PATH.test(line)) return
  for (const argv of shellSegments(line)) {
    const command = invocation(argv, depth)
    if (command) return command
  }
}

function firstToolInvocation(toolName, input) {
  if (typeof toolName !== "string") return
  const name = toolName.toLowerCase().replace(/^functions[.]/, "")
  const cell = name === "exec" || name === "eval"
  if (!cell && !SHELL_TOOLS.has(name)) return
  const raw = cell ? input?.code : name === "exec_command" ? input?.cmd : input?.command
  if (typeof raw !== "string" || raw.length > 32_768 || !/\bgh\b/.test(raw)) return
  if (!cell) return firstInvocation(raw)
  for (const { lines } of cellCommandLines(raw)) {
    for (const line of lines) {
      const match = firstInvocation(line)
      if (match) return match
    }
  }
}

export function githubCommand(event) {
  if (typeof event.tool_use_id === "string" && event.tool_use_id.startsWith("codemode-")) return
  const { group, verb } = firstToolInvocation(event.tool_name, event.tool_input) ?? {}
  if (!groups.has(group)) return
  const key = group + " " + verb
  const command = operations.has(key) ? key : group
  return { command, advice: operations.get(command) ?? "Check the repository and supported operation first." }
}

export const lineRunsGh = (line) => Boolean(firstInvocation(line))
export const toolCallRunsGh = (name, input) => Boolean(firstToolInvocation(name, input))
