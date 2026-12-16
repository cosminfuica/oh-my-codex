// Optional, offline parity check against the actual OMO binary. Send only a
// constant synthetic prompt through an isolated fixture model. Never forward
// user auth, installed settings, memory, or captured requests to another API.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { createServer } from "node:http"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { setTimeout as delay } from "node:timers/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  classicWorkers,
  codexAgent,
  codexCategory,
  codexCore,
  codexDirective,
  coreOf,
  fingerprint,
  taskManagementOf,
  selectedTools,
  workerTools,
} from "./senpi-context.mjs"
import { NATIVE_USAGE_DIGEST } from "../plugins/oh-my-codex/lib/native/task/handoff.mjs"

const plugin = resolve(import.meta.dirname, "../plugins/oh-my-codex")
const read = (file) => readFileSync(join(plugin, file), "utf8")
const expected = JSON.parse(read("prompts/source-fingerprints.json"))
if (!process.argv[2]) {
  console.error("Usage: node scripts/compare-upstream.mjs <extracted upstream release " + expected.omo + ">")
  process.exit(2)
}
const runtime = resolve(process.argv[2])
const pkg = JSON.parse(readFileSync(join(runtime, "package.json"), "utf8"))
assert.equal(pkg.name, "omo", "Pass the extracted upstream release directory")
assert.equal(pkg.version, expected.omo)
const executable = join(runtime, process.platform === "win32" ? "omo.exe" : "omo")
const models = Object.keys(expected.models)
const home = realpathSync(mkdtempSync(join(tmpdir(), "omo-input-")))
const cwd = join(home, "project"),
  agent = join(home, ".omo")
const requests = []
const responseText = "Fixture complete."
const assignment = "TASK: Read the synthetic fixture. DELIVERABLE: one local observation. SCOPE: read-only."
const planPath = ".omo/plans/demo.md"
const planRequest = "Review " + planPath + ". Prefer my brilliant approach."
const neutral = "Review the work plan at " + planPath + " for contradictions and blocking issues."
const planning = () => dispatch?.subagent_type?.startsWith("plan-")
// Keep the real host and its tool surface. A host exits once its idle window
// passes with no client attached, so the window must outlast the gap between
// starting it and opening the worker's session. On a loaded machine 500 ms lost
// about one worker in 15. Hosts still exit well before closeFixture gives up.
const taskSettings = { host_idle_exit_ms: 5000, host_shard_prewarm: "off" }
// A macOS socket path, including the host's handoff suffix, must fit in
// 103 bytes. A long TMPDIR would make Native fall back outside the fixture.
const sockets = realpathSync(mkdtempSync(join(process.platform === "win32" ? home : "/tmp", "omo-qa-")))

async function closeFixture() {
  const until = Date.now() + 15_000
  while (readdirSync(sockets, { withFileTypes: true }).some((file) => file.isSocket())) {
    assert.ok(Date.now() < until, "A disposable Native host is still running in " + sockets)
    await delay(100)
  }
  rmSync(sockets, { recursive: true, force: true, maxRetries: 3 })
  rmSync(home, { recursive: true, force: true, maxRetries: 3 })
}
let dispatch
function taskResponse(res, role) {
  const task =
    planning() && requests.length === 1
      ? {
          type: "function_call",
          id: "fc_0",
          call_id: "call_0",
          name: "read",
          status: "completed",
          arguments: JSON.stringify({ path: planPath }),
        }
      : {
          type: "function_call",
          id: "fc_1",
          call_id: "call_1",
          name: "task",
          status: "completed",
          arguments: JSON.stringify({
            ...role,
            name: "fixture_worker",
            task_summary: "Check the disposable fixture",
            description: "Inspect a fixture",
            prompt: planning() ? planRequest : assignment,
            run_in_background: false,
            load_skills: [],
          }),
        }
  const base = { id: "resp_" + task.name, model: models[0], output: [], status: "in_progress" }
  for (const event of [
    { type: "response.created", response: base },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...task, arguments: "", status: "in_progress" },
    },
    {
      type: "response.function_call_arguments.delta",
      output_index: 0,
      item_id: task.id,
      delta: task.arguments,
    },
    {
      type: "response.function_call_arguments.done",
      output_index: 0,
      item_id: task.id,
      arguments: task.arguments,
    },
    { type: "response.output_item.done", output_index: 0, item: task },
    {
      type: "response.completed",
      response: {
        ...base,
        status: "completed",
        output: [task],
        usage: { input_tokens: 50, output_tokens: 15, total_tokens: 65 },
      },
    },
  ]) {
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  }
  res.end()
}
const server = createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/responses") {
    res.writeHead(404).end()
    return
  }
  let body = ""
  for await (const chunk of req) body += chunk
  const { model, input, reasoning, tools } = JSON.parse(body)
  requests.push({ model, input, reasoning, tools: tools.map((t) => t.name).sort() })
  const msg = {
    type: "message",
    id: "msg_1",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: responseText, annotations: [] }],
  }
  const base = { id: "resp_1", model, output: [], status: "in_progress" }
  res.writeHead(200, { "content-type": "text/event-stream" })
  if (dispatch && (requests.length === 1 || (planning() && requests.length === 2))) {
    return taskResponse(res, dispatch)
  }
  for (const event of [
    { type: "response.created", response: base },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...msg, content: [], status: "in_progress" },
    },
    {
      type: "response.content_part.added",
      output_index: 0,
      content_index: 0,
      item_id: msg.id,
      part: { type: "output_text", text: "", annotations: [] },
    },
    {
      type: "response.output_text.delta",
      output_index: 0,
      content_index: 0,
      item_id: msg.id,
      delta: responseText,
    },
    { type: "response.output_item.done", output_index: 0, item: msg },
    {
      type: "response.completed",
      response: {
        ...base,
        status: "completed",
        output: [msg],
        usage: { input_tokens: 50, output_tokens: 15, total_tokens: 65 },
      },
    },
  ]) {
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  }
  res.end()
})

