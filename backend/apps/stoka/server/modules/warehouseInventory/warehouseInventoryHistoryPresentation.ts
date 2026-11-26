export function dateTimeIso(value: unknown): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(String(value))
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString()
}

export function sourceLabel(source: string) {
  if (/^shipment:.+:undo$/.test(source)) return '船期撤销库存录入'
  if (source.startsWith('shipment:')) return '船期录入库存'
  if (source === 'web_matrix') return '网页矩阵录入'
  if (source === 'web_matrix_absent') return '网页矩阵未包含此仓'
  if (source === 'feishu_sheets') return '历史飞书库存快照'
  if (source === 'feishu_sheets_absent') return '历史飞书未包含此仓'
  if (source === 'manual_date_correction') return '库存有效日期更正'
  if (source === 'manual_alignment') return '手动对齐'
  if (source === 'alignment') return '表格对齐'
  if (source === 'manual') return '库存录入'
  return source
}
