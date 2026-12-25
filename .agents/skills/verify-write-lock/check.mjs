#!/usr/bin/env node
// Checks one promise of lib/storage.mjs: two live writers are never inside locked() for the same lock.
// It runs the real function. Each file-system, clock or process call is one step, and every order of
// steps is tried. A violation is then replayed with real processes on a real directory.
import { spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"

const { mkdirSync, mkdtempSync, readFileSync, readSync, rmSync, utimesSync, writeFileSync, writeSync } = fs
const checkout = resolve(import.meta.dirname, "../../../plugins/oh-my-codex/lib/storage.mjs")
const HOUR = 3_600_000
const lockName = "write.lock"
const root = resolve("/project")
const lock = join(root, lockName)

// X died earlier. A and B stand for hooks. C stands for a tool call, which asks lockBusy() first.
const names = { 100: "X", 101: "A", 102: "B", 103: "C" }
const uuid = (pid) => "00000000-0000-4000-8000-" + String(pid).padStart(12, "0")
const say = (text) => process.stdout.write(text + "\n")
const abandoned = "owner-100-" + uuid(100)

// The clock moves once, by `pause`: to just under the 30 s limit in recoverLock, or by an hour, which
// is over any limit that a change could pick.
const scenarios = {
  contend: {
    about: "Every leftover lock and every pause is under 30 s.",
    starts: [null, { changed: 0, entries: {} }, { changed: 0, entries: { [abandoned]: 0 } }],
    pause: 29_000,
  },
  "dead-owner": {
    about: "A writer died inside its lock an hour ago.",
    starts: [{ changed: -HOUR, entries: { [abandoned]: -HOUR } }],
  },
  "empty-leftover": {
    about: "A writer died between its two mkdir calls an hour ago.",
    starts: [{ changed: -HOUR, entries: {} }],
  },
  stall: {
    about: "A live writer stops for an hour between two calls, as when a laptop sleeps.",
    starts: [null],
    pause: HOUR,
  },
}

// Each removes one guard from the source. The check must catch it in the named scenario.
const variants = {
  "a live owner counts as dead": [
    "contend",
    "process.kill(Number(owner[1]), 0)\n      return false",
    "process.kill(Number(owner[1]), 0)",
  ],
  "a writer goes in beside another": [
    "dead-owner",
    "if (readdirSync(path).length === 1) return true",
    "return true",
  ],
}

// The step in progress: whose it is, and how far that writer's earlier results have been replayed.
let turn

function fail(code) {
  throw Object.assign(new Error(code), { code })
}

function unmodeled(what) {
  turn.fatal ??= new Error(`locked() now uses ${what}. Describe it in calls before trusting a result.`)
  throw turn.fatal
}

function has(dir, path) {
  if (path === lock) return Boolean(dir)
  if (dirname(path) !== lock) unmodeled(path)
  return Boolean(dir) && Object.hasOwn(dir.entries, basename(path))
}

// What each call does to the lock directory, following POSIX. turn.during is a directory that goes
// away while the call runs. macOS then fails mkdir with EINVAL, and readdir finds nothing.
const calls = {
  lstatSync({ dir }, path, { throwIfNoEntry = true } = {}) {
    if (has(dir, path)) return path === lock ? dir.changed : dir.entries[basename(path)]
    if (throwIfNoEntry) fail("ENOENT")
  },
  mkdirSync(world, path) {
    if (has(world.dir, path)) fail("EEXIST")
    if (path === lock) world.dir = { changed: world.now, entries: {} }
    else if (!world.dir) fail(turn.during ? "EINVAL" : "ENOENT")
    else world.dir.entries[basename(path)] = world.dir.changed = world.now
  },
  rmdirSync(world, path) {
    if (!has(world.dir, path)) fail("ENOENT")
    if (path !== lock) {
      delete world.dir.entries[basename(path)]
      world.dir.changed = world.now
    } else if (Object.keys(world.dir.entries).length) fail("ENOTEMPTY")
    else world.dir = null
  },
  readdirSync({ dir }, path) {
    if (has(dir, path)) return Object.keys(dir.entries).sort()
    return turn.during ? [] : fail("ENOENT")
  },
  kill({ writers }, pid, signal) {
    if (signal !== 0) unmodeled("signal " + signal)
    return writers.some((w) => w.pid === pid && !w.dead) || fail("ESRCH")
  },
  now: ({ now }) => now,
  enter() {
    turn.writer.inside = true
  },
  leave() {
    turn.writer.inside = false
  },
}
const options = { lstatSync: "throwIfNoEntry", mkdirSync: "mode" }

// A stat field that calls does not describe must stop the check, not read as undefined.
function stats(mtimeMs) {
  const known = { mtimeMs, isDirectory: () => true, isSymbolicLink: () => false, isFile: () => false }
  return new Proxy(known, {
    get: (_, field) => (field in known ? known[field] : unmodeled("stat." + String(field))),
  })
}

// Send every synchronous fs call, process.kill and Date.now through step().
function intercept(step) {
  for (const name of Object.keys(fs).filter((key) => key.endsWith("Sync"))) {
    const original = fs[name]
    fs[name] = Object.assign((...args) => step(name, args, original), original)
  }
  const { kill } = process
  const { now } = Date
  process.kill = (...args) => step("kill", args, () => kill.apply(process, args))
  Date.now = () => step("now", [], now)
  syncBuiltinESMExports()
}

// The search forgets a writer's earlier tries, so nothing may carry over from one to the next.
async function load(file) {
  const storage = await import(pathToFileURL(file).href)
  if (/^(?:export )?let /m.test(readFileSync(file, "utf8")) || /\blet /.test(String(storage.locked))) {
    throw new Error("locked() can now remember something between tries. Remove the resets in modelStep.")
  }
  return storage
}

// Take the lock once and work. A hook waits inside locked(). A tool call leaves through onBusy and
// comes back later.
function attempt(storage, who, dir, step) {
  const work = () => {
    step("enter", [], () => {})
    step("leave", [], () => {})
  }
  if (who !== "C") storage.locked(dir, lockName, work, Infinity)
  else if (!storage.lockBusy(dir, lockName)) storage.locked(dir, lockName, work, Infinity, () => {})
}

// Replay the writer's earlier results, perform one new call, then pause at the next.
function modelStep(name, args, original) {
  if (!turn) return original(...args)
  const { world, writer } = turn
  // A log that starts at mkdir has forgotten what came before. An absent lock leads straight there.
  if (!turn.at && writer.log[0]?.name === "mkdirSync" && name === "lstatSync") return
  let entry = writer.log[turn.at]
  if (!entry) {
    if (turn.done) {
      turn.paused = true
      throw new Error("paused")
    }
    if (!calls[name]) unmodeled(name)
    for (const option of Object.keys(args[1] ?? {})) {
      if (option !== options[name]) unmodeled(`${name} with ${option}`)
    }
    entry = { name }
    try {
      entry.value = calls[name](world, ...args)
    } catch (error) {
      if (!error.code) throw error
      entry.error = error.code
    }
    // Every try starts at this mkdir, and busy() at the lstat after a failed one. Neither keeps
    // anything from before, so forgetting it changes no later call and keeps the search small.
    if (args[0] === lock && name === "mkdirSync") writer.log = []
    if (args[0] === lock && name === "lstatSync" && writer.log[0]?.name === "mkdirSync") {
      writer.log = [{ name: "mkdirSync", error: "EEXIST" }]
    }
    turn.at = writer.log.length
    writer.log.push(entry)
    turn.done = { who: names[writer.pid], arg: args[0], at: world.now, ...entry }
  }
  turn.at++
  if (entry.name !== name) unmodeled("a different call after the same results")
  if (entry.error) fail(entry.error)
  return name === "lstatSync" && entry.value !== undefined ? stats(entry.value) : entry.value
}

function advance(storage, world, index, during) {
  const writer = world.writers[index]
  turn = { world, writer, during, at: 0 }
  try {
    attempt(storage, names[writer.pid], root, modelStep)
  } catch (error) {
    // After a new call this is the pause, or an error for the caller, who may then try again.
    if (!turn.done) turn.fatal ??= error
  }
  const { fatal, paused, done } = turn
  turn = undefined
  if (fatal) throw fatal
  if (!paused) writer.log = []
  return done
}

// Breadth first, so the first violation found is one of the shortest.
function explore(storage, { starts, pause }) {
  const from = new Map()
  let entered = false
  const add = (world, prior, step) => {
    const key = JSON.stringify(world)
    if (!from.has(key)) from.set(key, { prior, step })
  }
  const writers = [101, 102, 103].map((pid) => ({ pid, inside: false, log: [] }))
  for (const dir of starts) add({ now: 0, dir, deaths: 1, writers })
  // The loop also visits the keys it adds.
  for (const key of from.keys()) {
    const world = JSON.parse(key)
    const inside = world.writers.filter((w) => w.inside).length
    entered ||= inside > 0
    if (inside > 1) {
      const trace = []
      let at = key
      for (; from.get(at).prior; at = from.get(at).prior) trace.unshift(from.get(at).step)
      return { states: from.size, trace, start: JSON.parse(at).dir }
    }
    for (const [i, { pid, dead, log }] of world.writers.entries()) {
      if (dead) continue
      for (const during of [false, true]) {
        const next = JSON.parse(key)
        const step = advance(storage, next, i, during)
        add(next, key, { ...step, during })
        if (step.error !== "ENOENT" || !["mkdirSync", "readdirSync"].includes(step.name)) break
      }
      if (!world.deaths || !log.length) continue
      const killed = world.writers.with(i, { pid, dead: true, inside: false, log: [] })
      add({ ...world, deaths: world.deaths - 1, writers: killed }, key, { who: names[pid], name: "die" })
    }
    if (pause && !world.now) add({ ...world, now: pause }, key, { name: "pass", pause })
  }
  if (!entered) throw new Error("No writer ever got in, so this scenario proves nothing.")
  return { states: from.size }
}

// What a step showed its writer, in terms that the model and a real directory share.
function outcome({ name, error, value, at }) {
  if (error) return error
  if (name === "lstatSync" && value === undefined) return "absent"
  if (name === "lstatSync") return at - value < HOUR ? "new" : "an hour old"
  if (name === "readdirSync") return value.length ? value.length + " owner" : "empty"
  return "ok"
}

function describe(step) {
  if (step.name === "pass") return step.pause / 1000 + " s pass"
  if (step.name === "die") return step.who + "  is killed"
  if (step.name === "enter") return step.who + "  work() starts"
  if (step.name === "leave") return step.who + "  work() ends"
  const label = (text) => text.replace(/owner-(\d+)-.*/, (_, pid) => "owner-" + names[pid])
  let call = `${step.name}(${label(String(step.arg)).replace(root, "").slice(1)})`
  if (step.name === "kill") call = `process.kill(${names[step.arg]}, 0)`
  if (step.name === "now") call = "Date.now()"
  const seen = step.name === "readdirSync" && !step.error ? `[${step.value.map(label)}]` : outcome(step)
  return `${step.who}  ${call.padEnd(36)} ${seen}`
}

// Repeat a violation with one real process per writer. Each waits for a line before every call.
// Return the first step that a real directory answers differently.
async function replay(file, { trace, start }) {
  const dir = mkdtempSync(join(tmpdir(), "omc-lock-"))
  const path = join(dir, lockName)
  const writers = {}
  const passed = []
  try {
    if (start) {
      const { pid } = spawnSync(process.execPath, ["-e", ""])
      mkdirSync(path)
      if (Object.keys(start.entries).length) mkdirSync(join(path, `owner-${pid}-${uuid(pid)}`))
      const changed = (Date.now() + start.changed) / 1000
      utimesSync(path, changed, changed)
    }
    for (const who of new Set(trace.map((step) => step.who).filter(Boolean))) {
      const child = spawn(process.execPath, [import.meta.filename, "--writer", file, dir, who], {
        stdio: ["pipe", "pipe", "inherit"],
      })
      const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
      writers[who] = { child, replies }
    }
    for (const [i, step] of trace.entries()) {
      if (step.name === "pass") {
        // Keep the jump clear of the file times on both sides of it.
        await delay(20)
        passed.push([Date.now(), step.pause])
        await delay(20)
        continue
      }
      const { child, replies } = writers[step.who]
      if (step.name === "die") {
        child.kill("SIGKILL")
        continue
      }
      if (step.during) return `no replay can force step ${i + 1}, where the lock vanishes during the call`
      child.stdin.write(JSON.stringify(passed) + "\n")
      const { value = "nothing" } = await replies.next()
      const expected = step.name + " " + outcome(step)
      if (value !== expected) return `step ${i + 1} gave "${value}" instead of "${expected}"`
    }
  } finally {
    for (const { child } of Object.values(writers)) child.kill("SIGKILL")
    rmSync(dir, { recursive: true, force: true })
  }
}

async function writer(file, dir, who) {
  const storage = await import(pathToFileURL(file).href)
  const line = Buffer.alloc(1024)
  const { now } = Date
  const step = (name, args, original) => {
    const passed = JSON.parse(line.toString("utf8", 0, readSync(0, line)))
    const shift = (time) => passed.reduce((sum, [at, pause]) => (at <= time ? sum + pause : sum), time)
    const seen = { name, at: shift(now()) }
    try {
      seen.value = original(...args)
      if (name === "now") seen.value = shift(seen.value)
      if (name === "lstatSync" && seen.value) seen.value.mtimeMs = shift(seen.value.mtimeMs)
      return seen.value
    } catch (error) {
      seen.error = error.code
      throw error
    } finally {
      if (name === "lstatSync") seen.value = seen.value?.mtimeMs
      writeSync(1, name + " " + outcome(seen) + "\n")
    }
  }
  intercept(step)
  while (true) attempt(storage, who, dir, step)
}

async function main(file) {
  const source = readFileSync(file, "utf8")
  const scratch = mkdtempSync(join(tmpdir(), "omc-lock-"))
  const problems = []
  const { pid } = process
  const confirm = async (id, from, result) => {
    const mismatch = await replay(from, result)
    if (mismatch) problems.push(id + " replay")
    return mismatch ? `NOT CONFIRMED with real processes: ${mismatch}.` : "Confirmed with real processes."
  }
  Object.defineProperty(process, "pid", { get: () => turn?.writer.pid ?? pid })
  crypto.randomUUID = () => uuid(process.pid)
  Atomics.wait = () => "timed-out"
  Error.stackTraceLimit = 0
  intercept(modelStep)
  try {
    const storage = await load(file)
    for (const [id, { about, ...scenario }] of Object.entries(scenarios)) {
      const result = explore(storage, scenario)
      if (!result.trace) {
        const count = result.states.toLocaleString("en")
        say(`PASS  ${id}. ${about} ${count} states, never two writers inside.`)
        continue
      }
      problems.push(id)
      say(`FAIL  ${id}. ${about} Two writers inside after ${result.trace.length} steps:`)
      for (const [i, step] of result.trace.entries()) say(String(i + 1).padStart(8) + "  " + describe(step))
      say("      " + (await confirm(id, file, result)))
    }
    for (const [name, [scenario, guard, replacement]] of Object.entries(variants)) {
      const broken = join(scratch, name.replaceAll(" ", "-") + ".mjs")
      let verdict = "its guard is no longer in the source. Update variants."
      let caught = false
      if (source.split(guard).length === 2) {
        writeFileSync(broken, source.replace(guard, replacement))
        const result = explore(await load(broken), scenarios[scenario])
        caught = Boolean(result.trace)
        verdict = caught
          ? `caught after ${result.trace.length} steps. ${await confirm(name, broken, result)}`
          : "not caught, so nothing depends on this guard any more."
      }
      if (!caught) problems.push(name)
      say(`${caught ? "PASS" : "FAIL"}  Variant "${name}": ${verdict}`)
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  if (problems.length) process.exitCode = 1
  say(problems.length ? `FAIL  ${problems.join(", ")}` : "OK    Never two writers inside.")
}

if (process.argv[2] === "--writer") await writer(...process.argv.slice(3))
else await main(resolve(process.argv[2] ?? checkout))
