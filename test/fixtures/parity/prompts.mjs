import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"

export const fingerprint = (text) => createHash("sha256").update(text.trim()).digest("hex")
export const expected = JSON.parse(readFileSync(new URL("./prompt-inputs.json", import.meta.url), "utf8"))
