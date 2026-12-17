import assert from "node:assert/strict"
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"
import { gzipSync } from "node:zlib"
import { fingerprint, inventory } from "../plugins/oh-my-codex/lib/distribution.mjs"
import { digest } from "../plugins/oh-my-codex/lib/storage.mjs"

const octal = (n, width) => n.toString(8).padStart(width, "0") + "\0"

// Regular files in portable ustar. A fixed mode, owner and time keep builds
// independent of the checkout path, system tar and local user account.
function entry(name, data) {
  const header = Buffer.alloc(512)
  const field = (offset, width, text) => {
    assert(Buffer.byteLength(text) <= width, "Archive field too long at " + name)
    header.write(text, offset)
  }
  assert(/^[a-zA-Z0-9._+/-]+$/.test(name) && !name.split("/").includes(".."), "Unsafe package path")
  field(0, 100, basename(name))
  field(345, 155, dirname(name))
  field(100, 8, octal(0o644, 7))
  for (const pos of [108, 116, 329, 337]) field(pos, 8, octal(0, 7))
  field(124, 12, octal(data.length, 11))
  field(136, 12, octal(0, 11))
  field(148, 8, "        ")
  field(156, 1, "0")
  field(257, 6, "ustar\0")
  field(263, 2, "00")
  field(
    148,
    8,
    octal(
      header.reduce((sum, byte) => sum + byte, 0),
      6,
    ) + " ",
  )
  return [header, data, Buffer.alloc((512 - (data.length % 512)) % 512)]
}

const root = resolve(import.meta.dirname, "..")
const prefix = "plugins/oh-my-codex"
const files = inventory(join(root, prefix))
const { version, digest: plugin } = fingerprint(files)
assert(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version))
assert.equal(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version, version)
const catalog = ".agents/plugins/marketplace.json"
assert(lstatSync(join(root, catalog)).isFile())
const blocks = entry(catalog, readFileSync(join(root, catalog)))
const paths = new Set()
for (const [path, data] of files) {
  assert(!path.split("/").some((part) => part.startsWith(".")), "Unexpected hidden package file " + path)
  assert(!paths.has(path.toLowerCase()), "Ambiguous package file name " + path)
  paths.add(path.toLowerCase())
  blocks.push(...entry(prefix + "/" + path, data))
}
blocks.push(Buffer.alloc(1024))
const payload = gzipSync(Buffer.concat(blocks), { level: 9 })
const output = "oh-my-codex-" + version + ".tar.gz"
const dir = resolve(process.argv[2] ?? join(root, ".oh-my-codex/dist"))
const target = join(dir, output)
mkdirSync(dir, { recursive: true })
if (existsSync(target)) {
  assert(
    lstatSync(target).isFile() && readFileSync(target).equals(payload),
    "Refusing to overwrite " + target,
  )
} else writeFileSync(target, payload, { flag: "wx" })
assert(readFileSync(target).equals(payload))
console.log(
  JSON.stringify(
    { version, plugin, entries: files.size + 1, output, bytes: payload.length, archive: digest(payload) },
    null,
    2,
  ),
)
