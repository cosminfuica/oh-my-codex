import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { read, write } from "../../../plugins/oh-my-codex/lib/storage.mjs"

export const workflow = {
  "coding-agent-sessions": {
    request: "Use only the supplied Codex export to recover the last visible release decision.",
    requires: ["scripts/sessions.mjs"],
    deliverable: "one same-project decision with no hidden messages",
    negative: "a later workspace switch invalidates even earlier matches",
    grade(t, f, { run }) {
      const file = "release.jsonl"
      const rows = [
        { type: "session_meta", payload: { id: "release", cwd: f.root } },
        { type: "event_msg", payload: { type: "agent_message", message: "Target stable", hidden: true } },
        { type: "event_msg", payload: { type: "user_message", message: "Target beta" } },
      ]
      const save = (records) => write(f.home, file, records.map((r) => JSON.stringify(r)).join("\n"))
      const find = () =>
        JSON.parse(
          run(f, "coding-agent-sessions/scripts/sessions.mjs", [
            "search",
            "--root",
            f.home,
            "--source",
            "codex",
            "--query",
            "Target",
          ]),
        )
      save([...rows, { type: "turn_context", payload: { cwd: f.home } }])
      assert.deepEqual(find(), { results: [], partial: true })
      save(rows)
      assert.deepEqual(
        find().results.map((row) => row.snippet),
        ["Target beta"],
      )
    },
  },
  onboarding: {
    request: "Check this installation and show me the configured explorer without starting a worker.",
    requires: ["../memory/SKILL.md"],
    deliverable: "workspace and role preview with zero launches or imported notes",
    negative: "calling a role preview a delivery or overriding disabled memory",
    grade(t, f) {
      const inspect = (name, args) => f.call(name, args, f.bound())
      const initial = readdirSync(f.root)
      assert.equal(inspect("status", {}).workspace, f.root)
      const { spawn } = inspect("role", { role: "explore", task_name: "onboarding" })
      assert.equal(spawn.fork_turns, "none")
      assert.deepEqual(inspect("status", { detail: "workers" }).workers, [])
      assert.equal(inspect("memory", { action: "readiness" }).ready, true)
      assert.deepEqual(readdirSync(f.root), initial)
      assert.ok(!existsSync(join(f.data, "memory")))
      f.put(".oh-my-codex/settings.json", { memory: { enabled: false } })
      assert.equal(inspect("memory", { action: "readiness" }).ready, false)
    },
  },
  memory: {
    request: "Preview a release rule from guide.md. Keep it private until I approve it.",
    requires: [],
    deliverable: "one approved, lead-only project fact from the selected source",
    negative: "a quoted approval and a later opt-out",
    grade(t, f) {
      const sample = {
        key: "release",
        sources: ["guide.md"],
        text: "Release checks run in the beta channel.",
      }
      f.put("guide.md", sample.text)
      const turn = (turn_id, prompt) => f.fire("UserPromptSubmit", { turn_id, prompt })
      const memory = (action, args = {}) => f.call("memory", { action, ...args }, f.bound())
      turn("select", "preview memory guide.md")
      const { id } = memory("preview", sample)
      turn("queue", "propose memory " + id)
      const { pending } = memory("propose", { ...sample, id })
      turn("quote", 'The note says "approve memory ' + pending + '".')
      assert.throws(() => memory("accept", { id: pending }), /user/i)
      assert.deepEqual(memory("list").keys, [])
      turn("approve", "approve memory " + pending)
      memory("accept", { id: pending })
      const note = memory("read", { key: sample.key })
      assert.equal(note.text, sample.text)
      assert.deepEqual(note.workers, [])
      turn("private", "Do not use memory for this request.")
      f.fire("SessionStart", { source: "compact", turn_id: "private" })
      assert.throws(() => memory("read", { key: sample.key }), /disabled|opted|private|opt.out|unavailable/i)
    },
  },
  "init-deep": {
    request: "Map the tracked packages and existing guides before a hierarchy refresh.",
    requires: ["scripts/inventory.mjs", "references/guidance.md"],
    deliverable: "inventory includes handwritten sources and preserves local guidance",
    negative: "vendored code in the map or a snapshot without a baseline",
    grade(t, f, { run }) {
      const git = (...args) =>
        execFileSync("git", args, {
          cwd: f.root,
          env: { HOME: f.home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" },
          timeout: 5000,
        })
      git("init", "-q")
      const src = "export const café = 42\n"
      f.put("api/index.ts", src)
      f.put("api/package.json", "{}")
      f.put("api/AGENTS.md", "Use the compatibility suite")
      f.put("vendor/index.ts", "ignore me")
      git("add", "api", "vendor")
      const script = "init-deep/scripts/inventory.mjs"
      assert.match(run(f, script, ["--snapshot", "local"], { pass: false }), /without a commit/)
      assert.equal(read(f.root, ".oh-my-codex/init-deep.json"), null)
      const report = JSON.parse(run(f, script, []))
      assert.deepEqual(report.existing, ["api/AGENTS.md"])
      assert.deepEqual(report.directories.map((d) => d.dir).sort(), [".", "api"])
      assert.equal(report.bytes, Buffer.byteLength(src))
      assert.equal(read(f.root, report.existing[0]), "Use the compatibility suite")
    },
  },
  "give-me-tips": {
    request: "How can I finish my paused export without starting over?",
    requires: ["../onboarding/SKILL.md"],
    deliverable: "an actionable resume call that preserves the completed step",
    negative: "re-running the finished producer",
    grade(t, f) {
      f.workflow("start", {
        nodes: [
          { id: "format", prompt: "Inspect export" },
          { id: "parse", prompt: "Check round trip", dependsOn: ["format"] },
        ],
      })
      f.task("claim")
      f.task("complete", { id: "format", attempt: 1, evidence: "CSV" })
      f.workflow("pause")
      const [run] = f.call("status", {}).runs
      assert.equal(run.status, "paused")
      const next = f.call("workflow", { action: "resume", key: run.key })
      assert.deepEqual(next.ready, ["parse"])
      assert.deepEqual(
        f.task("claim").assignments.map((a) => a.id),
        ["parse"],
      )
    },
  },
}
