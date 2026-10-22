import type { SealCaseRecord } from '../shared/types'

export const PENDING_CASE_TITLE = '未填写用印标题'
const PENDING_CASE_REASON = '未填写用印事由'
export const PENDING_CASE_INPUT = { title: PENDING_CASE_TITLE, sealReason: PENDING_CASE_REASON }

export function statusLabel(status: SealCaseRecord['status']) {
  if (status === 'archived') return '已归档'
  if (status === 'closed') return '已关闭'
  if (status === 'ready') return '待盖章'
  return '草稿'
}

function hasPendingCaseInfo(record: SealCaseRecord) {
  return record.title.trim() === PENDING_CASE_TITLE && record.sealReason.trim() === PENDING_CASE_REASON
}

export function caseFormText(record: SealCaseRecord) {
  if (hasPendingCaseInfo(record)) return ''

  const title = record.title.trim()
  const reason = record.sealReason.trim()

  if (!title) return reason
  if (!reason || reason === title || reason.startsWith(`${title}\n`)) return reason || title

  return `${title}\n${reason}`
}

export function titleFromReason(value: string) {
  const normalized = value.trim()
  const firstLine = normalized.split(/\r?\n/).find((line) => line.trim())?.trim()

  return firstLine?.slice(0, 60) || normalized.slice(0, 60)
}

export function caseInfoInputFromReason(typedReason: string) {
  const value = typedReason.trim()
  if (!value) return null

  return { title: titleFromReason(value), sealReason: value }
}
