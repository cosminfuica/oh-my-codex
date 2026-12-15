// Opt in only. No prompts, project contents, thread metadata, or API keys.
import assert from "node:assert/strict"
import { liveCatalog, remotes, remoteCall } from "../plugins/oh-my-codex/lib/mcp/remote.mjs"

const options = { env: {} }
function signature(tools) {
  return tools
    .map(({ name, inputSchema: { required, properties } }) => ({
      name,
      required: [...required].sort(),
      fields: Object.fromEntries(
        Object.entries(properties).map(([field, { type, items }]) => [
          field,
          items ? items.type + "[]" : type,
        ]),
      ),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}
const probes = [
  ["context7", "resolve-library-id", { libraryName: "React", query: "React useEffect hook" }, /react/i],
  [
    "context7",
    "query-docs",
    { libraryId: "/reactjs/react.dev", query: "How to use the useEffect hook?" },
    /useEffect/i,
  ],
  [
    "grep_app",
    "searchGitHub",
    { query: "useEffect(", language: ["TypeScript"] },
    /Repository: [^\n]+\nPath: [^\n]+\nURL: https:\/\/github\.com\/[\s\S]+useEffect\(/i,
  ],
]
for (const [server, remote] of remotes) {
  try {
    assert.deepEqual(signature(await liveCatalog(server, options)), signature(remote.tools))
    console.log(server, "catalog matches")
  } catch (error) {
    console.error(server, error.message)
    process.exitCode = 1
  }
}
for (const [server, name, args, pattern] of probes) {
  try {
    const { content, isError } = await remoteCall(server, name, args, options)
    const result = content.map((item) => item.text).join("\n")
    assert(!isError && pattern.test(result), "Unexpected reply to public probe: " + result.slice(0, 180))
    console.log(server, name, result.length, "characters, expected result present")
  } catch (error) {
    console.error(server, name, error.message)
    process.exitCode = 1
  }
}
