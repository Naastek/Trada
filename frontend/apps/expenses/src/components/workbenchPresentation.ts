import type { BatchSummary } from '../api/client'

export function batchLabel(batch: Pick<BatchSummary, 'id' | 'title'>) {
  const normalized = batch.title.trim().replace(/^报销批次\s+/, '')
  return normalized || `未命名批次（${batch.id.slice(0, 8)}）`
}
export function batchTimes(batch: BatchSummary) { return `创建 ${formatBatchTime(batch.created_at)}，更新 ${formatBatchTime(batch.updated_at)}` }
export function fileCountSummary(invoiceCount: number, attachmentCount = 0) { return attachmentCount ? `${invoiceCount} 张发票，${attachmentCount} 个其他附件` : `${invoiceCount} 张发票` }
export function batchFileSummary(batch: BatchSummary) { return fileCountSummary(batch.item_count, batch.attachment_count) }
function formatBatchTime(value: string) { const date = new Date(value); return Number.isNaN(date.getTime()) ? value || '-' : new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', hour12: false }).format(date) }
export function defaultBatchTitle(date = new Date()) { const pad = (value: number) => String(value).padStart(2, '0'); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}` }
export function formatAmount(cents?: number | null) { return cents == null ? '待补充' : new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(cents / 100) }

export function feishuSubmissionMessage(result: { instanceCode: string; duplicate: boolean; localAuditPending: boolean }, isRevision = false) {
  if (isRevision) return result.localAuditPending ? '原飞书审批已重新提交，工作台已清空；内部记录正在自动补齐，请稍后到“审批进展”查看。' : '已重新提交原飞书审批，工作台已清空。可在“审批进展”查看后续状态。'
  if (result.localAuditPending) return '飞书审批已提交，工作台已清空；内部记录正在自动补齐，请稍后到“审批进展”查看。'
  return result.duplicate ? '该笔报销已提交飞书，工作台已清空。可在“审批进展”查看状态。' : '已提交飞书审批，工作台已清空。可在“审批进展”查看后续状态。'
}
