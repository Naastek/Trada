import builtInItemTypes from './data/itemTypes.json' with { type: 'json' }
import builtInRules from './data/rules.json' with { type: 'json' }
import { normalizeInvoiceText } from './invoiceTextNormalizer.js'
import { isRailwayElectronicTicketText } from './railwayTicket.js'

export interface RuleCategory { name: string; form: string; required_attachments: string[]; note?: string }
export interface CustomCategory extends RuleCategory { original_name?: string }
export interface ItemType { key: string; default_category: string; context_sensitive: boolean; context_categories?: string[]; keywords: string[]; note?: string }
export interface CustomItemType extends ItemType { original_key?: string }
export interface RuleSet { policy: Record<string, unknown>; categories: RuleCategory[]; item_types: ItemType[]; context_resolvers: ContextResolver[] }
interface ContextResolver { keywords: string[]; category: string }
export interface ClassificationResult { source: string; filename: string; category: string; status: string; confidence: string; matched_keywords: string[]; candidates: string[]; reason: string; text_chars: number }

export const REVIEW_DIR = '待人工确认'
export const UNREADABLE_DIR = '无法读取-待处理'
export const RESERVED_CATEGORY_NAMES = new Set([REVIEW_DIR, '重复票据-不上传', UNREADABLE_DIR, '报销工作台'])
export const LEGACY_CATEGORY_MAP = new Map<string, string>([
  ['差旅费（境内）', '差旅费'],
  ['接待费', '招待费'],
  ['培训费', '其他'],
  ['汽车费用', '车辆费'],
  ['办公费', '其他'],
  ['聘请中介机构费用', '其他'],
  ['市场费用', '其他'],
  ['团建费用', '团建费'],
  ['租赁、物业管理及相关费用', '其他'],
  ['固定资产购买', '固定资产'],
  ['工资、奖金性支出', '其他'],
  ['社保、公积金', '其他'],
  ['税费支出', '其他'],
])
/** Keep request-time classification bounded without affecting persisted excerpts. */
export const MAX_CLASSIFICATION_TEXT_CHARS = 64 * 1024
const MAX_KEYWORD_OCCURRENCES = 64

function clone<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T }
export function legacyCategoryAliases(customCategories: CustomCategory[] = []) {
  const aliases = new Map(LEGACY_CATEGORY_MAP)
  for (const category of customCategories) {
    if (category.original_name && LEGACY_CATEGORY_MAP.has(category.original_name)) aliases.set(category.name, LEGACY_CATEGORY_MAP.get(category.original_name)!)
  }
  return aliases
}
export function canonicalCategoryName(name: string, aliases: ReadonlyMap<string, string> = LEGACY_CATEGORY_MAP) { return aliases.get(name) ?? name }
export function builtInItemTypeSet(): ItemType[] { return clone(builtInItemTypes.item_types) as ItemType[] }
export function builtInRuleSet(): RuleSet { return { ...(clone(builtInRules) as Omit<RuleSet, 'item_types'>), item_types: builtInItemTypeSet() } }
export function normalizeText(text: string): string { return normalizeInvoiceText(text).replace(/\s+/g, ' ').trim() }

function normalizeFolderSignal(value: string) {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[（(][^）)]*[）)]/gu, '')
    .replace(/招待/gu, '接待')
    .replace(/(?:费用|费|支出|报销|分类)+$/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

function folderNameMatches(folderName: string, joined: string, normalizedJoined: string) {
  const signal = normalizeFolderSignal(folderName)
  if (!signal || signal.length < 3) return false
  if (/\p{Script=Han}/u.test(signal)) return normalizedJoined.includes(signal)
  const escaped = folderName.normalize('NFKC').toLocaleLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, 'u').test(joined.normalize('NFKC').toLocaleLowerCase())
}

function sortedFolderNames(names: string[]) {
  return [...new Set(names.map((name) => name.trim()).filter(Boolean))].sort()
}

