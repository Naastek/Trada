import { describe, expect, it } from 'vitest'
import { expiryDate, makeTemplate, pagePlan } from './model'
describe('calendar expiry', () => {
  it('clamps month and leap-year anniversaries without timezone shifts', () => {
    expect(expiryDate('2024-01-31', {mode:'duration',amount:1,unit:'months',date:''})).toBe('2024-02-29')
    expect(expiryDate('2024-02-29', {mode:'duration',amount:1,unit:'years',date:''})).toBe('2025-02-28')
    expect(expiryDate('2026-12-31', {mode:'duration',amount:1,unit:'days',date:''})).toBe('2027-01-01')
  })
  it('keeps missing and invalid production dates unknown', () => {
    const expiry = makeTemplate().expiry
    expect(expiryDate('', expiry)).toBe('')
    expect(expiryDate('2026-02-30', expiry)).toBe('')
    expect(expiryDate('', {...expiry,mode:'date',date:'2026-09-23'})).toBe('2026-09-23')
  })
})
describe('physical A4 layout', () => {
  it('packs full sheets and splits requested copies without blank trailing pages', () => {
    const t=makeTemplate()
    expect(pagePlan(t.layout)).toMatchObject({columns:2,rows:4,total:8,pages:1})
    expect(pagePlan({...t.layout,fillPage:false,copies:17})).toMatchObject({total:17,pages:3})
    expect(pagePlan({...t.layout,fillPage:false,copies:16}).pages).toBe(2)
  })
  it('applies real scale and rejects impossible or nonfinite layouts', () => {
    const l=makeTemplate().layout
    expect(pagePlan({...l,scale:50})).toMatchObject({cardWidth:45,cardHeight:30,columns:4,rows:9})
    expect(pagePlan({...l,width:250}).valid).toBe(false)
    expect(pagePlan({...l,copies:NaN}).valid).toBe(false)
    expect(pagePlan({...l,gap:-1}).valid).toBe(false)
    expect(pagePlan({...l,landscape:true})).toMatchObject({paperWidth:297,paperHeight:210})
  })
})
