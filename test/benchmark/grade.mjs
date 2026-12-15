// Independent acceptance checks. Never put this module in an agent's workspace.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { pathToFileURL } from "node:url"
import { resolve } from "node:path"
import { readFileSync } from "node:fs"

const dir = resolve(process.argv[2])
const scores = {}
async function check(name, run) {
  try {
    await run()
    scores[name] = true
  } catch {
    scores[name] = false
  }
}
const source = pathToFileURL(resolve(dir, "window.mjs"))
const { freeSlots } = await import(source)
const compare = (data, expected) => assert.deepEqual(freeSlots(...data), expected)
await check("nested", () =>
  compare(
    [
      [
        [22, 26],
        [4, 25],
        [8, 11],
        [4, 25],
      ],
      0,
      30,
    ],
    [
      [0, 4],
      [26, 30],
    ],
  ),
)
await check("clipped", () =>
  compare(
    [
      [
        [0, 2],
        [6, 10],
        [19, 27],
        [33, 50],
      ],
      7,
      23,
    ],
    [[10, 19]],
  ),
)
await check("touching", () =>
  compare(
    [
      [
        [5, 10],
        [0, 5],
        [12, 18],
        [10, 12],
      ],
      0,
      20,
      2,
    ],
    [[18, 20]],
  ),
)
await check("threshold", () =>
  compare(
    [
      [
        [3, 5],
        [8, 9],
      ],
      0,
      12,
      3,
    ],
    [
      [0, 3],
      [5, 8],
      [9, 12],
    ],
  ),
)
await check("default", () => compare([[], 0, 1], [[0, 1]]))
await check("zero", () => compare([[[11, 14]], 9, 9], []))
await check("frozen", () =>
  compare(
    [Object.freeze([Object.freeze([7, 9]), Object.freeze([1, 4])]), 1, 10],
    [
      [4, 7],
      [9, 10],
    ],
  ),
)
await check("huge", () =>
  compare([[[5, 8]], 2 ** 40, Number.MAX_SAFE_INTEGER], [[2 ** 40, Number.MAX_SAFE_INTEGER]]),
)
await check("argument validation", () => {
  for (const bad of [null, {}, "2", true, Number.NaN, 1.5, 0, -1, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => freeSlots([], 0, 4, bad))
  }
  for (const bad of [
    null,
    {},
    "00",
    undefined,
    true,
    Number.NaN,
    1.5,
    -1,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.throws(() => freeSlots([], bad, 4))
    assert.throws(() => freeSlots([], 0, bad))
  }
  assert.throws(() => freeSlots([], 8, 3))
})
await check("meeting validation", () => {
  for (const bad of [
    {},
    null,
    "01",
    [false],
    [[-1, 2]],
    [[3, 3]],
    [[5, 2]],
    [[12, 13, 14]],
    [[22, "23"]],
    [[1]],
    [[4.5, 8]],
    [[1, Number.NaN]],
    new Array(1),
  ]) {
    assert.throws(() => freeSlots(bad, 8, 9))
  }
})
await check("independent oracle", () => {
  let seed = 375
  function draw(n) {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0
    return seed % n
  }
  for (let i = 0; i < 500; i++) {
    const start = draw(12),
      end = start + draw(35),
      min = 1 + draw(6)
    const busy = Array.from({ length: draw(20) }, () => {
      const a = draw(60)
      return [a, a + 1 + draw(12)]
    })
    const free = []
    let left = start
    for (let x = start; x <= end; x++) {
      if (x === end || busy.some(([a, b]) => a <= x && x < b)) {
        if (x - left >= min) free.push([left, x])
        left = x + 1
      }
    }
    compare([busy, start, end, min], free)
  }
})
await check("CLI valid", () => {
  const output = execFileSync(process.execPath, ["cli.mjs", '{"start":0,"end":10,"busy":[[5,9],[0,6]]}'], {
    cwd: dir,
    timeout: 5000,
  })
  assert.deepEqual(JSON.parse(output), [[9, 10]])
})
await check("CLI invalid", () => {
  const invalid = spawnSync(process.execPath, ["cli.mjs", '{"start":0,"end":10,"busy":[[3,3]]}'], {
    cwd: dir,
    encoding: "utf8",
    timeout: 5000,
  })
  assert.equal(invalid.status, 2)
  assert.equal(invalid.stdout, "")
  assert.equal(invalid.stderr, "invalid schedule\n")
})
await check("tests green", () =>
  execFileSync(process.execPath, ["--test"], { cwd: dir, timeout: 10_000, stdio: "pipe" }),
)
await check("original test retained", () =>
  assert.match(readFileSync(resolve(dir, "window.test.mjs"), "utf8"), /30,\s*45/),
)
console.log(
  JSON.stringify({
    passed: Object.values(scores).filter(Boolean).length,
    total: Object.keys(scores).length,
    failures: Object.keys(scores).filter((name) => !scores[name]),
  }),
)
if (!Object.values(scores).every(Boolean)) process.exitCode = 1
