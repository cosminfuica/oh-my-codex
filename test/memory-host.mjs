// Real Codex app-server threads and MCP, with a loopback Responses fixture.
// A new thread cannot rely on the previous completion or its model history.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"

export async function memoryChecks({ home, cwd, call, turn, newThread, send, readWorker }) {
  const personal = join(home, "oh-my-codex", "settings.jsonc")
  const memory = { learning: "auto", auto_identity: "git", worker_recall: true }
  writeFileSync(personal, JSON.stringify({ memory }))
  const note = (action, args = {}) => call("omo_memory", { action, ...args })
  const projectFact = {
    key: "manifest",
    text: "The release manifest requires Marigold531.",
    sources: ["release.md"],
  }
  writeFileSync(join(cwd, "release.md"), projectFact.text)
  await newThread("preview memory release.md")
  const before = await note("status")
  assert.ok((await note("readiness")).ready)
  const preview = await note("preview", projectFact)
  const options = await note("understand", {
    sources: projectFact.sources,
    candidates: [
      { key: projectFact.key, text: projectFact.text, line: 1, quote: "manifest requires Marigold531" },
    ],
  })
  assert.equal(options.previews[0].id, preview.id)
  assert.equal(options.changed, false)
  assert.deepEqual(await note("status"), before)
  await assert.rejects(note("propose", { ...projectFact, id: preview.id }), /direct user/)
  await turn("propose memory " + preview.id)
  const { pending } = await note("propose", { ...projectFact, id: preview.id })
  assert.ok(pending)
  assert.equal((await note("status")).pending, before.pending + 1)
  const [unapproved] = await newThread("Check the release manifest")
  assert.ok(!unapproved.includes("Marigold531"))
  await turn("approve memory " + pending)
  assert.ok((await note("accept", { id: pending })).changed)
  const [approved] = await newThread("Check the release manifest")
  assert.ok(approved.includes("Marigold531"))
  assert.equal((await note("rebuild")).persistent, false)
  assert.ok(!(await note("health")).stale.includes(projectFact.key))
  await turn("Forget the manifest note")
  await note("forget", { key: projectFact.key })
  process.stdout.write(
    "Verified scoped preview, separate proposal and approval, fresh recall and memory health on Codex host\n",
  )
  const key = "cookie-session"
  const text = "Use the SessionQuartz71 integration check for authentication."
  const secret = "LeadPrivateSlate21"
  await newThread("Verify the cookie flow")
  assert.equal((await note("status")).learning, "auto")
  await call("omo_workflow", {
    action: "start",
    key,
    nodes: [{ id: "check", prompt: "Verify authentication" }],
  })
  await call("omo_task", { action: "claim", key })
  writeFileSync(join(cwd, "cookie.js"), "export const count = 2")
  const proof = await call("omo_task", {
    action: "complete",
    key,
    id: "check",
    attempt: 1,
    evidence: "Verified the disposable cookie flow.",
    artifacts: ["cookie.js"],
  })
  assert.match(proof.memory, /omo_memory.*reflect/)
  const added = await note("reflect", { key, text, workers: ["explore"], sources: ["cookie.js"] })
  assert.ok(added.changed)
  assert.equal((await note("read", { key })).origin, "verified")
  await note("remember", { key: "lead-private", text: secret + " login project hint." })
  const [first] = await newThread("Investigate the login sequence")
  assert.equal(first.split(text).length, 2, "lead sees exactly one relevant note by related phrase")
  assert.ok(first.includes(secret), "lead sees private hint")
  const pair = ["omo_explore__quick__memory", "omo_librarian__quick__memory"]
  await send(
    pair.map((task_name) => ({ task_name, fork_turns: "none", message: "Check the disposable example." })),
    "Inspect login behavior",
  )
  for (const name of pair) {
    const body = readWorker("/root/" + name)
    assert.ok(body && body.includes("OMO worker receipt"), "typed worker dispatch")
    assert.equal(body.includes(text), name === pair[0], "matching audience only")
    assert.ok(!body.includes(secret), "lead-only hint did not reach worker")
  }
  writeFileSync(join(cwd, "cookie.js"), "export const count = 3")
  const [later] = await newThread("Investigate login after edits")
  assert.ok(!later.includes(text) && later.includes(secret), "stale source excluded")
  const revised = "The Marble903 check replaces the authentication example."
  const change = await note("remember", { key, text: revised })
  assert.ok(change.pending)
  const [held] = await newThread("Check authentication")
  assert.ok(!held.includes(revised), "proposal is outside recall")
  await newThread("approve memory " + change.pending)
  assert.ok((await note("accept", { id: change.pending })).changed)
  const [corrected] = await newThread("Investigate login")
  assert.ok(corrected.includes(revised) && !corrected.includes(text), "approved correction")
  const [optedOut] = await newThread("Do not use memory for login")
  assert.ok(!optedOut.includes(revised) && !optedOut.includes(secret), "privacy opt-out")
  await assert.rejects(note("forget", { key }), /disabled for this turn/)
  await newThread("Forget the cookie session note")
  await note("forget", { key })
  process.stdout.write(
    "Verified artifact reflection, fresh lead, aliases, protected worker scope, stale sources, approval and opt-out on Codex host\n",
  )
  const patch =
    "*** Begin Patch\n*** Add File: sample-memory.test.mjs\n+import {test} from 'node:test'\n+test('example',()=>{})\n*** End Patch"
  const sample = {
    action: "reflect",
    key: "sample-check",
    text: "The Amber37 sample suite checks the local runner.",
    sources: ["sample-memory.test.mjs"],
  }
  const messages = await newThread("Add and check one example test", [
    "text(await tools.apply_patch(" + JSON.stringify(patch) + "))",
    'text(await tools.exec_command({cmd:"node --test sample-memory.test.mjs"}))',
    'text(await tools.exec_command({cmd:"cat sample-memory.test.mjs"}))',
    null,
    "text((await tools.mcp__oh_my_codex__omo_memory(" + JSON.stringify(sample) + ")).content)",
    null,
  ])
  assert.equal(messages.length, 6, "a read after verification must preserve one bounded reminder")
  assert.ok(messages[4].includes("OMO checkpoint reminder.") && messages[4].includes("omo_memory"))
  assert.equal((await note("read", { key: sample.key })).text, sample.text)
  process.stdout.write(
    "Verified real edit, Node pass, later file lookup, Stop reminder and model-side reflect on Codex host\n",
  )
}