/** Matches LocalApp.effective_rules: only category rows are overrideable. */
export function effectiveRules(customCategories: CustomCategory[]): RuleSet {
  const rules = builtInRuleSet()
  const byName = new Map(rules.categories.map((item) => [item.name, item]))
  const renamedCategories = new Map<string, string>()
  for (const custom of customCategories) {
    // Overrides of categories from the superseded policy must not reintroduce
    // those categories after the bundled policy changes. Their item-type
    // customizations are preserved separately and remapped below.
    if (custom.original_name && LEGACY_CATEGORY_MAP.has(custom.original_name)) continue
    const original = custom.original_name || custom.name
    const target = byName.get(original)
    const clean: RuleCategory = { name: custom.name, form: custom.form || '费用报销', required_attachments: custom.required_attachments || [], note: custom.note || '' }
    if (target) {
      Object.assign(target, clean)
      if (clean.name !== original) { byName.delete(original); byName.set(clean.name, target); renamedCategories.set(original, clean.name) }
    } else { rules.categories.push(clean); byName.set(clean.name, clean) }
  }
  rules.item_types = rules.item_types.map((itemType) => ({ ...itemType, default_category: renamedCategories.get(itemType.default_category) ?? itemType.default_category, ...(itemType.context_categories ? { context_categories: itemType.context_categories.map((category) => renamedCategories.get(category) ?? category) } : {}) }))
  rules.context_resolvers = rules.context_resolvers.map((resolver) => ({ ...resolver, category: renamedCategories.get(resolver.category) ?? resolver.category }))
  return rules
}

export function effectiveItemTypes(customItemTypes: CustomItemType[], categoryAliases: ReadonlyMap<string, string> = LEGACY_CATEGORY_MAP): ItemType[] {
  const itemTypes = builtInItemTypeSet()
  const byKey = new Map(itemTypes.map((item) => [item.key, item]))
  const bundledKeys = new Set(byKey.keys())
  const customKeywords = new Set(customItemTypes
    .filter((itemType) => !bundledKeys.has(itemType.original_key || itemType.key))
    .flatMap((itemType) => itemType.keywords))
  for (const custom of customItemTypes) {
    const original = custom.original_key || custom.key
    const target = byKey.get(original)
    const contextCategories = custom.context_categories ?? target?.context_categories
    const clean: ItemType = { key: custom.key, default_category: canonicalCategoryName(custom.default_category, categoryAliases), context_sensitive: custom.context_sensitive, ...(contextCategories ? { context_categories: contextCategories.map((category) => canonicalCategoryName(category, categoryAliases)) } : {}), keywords: custom.keywords || [], note: custom.note || '' }
    if (target) {
      Object.assign(target, clean)
      if (clean.key !== original) { byKey.delete(original); byKey.set(clean.key, target) }
    } else { itemTypes.push(clean); byKey.set(clean.key, clean) }
  }
  return itemTypes.map((itemType) => bundledKeys.has(itemType.key)
    ? { ...itemType, keywords: itemType.keywords.filter((keyword) => !customKeywords.has(keyword)) }
    : itemType)
}

/**
 * A shorter keyword should not count when every occurrence of it is wholly
 * contained in a longer matched keyword.  Keep it when it also occurs on its
 * own elsewhere in the document: that occurrence is a real signal.
 */
function matchedKeywords(text: string, keywords: string[]) {
  type Hit = { keyword: string; start: number; end: number }
  type Interval = { start: number; end: number }
  const hitsByLength = new Map<number, Hit[]>()
  for (const keyword of new Set(keywords)) {
    let occurrenceCount = 0
    for (let start = text.indexOf(keyword); start >= 0 && occurrenceCount < MAX_KEYWORD_OCCURRENCES; start = text.indexOf(keyword, start + 1)) {
      const hits = hitsByLength.get(keyword.length) ?? []
      hits.push({ keyword, start, end: start + keyword.length })
      hitsByLength.set(keyword.length, hits)
      occurrenceCount += 1
    }
  }
  const mergeIntervals = (existing: Interval[], additions: readonly Hit[]): Interval[] => {
    const intervals = [...existing, ...additions].sort((left, right) => left.start - right.start || right.end - left.end)
    const merged: Interval[] = []
    for (const interval of intervals) {
      const previous = merged.at(-1)
      if (previous && interval.start <= previous.end) previous.end = Math.max(previous.end, interval.end)
      else merged.push({ start: interval.start, end: interval.end })
    }
    return merged
  }
  const isCovered = (intervals: readonly Interval[], hit: Hit) => {
    let low = 0; let high = intervals.length - 1
    while (low <= high) {
      const middle = Math.floor((low + high) / 2)
      const interval = intervals[middle]!
      if (interval.start > hit.start) high = middle - 1
      else if (interval.end >= hit.end) return true
      else low = middle + 1
    }
    return false
  }
  let longerKeywordIntervals: Interval[] = []
  const independentHits: Hit[] = []
  for (const length of [...hitsByLength.keys()].sort((left, right) => right - left)) {
    const hits = hitsByLength.get(length)!
    independentHits.push(...hits.filter((hit) => !isCovered(longerKeywordIntervals, hit)))
    longerKeywordIntervals = mergeIntervals(longerKeywordIntervals, hits)
  }
  return {
    keywords: [...new Set(independentHits.map((hit) => hit.keyword))].sort(),
    independentlyMatchedKeywords: new Set(independentHits.map((hit) => hit.keyword)),
  }
}

