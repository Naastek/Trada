import type { ExpensesActor } from './auth.js'
import type { BatchItemForExport } from './repository.js'
import { exportRows } from './createApp.js'
import { text } from './feishuDefinitionModel.js'

import { invoiceGroupLabel, type InvoiceApprovalGroup } from './invoiceApprovalGroups.js'

export function previewFromItems(items: BatchItemForExport[], actor: ExpensesActor, invoiceGroups: InvoiceApprovalGroup[] = [], categoryOptions?: Record<string, string>, attachmentCount = 0) {
  const invoices = exportRows(items)
  const activeGroups = invoiceGroups.filter((group) => group.itemIds.length > 0)
  const groupByItem = new Map(activeGroups.flatMap((group, index) => group.itemIds.map((id) => [id, { groupId: group.id, groupLabel: invoiceGroupLabel(index) }] as const)))
  const groups = new Map<string, { category: string; amountCents: number; invoiceCount: number; groupId?: string; groupLabel?: string }>()
  let specialVatCount = 0
  let specialVatTaxCents = 0
  for (const item of invoices) {
    if (item.invoice_type === '增值税专用发票') {
      specialVatCount += 1
      specialVatTaxCents += item.tax_amount_cents ?? 0
    }
    const category = text(item.classification_category)
    const group = groupByItem.get(item.id)
    const optionId = categoryOptions?.[category]
    const key = group ? `group:${group.groupId}` : optionId ? `option:${optionId}` : `category:${category}`
    const row = groups.get(key) ?? { category, ...group, amountCents: 0, invoiceCount: 0 }
    row.amountCents += item.amount_cents ?? 0
    row.invoiceCount += 1
    groups.set(key, row)
  }
  const ordinaryCount = invoices.length - specialVatCount
  const compositionParts = [
    ...(specialVatCount > 0 ? [`专票 ${specialVatCount} 张，可抵扣税额 ¥${(specialVatTaxCents / 100).toFixed(2)}`] : []),
    ...(ordinaryCount > 0 ? [`普票 ${ordinaryCount} 张`] : []),
  ]
  const details = [...groups.values()]; const totalAmountCents = details.reduce((sum, row) => sum + row.amountCents, 0)
  const summary = [
    `报销人：${actor.displayName}`,
    `报销总金额：¥${(totalAmountCents / 100).toFixed(2)}`,
    ...(invoices.length > 0 ? [`票据构成：共 ${invoices.length} 张（${compositionParts.join('；')}）`] : []),
    ...(attachmentCount > 0 ? [`配套附件：已附 ${attachmentCount} 份证明材料（行程单/付费截图等）`] : []),
    '',
    '分类明细：',
    ...details.map((row) => `${row.category}${row.groupLabel ? ` · ${row.groupLabel}` : ''}：¥${(row.amountCents / 100).toFixed(2)}，共 ${row.invoiceCount} 张发票`),
  ].join('\n')
  return { reimbursementPerson: actor.displayName, totalAmountCents, invoiceCount: invoices.length, summary, details }
}