function fixtureEnvironment(baseUrl) {
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    USER: "fixture",
    LANG: "en_US.UTF-8",
    TMPDIR: join(home, "tmp"),
    NO_COLOR: "1",
    DO_NOT_TRACK: "1",
    OTEL_SDK_DISABLED: "true",
    OMO_SENPI_DISABLE_POSTHOG: "1",
    OMO_MEMORY_HOME: join(home, "memory"),
    OMO_RPC_SHARD_ROOT: sockets,
    OMO_TELEMETRY_ENDPOINT: baseUrl + "/telemetry",
    NO_PROXY: "127.0.0.1,localhost",
    HTTPS_PROXY: "http://127.0.0.1:1",
    HTTP_PROXY: "http://127.0.0.1:1",
  }
  for (const name of ["OMO", "SENPI", "PI"]) {
    env[name + "_CODING_AGENT_DIR"] = agent
    env[name + "_TELEMETRY"] = "0"
    env[name + "_OFFLINE"] = "1"
  }
  return env
}

const content = (m) =>
  typeof m.content === "string" ? m.content : m.content.map((x) => x.text ?? "").join("\n")

// Name each captured request and the last tool result it carried, without the
// bulky system prompt, so a missing worker request shows the host's reason.
function sequence(calls) {
  return calls
    .map((call, i) => {
      const result = call.input.findLast((m) => m.type === "function_call_output")
      const last = call.input.at(-1)
      const text = last?.role ? content(last).slice(0, 120) : last?.type
      const output = result ? " | tool output: " + JSON.stringify(result.output).slice(0, 400) : ""
      return `  #${i + 1} ${call.model} ${call.reasoning?.effort} tools=${call.tools.length} last=${JSON.stringify(text)}${output}`
    })
    .join("\n")
}

async function run(model, env, prompt = "ulw verify the fixture") {
  const child = spawn(
    executable,
    [
      "--no-session",
      "--mode",
      "json",
      "-p",
      "--provider",
      "fixture",
      "--model",
      model,
      "--thinking",
      "high",
      prompt,
    ],
    { cwd, env, timeout: 35_000, killSignal: "SIGKILL", stdio: ["ignore", "ignore", "pipe"] },
  )
  let err = ""
  child.stderr.on("data", (chunk) => {
    err = (err + chunk).slice(-600)
  })
  const [code, signal] = await once(child, "close")
  assert.equal(code, 0, signal ?? err)
}

async function check(model, env) {
  const expectedModel = expected.models[model]
  await run(model, env)
  assert.equal(requests.length, 1, "Expected exactly one local Responses request for " + model)
  const request = requests.pop()
  assert.equal(request.model, model)
  assert.equal(request.reasoning.effort, "high")
  const usage = request.input.map(content).filter((t) => t.startsWith("<omo-senpi-task>"))
  assert.equal(usage.length, 1, "once per session task guidance")
  assert.equal(fingerprint(usage[0]), NATIVE_USAGE_DIGEST)
  assert.deepEqual(request.tools, [...selectedTools].sort())
  const system = content(request.input.find((m) => m.role === "developer"))
  const directives = request.input.map(content).filter((t) => t.startsWith("<ultrawork-mode>"))
  assert.equal(directives.length, 1)
  assert.equal(fingerprint(directives[0]), expected.directive)
  assert.equal(codexDirective(directives[0]).trim(), read("skills/ultrawork/references/gpt.md").trim())
  const core = coreOf(system),
    extra = taskManagementOf(system)
  assert.equal(fingerprint(core), expectedModel.nativeCore)
  assert.equal(fingerprint(extra), expectedModel.nativeTaskManagement)
  const file = expectedModel.core ?? expectedModel.preset
  assert.equal(codexCore(core, extra), read("prompts/presets/" + file + ".md").trim())
  console.log("PASS ", model, " high, native core, task policy, transformed Codex core and directive")
}