export interface InvoiceLineItem {
  taxCategory: string
  itemName: string
  raw: string
}

const TAX_CATEGORY_TAG_RE = /\*(\p{Script=Han}[^*\r\n\s]{0,29})\*/gu
const LINE_ITEM_TRAILING_COLUMN_RE = /(?:\t|\s{2,}|\s+(?:[-+]?\d|\*{2,}|[¥￥]|不征税|免税|备注[:：]|合\s*计|价\s*税\s*合\s*计|销\s*售\s*方|购\s*买\s*方|[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Z][A-Z0-9]{4,6}\b|(?:次|个|单|项|份|天|晚|度|元|张|套|瓶|盒|箱|批|升|千克|公斤|米|平方米|台|件|根|包|袋|罐|支|把|本|卷|无)(?:\s|$))|[¥￥]).*$/u
const LINE_ITEM_GLUED_SUFFIX_RE = /(?:无平方米|无次|无项)$/u
const LINE_ITEM_CONTINUATION_STOP_RE = /^(?:合\s*计|价\s*税\s*合\s*计|备\s*注|开\s*票\s*人|出\s*行\s*人|购\s*买\s*方|销\s*售\s*方|名\s*称|统\s*一\s*社\s*会|发\s*票\s*号\s*码|开\s*票\s*日\s*期|项\s*目\s*名\s*称|规\s*格\s*型\s*号|行\s*程\s*信\s*息|不\s*动\s*产\s*地\s*址|[¥￥]|[-+]?\d)/u
const LINE_ITEM_STANDALONE_UNIT_RE = /^(?:次|个|单|项|份|天|晚|度|元|张|套|瓶|盒|箱|批|升|千克|公斤|米|平方米|台|件|根|包|袋|罐|支|把|本|卷|无|块|听|杯|碗|盘|斤|两|克)$/u

function cleanLineItemName(fragment: string): string {
  return fragment
    .replace(LINE_ITEM_TRAILING_COLUMN_RE, '')
    .trim()
    .replace(LINE_ITEM_GLUED_SUFFIX_RE, '')
    .trim()
}

function isLineItemContinuation(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed || trimmed.length > 24) return false
  if (trimmed.includes('*') || trimmed.includes('\t')) return false
  if (LINE_ITEM_CONTINUATION_STOP_RE.test(trimmed)) return false
  if (LINE_ITEM_STANDALONE_UNIT_RE.test(trimmed)) return false
  if (/\s+[-+]?\d+(?:\.\d+)?%?/.test(trimmed) || /[¥￥]/.test(trimmed)) return false
  return /\p{Script=Han}/u.test(trimmed)
}

export function extractInvoiceLineItems(text: string): InvoiceLineItem[] {
  const normalized = normalizeInvoiceText(text)
  const lines = normalized.split(/\r?\n/u)
  const items: InvoiceLineItem[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    const matches = [...line.matchAll(TAX_CATEGORY_TAG_RE)]
    if (!matches.length) continue
    for (let matchIndex = 0; matchIndex < matches.length; matchIndex += 1) {
      const current = matches[matchIndex]!
      const taxCategory = current[1]!
      const contentStart = (current.index ?? 0) + current[0].length
      const contentEnd = matches[matchIndex + 1]?.index ?? line.length
      let itemName = cleanLineItemName(line.slice(contentStart, contentEnd))
      if (matches.length === 1) {
        let consumed = 0
        while (consumed < 2 && index + 1 < lines.length && isLineItemContinuation(lines[index + 1]!)) {
          index += 1
          consumed += 1
          itemName += lines[index]!.trim()
        }
      }
      if (!itemName) continue
      items.push({ taxCategory, itemName, raw: `*${taxCategory}*${itemName}` })
    }
  }
  return items
}

