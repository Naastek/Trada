import { describe, expect, it } from 'vitest'
import { cropMarkPath, contentDateError, expiryDate, labelContents, makeTemplate, pagePlan, templatePlan } from './model'

describe('calendar expiry', () => {
  it('clamps month and leap-year anniversaries without timezone shifts', () => {
    expect(expiryDate('2024-01-31', { mode: 'duration', amount: 1, unit: 'months', date: '' })).toBe('2024-02-29')
    expect(expiryDate('2024-02-29', { mode: 'duration', amount: 1, unit: 'years', date: '' })).toBe('2025-02-28')
    expect(expiryDate('2026-12-31', { mode: 'duration', amount: 1, unit: 'days', date: '' })).toBe('2027-01-01')
  })

  it('keeps missing and invalid production dates unknown', () => {
    const expiry = makeTemplate().expiry
    expect(expiryDate('', expiry)).toBe('')
    expect(expiryDate('2026-02-30', expiry)).toBe('')
    expect(expiryDate('', { ...expiry, mode: 'date', date: '2026-09-23' })).toBe('2026-09-23')
  })
})

describe('sample content modes', () => {
  it('defaults to independently printed samples and keeps additional records out of same-content output', () => {
    const template = makeTemplate()
    template.fields[0] = { ...template.fields[0], value: '样品 A' }
    template.additionalLabels = [{ id: 'sample-b', fields: template.fields.map((field) => ({ ...field, value: field.kind === 'title' ? '样品 B' : field.value })), expiry: { ...template.expiry } }]

    expect(template.contentMode).toBe('different')
    expect(labelContents(template).map((content) => content.fields[0]?.value)).toEqual(['样品 A', '样品 B'])
    expect(templatePlan(template)).toMatchObject({ columns: 2, rows: 4, total: 2, pages: 1 })

    template.contentMode = 'same'
    expect(labelContents(template).map((content) => content.fields[0]?.value)).toEqual(['样品 A'])
    expect(templatePlan(template)).toMatchObject({ columns: 2, rows: 4, total: 8, pages: 1 })
  })

  it('validates dates for every independently printed sample', () => {
    const template = makeTemplate()
    const invalidSecond = {
      id: 'invalid-second',
      fields: template.fields.map((field) => field.kind === 'productionDate' ? { ...field, value: '2026-02-30' } : { ...field }),
      expiry: { ...template.expiry },
    }

    expect(contentDateError(template)).toBe('')
    expect(contentDateError(invalidSecond)).toBe('请填写有效的生产日期。')
  })
})

describe('physical A4 layout', () => {
  it('uses the explicit default grid and makes scale change type only', () => {
    const layout = makeTemplate().layout
    expect(layout).toMatchObject({ columns: 2, rows: 4, border: 'solid' })
    expect(pagePlan(layout)).toMatchObject({ cardWidth: 93.5, cardHeight: 67, columns: 2, rows: 4, total: 8, pages: 1 })
    expect(pagePlan({ ...layout, scale: 50 })).toMatchObject({ cardWidth: 93.5, cardHeight: 67, columns: 2, rows: 4 })
  })

  it('retains legacy dimension-driven plans and rejects impossible grids or nonfinite layouts', () => {
    const layout = makeTemplate().layout
    const legacy = { ...layout, gap: 0, cropMarks: undefined, columns: undefined, rows: undefined }
    expect(pagePlan({ ...legacy, scale: 50 })).toMatchObject({ cardWidth: 45, cardHeight: 30, columns: 4, rows: 9 })
    expect(pagePlan({ ...layout, columns: 2, rows: undefined }).valid).toBe(false)
    expect(pagePlan({ ...layout, columns: 10, rows: 10, gap: 20, margin: 30 }).valid).toBe(false)
    expect(pagePlan({ ...layout, copies: Number.NaN }).valid).toBe(false)
    expect(pagePlan({ ...layout, landscape: true })).toMatchObject({ paperWidth: 297, paperHeight: 210 })
  })
})


describe('cutting layout', () => {
  it('keeps a physical 3 mm gutter independent of text scale and fills exactly one A4 usable area', () => {
    const layout = makeTemplate().layout
    const plan = pagePlan(layout)
    expect(layout).toMatchObject({ gap: 3, cropMarks: true })
    expect(plan.cardWidth * plan.columns + (plan.columns - 1) * layout.gap + 2 * layout.margin).toBe(210)
    expect(plan.cardHeight * plan.rows + (plan.rows - 1) * layout.gap + 2 * layout.margin).toBe(297)
    expect(pagePlan({ ...layout, scale: 50 }).cardWidth).toBe(plan.cardWidth)
    expect(pagePlan({ ...layout, gap: 2 })).toMatchObject({ valid: false, previewValid: true, columns: 2, rows: 4 })
    expect(pagePlan({ ...layout, margin: 2 }).valid).toBe(false)
    expect(pagePlan({ ...layout, gap: 0, cropMarks: undefined }).valid).toBe(true)
  })
  it('marks only occupied cells and stays within page margins and gutters', () => {
    const layout = makeTemplate().layout
    const plan = pagePlan(layout)
    const path = cropMarkPath(plan, layout, 2)
    expect((path.match(/M /g) ?? []).length).toBe(16)
    expect(path).toContain('M 9.6 10 h -1')
    expect(path).toContain('M 106.1 10 h -1')
    expect(cropMarkPath(plan, { ...layout, cropMarks: false }, 2)).toBe('')
  })
})
