const CJK_RADICAL_SUPPLEMENT_MAP: Record<string, string> = {
  '\u2E81': '厂',
  '\u2E84': '乙',
  '\u2E88': '刀',
  '\u2E8E': '兀',
  '\u2E8F': '尤',
  '\u2E92': '巳',
  '\u2E93': '幺',
  '\u2E9B': '无',
  '\u2E9D': '月',
  '\u2E9F': '母',
  '\u2EA0': '民',
  '\u2EA2': '水',
  '\u2EA5': '爪',
  '\u2EA9': '王',
  '\u2EAA': '疋',
  '\u2EAB': '目',
  '\u2EAC': '示',
  '\u2EAE': '竹',
  '\u2EB2': '网',
  '\u2EB6': '羊',
  '\u2EB9': '老',
  '\u2EBC': '月',
  '\u2EBD': '臼',
  '\u2EC1': '虎',
  '\u2EC4': '西',
  '\u2EC5': '见',
  '\u2EC6': '角',
  '\u2EC9': '贝',
  '\u2ECA': '足',
  '\u2ECB': '车',
  '\u2ED0': '金',
  '\u2ED1': '长',
  '\u2ED2': '长',
  '\u2ED3': '长',
  '\u2ED4': '门',
  '\u2ED5': '谷',
  '\u2ED7': '雨',
  '\u2ED8': '青',
  '\u2ED9': '韦',
  '\u2EDA': '页',
  '\u2EDB': '风',
  '\u2EDC': '飞',
  '\u2EDD': '食',
  '\u2EDE': '食',
  '\u2EDF': '食',
  '\u2EE0': '食',
  '\u2EE1': '首',
  '\u2EE2': '马',
  '\u2EE3': '骨',
  '\u2EE4': '鬼',
  '\u2EE5': '鱼',
  '\u2EE6': '鸟',
  '\u2EE7': '卤',
  '\u2EE8': '麦',
  '\u2EE9': '黄',
  '\u2EEA': '黾',
  '\u2EEB': '齐',
  '\u2EEC': '齐',
  '\u2EED': '齿',
  '\u2EEE': '齿',
  '\u2EEF': '龙',
  '\u2EF0': '龙',
  '\u2EF1': '龟',
  '\u2EF2': '龟',
  '\u2EF3': '龟',
}

const CJK_RADICAL_SUPPLEMENT_RE = /[\u2E80-\u2EFF]/gu
const NONSTANDARD_HAN_AND_STAR_RE = /[\u2F00-\u2FD5\uF900-\uFAFF\uFF0A]/gu

/**
 * Normalize non-standard Han characters from PDF font CMap extraction
 * (Kangxi Radicals U+2F00..U+2FD5, CJK Compatibility Ideographs U+F900..U+FAFF,
 * CJK Radicals Supplement U+2E80..U+2EFF, and fullwidth asterisk ＊) into
 * standard Unicode Han characters while preserving Chinese punctuation such as （）.
 */
export function normalizeInvoiceHanCharacters(text: string): string {
  if (!text) return ''
  return text
    .replace(NONSTANDARD_HAN_AND_STAR_RE, (char) => char.normalize('NFKC'))
    .replace(CJK_RADICAL_SUPPLEMENT_RE, (char) => CJK_RADICAL_SUPPLEMENT_MAP[char] ?? char)
}

/**
 * Full NFKC + CJK radical normalization for rule matching and structured parsing.
 */
export function normalizeInvoiceText(text: string): string {
  if (!text) return ''
  return normalizeInvoiceHanCharacters(text).normalize('NFKC')
}
