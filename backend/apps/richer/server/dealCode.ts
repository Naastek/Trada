const PINYIN_BOUNDARIES = [
  ['A', '阿'], ['B', '八'], ['C', '嚓'], ['D', '搭'], ['E', '蛾'], ['F', '发'], ['G', '噶'],
  ['H', '哈'], ['J', '击'], ['K', '喀'], ['L', '垃'], ['M', '妈'], ['N', '拿'], ['O', '哦'],
  ['P', '啪'], ['Q', '期'], ['R', '然'], ['S', '撒'], ['T', '塌'], ['W', '挖'], ['X', '昔'],
  ['Y', '压'], ['Z', '匝'],
] as const

const pinyinCollator = new Intl.Collator('zh-CN-u-co-pinyin')

export function customerInitials(name: string) {
  const initials = [...name.trim()].flatMap((character) => {
    if (/[A-Za-z0-9]/.test(character)) return [character.toUpperCase()]
    if (!/[\u3400-\u9fff]/.test(character)) return []
    let initial = 'Z'
    for (const [letter, boundary] of PINYIN_BOUNDARIES) {
      if (pinyinCollator.compare(character, boundary) < 0) break
      initial = letter
    }
    return [initial]
  }).join('')
  return (initials || 'KH').slice(0, 12)
}

export function dealCodePrefix(date: Date, customerName: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date)
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${value.year}${value.month}${value.day}-${customerInitials(customerName)}`
}

export function nextDealCode(prefix: string, existingCodes: Iterable<string>) {
  let sequence = 0
  const pattern = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)$`)
  for (const code of existingCodes) {
    const match = pattern.exec(code)
    if (match) sequence = Math.max(sequence, Number(match[1]))
  }
  return `${prefix}-${String(sequence + 1).padStart(3, '0')}`
}
