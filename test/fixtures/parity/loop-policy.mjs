import assert from "node:assert/strict"
import test from "node:test"
import { validateQualityGate } from "../../../plugins/oh-my-codex/lib/native/ulw-loop/quality-gate.mjs"
import { createAgentToolkit } from "../../../plugins/oh-my-codex/lib/native/ulw-loop/sdk/factory.mjs"
import {
  canonicalReviewerAgentName,
  resolveToolkitSurface,
  reviewerRolesFor,
} from "../../../plugins/oh-my-codex/lib/native/ulw-loop/surface.mjs"
import { fixture } from "../../fixture.mjs"

const result = { id: "run", criterionRef: "C001", verdict: "passed", artifactRefs: ["out"] }
const gate = {
  manualQa: {
    by: "main-session",
    status: "passed",
    evidence: "CLI returned one row",
    surfaceEvidence: [{ ...result, surface: "cli", invocation: "node list" }],
    adversarialCases: [{ ...result, scenario: "Missing input", expectedBehavior: "Rejected" }],
    artifactRefs: [{ id: "out", kind: "cli-transcript", description: "CLI output", path: "out.txt" }],
  },
  gateReview: {
    by: "category:deep",
    recommendation: "APPROVE",
    reportPath: "gate.md",
    evidence: "One row confirmed",
    blockers: [],
  },
  iteration: { fullRerun: true, status: "passed", rerunCommands: ["node list"], evidence: "One row" },
  criteriaCoverage: {
    totalCriteria: 1,
    passCount: 1,
    originalIntent: "List rows",
    desiredOutcome: "One row",
    userOutcomeReview: "Matches",
    adversarialClassesCovered: ["malformed_input"],
  },
}
const codeReview = { ...gate.gateReview, by: "main-session", codeQualityStatus: "WATCH" }

for (const reviewerSurface of ["omo-senpi", "lazycodex", "codex"]) {
  test(`loop gate requirements and review lanes for ${reviewerSurface}`, () => {
    const validate = (input) => validateQualityGate(input, { reviewerSurface })
    const reject = (input, field) =>
      assert.throws(
        () => validate(input),
        (e) => e.code === "ULW_LOOP_QUALITY_GATE_INVALID" && e.details.field === field,
      )
    const shared = reviewerSurface === "lazycodex"
    const surface = shared ? "lazycodex" : "omo-senpi"
    assert.deepEqual(validate({ qualityGate: gate }), { surface, ...gate })
    for (const field of ["manualQa", "gateReview", "iteration", "criteriaCoverage"]) {
      const partial = { ...gate }
      delete partial[field]
      reject(partial, field)
    }
    const extra = { ...gate, codeReview }
    const self = { ...gate, gateReview: { ...gate.gateReview, by: "main-session" } }
    if (shared) {
      assert.deepEqual(validate(extra), { surface, ...extra })
      assert.deepEqual(validate(self), { surface, ...self })
      reject({ ...gate, codeReview: {} }, "codeReview.reportPath")
    } else {
      reject(extra, "codeReview")
      reject(self, "gateReview.by")
      reject({ ...gate, manualQa: { ...gate.manualQa, by: "omo-native-qa-executor" } }, "manualQa.by")
      for (const by of ["deep-high", "deep-low", "unspecified-high", "unspecified-low"]) {
        const input = { ...gate, gateReview: { ...gate.gateReview, by: "category:" + by } }
        assert.deepEqual(validate(input), { surface, ...input })
      }
    }
  })
}

test("Codex loop selector keeps legacy roles and rejects unknown policies", async (t) => {
  const { root, ctx } = fixture(t)
  const toolkit = (surface) => createAgentToolkit({ cwd: root, sessionId: ctx.session, surface })
  assert.throws(() => toolkit("unknown"), { code: "ULW_LOOP_SURFACE_INVALID" })
  assert.equal(resolveToolkitSurface(), "codex")
  for (const surface of ["codex", "omo-senpi"]) {
    assert.equal((await toolkit(surface).status()).error.code, "ULW_LOOP_PLAN_MISSING")
    assert.deepEqual(reviewerRolesFor(surface), {
      codeReview: "omo-native-code-reviewer",
      manualQa: "omo-native-qa-executor",
      gateReview: "omo-native-gate-reviewer",
    })
  }
  for (const role of ["code-reviewer", "qa-executor", "gate-reviewer"]) {
    assert.equal(canonicalReviewerAgentName("omo-senpi-" + role), "omo-native-" + role)
  }
})
