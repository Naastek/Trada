import type { CheckField, CheckStatus, Material, Observation, SupplementalCheck, Task } from './api'

const fieldLabels: Record<CheckField, string> = { bill: '提运单号', date: '生产日期', batch: '批次号', seals: '铅封号', driverName: '司机姓名', driverPhone: '司机电话', vehiclePlate: '车牌号' }
const statusLabels: Record<CheckStatus, string> = { consistent: '一致', conflict: '不一致', missing: '缺少证据', unlinked: '待关联', failed: '处理失败' }
const priority: CheckStatus[] = ['failed', 'conflict', 'missing', 'unlinked', 'consistent']
const fields: CheckField[] = ['bill', 'batch', 'date', 'seals']
const driverFields = new Set<CheckField>(['driverName', 'driverPhone', 'vehiclePlate'])

export type AttachmentField = {
  observation?: Observation
  value?: string
  fieldLabel: string
  relationships: string[]
  batches: string[]
  status: string
}
export function attachmentFields(task: Task, material: Material): AttachmentField[] {
  const codes = new Map(task.materials.map((file, index) => [file.id, `A${String(index + 1).padStart(2, '0')}`]))
  const replaced = task.materials.some((file) => file.supersedes === material.id)
  const state = material.ignoredReason ? '不参与核对' : replaced ? '已被替换' : material.status === 'processing' ? '识别中' : material.status === 'failed' ? '处理失败' : undefined
  const sourceRelations = (checks: Array<{ sources: Array<{ fileId: string; label: string }> }>) => [...new Set(checks.flatMap((check) => check.sources.filter((source) => source.fileId !== material.id).map((source) => `${codes.get(source.fileId) ?? '未知附件'} · ${source.label}`)))]
  const supplemental = (field?: CheckField) => field ? (task.driverChecks ?? []).filter((check) => check.field === field && check.sources.some((source) => source.fileId === material.id)) : []
  if (material.kind === 'driver') return [...(material.supplementalFields?.length ? material.supplementalFields : material.textContent ? [] : [{ label: '司机信息', value: '未提供' }]), ...(material.textContent ? [{ label: '文字原文', value: material.textContent }] : [])].map((field) => {
    const checks = state ? [] : supplemental(field.field)
    return { fieldLabel: field.label, relationships: checks.length ? sourceRelations(checks) : ['本次配送'], batches: [], status: state ?? (checks.length ? statusLabels[priority.find((status) => checks.some((check) => check.status === status))!] : '仅供查看'), value: field.value }
  })
  const observations = [...material.observations, ...(material.driverObservations ?? []), ...material.rows.flatMap((row) => fields.flatMap((field) => row[field] ? [row[field]!] : []))].filter((observation, index, all) => all.findIndex((item) => item.evidence.fileId === observation.evidence.fileId && item.evidence.id === observation.evidence.id) === index)
  return (observations.length ? observations : [undefined]).map((observation) => {
    const checks: Array<{ status: CheckStatus; sources: Array<{ fileId: string; label: string }>; batchId?: string }> = state || !observation ? [] : driverFields.has(observation.field)
      ? (task.driverChecks ?? []).filter((check: SupplementalCheck) => check.field === observation.field && check.sources.some((source) => source.fileId === material.id && source.evidence?.id === observation.evidence.id))
      : task.checks.filter((check) => check.field === observation.field && check.sources.some((source) => source.fileId === material.id && source.evidence.id === observation.evidence.id))
    const status = state ?? (checks.length ? statusLabels[priority.find((status) => checks.some((check) => check.status === status))!] : observation ? '待关联' : material.textContent ? '未识别资料类型' : '未提取核心字段')
    const relationships = sourceRelations(checks)
    const batches = [...new Set(checks.flatMap((check) => check.batchId ? [task.batches.find((batch) => batch.id === check.batchId)?.number] : []).filter((number): number is string => Boolean(number)))]
    return { observation, fieldLabel: observation ? fieldLabels[observation.field] : material.textContent ? '文字信息' : '—', value: observation ? undefined : material.textContent, relationships, batches, status }
  })
}
