import { HttpError } from './httpError.js'
import type { BatchItem } from './repositoryTypes.js'

export interface InvoiceApprovalGroup {
  id: string
  category: string
  itemIds: string[]
  bindings: Record<string, { instanceCode: string; label: string }>
}

export const invoiceGroupLabel = (index: number) => `发票组 ${index + 1}`

const categories = new Set(['交通费', '差旅费', '招待费', '团建费'])

export function groupableInvoice(item: Pick<BatchItem, 'kind' | 'paired_item_id' | 'classification_status' | 'classification_category'>) {
  return item.kind === 'invoice' && !item.paired_item_id && ['auto', 'confirmed'].includes(item.classification_status) && categories.has(item.classification_category ?? '')
}

export function currentInvoiceGroups(groups: InvoiceApprovalGroup[], items: Array<Pick<BatchItem, 'id' | 'kind' | 'paired_item_id' | 'classification_status' | 'classification_category'>>) {
  const eligible = new Map(items.filter(groupableInvoice).map((item) => [item.id, item.classification_category]))
  return groups.flatMap((group) => {
    const itemIds = group.itemIds.filter((id) => eligible.get(id) === group.category)
    return itemIds.length ? [{ ...group, itemIds }] : []
  })
}

export function validateInvoiceGroups(input: unknown, previous: InvoiceApprovalGroup[], items: Parameters<typeof currentInvoiceGroups>[1]): InvoiceApprovalGroup[] {
  const invalid = () => new HttpError(400, '发票分组无效。每张票只能加入本批次同分类的一个组。')
  if (!Array.isArray(input) || input.length > 100) throw invalid()
  const groupIds = new Set<string>()
  const itemIds = new Set<string>()
  const groups = input.map((entry) => {
    if (!entry || typeof entry.id !== 'string' || !/^[\w-]{1,64}$/u.test(entry.id) || groupIds.has(entry.id)
      || !categories.has(entry.category) || !Array.isArray(entry.itemIds) || !entry.itemIds.length || entry.itemIds.length > 100) throw invalid()
    groupIds.add(entry.id)
    for (const id of entry.itemIds) {
      if (typeof id !== 'string' || itemIds.has(id)) throw invalid()
      itemIds.add(id)
    }
    const saved = previous.find((group) => group.id === entry.id && group.category === entry.category)
    return { id: entry.id, category: entry.category, itemIds: entry.itemIds as string[], bindings: saved?.bindings ?? {} }
  })
  const eligible = currentInvoiceGroups(groups, items)
  if (eligible.reduce((count, group) => count + group.itemIds.length, 0) !== itemIds.size) throw invalid()
  return eligible
}
