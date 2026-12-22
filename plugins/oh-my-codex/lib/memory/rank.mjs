import { stale } from "./note.mjs"

const stop = new Set(
  (
    "the and with for this from that into you your use using how can could please our just what why when where who " +
    "ulw ultrawork omo codex will should does did doing have has been are was were get work project code need add update fix run check " +
    "review about change see make help here some these which after before must would more all any now there then first"
  ).split(" "),
)

// Local concept expansion is deliberately small. Lesson authors can supply
// project-specific terminology (including aliases in another language) as tags.
const aliases = new Map()
for (const phrase of [
  "auth authentication login signin logon authenticate",
  "database db datastore",
  "dependency dependencies package",
  "ci pipeline",
  "performance latency speed",
  "compile compilation build",
  "deploy deployment release",
  "test testing tests spec",
  "document documentation docs",
  "i18n internationalization localization",
]) {
  const group = phrase.split(" ")
  for (const word of group) aliases.set(word, group[0])
}

function stem(word) {
  if (aliases.has(word)) return aliases.get(word)
  if (word.length > 5 && word.endsWith("ies")) return word.slice(0, -3) + "y"
  if (word.length > 4 && word.endsWith("s") && !/(?:ss|is|us)$/.test(word)) return word.slice(0, -1)
  return word
}

function words(text) {
  const normalized = text
    .replaceAll(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(/\p{M}/gu, "")
    .replaceAll(/\b(sign|log)[ _-]in\b/g, "$1in")
  const out = []
  for (const [word] of normalized.matchAll(/[\p{L}\d]+/gu)) {
    if (/[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}]/u.test(word)) {
      const chars = Array.from(word)
      for (let i = 1; i < chars.length; i++) out.push(chars[i - 1] + chars[i])
    } else if (
      (word.length >= 3 || aliases.has(word) || /^(?:ui|qa|go|ts|js|ip|pr|ux|ai)$/.test(word)) &&
      word.length <= 80 &&
      !stop.has(word)
    ) {
      const term = stem(word)
      if (!stop.has(term)) out.push(term)
    }
  }
  return out
}

const signature = (text) =>
  new Set(
    text
      .toLowerCase()
      .match(/[\p{L}\d]{3,}/gu)
      ?.filter((w) => !stop.has(w)) ?? [],
  )

// Build one signature per immutable document while an audit compares pairs.
const signatures = new WeakMap()
function topics(note) {
  if (!signatures.has(note)) {
    signatures.set(note, {
      terms: signature(note.text),
      labels: new Set(words([note.key, ...note.tags].join(" "))),
    })
  }
  return signatures.get(note)
}

function intersection(a, b) {
  let count = 0
  for (const word of a) if (b.has(word)) count++
  return count
}

export function similar(first, second) {
  const { terms: a, labels: left } = topics(first)
  const { terms: b, labels: right } = topics(second)
  const overlap = intersection(a, b)
  if (overlap >= 2 && overlap / Math.max(a.size, b.size) >= 0.65) return true
  const common = intersection(left, right)
  return common >= 2 || (common > 0 && overlap >= 2)
}

const width = 200

// Keep offsets in the original UTF-16 string even when a case fold expands a character.
function fold(text) {
  const lower = text.toLowerCase()
  if (lower.length === text.length) return lower
  return Array.from(text, (c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c)).join("")
}