export function classify(text: string, filename: string, source: string, rules: RuleSet, userCategoryFolders: string[] = []): ClassificationResult {
  const classificationText = normalizeInvoiceText(text.slice(0, MAX_CLASSIFICATION_TEXT_CHARS))
  const normalizedText = normalizeText(classificationText)
  const compactJoined = normalizedText.replace(/\s+/gu, '')
  const tollInvoiceStructure = ['车牌号', '车辆类型', '通行日期起', '通行日期止'].every((marker) => compactJoined.includes(marker))
  const railwayTicketStructure = isRailwayElectronicTicketText(classificationText)
  let joined = normalizedText
  if (tollInvoiceStructure && rules.item_types.some((itemType) => itemType.keywords.includes('通行费')) && !compactJoined.includes('通行费')) joined += ' 通行费'
  if (railwayTicketStructure && rules.item_types.some((itemType) => itemType.keywords.includes('铁路电子客票')) && !compactJoined.includes('铁路电子客票')) joined += ' 铁路电子客票'
  const result = (category: string, status: string, confidence: string, matched_keywords: string[], candidates: string[], reason: string): ClassificationResult => ({ source, filename, category, status, confidence, matched_keywords, candidates, reason, text_chars: text.length })
  const mealAllowanceResolver = rules.context_resolvers.find((resolver) => resolver.keywords.includes('餐补'))
  if (mealAllowanceResolver && compactJoined.includes('餐补')) return result(mealAllowanceResolver.category, '已分类', '高', ['餐补'], [mealAllowanceResolver.category], `餐补字样优先确定分类：${mealAllowanceResolver.category}`)
  if (!railwayTicketStructure && joined.includes('行程单')) return result(REVIEW_DIR, '待确认', '低', ['行程单'], ['差旅费'], '新制度未规定行程单一律不上传；请确认它是有效航空运输凭证还是仅作佐证')
  if (!text) return result(UNREADABLE_DIR, '待确认', '无', [], [], '未提取到票面文本（扫描件/OFD 需 OCR 或转换），无法按票面内容自动分类')
  const folderNames = sortedFolderNames(userCategoryFolders).filter((name) => !RESERVED_CATEGORY_NAMES.has(name))
  const normalizedJoined = normalizeFolderSignal(joined)
  const matchingFolders = folderNames.filter((name) => folderNameMatches(name, joined, normalizedJoined))
  const applyFolderRouting = (base: ClassificationResult) => {
    const equivalentFolders = base.status === '已分类' ? folderNames.filter((name) => normalizeFolderSignal(name) === normalizeFolderSignal(base.category)) : []
    const folderCandidates = sortedFolderNames([...matchingFolders, ...equivalentFolders])
    if (!folderCandidates.length) return base
    if (folderCandidates.length > 1) return result(REVIEW_DIR, '待确认', '低', sortedFolderNames([...base.matched_keywords, ...matchingFolders]), folderCandidates, '多个用户分类文件夹同时匹配，需要人工确认')
    const folder = folderCandidates[0]!
    if (base.status === '已分类' && equivalentFolders.includes(folder)) return result(folder, '已分类', base.confidence, base.matched_keywords, [folder], `匹配用户创建的分类文件夹：${folder}`)
    if (base.status !== '已分类' && base.candidates.length === 0) return result(folder, '已分类', '中', [folder], [folder], `匹配用户创建的分类文件夹：${folder}`)
    return result(REVIEW_DIR, '待确认', '低', sortedFolderNames([...base.matched_keywords, folder]), sortedFolderNames([...base.candidates, base.category, folder].filter((name) => !RESERVED_CATEGORY_NAMES.has(name))), '分类文件夹与当前规则结果不一致，需要人工确认')
  }
  const resolverHits = rules.context_resolvers.map((resolver) => ({ category: resolver.category, keywords: resolver.keywords.filter((word) => classificationText.includes(word)) })).filter((resolver) => resolver.keywords.length)
  const allKeywords = rules.item_types.flatMap((itemType) => itemType.keywords)
  const lineItems = extractInvoiceLineItems(classificationText)
  const lineItemText = lineItems.map((item) => item.raw).join(' ')
  const hasStructuredLineItems = lineItems.length > 0
  const matchSource = hasStructuredLineItems ? lineItemText : joined
  const keywordMatches = matchedKeywords(matchSource, allKeywords)
  const matches = rules.item_types.map((itemType) => {
    const itemKeywords = itemType.keywords.filter((word) => keywordMatches.keywords.includes(word))
    const resolved = itemType.context_sensitive ? resolverHits.filter((resolver) => itemType.context_categories?.includes(resolver.category)) : []
    const categories = [...new Set(resolved.map((resolver) => resolver.category))]
    const override = categories.length === 1 && categories[0] !== itemType.default_category ? categories[0] : ''
    return { itemType, keywords: itemKeywords, category: override || itemType.default_category, override, contextCategories: categories, resolverKeywords: [...new Set(resolved.flatMap((resolver) => resolver.keywords))].sort() }
  }).filter((entry) => entry.keywords.length)
  if (!matches.length) return applyFolderRouting(result(REVIEW_DIR, '待确认', '无', [], [], hasStructuredLineItems ? '开票项目未命中任何分类规则，请人工确认' : '未命中任何开票项目关键词'))
  const contextConflicts = matches.filter((entry) => entry.contextCategories.length > 1)
  if (contextConflicts.length) return applyFolderRouting(result(
    REVIEW_DIR,
    '待确认',
    '低',
    [...new Set(contextConflicts.flatMap((entry) => [...entry.keywords, ...entry.resolverKeywords]))].sort(),
    [...new Set(contextConflicts.flatMap((entry) => entry.contextCategories))].sort(),
    '业务用途关键词命中多个允许分类，需要人工确认',
  ))
  const scores = [...new Set(matches.map((entry) => entry.category))].map((category) => {
    const entries = matches.filter((entry) => entry.category === category)
    const keywords = [...new Set(entries.flatMap((entry) => entry.keywords))].sort()
    return { category, entries, score: keywords.length, keywords }
  }).sort((left, right) => right.score - left.score || (left.category < right.category ? -1 : left.category > right.category ? 1 : 0))
  const tied = scores.filter((entry) => entry.score === scores[0].score)
  const hasStandaloneNestedTie = tied.some((entry) => entry.keywords.some((keyword) => keywordMatches.independentlyMatchedKeywords.has(keyword) && tied.some((other) => other !== entry && other.keywords.some((otherKeyword) => otherKeyword.length > keyword.length && otherKeyword.includes(keyword)))))
  if (tied.length > 1 && hasStandaloneNestedTie) return applyFolderRouting(result(REVIEW_DIR, '待确认', '低', [...new Set(tied.flatMap((entry) => entry.keywords))].sort(), tied.map((entry) => entry.category).sort(), '多个费用类别得分相同，需要结合业务用途确认'))
  // A longer keyword only breaks a tie when it contains a keyword from another
  // tied category.  For example, “机动车保险 出差” retains the automotive result
  // because “机动车保险” contains the travel keyword “动车”, which was suppressed
  // as a nested-only hit.  Length alone is not classification evidence: unrelated
  // ties such as “培训费 快递服务” must remain in manual review.
  const nestedOverlapWinners = tied.filter((entry) => entry.keywords.some((keyword) => tied.some((other) => other !== entry && other.entries.some((otherEntry) => otherEntry.itemType.keywords.some((otherKeyword) => otherKeyword.length < keyword.length && keyword.includes(otherKeyword) && matchSource.includes(otherKeyword))))))
  if (tied.length > 1 && nestedOverlapWinners.length !== 1) return applyFolderRouting(result(REVIEW_DIR, '待确认', '低', [...new Set(tied.flatMap((entry) => entry.keywords))].sort(), tied.map((entry) => entry.category).sort(), '多个费用类别得分相同，需要结合业务用途确认'))
  const winner = nestedOverlapWinners[0] || scores[0]
  const overrides = winner.entries.filter((entry) => entry.override)
  const resolverKeywords = [...new Set(overrides.flatMap((entry) => entry.resolverKeywords))].sort()
  return applyFolderRouting(result(winner.category, '已分类', winner.score >= 2 ? '高' : '中', winner.keywords, [winner.category], overrides.length ? `业务用途关键词已确定分类：${resolverKeywords.join('、')}` : '命中开票项目默认规则'))
}
