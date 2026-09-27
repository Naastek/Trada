export type Kind = 'title' | 'company' | 'contact' | 'productionDate' | 'expiry' | 'storage' | 'notes' | 'manufacturer' | 'custom'
export interface LabelField { id: string; kind: Kind; label: string; value: string; defaultValue: string; sourceId?: string; sourceVersion?: number; defaultSourceId?: string; defaultSourceVersion?: number }
export interface Layout { width: number; height: number; scale: number; gap: number; margin: number; copies: number; fillPage: boolean; landscape: boolean }
export interface Template { fields: LabelField[]; layout: Layout; expiry: { mode: 'duration' | 'date'; amount: number; unit: 'days' | 'months' | 'years'; date: string } }
export interface Catalog { entities: { id: string; version: number; name: string; usage: string[] }[]; contacts: { id: string; version: number; name: string; phone: string; entityId: string; entityVersion: number }[] }
export const kindNames: Record<Kind, string> = { title: '标题', company: '公司', contact: '联系人', productionDate: '生产日期', expiry: '有效期', storage: '储存方式', notes: '备注', manufacturer: '生产商', custom: '自定义输入框' }
export function makeField(kind: Kind): LabelField { return { id: crypto.randomUUID(), kind, label: kind === 'custom' ? '自定义' : kindNames[kind], value: kind === 'title' ? '样品' : '', defaultValue: kind === 'title' ? '样品' : '' } }
export function makeTemplate(): Template { return { fields: (Object.keys(kindNames) as Kind[]).filter(k => k !== 'custom').map(makeField), layout: { width: 90, height: 60, scale: 100, gap: 0, margin: 10, copies: 1, fillPage: true, landscape: false }, expiry: { mode: 'duration', amount: 12, unit: 'months', date: '' } } }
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
export function fieldText(field: LabelField, template: Template) {
  if (field.kind !== 'expiry') return field.value
  const expiry = template.expiry
  if (expiry.mode === 'date') return expiryDate('', expiry)
  const date = expiryDate(template.fields.find(f => f.kind === 'productionDate')?.value ?? '', expiry)
  return `${expiry.amount} ${ {days: '天', months: '个月', years: '年'}[expiry.unit]}${date ? `（至 ${date}）` : ''}`
}
export function pagePlan(layout: Layout) {
  const { width, height, scale, gap, margin, copies } = layout
  const paperWidth = layout.landscape ? 297 : 210, paperHeight = layout.landscape ? 210 : 297
  const valid = [width,height,scale,gap,margin,copies].every(Number.isFinite) && width >= 20 && width <= 250 && height >= 20 && height <= 250 && scale >= 25 && scale <= 200 && gap >= 0 && gap <= 20 && margin >= 0 && margin <= 30 && Number.isInteger(copies) && copies >= 1 && copies <= 500
  const cardWidth = width * scale / 100, cardHeight = height * scale / 100
  const columns = valid ? Math.floor((paperWidth - 2 * margin + gap + 1e-8) / (cardWidth + gap)) : 0
  const rows = valid ? Math.floor((paperHeight - 2 * margin + gap + 1e-8) / (cardHeight + gap)) : 0
  const capacity = columns * rows
  const total = capacity > 0 ? layout.fillPage ? capacity : copies : 0
  return { valid: valid && capacity > 0, paperWidth, paperHeight, cardWidth, cardHeight, columns, rows, capacity, total, pages: capacity > 0 ? Math.ceil(total / capacity) : 0 }
}
