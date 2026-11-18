import type { ExpensesActor } from './auth.js'
import type { BatchItemForExport } from './repository.js'
import { exportRows } from './createApp.js'
import { text } from './feishuDefinitionModel.js'

import { invoiceGroupLabel, type InvoiceApprovalGroup } from './invoiceApprovalGroups.js'

export function previewFromItems(items: BatchItemForExport[], actor: ExpensesActor, invoiceGroups: InvoiceApprovalGroup[] = [], categoryOptions?: Record<string, string>) {
  const invoices = exportRows(items)
  const groupByItem = new Map(invoiceGroups.flatMap((group, index) => group.itemIds.map((id) => [id, { groupId: group.id, groupLabel: invoiceGroupLabel(index) }] as const)))
  const groups = new Map<string, { category: string; amountCents: number; invoiceCount: number; groupId?: string; groupLabel?: string }>()
  for (const item of invoices) {
    const category = text(item.classification_category)
    const group = groupByItem.get(item.id)
    const optionId = categoryOptions?.[category]
    const key = group ? `group:${group.groupId}` : optionId ? `option:${optionId}` : `category:${category}`
    const row = groups.get(key) ?? { category, ...group, amountCents: 0, invoiceCount: 0 }
    row.amountCents += item.amount_cents ?? 0
    row.invoiceCount += 1
    groups.set(key, row)
  }
  const details = [...groups.values()]; const totalAmountCents = details.reduce((sum, row) => sum + row.amountCents, 0)
  const summary = [`报销人：${actor.displayName}`, `报销总金额：¥${(totalAmountCents / 100).toFixed(2)}`, '', '分类明细：', ...details.map((row) => `${row.category}${row.groupLabel ? ` · ${row.groupLabel}` : ''}：¥${(row.amountCents / 100).toFixed(2)}，共 ${row.invoiceCount} 张发票`)].join('\n')
  return { reimbursementPerson: actor.displayName, totalAmountCents, invoiceCount: invoices.length, summary, details }
}