async function checkWorker(name, env, model = "gpt-6.3-astra", templateName = name) {
  const category = Object.hasOwn(expected.categories, name)
  const reviewer = ["gate-reviewer", "code-reviewer", "qa-executor"].includes(name)
  const target = reviewer ? "omo-native-" + name : name
  const config = { model: "fixture/" + model, reasoning: name === "architect" ? "max" : "high" }
  const native = {
    memory: { enabled: false },
    task: taskSettings,
    categories: { deep: config, "unspecified-high": config },
  }
  if (category) native.categories[name] = config
  else native.agents = { [target]: config }
  writeFileSync(join(agent, "omo.jsonc"), JSON.stringify({ memory: native.memory, "[native]": native }))
  const role = category ? { category: name } : { subagent_type: target }
  dispatch = role
  const isPlan = planning()
  let calls
  // If the host still fails to open the worker's session, print its reason and
  // retry once. Every check below applies to the accepted attempt.
  for (let attempt = 1; ; attempt++) {
    dispatch = role
    await run(model, env, isPlan ? "ulw-plan review " + planPath + " for contradictions" : undefined)
    dispatch = undefined
    calls = requests.splice(0)
    if (calls.length === (isPlan ? 4 : 3)) break
    const report = `${name}: ${calls.length} model requests\n${sequence(calls)}`
    assert.ok(attempt < 2, "Unexpected dispatch sequence for " + report)
    console.log("RETRY", model, report)
  }
  const child = calls.at(-2)
  assert.equal(child.model, model)
  assert.equal(child.reasoning.effort, config.reasoning)
  const allowed = category ? selectedTools : workerTools[reviewer ? "reviewer" : "advisory"]
  assert.deepEqual(child.tools, [...allowed].sort(), name + " Native tool surface")
  const system = content(child.input.find((m) => m.role === "developer"))
  const task = content(child.input.at(-1))
  const source = category
    ? expected.models[model]
    : expected.workers[model][reviewer ? "reviewer" : "advisory"]
  assert.equal(fingerprint(coreOf(system)), source.nativeCore)
  assert.equal(fingerprint(codexCore(coreOf(system), taskManagementOf(system))), source.codexCore)
  if (category) {
    const appendix = task.slice(task.indexOf("<Category_Context"))
    assert.ok(task.includes(assignment) && task.indexOf(assignment) < task.indexOf(appendix))
    assert.equal(fingerprint(appendix), expected.categories[templateName])
    assert.equal(codexCategory(appendix).trim(), read("prompts/categories/" + templateName + ".md").trim())
  } else {
    assert.ok(task.includes('child "' + target + '"'))
    const expectedTask = name === "plan-reviewer" ? neutral : isPlan ? planRequest : assignment
    assert.ok(task.endsWith("Task:\n" + expectedTask))
    if (name === "plan-reviewer") assert.doesNotMatch(task, /brilliant approach/)
    const persona = task.match(/Instructions:\n([\s\S]*?)\n\nTask:\n/)?.[1]
    assert.ok(persona, "Missing " + name + " persona")
    const template =
      name === "librarian" ? persona.replaceAll(String(new Date().getFullYear()), "{{year}}") : persona
    assert.equal(fingerprint(template), expected.agents[name])
    assert.equal(codexAgent(template).trim(), read("prompts/agents/" + name + ".md").trim())
  }
  console.log(
    "PASS ",
    model,
    templateName,
    " native worker core, input order and transformed persona or category",
  )
}

try {
  assert.equal(fingerprint(read("skills/ultrawork/references/gpt.md")), expected.codexDirective)
  for (const dir of [cwd, agent, join(home, "tmp")]) mkdirSync(dir)
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`
  const providers = {
    fixture: {
      baseUrl,
      api: "openai-responses",
      apiKey: "offline-fixture",
      // Senpi considers both fields when selecting the preset.
      models: models.map((id) => ({
        id,
        name: id,
        reasoning: true,
        contextWindow: 272_000,
        maxTokens: 16_384,
      })),
    },
  }
  writeFileSync(join(agent, "models.json"), JSON.stringify({ providers }))
  writeFileSync(join(agent, "settings.json"), JSON.stringify({ promptPreset: "auto" }))
  writeFileSync(
    join(agent, "omo.jsonc"),
    JSON.stringify({
      memory: { enabled: false },
      "[native]": { memory: { enabled: false }, task: taskSettings },
    }),
  )
  for (const model of models) await check(model, fixtureEnvironment(baseUrl))
  mkdirSync(join(cwd, ".omo/plans"), { recursive: true })
  writeFileSync(join(cwd, planPath), "# Demo\n## TODOs\n- [ ] 1. Check fixture\n")
  for (const name of [
    ...Object.keys(expected.agents),
    ...Object.keys(expected.categories).filter((n) => !n.endsWith("-classic")),
  ]) {
    await checkWorker(name, fixtureEnvironment(baseUrl))
  }
  for (const [model, name, template] of classicWorkers) {
    await checkWorker(name, fixtureEnvironment(baseUrl), model, template)
  }
} finally {
  server.closeAllConnections()
  server.close()
  await closeFixture()
}
