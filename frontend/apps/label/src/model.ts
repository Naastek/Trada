export type Kind = 'title' | 'company' | 'contact' | 'productionDate' | 'expiry' | 'storage' | 'notes' | 'manufacturer' | 'custom'
export interface LabelField { id: string; kind: Kind; label: string; value: string; defaultValue: string; sourceId?: string; sourceVersion?: number; defaultSourceId?: string; defaultSourceVersion?: number }
export interface Layout { width: number; height: number; scale: number; gap: number; margin: number; copies: number; fillPage: boolean; landscape: boolean; columns?: number; rows?: number; border?: 'solid' | 'dashed' | 'dotted' | 'double' | 'none'; rounded?: boolean; cropMarks?: boolean }
export interface LabelContent { fields: LabelField[]; expiry: { mode: 'duration' | 'date'; amount: number; unit: 'days' | 'months' | 'years'; date: string } }
export interface Template extends LabelContent { layout: Layout; contentMode?: 'same' | 'different'; additionalLabels?: (LabelContent & { id: string })[] }
export interface Catalog { entities: { id: string; version: number; code?: string | null; name: string; usage: string[]; roles?: string[]; supplierSubtypes?: string[] }[]; contacts: { id: string; version: number; name: string; phone: string; role?: string; entityId: string; entityVersion: number }[] }
export const kindNames: Record<Kind, string> = { title: '样品名称', company: '公司', contact: '联系人', productionDate: '生产日期', expiry: '有效期', storage: '储存方式', notes: '备注', manufacturer: '生产商', custom: '自定义输入框' }
export function makeField(kind: Kind): LabelField { return { id: crypto.randomUUID(), kind, label: kind === 'custom' ? '自定义' : kindNames[kind], value: kind === 'title' ? '样品' : '', defaultValue: kind === 'title' ? '样品' : '' } }
export function makeTemplate(): Template { return { fields: (Object.keys(kindNames) as Kind[]).filter(k => k !== 'custom').map(makeField), layout: { width: 90, height: 60, scale: 100, gap: 3, margin: 10, copies: 1, fillPage: true, landscape: false, columns: 2, rows: 4, border: 'solid', rounded: false, cropMarks: true }, contentMode: 'different', additionalLabels: [], expiry: { mode: 'duration', amount: 12, unit: 'months', date: '' } } }
export function validDate(value: string) { return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value }
// Civil calendar arithmetic: clamp month/year anniversaries to the last day.
export function expiryDate(production: string, expiry: Template['expiry']): string {
  if (expiry.mode === 'date') return validDate(expiry.date) ? expiry.date : ''
  if (!validDate(production) || !Number.isInteger(expiry.amount) || expiry.amount < 1 || expiry.amount > 36500) return ''
  const date = new Date(`${production}T00:00:00Z`)
  if (expiry.unit === 'days') date.setUTCDate(date.getUTCDate() + expiry.amount)
  else { const day = date.getUTCDate(); date.setUTCDate(1); date.setUTCMonth(date.getUTCMonth() + expiry.amount * (expiry.unit === 'years' ? 12 : 1)); const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate(); date.setUTCDate(Math.min(day, last)) }
  return date.getUTCFullYear() > 9999 ? '' : date.toISOString().slice(0, 10)
}
export function fieldText(field: LabelField, template: LabelContent) {
  if (field.kind !== 'expiry') return field.value
  const expiry = template.expiry
  if (expiry.mode === 'date') return expiryDate('', expiry)
  const date = expiryDate(template.fields.find(f => f.kind === 'productionDate')?.value ?? '', expiry)
  return `${expiry.amount} ${ {days: '天', months: '个月', years: '年'}[expiry.unit]}${date ? `（至 ${date}）` : ''}`
}
export function labelContents(template: Template): LabelContent[] {
  return template.contentMode === 'different' ? [template, ...(template.additionalLabels ?? [])] : [template]
}
export function contentDateError(content: LabelContent) {
  const production = content.fields.find(f => f.kind === 'productionDate')?.value ?? ''
  if (production && !validDate(production)) return '请填写有效的生产日期。'
  if (content.fields.some(f => f.kind === 'expiry') && (content.expiry.mode === 'date'
    ? !validDate(content.expiry.date) || Boolean(production && content.expiry.date < production)
    : !Number.isInteger(content.expiry.amount) || content.expiry.amount < 1 || content.expiry.amount > 36500)) {
    return '请检查有效期：到期日期不得早于生产日期，保质期须为 1–36500 的整数。'
  }
  return ''
}
export function pagePlan(layout: Layout, contentCount?: number) {
  const { width, height, scale, gap, margin, copies } = layout
  const paperWidth = layout.landscape ? 297 : 210, paperHeight = layout.landscape ? 210 : 297
  const hasGrid = layout.columns !== undefined || layout.rows !== undefined
  const validGrid = !hasGrid || [layout.columns, layout.rows].every(n => Number.isInteger(n) && n! >= 1 && n! <= 10)
  const valid = validGrid && [width,height,scale,gap,margin,copies].every(Number.isFinite) && width >= 20 && width <= 250 && height >= 20 && height <= 250 && scale >= 25 && scale <= 200 && gap >= 0 && gap <= 20 && margin >= 0 && margin <= 30 && Number.isInteger(copies) && copies >= 1 && copies <= 500
  const columns = valid ? hasGrid ? layout.columns! : Math.floor((paperWidth - 2 * margin + gap + 1e-8) / (width * scale / 100 + gap)) : 0
  const rows = valid ? hasGrid ? layout.rows! : Math.floor((paperHeight - 2 * margin + gap + 1e-8) / (height * scale / 100 + gap)) : 0
  const cardWidth = hasGrid ? (paperWidth - 2 * margin - (columns - 1) * gap) / columns : width * scale / 100
  const cardHeight = hasGrid ? (paperHeight - 2 * margin - (rows - 1) * gap) / rows : height * scale / 100
  const capacity = columns * rows
  const total = capacity > 0 ? contentCount ?? (layout.fillPage ? capacity : copies) : 0
  const previewValid = valid && capacity > 0 && cardWidth >= 20 && cardHeight >= 20
  return { previewValid, valid: previewValid && (!layout.cropMarks || (gap >= 3 && margin >= 3)), paperWidth, paperHeight, cardWidth, cardHeight, columns, rows, capacity, total, pages: capacity > 0 ? Math.ceil(total / capacity) : 0 }
}
export function templatePlan(template: Template) {
  return pagePlan(template.layout, template.contentMode === 'different' ? labelContents(template).length : undefined)
}

// Marks sit outside the trim rectangle; 3 mm gutters keep adjacent marks separate.
export function cropMarkPath(plan: ReturnType<typeof pagePlan>, layout: Layout, count: number) {
  if (!layout.cropMarks || !plan.valid) return ''
  return Array.from({ length: count }, (_, index) => {
    const left = layout.margin + (index % plan.columns) * (plan.cardWidth + layout.gap)
    const top = layout.margin + Math.floor(index / plan.columns) * (plan.cardHeight + layout.gap)
    return [[left, top, -1, -1], [left + plan.cardWidth, top, 1, -1], [left, top + plan.cardHeight, -1, 1], [left + plan.cardWidth, top + plan.cardHeight, 1, 1]].map(([x,y,dx,dy]) =>
      `M ${x + dx * 0.4} ${y} h ${dx} M ${x} ${y + dy * 0.4} v ${dy}`
    ).join(' ')
  }).join(' ')
}
