import { describe, expect, it } from 'vitest'
import { normalizeMeasureUnit, packageWeightPreview, specificationText } from './productSpecification'

describe('structured product specifications', () => {
  it.each([['500', 'g', 0.5], ['0.2', '吨', 200], ['16', 'KG', 16], ['20', 'L', null]])('converts %s %s explicitly', (quantity, unit, weightKg) => {
    expect(packageWeightPreview(quantity, unit)).toEqual({ weightKg, error: null })
  })
  it.each(['0', '-1', 'NaN', '1e3', '0.0001', '1000000000'])('rejects invalid quantity %s', (quantity) => {
    expect(packageWeightPreview(quantity, 'kg').error).toBeTruthy()
  })
  it('does not round sub-gram weights or overflowing tons', () => {
    expect(packageWeightPreview('0.5', 'g').error).toBeTruthy()
    expect(packageWeightPreview('1000000', '吨').error).toBeTruthy()
    expect(packageWeightPreview('2000000.001', 'kg').error).toBeTruthy()
  })
  it('normalizes aliases and formats without stripping integer zeros', () => {
    expect(normalizeMeasureUnit('ＫＧ')).toBe('kg')
    expect(normalizeMeasureUnit('克')).toBe('g')
    expect(specificationText('500.000', 'g', '瓶')).toBe('500 g/瓶')
    expect(specificationText('500', 'g', '瓶')).toBe('500 g/瓶')
  })
})
