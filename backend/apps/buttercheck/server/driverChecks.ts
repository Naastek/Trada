import {normalizeDriverField as normalize} from './supplementalText.js'
import type { DriverField, Material, SupplementalCheck } from './types.js'

const fields: Array<{ field: DriverField; label: string; textLabel: string }> = [
  { field: 'driverName', label: '司机姓名', textLabel: '司机' },
  { field: 'driverPhone', label: '司机电话', textLabel: '电话' },
  { field: 'vehiclePlate', label: '车牌号', textLabel: '车牌号' },
]

export function compareDriverInformation(materials: Material[]): SupplementalCheck[] {
  const documents = materials.filter((material) => material.kind === 'delivery' && material.status === 'ready')
  const texts = materials.filter((material) => material.kind === 'driver' && material.status === 'ready')
  if (!texts.length && !documents.some((material) => material.driverObservations?.length)) return []
  return fields.map(({ field, label, textLabel }) => {
    const documentSources = documents.flatMap((material) => (material.driverObservations ?? []).filter((observation) => observation.field === field).map((observation) => ({ fileId: material.id, label: '送货单', raw: observation.raw, value: normalize(field, observation.value), evidence: observation.evidence })))
    const textSources = texts.flatMap((material) => (material.supplementalFields ?? []).filter((item) => (item.field === field || (!item.field && item.label === textLabel))).map((item) => ({ fileId: material.id, label: '司机信息 · 文字原文', raw: item.value, value: normalize(field, item.value) })))
    const sources = [...documentSources, ...textSources]
    const missing = !documentSources.length || !textSources.length || sources.some((source) => !source.value) || documentSources.some((source) => !source.evidence.imageUrl)
    const status = missing ? 'missing' : new Set(sources.map((source) => source.value)).size === 1 ? 'consistent' : 'conflict'
    return { id: `delivery:${field}`, field, label, status, message: status === 'consistent' ? '送货单与司机文字信息一致' : status === 'conflict' ? '送货单与司机文字信息不一致' : '缺少送货单或司机文字信息中的对应字段', sources }
  })
}
