import builtInRules from './data/rules.json' with { type: 'json' }

export interface RuleCategory { name: string; form: string; keywords: string[]; required_attachments: string[]; note?: string }
export interface CustomCategory extends RuleCategory { original_name?: string }
export interface RuleSet { policy: Record<string, unknown>; categories: RuleCategory[]; ambiguous_item_rules: AmbiguousRule[]; context_resolvers: ContextResolver[] }
interface AmbiguousRule { keywords: string[]; candidates: string[]; reason: string }
interface ContextResolver { keywords: string[]; category: string }
export interface ClassificationResult { source: string; filename: string; category: string; status: string; confidence: string; matched_keywords: string[]; candidates: string[]; reason: string; text_chars: number }

export const REVIEW_DIR = '待人工确认'
export const UNREADABLE_DIR = '无法读取-待处理'
export const RESERVED_CATEGORY_NAMES = new Set([REVIEW_DIR, '重复票据-不上传', UNREADABLE_DIR, '报销工作台'])

function clone<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T }
export function builtInRuleSet(): RuleSet { return clone(builtInRules) as RuleSet }
export function normalizeText(text: string): string { return text.replace(/\s+/g, ' ').trim() }

/** Matches LocalApp.effective_rules: only category rows are overrideable. */
export function effectiveRules(customCategories: CustomCategory[]): RuleSet {
  const rules = builtInRuleSet()
  const byName = new Map(rules.categories.map((item) => [item.name, item]))
  for (const custom of customCategories) {
    const original = custom.original_name || custom.name
    const target = byName.get(original)
    const clean: RuleCategory = { name: custom.name, form: custom.form || '费用报销', keywords: custom.keywords || [], required_attachments: custom.required_attachments || [], note: custom.note || '' }
    if (target) {
      Object.assign(target, clean)
      if (clean.name !== original) { byName.delete(original); byName.set(clean.name, target) }
    } else { rules.categories.push(clean); byName.set(clean.name, clean) }
  }
  return rules
}

export function classify(text: string, filename: string, source: string, rules: RuleSet): ClassificationResult {
  const joined = normalizeText(`${filename} ${text}`)
  const result = (category: string, status: string, confidence: string, matched_keywords: string[], candidates: string[], reason: string): ClassificationResult => ({ source, filename, category, status, confidence, matched_keywords, candidates, reason, text_chars: text.length })
  if (joined.includes('行程单')) return result(REVIEW_DIR, '待确认', '低', ['行程单'], ['差旅费（境内）'], '新制度未规定行程单一律不上传；请确认它是有效航空运输凭证还是仅作佐证')
  if (!text) return result(UNREADABLE_DIR, '待确认', '无', [], [], '未提取到票面文本（扫描件/OFD 需 OCR 或转换）；文件名线索不足以自动分类')
  const contextHits: Array<[string, string[]]> = []
  for (const resolver of rules.context_resolvers) {
    const hits = resolver.keywords.filter((word) => text.includes(word))
    if (hits.length) contextHits.push([resolver.category, hits])
  }
  for (const ambiguous of rules.ambiguous_item_rules) {
    const itemHits = ambiguous.keywords.filter((word) => joined.includes(word))
    if (!itemHits.length) continue
    const resolved = contextHits.filter(([category]) => ambiguous.candidates.includes(category))
    if (new Set(resolved.map(([category]) => category)).size === 1) {
      const category = resolved[0][0]
      const contextWords = [...new Set(resolved.flatMap(([, hits]) => hits))].sort()
      return result(category, '已分类', '高', [...new Set([...itemHits, ...contextWords])].sort(), [category], `业务用途关键词已消除歧义：${ambiguous.reason}`)
    }
    return result(REVIEW_DIR, '待确认', '低', [...new Set(itemHits)].sort(), ambiguous.candidates, ambiguous.reason)
  }
  const scores = rules.categories.map((category) => ({ score: new Set(category.keywords.filter((word) => joined.includes(word))).size, name: category.name, hits: [...new Set(category.keywords.filter((word) => joined.includes(word)))].sort() })).filter((entry) => entry.score > 0).sort((left, right) => right.score - left.score || (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
  if (!scores.length) return result(REVIEW_DIR, '待确认', '无', [], [], '未命中新制度分类关键词')
  const tied = scores.filter((entry) => entry.score === scores[0].score)
  if (tied.length > 1) return result(REVIEW_DIR, '待确认', '低', [...new Set(tied.flatMap((entry) => entry.hits))].sort(), tied.map((entry) => entry.name), '多个费用类别得分相同，需要结合业务用途确认')
  const winner = scores[0]
  return result(winner.name, '已分类', winner.score >= 2 ? '高' : '中', winner.hits, [winner.name], '命中新制度费用类别关键词')
}
