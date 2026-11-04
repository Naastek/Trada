import type { ExpensesActor } from './auth.js'
import type { BatchItemForExport } from './repository.js'
import { exportRows } from './createApp.js'
import { text } from './feishuDefinitionModel.js'

export function previewFromItems(items: BatchItemForExport[], actor: ExpensesActor) {
  const invoices = exportRows(items); const groups = new Map<string, { category: string; amountCents: number; invoiceCount: number }>()
  for (const item of invoices) { const category = text(item.classification_category); const current = groups.get(category) ?? { category, amountCents: 0, invoiceCount: 0 }; current.amountCents += item.amount_cents ?? 0; current.invoiceCount += 1; groups.set(category, current) }
  const details = [...groups.values()]; const totalAmountCents = details.reduce((sum, row) => sum + row.amountCents, 0)
  const summary = [`报销人：${actor.displayName}`, `报销总金额：¥${(totalAmountCents / 100).toFixed(2)}`, '', '分类明细：', ...details.map((row) => `${row.category}：¥${(row.amountCents / 100).toFixed(2)}，共 ${row.invoiceCount} 张发票`)].join('\n')
  return { reimbursementPerson: actor.displayName, totalAmountCents, invoiceCount: invoices.length, summary, details }
}
