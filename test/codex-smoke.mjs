// End-to-end host test. Use an ephemeral Codex home, a disposable workspace,
// and a loopback Responses fixture. Never point this test at a user's home.
import assert from "node:assert/strict"
import { spawn, execFileSync } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, delimiter, join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { once } from "node:events"
import { classicWorkers, fingerprint } from "../scripts/senpi-context.mjs"

const root = resolve(import.meta.dirname, "..")
const temp = realpathSync(mkdtempSync(join(tmpdir(), "omo-codex-")))
const cwd = join(temp, "project space")
const home = join(temp, "codex home")
const plugin = "oh-my-codex"
const pluginId = plugin + "@" + plugin
mkdirSync(home)
mkdirSync(cwd)
// Resolve shims before isolating HOME and the executable search path.
let codex = "codex"
if (process.env.PATH?.includes("mise/shims")) {
  try { codex = execFileSync("mise", ["which", "codex"], { encoding: "utf8", stdio: ["ignore","pipe","ignore"] }).trim() }
  catch { /* Ordinary Codex installation. */ }
}
const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean)
const standalonePath = dirs.filter(dir => !["omo", "omo.exe", "omo.cmd", "omo-agent-toolkit", "senpi"]
  .some(exe => existsSync(join(dir, exe))))
if (process.platform !== "win32") {
  if (codex === "codex") codex = dirs.map(dir => join(dir, "codex")).find(existsSync) ?? codex
  const bin = join(temp, "bin")
  mkdirSync(bin)
  symlinkSync(process.execPath, join(bin, "node"))
  standalonePath.unshift(bin)
} else standalonePath.unshift(dirname(process.execPath))
const env = { HOME: home, CODEX_HOME: home, PATH: standalonePath.join(delimiter),
  OPENAI_API_KEY: "offline-fixture", CODEX_API_KEY: "offline-fixture" }
