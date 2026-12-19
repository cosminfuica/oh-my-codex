const numeric =
  /[-+−]?\p{N}+(?:[.,٫٬]\p{N}+|[\u00a0\u202f]\p{N}{3}(?!\p{N}))*(?:[eE][-+−]?\p{N}+)?(?:[ \u00a0\u202f]?[%％٪])?/gu

// Check the boundaries at the actual occurrence. An unrelated 12% elsewhere
// on the same page cannot justify quoting the tail of 112%.
export function intactQuote(text, quote, statement = "") {
  const values = new Set(quote.match(numeric))
  if ((statement.match(numeric) ?? []).some((n) => !values.has(n))) return false
  const inside = new Uint8Array(text.length)
  for (const match of text.matchAll(numeric)) {
    inside.fill(1, match.index + 1, match.index + match[0].length)
  }
  for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) {
    if (!inside[at] && !inside[at + quote.length]) return true
  }
  return false
}
