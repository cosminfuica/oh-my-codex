import { createHash } from "node:crypto"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

export const fingerprint = (text) => createHash("sha256").update(text.trim()).digest("hex")
const capture = readFileSync(new URL("./prompt-inputs.json", import.meta.url))
assert.equal(
  createHash("sha256").update(capture).digest("hex"),
  "9b0966abb3e3aaf5d6447308644b0bb879c891103ae7bbcaa10b7d9bda28da85",
)
export const expected = JSON.parse(capture.toString("utf8"))

// 5.1.182 merged library research into Explore and retired four category prompts.
delete expected.agents.librarian
for (const key of ["ultrabrain", "ultrabrain-classic", "writing", "artistry"]) delete expected.categories[key]
expected.agents.explore = "b5b41bdabbea5b33e941428085e20ff562fe935721448b5ae68f73732a15c6a4"
expected.caller = "45fcfccbac99b4fa22e2264c4ece19bf736ba796f5512fd159bbd89804753d46"
