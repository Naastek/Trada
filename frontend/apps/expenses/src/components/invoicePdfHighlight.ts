function normalized(value: string) {
  return value.normalize('NFKC').replace(/[\s,，¥￥]/gu, '').toLowerCase()
}

export function highlightedIndexes(values: string[], terms: string[], lastMatchTerms: string[] = []) {
  const ranges: Array<{ start: number; end: number }> = []
  let text = ''
  for (const value of values) {
    const start = text.length
    text += normalized(value)
    ranges.push({ start, end: text.length })
  }
  const matches: Array<{ start: number; end: number }> = []
  for (const rawTerm of [...terms, ...lastMatchTerms]) {
    const term = normalized(rawTerm)
    if (term.length < 2) continue
    if (lastMatchTerms.includes(rawTerm)) {
      const offset = text.lastIndexOf(term)
      if (offset >= 0) matches.push({ start: offset, end: offset + term.length })
    } else {
      let offset = text.indexOf(term)
      while (offset >= 0) {
        matches.push({ start: offset, end: offset + term.length })
        offset = text.indexOf(term, offset + term.length)
      }
    }
  }
  return new Set(ranges.flatMap((range, index) => matches.some((match) => match.start < range.end && match.end > range.start) ? [index] : []))
}
