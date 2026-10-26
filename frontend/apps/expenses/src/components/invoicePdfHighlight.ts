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
  const completeAmounts = ranges.filter(range => /^[+-]?\d+\.\d{2}$/.test(text.slice(range.start, range.end)))
  const amountStarts = new Set(completeAmounts.map(range => range.start))
  const amountEnds = new Set(completeAmounts.map(range => range.end))
  const matches: Array<{ start: number; end: number }> = []
  for (const rawTerm of [...terms, ...lastMatchTerms]) {
    const term = normalized(rawTerm)
    if (term.length < 2) continue
    if (lastMatchTerms.includes(rawTerm)) {
      let offset = text.lastIndexOf(term)
      // A complete PDF item is a boundary even beside another numeric column;
      // fragmented amounts stay joined, but 9.00 cannot match inside 109.00.
      while (offset >= 0 && !ranges.some(range => range.start === offset && range.end === offset + term.length)
        && ((/[\d.+-]/.test(text[offset - 1] ?? '') && !amountEnds.has(offset))
          || (/[\d.]/.test(text[offset + term.length] ?? '') && !amountStarts.has(offset + term.length)))) {
        offset = offset > 0 ? text.lastIndexOf(term, offset - 1) : -1
      }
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