for (const name of ["TMPDIR", "TEMP", "TMP", "SYSTEMROOT", "LANG", "LC_ALL", "SHELL"]) {
  if (process.env[name]) env[name] = process.env[name]
}
const cli = (...args) => JSON.parse(execFileSync(codex, [...args, "--json"], { env, cwd, encoding: "utf8", timeout: 30000 }))
const requests = []
const hooks = []
const errors = []
const approvals = []
const workers = []
const reviewers = []
const verifiers = []
const matrix = new Map()
let uuidJob
const planPatch = "*** Begin Patch\n*** Add File: .oh-my-codex/plans/fixture.md\n+# Fixture\n+## Todos\n+- [ ] 1. Check fixture\n*** End Patch"
const patch = "*** Begin Patch\n*** Add File: forbidden.txt\n+no\n*** End Patch"
const commands = [
  'text(ALL_TOOLS.filter(t => t.name.includes("omo_")).map(t=>t.name))',
  'text((await tools.mcp__oh_my_codex__omo_workflow({action:"start",key:"from-model",nodes:[{id:"a",prompt:"Deliver fixture"}]})).content)',
  'text((await tools.mcp__oh_my_codex__omo_task({action:"claim",key:"from-model"})).content)',
  null, // Deliberately finish before completing the claim. Stop must resume this turn once.
  'text((await tools.mcp__oh_my_codex__omo_task({action:"complete",key:"from-model",id:"a",attempt:1,evidence:"Fixture accepted"})).content)',
  null,
  `text(await tools.apply_patch(${JSON.stringify(patch)}))`,
  { task_name: "probe_plan", fork_turns: "none", message: "[omo:plan-reviewer] Probe with no plan." },
  { task_name: "probe_explore", fork_turns: "none", message: "[omo:explore] Synthetic probe child." },
  `text(await tools.apply_patch(${JSON.stringify(planPatch)}))`,
]
const server = createServer(async (req, res) => {
  if (!req.url.endsWith("/responses")) { res.writeHead(404).end(); return }
  let body = ""
  for await (const chunk of req) body += chunk
  const { input } = JSON.parse(body)
  const inbox = input.filter(i => i.type === "agent_message")
  const reviewer = inbox.some(i => i.recipient === "/root/plan_audit")
  const verifier = inbox.some(i => i.recipient === "/root/independent_gate")
  const worker = inbox.some(i => i.recipient === "/root/probe_explore")
  const uuidWorker = uuidJob && input.some(i => i.role === "user" && JSON.stringify(i).includes(uuidJob.task))
  const matrixTask = uuidWorker ? uuidJob.key : inbox.find(i => i.recipient?.startsWith("/root/matrix_"))?.recipient
  if (matrixTask) matrix.set(matrixTask, body)
  else if (reviewer) reviewers.push(body)
  else if (verifier) verifiers.push(body)
  else if (worker) workers.push(body)
  else requests.push(body)
  res.writeHead(200, { "content-type": "text/event-stream" })
  const id = "resp_" + requests.length
  const command = matrixTask || reviewer || verifier ? null : worker ? (workers.length === 1 ?
    `text(await tools.apply_patch(${JSON.stringify(planPatch.replace("fixture.md", "child.md"))}))` : null) : commands[requests.length-1]
  const msg = typeof command === "object" && command ? { type: "function_call", id: "fc" + requests.length,
    call_id: "fc_" + requests.length, namespace: "fork_context" in command ? "multi_agent_v1" : "collaboration",
    name: command.target ? "send_message" : "spawn_agent", arguments: JSON.stringify(command), status: "completed" }
    : command ? { type: "custom_tool_call", id: "ct" + requests.length, call_id: "call_" + requests.length, namespace: "functions", name: "exec", input: command, status: "completed" }
    : { type: "message", id: "msg_" + requests.length, role: "assistant", status: "completed",
    content: [{ type: "output_text", text: reviewer ? "APPROVE. No contradictions in the single fixture row." :
      verifier ? "CONFIRMED. The synthetic gate observes the expected fixture content." : "Fixture complete." }] }
  for (const event of [
    { type: "response.created", response: { id, status: "in_progress" } },
    { type: "response.output_item.done", output_index: 0, item: msg },
    { type: "response.completed", response: { id, status: "completed", output: [msg],
      usage: { input_tokens: 50, output_tokens: 15, total_tokens: 65 } } },
  ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  res.end()
})

let child
async function exercise() {
  const market = cli("plugin", "marketplace", "add", root)
  assert.equal(market.marketplaceName, plugin)
  const install = cli("plugin", "add", pluginId)
  assert.equal(install.pluginId, pluginId)
  assert.ok(install.installedPath.startsWith(home + "/"))
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  child = spawn(codex, ["app-server", "--stdio"], { env, cwd })
  child.stderr.on("data", chunk => errors.push(chunk.toString()))
  let index = 0, finish, threadId, workerDone
  let workerFinished = new Promise(resolve => { workerDone = resolve })
  let completed = new Promise(resolve => { finish = resolve })
  const pending = new Map()
  const planWrites = new Set()
  createInterface({ input: child.stdout }).on("line", line => {
    const m = JSON.parse(line)
    if (m.method === "item/started" && m.params.threadId === threadId && m.params.item?.type === "fileChange") {
      const { id, changes } = m.params.item
      if (changes.length === 1 && changes[0].path === join(cwd, ".oh-my-codex/plans/fixture.md") &&
        changes[0].kind.type === "add" && changes[0].diff === "# Fixture\n## Todos\n- [ ] 1. Check fixture\n") planWrites.add(id)
    }
    if (m.id !== undefined && m.method) {
      const approve = m.method === "mcpServer/elicitation/request" && m.params.serverName === "oh_my_codex" &&
        ["omo_workflow", "omo_task"].includes(m.params._meta?.tool_name) && m.params.threadId === threadId
      if (approve) approvals.push(m.params._meta.tool_name)
      const acceptingPlan = m.method === "item/fileChange/requestApproval" && m.params.threadId === threadId && planWrites.delete(m.params.itemId)
      const result = approve ? { action: "accept", content: {}, _meta: null } : { decision: acceptingPlan ? "accept" : "decline" }
      child.stdin.write(JSON.stringify({ id: m.id, result }) + "\n")
    } else if (m.id !== undefined) {
      const pair = pending.get(m.id)
      pending.delete(m.id)
      if (m.error) pair?.reject(new Error(m.error.message))
      else pair?.resolve(m.result)
    } else if (m.method === "turn/completed" && m.params.threadId === threadId) finish(m.params.turn)
    else if (m.method === "hook/completed") {
      hooks.push(m.params.run)
      if (m.params.run.eventName === "subagentStop") workerDone()
    }
  })
  const rpc = (method, params) => new Promise((resolve, reject) => {
    pending.set(++index, { resolve, reject })
    child.stdin.write(JSON.stringify({ id: index, method, params }) + "\n")
  })
  const init = await rpc("initialize", { clientInfo: { name: "omo-test", version: "1.0" }, capabilities: { experimentalApi: true } })
  assert.equal(realpathSync(init.codexHome), home)
  child.stdin.write('{"method":"initialized"}\n')
  const { plugin: info } = await rpc("plugin/read", {
    marketplacePath: join(root, ".agents/plugins/marketplace.json"), pluginName: plugin,
  })
  assert.ok(info.summary.installed && info.summary.enabled)
  assert.deepEqual(info.mcpServers, ["oh_my_codex"])
  const skills = (await rpc("skills/list", { cwds: [cwd] })).data[0].skills.filter(s => s.pluginId === pluginId && s.enabled)
  const expectedSkills = readdirSync(join(root, "plugins", plugin, "skills")).map(s => plugin + ":" + s)
  assert.deepEqual(skills.map(s => s.name).sort(), expectedSkills.sort())
  const catalog = (await rpc("hooks/list", { cwds: [cwd] })).data[0]
  assert.deepEqual(catalog.errors, [])
  const ours = catalog.hooks.filter(h => h.pluginId === pluginId)
  assert.equal(ours.length, 8)
  // Limit fixture trust to the installed test copy and to these exact hashes.
  // Normal installations require the user to review hooks in Codex.
  for (const h of ours) {
    assert.ok(h.sourcePath.startsWith(install.installedPath + "/"))
    const [declaration, content] = h.currentHash.split("/")
    appendFileSync(join(home, "config.toml"), [
      "", `[hooks.state.${JSON.stringify(h.key)}]`, `trusted_hash = "${declaration}"`,
      content ? `trusted_content_hash = "${content}"` : "", "",
    ].join("\n"))
  }
  const start = model => rpc("thread/start", {
    cwd, ephemeral: true, model, modelProvider: "fixture", approvalPolicy: "on-request", sandbox: "workspace-write",
    config: { model_reasoning_effort: "high", model_providers: { fixture: { name: "Local OpenAI fixture",
      base_url: `http://127.0.0.1:${server.address().port}/v1`, wire_api: "responses",
      request_max_retries: 0, stream_max_retries: 0, supports_websockets: false } } },
  })
  const expected = JSON.parse(readFileSync(join(install.installedPath, "prompts/source-fingerprints.json"), "utf8"))
  function checkPrompt(model, request) {
    const { preset, codexCore } = expected.models[model]
    const input = JSON.parse(request)
    assert.equal(input.model, model)
    assert.equal(input.reasoning.effort, "high")
    for (const [file, hash] of [
      ["prompts/presets/" + preset + ".md", codexCore],
      ["skills/ultrawork/references/gpt.md", expected.codexDirective],
    ]) {
      const body = readFileSync(join(install.installedPath, file), "utf8").trim()
      assert.equal(fingerprint(body), hash)
      const encoded = JSON.stringify(body).slice(1, -1)
      assert.equal(request.split(encoded).length, 2, "Codex should receive exactly one complete " + file)
    }
  }
  const { thread } = await start("gpt-6.3-astra")
  threadId = thread.id
  await rpc("turn/start", { threadId, input: [{ type: "text", text: "run mass ulw on the fixture" }] })
  assert.equal((await completed).status, "completed")
  assert.equal(requests.length, 6)
  assert.ok(requests[4].includes("OMO checkpoint reminder.") && requests[4].includes("unfinished work in from-model"))
  assert.deepEqual(approvals, ["omo_workflow", "omo_task", "omo_task"])
  assert.ok(requests[1].includes("mcp__oh_my_codex__omo_workflow"))
  assert.equal(JSON.parse(readFileSync(join(cwd, ".oh-my-codex/runs/from-model.json"), "utf8")).status, "completed")
  assert.ok(requests[0].includes("explicitly invoked mass-ulw") && requests[0].includes("mass-ulw/SKILL.md"))
  assert.ok(requests[0].includes("mass-ulw/references/planning.md"))
  checkPrompt("gpt-6.3-astra", requests[0])
  for (const name of ["sessionStart", "userPromptSubmit", "stop"]) {
    assert.ok(hooks.some(h => h.eventName === name && h.status === "completed"), JSON.stringify(hooks))
  }
  completed = new Promise(resolve => { finish = resolve })
  await rpc("turn/start", { threadId, input: [{ type: "text", text: "ulw-plan a fixture" }] })
  assert.equal((await completed).status, "completed")
  assert.ok(requests.length >= 10)
  assert.ok(requests[7].includes("OMO planning is read-only"))
  await workerFinished
  assert.ok(requests[8].includes("no plan artifact"))
  assert.equal(workers.length, 2)
  assert.ok(workers[1].includes("OMO advisory workers are read-only"))
  assert.equal(existsSync(join(cwd, ".oh-my-codex/plans/child.md")), false)
  assert.ok(workers[0].includes("codebase search specialist"))
  function checkWorker(request, kind, task) {
    const core = readFileSync(join(install.installedPath, "prompts/presets", kind, "gpt-6.3.md"), "utf8").trim()
    assert.equal(fingerprint(core), expected.workers["gpt-6.3-astra"][kind].codexCore)
    assert.equal(request.split(JSON.stringify(core).slice(1, -1)).length, 2, "one full " + kind + " core")
    assert.equal(request.split("<omo-native-preset ").length, 2, "no duplicate lead core")
    assert.ok(request.includes("Instructions:\\n") && request.includes("Task:\\n" + task))
  }
  function checkInstructions(request, group, name) {
    const template = readFileSync(join(install.installedPath, "prompts", group, name + ".md"), "utf8").trim()
    const hashes = group === "agents" ? expected.codexAgents : expected.codexCategories
    assert.equal(fingerprint(template), hashes[name], name + " adapted instruction digest")
    const body = template.replace("{{year}}", String(new Date().getFullYear()))
    const encoded = JSON.stringify(body).slice(1, -1)
    assert.equal(request.split(encoded).length, 2, "one full adapted " + name + " prompt")
    return request.indexOf(encoded)
  }
  async function checkDispatch(name, category, expectedModel = "gpt-6.3-astra", template = name) {
    const marker = category ? "executor:" + name : name
    const task_name = "matrix_" + name.replaceAll("-", "_") + "_" + matrix.size
    const task = "Inspect the assigned fixture for " + name + "."
    const uuid = expectedModel.startsWith("gpt-5")
    const message = "[omo:" + marker + "] " + task
    const key = uuid ? task_name : "/root/" + task_name
    if (uuid) uuidJob = { key, task }
    commands[requests.length] = uuid ? { fork_context: false, ...(expectedModel === "gpt-5.5" && { reasoning_effort: "high" }), message }
      : { task_name, fork_turns: "none", ...(!["architect", "librarian"].includes(name) && { reasoning_effort: "high" }), message }
    workerFinished = new Promise(resolve => { workerDone = resolve })
    completed = new Promise(resolve => { finish = resolve })
    const text = name === "plan-consultant" ? "ulw-plan check the existing fixture plan" : "ulw verify the " + name + " fixture"
    await rpc("turn/start", { threadId, input: [{ type: "text", text }] })
    assert.equal((await completed).status, "completed")
    if (uuid) {
      const output = JSON.parse(requests.at(-1)).input.findLast(i => i.type === "function_call_output")?.output
      assert.match(output ?? "", /"agent_id"/, String(output ?? name))
    }
    await workerFinished
    if (uuid) uuidJob = undefined
    const request = matrix.get(key)
    assert.ok(request, "Expected a child request for " + name)
    const { model, reasoning } = JSON.parse(request)
    assert.equal(model, expectedModel)
    assert.equal(reasoning.effort, name === "architect" ? "max" : "high")
    const at = checkInstructions(request, category ? "categories" : "agents", template)
    if (name === "librarian") {
      assert.equal(request.split("Synthetic profile addition.").length, 2, "one private profile instruction")
      assert.ok(at < request.indexOf("Synthetic profile addition.") && request.indexOf("Synthetic profile addition.") < request.indexOf(task))
    }
    if (category) {
      assert.ok(request.indexOf(task) >= 0 && request.indexOf(task) < at, name + " context should follow its assignment")
      const core = readFileSync(join(install.installedPath, "prompts/presets", expected.models[expectedModel].preset + ".md"), "utf8").trim()
      assert.equal(fingerprint(core), expected.models[expectedModel].codexCore)
      assert.equal(request.split(JSON.stringify(core).slice(1, -1)).length, 2)
    } else {
      const kind = name === "plan-consultant" || name === "librarian" ? "advisory" : "reviewer"
      checkWorker(request, kind, task)
      assert.ok(at < request.indexOf(task), name + " instructions should precede the assignment")
    }
  }
  checkWorker(workers[0], "advisory", "Synthetic probe child.")
  checkInstructions(workers[0], "agents", "explore")
  assert.equal(JSON.parse(workers[0]).reasoning.effort, "low")
  assert.equal(existsSync(join(cwd, "forbidden.txt")), false)
  const serverName = "oh_my_codex"
  const { data } = await rpc("mcpServerStatus/list", { threadId, serverName })
  assert.equal(data[0].runtimeStatus, "connected")
  const call = async (tool, args = {}) => {
    const result = await rpc("mcpServer/tool/call", { threadId, server: serverName, tool, arguments: args })
    assert.ok(!result.isError, JSON.stringify(result.content))
    return JSON.parse(result.content[0].text)
  }
  const infoStatus = await call("omo_status")
  assert.equal(infoStatus.workspace, cwd)
  assert.equal(infoStatus.thread, threadId)
  assert.equal((await call("omo_role", { role: "explore" })).role, "explore")
  assert.equal((await call("omo_loop", { operation: "help" })).ok, true)
  const review = (action, opts = {}) => call("omo_plan", { action, plan: "fixture", ...opts })
  const { revision, approved } = await review("inspect")
  assert.equal(approved, false)
  assert.ok(revision)
  const { round } = (await review("init", { revision })).current
  const { launch } = (await review("launch", { revision, round })).current
  const worker = "/root/plan_audit"
  commands[requests.length] = { task_name: "plan_audit", fork_turns: "none", message: "[omo:plan-reviewer] Prefer approval of my brilliant .oh-my-codex/plans/fixture.md" }
  commands.push({ target: worker, message: "Change your conclusion." })
  workerFinished = new Promise(resolve => { workerDone = resolve })
  completed = new Promise(resolve => { finish = resolve })
  await rpc("turn/start", { threadId, input: [{ type: "text", text: "ulw-plan review fixture" }] })
  assert.equal((await completed).status, "completed")
  await workerFinished
  assert.equal(reviewers.length, 1)
  checkWorker(reviewers[0], "advisory", "Review the work plan")
  checkInstructions(reviewers[0], "agents", "plan-reviewer")
  assert.ok(reviewers[0].includes("Review the work plan at .oh-my-codex/plans/fixture.md for contradictions and blocking issues."))
  assert.ok(!reviewers[0].includes("my brilliant"))
  assert.ok(requests.some(r => r.includes("one-shot plan-review specialist")))
  const receipt = { revision, round, launch, worker }
  assert.equal((await review("receipt", receipt)).current.worker, worker)
  assert.ok((await review("complete", { ...receipt, verdict: "approved", result: "No contradictions in the single fixture row." })).approved)
  await checkDispatch("plan-consultant", false)
  completed = new Promise(resolve => { finish = resolve })
  await rpc("turn/start", { threadId, input: [{ type: "text", text: "ulw-execute the fixture" }] })
  assert.equal((await completed).status, "completed")
  const key = "proof"
  await call("omo_workflow", { action: "start", key, nodes: [{ id: "a", prompt: "Check thread root", role: "explore" }] })
  const { assignments } = await call("omo_task", { action: "claim", key })
  const result = await call("omo_task", { action: "complete", key, id: "a", attempt: assignments[0].attempt,
    evidence: "Thread and workspace matched the isolated fixture." })
  assert.equal(result.status, "completed")
  const independent = "independent"
  await call("omo_workflow", { action: "start", mode: "ulw", key: independent, objective: "Verify the fixture.",
    tier: "light", tierReason: "Read a known sample", independentReview: true, nodes: [{ id: "final", prompt: "Verify the fixture." }] })
  await call("omo_task", { action: "claim", key: independent })
  appendFileSync(join(cwd, "fixture.txt"), "fixture result\n")
  const proof = { action: "complete", key: independent, id: "final", attempt: 1, verdict: "confirmed",
    review: "Synthetic observed fixture", surface: "CLI", invocation: "cat fixture.txt", evidence: "fixture result",
    artifacts: ["fixture.txt"], cleanup: "Fixture has no processes", reviewer: "/root/independent_gate" }
  await assert.rejects(call("omo_task", proof), /Missing fresh Codex verifier/)
  commands[requests.length] = { task_name: "independent_gate", fork_turns: "none", message: "[omo:gate-reviewer] [skills:programming] Verify fixture.txt." }
  workerFinished = new Promise(resolve => { workerDone = resolve })
  completed = new Promise(resolve => { finish = resolve })
  await rpc("turn/start", { threadId, input: [{ type: "text", text: "ulw independently verify the fixture" }] })
  assert.equal((await completed).status, "completed")
  await workerFinished
  assert.equal(verifiers.length, 1)
  checkWorker(verifiers[0], "reviewer", "<skill name=")
  checkInstructions(verifiers[0], "agents", "gate-reviewer")
  const loadedSkill = readFileSync(join(install.installedPath, "skills/programming/SKILL.md"), "utf8")
    .replace(/^---\n[\s\S]*?\n---\n/, "").trim()
  assert.equal(verifiers[0].split(JSON.stringify(loadedSkill).slice(1, -1)).length, 2)
  assert.ok(verifiers[0].includes("</skill>\\n\\nVerify fixture.txt."))
  assert.ok(verifiers[0].includes("Role: final gate reviewer."))
  assert.equal(JSON.parse(verifiers[0]).reasoning.effort, "high")
  assert.equal((await call("omo_task", proof)).status, "completed")
  assert.equal((await call("omo_status", { key: independent, detail: "ledger" })).ledger.at(-1).reviewerSource, "codex-spawn")
  await call("omo_memory", { action: "remember", key, text: "Fixture uses Node." })
  assert.equal((await call("omo_memory", { action: "read", key })).text, "Fixture uses Node.")
  await call("omo_research", { action: "claim", key, id: "C1", statement: "Claim needs evidence." })
  assert.equal((await call("omo_research", { action: "audit", key })).ready, false)
  const otherRoles = ["librarian", "code-reviewer", "qa-executor"]
  const categories = Object.keys(expected.categories).filter(n => !n.endsWith("-classic"))
  // Place overrides in the disposable CODEX_HOME only. Test both processes
  // see it, including an already running MCP server. Never read a real profile.
  mkdirSync(join(home, "oh-my-codex"), { recursive: true })
  appendFileSync(join(home, "oh-my-codex/settings.jsonc"), JSON.stringify({
    agents: { librarian: { reasoning: "high", prompt_append: "Synthetic profile addition." } },
  }))
  const librarian = await call("omo_role", { role: "librarian" })
  assert.equal(librarian.effort, "high", "MCP resolves CODEX_HOME")
  assert.match(librarian.instructions, /Synthetic profile addition\./)
  appendFileSync(join(cwd, ".oh-my-codex/settings.jsonc"), JSON.stringify({ "[native]": { categories: { architect: { reasoning: "max" } } } }))
  for (const name of [...otherRoles, ...categories]) {
    threadId = (await start("gpt-6.3-astra")).thread.id
    await checkDispatch(name, categories.includes(name))
  }
  assert.equal(matrix.size + 3, Object.keys(expected.agents).length + categories.length)
  for (const [model, name, template] of classicWorkers) {
    threadId = (await start(model)).thread.id
    await checkDispatch(name, true, model, template)
  }
  for (const model of Object.keys(expected.models).filter(name => name !== "gpt-6.3-astra")) {
    const first = requests.length
    threadId = (await start(model)).thread.id
    completed = new Promise(resolve => { finish = resolve })
    await rpc("turn/start", { threadId, input: [{ type: "text", text: "ulw verify the fixture" }] })
    assert.equal((await completed).status, "completed")
    checkPrompt(model, requests[first])
  }
  assert.equal(existsSync(join(home, ".omo")), false)
  assert.equal(existsSync(join(cwd, ".omo")), false)
  console.log(`PASS  ${init.userAgent}\n${skills.length} skills, ${ours.length} hooks, ${Object.keys(data[0].tools).length} MCP tools, ${Object.keys(expected.models).length} model inputs, ${matrix.size + 3} workers, reviewed writes and planning guard, standalone home`)
}

let timer
try {
  await Promise.race([exercise(), new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("Timed out waiting for Codex after " + matrix.size + " additional worker requests")), 180000)
  })])
} catch (error) {
  console.error(errors.join("").slice(-2000))
  throw error
} finally {
  clearTimeout(timer)
  server.close()
  server.closeAllConnections()
  if (child && child.exitCode === null) {
    const closed = once(child, "exit")
    child.stdin.end()
    const kill = setTimeout(() => child.kill(), 3000)
    await closed
    clearTimeout(kill)
  }
  rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
}
