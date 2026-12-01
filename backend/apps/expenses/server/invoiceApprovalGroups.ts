import { HttpError } from './httpError.js'
import type { BatchItem } from './repositoryTypes.js'
import { REVIEW_DIR, UNREADABLE_DIR } from './ruleEngine.js'

export interface InvoiceApprovalGroup {
  id: string
  category: string
  itemIds: string[]
  bindings: Record<string, { instanceCode: string; label: string }>
}

export const invoiceGroupLabel = (index: number) => `发票组 ${index + 1}`

const RESERVED_CATEGORIES = new Set([REVIEW_DIR, UNREADABLE_DIR])

export function groupableInvoice(item: Pick<BatchItem, 'kind' | 'paired_item_id' | 'classification_status' | 'classification_category'>) {
  const category = item.classification_category?.trim() ?? ''
  return item.kind === 'invoice'
    && !item.paired_item_id
    && ['auto', 'confirmed'].includes(item.classification_status)
    && Boolean(category)
    && !RESERVED_CATEGORIES.has(category)
}

export function currentInvoiceGroups(groups: InvoiceApprovalGroup[], items: Array<Pick<BatchItem, 'id' | 'kind' | 'paired_item_id' | 'classification_status' | 'classification_category'>>) {
  const eligible = new Map(items.filter(groupableInvoice).map((item) => [item.id, item.classification_category]))
  return groups.map((group) => ({
    ...group,
    itemIds: group.itemIds.filter((id) => eligible.get(id) === group.category),
  }))
}

export function validateInvoiceGroups(
  input: unknown,
  previous: InvoiceApprovalGroup[],
  items: Parameters<typeof currentInvoiceGroups>[1],
  allowedCategories?: ReadonlySet<string>,
): InvoiceApprovalGroup[] {
  const invalid = () => new HttpError(400, '发票分组无效。每张票只能加入本批次同分类的一个组。')
  if (!Array.isArray(input) || input.length > 100) throw invalid()
  const groupIds = new Set<string>()
  const itemIds = new Set<string>()
  const groups = input.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw invalid()
    const record = entry as Record<string, unknown>
    const id = record.id
    const category = record.category
    const entryItemIds = record.itemIds
    if (typeof id !== 'string' || !/^[\w-]{1,64}$/u.test(id) || groupIds.has(id)
      || typeof category !== 'string' || !category || category.trim() !== category || category.length > 60
      || RESERVED_CATEGORIES.has(category) || (allowedCategories && !allowedCategories.has(category))
      || !Array.isArray(entryItemIds) || entryItemIds.length > 100) throw invalid()
    groupIds.add(id)
    for (const itemId of entryItemIds) {
      if (typeof itemId !== 'string' || itemIds.has(itemId)) throw invalid()
      itemIds.add(itemId)
    }
    const saved = previous.find((group) => group.id === id && group.category === category)
    return { id, category, itemIds: entryItemIds as string[], bindings: saved?.bindings ?? {} }
  })
  const eligible = currentInvoiceGroups(groups, items)
  if (eligible.reduce((count, group) => count + group.itemIds.length, 0) !== itemIds.size) throw invalid()
  return eligible
}
