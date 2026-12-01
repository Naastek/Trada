import { requestErrorMessage } from '../errorMessage'
import type { BatchItem } from '../api/client'
import { formatAmount } from './workbenchPresentation'

// Keep these in sync with the authoritative REVIEW_DIR and UNREADABLE_DIR exports in
// backend/apps/expenses/server/ruleEngine.ts. They can be persisted on exception
// items, but are never valid user-selectable expense categories.
export const RESERVED_WORKBENCH_CATEGORY_NAMES = new Set(['待人工确认', '无法读取-待处理'])
export function errorMessage(value: unknown, fallback: string) { return requestErrorMessage(value, fallback) }
export function itemDragId(id: string) { return `batch-item:${id}` }
export function categoryDropId(category: string) { return `batch-category:${category}` }
export function ordered(items: BatchItem[]) { return [...items].sort((a, b) => a.sort_order - b.sort_order) }
export function uploadTime(value: string) { return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value)) }
export function groupByUpload(items: BatchItem[]) {
  const groups = new Map<number, BatchItem[]>()
  for (const item of items) {
    const sequence = item.upload_sequence ?? 1
    groups.set(sequence, [...(groups.get(sequence) ?? []), item])
  }
  return [...groups.entries()].sort(([left], [right]) => left - right).map(([sequence, groupItems]) => ({ sequence, items: groupItems }))
}
export function visibleItems(items: BatchItem[]) { return ordered(items).filter((item) => item.kind === 'invoice') }
export function exportOrder(items: BatchItem[]) { return visibleItems(items).map((item) => item.id) }
export function withSortOrder(items: BatchItem[], order: string[]) { const rank = new Map(order.map((id, index) => [id, index])); return items.map((item) => rank.has(item.id) ? { ...item, sort_order: rank.get(item.id)! } : item) }
export function mergeById<T extends { id: string }>(current: T[], additions: T[]) { const added = new Map(additions.map((entry) => [entry.id, entry])); return [...current.map((entry) => added.get(entry.id) ?? entry), ...additions.filter((entry) => !current.some((currentEntry) => currentEntry.id === entry.id))] }
export function isSelectableCategory(category: string) { return !RESERVED_WORKBENCH_CATEGORY_NAMES.has(category) }
export function usesReadablePdfPreview(item: BatchItem) { return item.media_type === 'application/pdf' }
export function isUnrecognizedInvoice(item: BatchItem) { return item.kind === 'invoice' && item.classification_status === 'exception' }
export const INVOICE_FILE_ACCEPT = 'application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png'
export const ATTACHMENT_FILE_ACCEPT = 'application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png,.docx,.doc,.xlsx,.xls,.csv,.txt,.zip'
export function isPdfMergeableAttachmentMediaType(mediaType: string) {
  return mediaType === 'application/pdf' || mediaType === 'image/jpeg' || mediaType === 'image/png'
}
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}
export function extractClipboardFiles(clipboardData: DataTransfer | null | undefined): File[] {
  if (!clipboardData) return []
  const collected: File[] = []
  const seen = new Set<string>()
  const push = (file: File | null) => {
    if (!file) return
    const key = `${file.name}\u0000${file.size}\u0000${file.lastModified}\u0000${file.type}`
    if (seen.has(key)) return
    seen.add(key)
    collected.push(file)
  }
  if (clipboardData.items) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind === 'file') push(item.getAsFile())
    }
  }
  if (collected.length === 0 && clipboardData.files) {
    for (const file of Array.from(clipboardData.files)) push(file)
  }
  return collected
}
export function attachmentExtensionLabel(filename: string): string {
  const dot = filename.lastIndexOf('.')
  if (dot <= 0 || dot === filename.length - 1) return '文件'
  return filename.slice(dot + 1).toUpperCase()
}
export function isLikelyItineraryFile(file: File) { return /(?:行程单|行程报销单|itinerary)/iu.test(file.name) }
export function fileIdentity(file: File) { return `${file.name}\u0000${file.size}\u0000${file.lastModified}` }
export function mergeFiles(current: File[], additions: File[]) {
  const seen = new Set(current.map(fileIdentity))
  return [...current, ...additions.filter((file) => !seen.has(fileIdentity(file)))]
}
export function buildDuplicateGroups(items: BatchItem[]) {
  const byId = new Map(items.map((item) => [item.id, item]))
  const parent = new Map<string, string>()
  const find = (id: string): string => { const next = parent.get(id) ?? id; if (next === id) return id; const root = find(next); parent.set(id, root); return root }
  const union = (left: string, right: string) => { const leftRoot = find(left); const rightRoot = find(right); if (leftRoot !== rightRoot) parent.set(rightRoot, leftRoot) }
  for (const item of items) {
    const originalId = item.duplicate_warning?.duplicate_of_item_id
    if (!originalId || !byId.has(originalId)) continue
    parent.set(item.id, parent.get(item.id) ?? item.id)
    parent.set(originalId, parent.get(originalId) ?? originalId)
    union(originalId, item.id)
  }
  const grouped = new Map<string, { members: Map<string, BatchItem>; reasons: Set<string> }>()
  for (const item of items) {
    const originalId = item.duplicate_warning?.duplicate_of_item_id
    const original = originalId ? byId.get(originalId) : undefined
    if (!original) continue
    const root = find(item.id)
    const group = grouped.get(root) ?? { members: new Map<string, BatchItem>(), reasons: new Set<string>() }
    group.members.set(original.id, original); group.members.set(item.id, item); group.reasons.add(item.duplicate_warning!.reason)
    grouped.set(root, group)
  }
  return [...grouped.entries()].map(([id, group]) => ({ id, members: ordered([...group.members.values()]), reasons: [...group.reasons] }))
}
export function automaticDuplicateKeeper(items: BatchItem[]) {
  return [...items].sort((left, right) => left.sort_order - right.sort_order || left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id))[0]!
}
export const EMPTY_ITEMS: BatchItem[] = []
export const noop = () => {}
export const noRefresh = async () => {}
export function totalAmount(items: BatchItem[]) { return visibleItems(items).reduce((total, item) => total + (item.amount_cents ?? 0), 0) }
export function reimbursementCopyText(userName: string, items: BatchItem[], categoryOrder: string[]) {
  const invoices = visibleItems(items)
  const categoryNames = [...new Set([...categoryOrder, ...invoices.map((item) => item.classification_category).filter((value): value is string => Boolean(value))])]
  const categoryLines = categoryNames.flatMap((category) => {
    const categoryItems = invoices.filter((item) => item.classification_category === category)
    return categoryItems.length ? [`${category}：${formatAmount(totalAmount(categoryItems))}，共 ${categoryItems.length} 张发票`] : []
  })
  return [`报销人：${userName.trim() || '当前用户'}`, `报销总金额：${formatAmount(totalAmount(invoices))}`, `发票总数：共 ${invoices.length} 张发票`, '', '分类明细：', ...categoryLines].join('\n')
}
export type DetailDraft = { category: string; amount: string; invoiceType: '普通发票' | '增值税专用发票'; taxAmount: string; note: string }
export const EMPTY_DETAIL_DRAFT: DetailDraft = { category: '', amount: '', invoiceType: '普通发票', taxAmount: '', note: '' }
export function detailDraftFor(item: BatchItem): DetailDraft {
  return { category: item.classification_status === 'exception' ? '' : item.classification_category ?? '', amount: item.amount_cents == null ? '' : (item.amount_cents / 100).toFixed(2), invoiceType: item.invoice_type ?? '普通发票', taxAmount: item.tax_amount_cents == null ? '' : (item.tax_amount_cents / 100).toFixed(2), note: item.note || '' }
}
export function sameDetailDraft(left: DetailDraft, right: DetailDraft) {
  return left.category === right.category && left.amount === right.amount && left.invoiceType === right.invoiceType && left.taxAmount === right.taxAmount && left.note === right.note
}
export function detailDraftAttemptKey(itemId: string, draft: DetailDraft) { return `${itemId}\u0000${JSON.stringify(draft)}` }
export function isNativeFileDrag(event: { dataTransfer?: { types?: Iterable<string> | ArrayLike<string> } | null }): boolean {
  const types = event.dataTransfer?.types
  if (!types) return false
  return Array.from(types).includes('Files')
}
