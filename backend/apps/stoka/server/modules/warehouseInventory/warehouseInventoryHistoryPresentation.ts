export function dateTimeIso(value: unknown): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(String(value))
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString()
}

export function sourceLabel(source: string) {
  if (/^shipment:.+:undo$/.test(source)) return '船期撤销库存录入'
  if (source.startsWith('shipment:')) return '船期录入库存'
  if (source === 'manual_date_correction') return '库存有效日期更正'
  if (source === 'manual_alignment') return '手动对齐'
  if (source === 'alignment') return '表格对齐'
  if (source === 'manual') return '库存录入'
  return source
}
