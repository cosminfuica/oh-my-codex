import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { execFileSync } from "node:child_process"

export const reviewWork = {
  request: "Review the export command for empty-input data loss and require independent sign-off.",
  requires: ["references/review.md"],
  deliverable: "Identify false success, verify the saved file and accept only a fresh independent review.",
  negative: "A green CLI and a named reviewer without delivery cannot pass.",
  grade(_t, f) {
    f.workflow(
      "start",
      {
        mode: "ulw",
        tier: "light",
        tierReason: "One CLI",
        objective: "Verify export",
        independentReview: true,
        nodes: [{ id: "check", prompt: "Review export", writes: ["export.mjs"] }],
      },
      f.bound(),
    )
    f.task("claim", {}, f.bound())
    const code =
      'import {writeFileSync} from "node:fs"\nconst text=process.argv[2]\nif (text) writeFileSync("out",text)\nconsole.log("Saved")'
    const save = (text) => {
      assert.equal(
        execFileSync(process.execPath, ["export.mjs", text], {
          cwd: f.root,
          encoding: "utf8",
          timeout: 5000,
          env: { HOME: f.home },
        }),
        "Saved\n",
      )
      return readFileSync(join(f.root, "out"), "utf8")
    }
    f.put("export.mjs", code)
    assert.equal(save("first"), "first")
    assert.equal(save(""), "first")
    f.put("export.mjs", code.replace("if (text) ", ""))
    const observed = [save("first"), save("")]
    assert.deepEqual(observed, ["first", ""])
    f.put("qa.json", observed)
    const proof = {
      id: "check",
      attempt: 1,
      artifacts: ["qa.json"],
      evidence: "Empty export truncates the previous output",
      invocation: "node export.mjs ''",
      surface: "CLI",
      cleanup: "CLI exited",
      review: "Compared saved bytes",
      verdict: "confirmed",
    }
    f.task("evidence", proof, f.bound())
    const review = (id, verdict) => {
      const task_name = f.status().running[0].reviewPrefix + id
      const { spawn } = f.call(
        "role",
        { role: "gate-reviewer", task_name, task: "Verify saved bytes against qa.json" },
        f.bound(),
      )
      const reviewer = "/root/" + spawn.task_name
      const complete = () => f.task("complete", { ...proof, reviewer }, f.bound())
      assert.throws(complete, /spawn receipt/)
      f.post(f.pre(spawn.task_name, spawn))
      f.start(spawn.task_name, id)
      assert.throws(complete, /running reviewer/)
      f.fire("SubagentStop", { agent_id: id, last_assistant_message: verdict })
      return complete
    }
    assert.throws(review("unconfirmed", "INCONCLUSIVE"), /independent approval/)
    const complete = review("fresh", "APPROVE")
    assert.equal(complete().status, "completed")
  },
}
