import { HttpError } from './httpError.js'

export const fieldKinds = ['title', 'company', 'contact', 'productionDate', 'expiry', 'storage', 'notes', 'manufacturer', 'custom'] as const
export type FieldKind = typeof fieldKinds[number]
export interface LabelField { id: string; kind: FieldKind; label: string; value: string; defaultValue: string; sourceId?: string; sourceVersion?: number; defaultSourceId?: string; defaultSourceVersion?: number }
export interface LabelLayout { width: number; height: number; scale: number; gap: number; margin: number; copies: number; fillPage: boolean; landscape: boolean; columns?: number; rows?: number; border?: 'solid' | 'dashed' | 'dotted' | 'double' | 'none'; rounded?: boolean; cropMarks?: boolean }
export interface LabelExpiry { mode: 'duration' | 'date'; amount: number; unit: 'days' | 'months' | 'years'; date: string }
export interface AdditionalLabel { id: string; fields: LabelField[]; expiry: LabelExpiry }
export interface LabelTemplate { fields: LabelField[]; layout: LabelLayout; expiry: LabelExpiry; contentMode?: 'same' | 'different'; additionalLabels?: AdditionalLabel[] }

function record(input: unknown, message: string): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, message)
  return input as Record<string, unknown>
}
function keys(input: Record<string, unknown>, allowed: string[], message: string) {
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new HttpError(400, message)
}
function string(input: unknown, min: number, max: number, message: string): string {
  if (typeof input !== 'string' || input.length < min || input.length > max || (min > 0 && !input.trim())) throw new HttpError(400, message)
  return input
}
function number(input: unknown, min: number, max: number, message: string, integer = false): number {
  if (typeof input !== 'number' || !Number.isFinite(input) || input < min || input > max || (integer && !Number.isInteger(input))) throw new HttpError(400, message)
  return input
}
function bool(input: unknown, message: string): boolean {
  if (typeof input !== 'boolean') throw new HttpError(400, message)
  return input
}
function validDate(input: unknown, message = '有效期日期无效') {
  const date = string(input, 10, 10, message)
  const parsed = new Date(`${date}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) throw new HttpError(400, message)
  return date
}

function parseFields(input: unknown): LabelField[] {
  if (!Array.isArray(input) || input.length > 40) throw new HttpError(400, '标签元素不能超过 40 个')
  const ids = new Set<string>()
  const builtInKinds = new Set<string>()
  return input.map((inputField) => {
    const field = record(inputField, '标签元素格式无效')
    keys(field, ['id', 'kind', 'label', 'value', 'defaultValue', 'sourceId', 'sourceVersion', 'defaultSourceId', 'defaultSourceVersion'], '标签元素包含未知内容')
    const id = string(field.id, 1, 80, '标签元素标识无效')
    if (ids.has(id)) throw new HttpError(400, '标签元素标识重复')
    ids.add(id)
    if (!fieldKinds.includes(field.kind as FieldKind)) throw new HttpError(400, '标签元素类型无效')
    if (field.kind !== 'custom') {
      if (builtInKinds.has(field.kind as string)) throw new HttpError(400, '同类标签元素只能添加一个')
      builtInKinds.add(field.kind as string)
    }
    const result: LabelField = {
      id, kind: field.kind as FieldKind,
      label: string(field.label, 1, 80, '标签元素名称无效'),
      value: string(field.value, 0, 2000, '标签内容不能超过 2000 字'),
      defaultValue: string(field.defaultValue, 0, 2000, '标签默认内容不能超过 2000 字'),
    }
    if (field.sourceId !== undefined || field.sourceVersion !== undefined) {
      result.sourceId = string(field.sourceId, 1, 100, 'Folio 资料标识无效')
      result.sourceVersion = number(field.sourceVersion, 1, 2_147_483_647, 'Folio 资料版本无效', true)
      if (!['company', 'contact', 'manufacturer'].includes(result.kind)) throw new HttpError(400, '该元素不能引用 Folio 资料')
    }
    if (field.defaultSourceId !== undefined || field.defaultSourceVersion !== undefined) {
      result.defaultSourceId = string(field.defaultSourceId, 1, 100, 'Folio 默认资料标识无效')
      result.defaultSourceVersion = number(field.defaultSourceVersion, 1, 2_147_483_647, 'Folio 默认资料版本无效', true)
      if (!['company', 'contact', 'manufacturer'].includes(result.kind)) throw new HttpError(400, '该元素不能引用 Folio 资料')
    }
    if (result.kind === 'productionDate') {
      if (result.value) validDate(result.value, '生产日期无效')
      if (result.defaultValue) validDate(result.defaultValue, '生产日期默认值无效')
    }
    return result
  })
}

function parseExpiry(input: unknown, fields: LabelField[]): LabelExpiry {
  const expiry = record(input, '有效期设置无效')
  keys(expiry, ['mode', 'amount', 'unit', 'date'], '有效期设置包含未知内容')
  if (expiry.mode !== 'duration' && expiry.mode !== 'date') throw new HttpError(400, '有效期填写方式无效')
  if (expiry.unit !== 'days' && expiry.unit !== 'months' && expiry.unit !== 'years') throw new HttpError(400, '保质期单位无效')
  const productionDate = fields.find((field) => field.kind === 'productionDate')?.value
  const expiryDate = expiry.mode === 'duration' && expiry.date === '' ? '' : validDate(expiry.date)
  if (expiry.mode === 'date' && productionDate && expiryDate < productionDate) throw new HttpError(400, '到期日期不能早于生产日期')
  return { mode: expiry.mode, amount: number(expiry.amount, 1, 36500, '保质期须为 1 到 36500 的整数', true), unit: expiry.unit, date: expiryDate }
}

function parseAdditionalLabels(input: unknown): AdditionalLabel[] {
  if (!Array.isArray(input) || input.length > 49) throw new HttpError(400, '附加标签不能超过 49 个')
  const ids = new Set<string>()
  return input.map((inputLabel) => {
    const label = record(inputLabel, '附加标签格式无效')
    keys(label, ['id', 'fields', 'expiry'], '附加标签包含未知内容')
    const id = string(label.id, 1, 80, '附加标签标识无效')
    if (ids.has(id)) throw new HttpError(400, '附加标签标识重复')
    ids.add(id)
    const fields = parseFields(label.fields)
    return { id, fields, expiry: parseExpiry(label.expiry, fields) }
  })
}

export function parseTemplate(input: unknown): LabelTemplate {
  const template = record(input, '标签模板格式无效')
  keys(template, ['fields', 'layout', 'expiry', 'contentMode', 'additionalLabels'], '标签模板包含未知内容')
  const fields = parseFields(template.fields)
  const layout = record(template.layout, '标签版式无效')
  keys(layout, ['width', 'height', 'scale', 'gap', 'margin', 'copies', 'fillPage', 'landscape', 'columns', 'rows', 'border', 'rounded', 'cropMarks'], '标签版式包含未知内容')
  const parsedLayout: LabelLayout = {
    width: number(layout.width, 20, 250, '标签宽度须为 20 到 250 毫米'),
    height: number(layout.height, 20, 250, '标签高度须为 20 到 250 毫米'),
    scale: number(layout.scale, 25, 200, '缩放比例须为 25% 到 200%'),
    gap: number(layout.gap, 0, 20, '标签间距须为 0 到 20 毫米'),
    margin: number(layout.margin, 0, 30, '纸张留白须为 0 到 30 毫米'),
    copies: number(layout.copies, 1, 500, '标签份数须为 1 到 500', true),
    fillPage: bool(layout.fillPage, '密铺设置无效'),
    landscape: bool(layout.landscape, '纸张方向无效'),
  }
  if ((layout.columns === undefined) !== (layout.rows === undefined)) throw new HttpError(400, '网格列数和行数须同时填写')
  if (layout.columns !== undefined && layout.rows !== undefined) {
    parsedLayout.columns = number(layout.columns, 1, 10, '网格列数须为 1 到 10 的整数', true)
    parsedLayout.rows = number(layout.rows, 1, 10, '网格行数须为 1 到 10 的整数', true)
    const paperWidth = parsedLayout.landscape ? 297 : 210
    const paperHeight = parsedLayout.landscape ? 210 : 297
    const cellWidth = (paperWidth - 2 * parsedLayout.margin - (parsedLayout.columns - 1) * parsedLayout.gap) / parsedLayout.columns
    const cellHeight = (paperHeight - 2 * parsedLayout.margin - (parsedLayout.rows - 1) * parsedLayout.gap) / parsedLayout.rows
    if (cellWidth < 20 || cellHeight < 20) throw new HttpError(400, '网格单元格宽高均须至少 20 毫米')
  }
  if (layout.border !== undefined) {
    if (layout.border !== 'solid' && layout.border !== 'dashed' && layout.border !== 'dotted' && layout.border !== 'double' && layout.border !== 'none') throw new HttpError(400, '标签边框样式无效')
    parsedLayout.border = layout.border
  }
  if (layout.rounded !== undefined) parsedLayout.rounded = bool(layout.rounded, '圆角设置无效')
  if (layout.cropMarks !== undefined) parsedLayout.cropMarks = bool(layout.cropMarks, '裁切标记设置无效')
  if (parsedLayout.cropMarks && (parsedLayout.gap < 3 || parsedLayout.margin < 3)) throw new HttpError(400, '显示裁切标记时，标签间距和四边留白均须至少 3 毫米')
  const result: LabelTemplate = {
    fields,
    layout: parsedLayout,
    expiry: parseExpiry(template.expiry, fields),
  }
  if (template.contentMode !== undefined) {
    if (template.contentMode !== 'same' && template.contentMode !== 'different') throw new HttpError(400, '标签内容模式无效')
    result.contentMode = template.contentMode
  }
  if (template.additionalLabels !== undefined) result.additionalLabels = parseAdditionalLabels(template.additionalLabels)
  return result
}