function passage(body, query, previous) {
  const text = fold(body)
  const find = (terms) => terms.map((word) => ({ word, at: text.indexOf(word) })).filter((hit) => hit.at >= 0)
  let hits = find([...query])
  if (hits.length < query.size) {
    const missing = new Set(query)
    for (const { word } of hits) missing.delete(word)
    for (const { 0: word, index: at } of text.matchAll(/\b(?:sign|log)[ _-]in\b|[\p{L}\p{M}\d]+/gu)) {
      if (words(word).some((term) => missing.delete(term))) hits.push({ word, at })
      if (!missing.size) break
    }
  }
  if (!hits.length) return previous?.offset ?? 0
  const first = hits.reduce((a, b) => (a.at <= b.at ? a : b))
  const last = text.length - width
  let offset = Math.min(last, Math.max(0, first.at - Math.floor((width - first.word.length) / 2)))
  let coverage = hits.filter(({ at, word }) => at + word.length <= offset + width).length
  if (coverage === hits.length) return offset

  // Keep the original window on ties. For strictly better coverage prefer the tightest span.
  let span = 0
  while (hits.length && hits.length >= coverage) {
    const start = Math.min(last, ...hits.map((hit) => hit.at))
    let count = 0
    let left = Infinity
    let right = 0
    for (const hit of hits) {
      const end = hit.at + hit.word.length
      if (end <= start + width) {
        count++
        left = Math.min(left, hit.at)
        right = Math.max(right, end)
      }
      if (hit.at === start) hit.at = text.indexOf(hit.word, start + 1)
    }
    if (count > coverage || (count === coverage && right - left < span)) {
      offset = left
      coverage = count
      span = right - left
    }
    if (start === last) break
    hits = hits.filter((hit) => hit.at >= 0)
  }
  return offset
}

function excerpt(note, query, previous) {
  if (note.origin === "legacy" && note.text.length <= width) return { text: note.text }
  const body = note.text.replaceAll(/\s+/g, " ").trim()
  if (body.length <= width) return { text: body }
  const offset = passage(body, query, previous)
  const text = body
    .slice(offset, offset + width)
    .replaceAll(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "")
    .trim()
  return { offset, text }
}

function document(note) {
  const terms = new Map()
  function add(text, weight) {
    for (const word of words(text)) terms.set(word, (terms.get(word) ?? 0) + weight)
  }
  add(note.key, 4)
  add(note.tags.join(" "), 3)
  add(note.text, 1)
  return { note, terms, length: Math.max(1, terms.size) }
}

// Search rebuilds its term weights in memory. An explicit rebuild also
// checks every source, including notes that no recent query matched.
export function rebuild(ctx, all) {
  const cache = new Map()
  const terms = new Set()
  let indexed = 0
  for (const note of all) {
    if (stale(ctx.root, note, cache)) continue
    for (const term of document(note).terms.keys()) terms.add(term)
    indexed++
  }
  return { indexed, stale: all.length - indexed, terms: terms.size, persistent: false }
}

// BM25 over the committed corpus, with extra weight on topic and aliases.
// Recheck the requesting checkout's sources before returning any excerpt.
export function rank(ctx, notes, text, { limit = 3, pins = false, refs = [] } = {}) {
  if (!notes.length || (!text && !pins && !refs.length)) return []
  const query = new Set(words(text.slice(0, 16_384)).slice(0, 160))
  const docs = notes.filter((note) => !note.unsafe).map(document)
  const mean = docs.reduce((sum, d) => sum + d.length, 0) / docs.length
  const idf = new Map()
  for (const term of query) {
    const hits = docs.filter((d) => d.terms.has(term)).length
    idf.set(term, Math.log(1 + (docs.length - hits + 0.5) / (hits + 0.5)))
  }
  const scores = []
  for (const { note, terms, length } of docs) {
    let score = 0
    for (const [term, weight] of idf) {
      const tf = terms.get(term) ?? 0
      score += (weight * tf * 2.5) / (tf + 1.5 * (0.25 + (0.75 * length) / mean))
    }
    const index = refs.findIndex((ref) => ref.revision === note.revision)
    if (index >= 0) score += 1 / (index + 1)
    if (pins && note.pinned) score += 0.1
    if (score > 0) scores.push({ note, score, previous: refs[index] })
  }
  scores.sort((a, b) => b.score - a.score || a.note.key.localeCompare(b.note.key))
  const matches = []
  const cache = new Map()
  for (const { note, score, previous } of scores) {
    if (stale(ctx.root, note, cache)) continue
    matches.push({
      key: note.key,
      kind: note.kind,
      score: Number(score.toFixed(3)),
      revision: note.revision,
      ...excerpt(note, query, previous),
    })
    if (matches.length >= limit) break
  }
  return matches
}
