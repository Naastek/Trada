import { describe, expect, it } from 'vitest'
import {
  parsePositiveQuantity,
  summarizeVehicleDeliveryQuantity,
  tonnageInputValue,
  tonnageStorageValue,
} from './draftQuantity'

describe('draftQuantity', () => {
  it('parses positive quantities without stripping negative signs', () => {
    expect(parsePositiveQuantity('1,800')).toBe(1800)
    expect(parsePositiveQuantity('28.8')).toBe(28.8)
    expect(parsePositiveQuantity('-5')).toBeNull()
    expect(parsePositiveQuantity('')).toBeNull()
  })

  it('strips and restores the ton suffix between input display and draft storage', () => {
    expect(tonnageInputValue('28.8吨')).toBe('28.8')
    expect(tonnageInputValue('')).toBe('')
    expect(tonnageStorageValue('28.8')).toBe('28.8吨')
    expect(tonnageStorageValue('30吨')).toBe('30吨')
    expect(tonnageStorageValue('')).toBe('')
  })

  it('summarizes delivery quantities strictly without falling back to pickup quantities', () => {
    expect(
      summarizeVehicleDeliveryQuantity([
        { deliveryQuantity: '1000' },
        { deliveryQuantity: '800' },
      ]),
    ).toBe('1,800 件')
    expect(
      summarizeVehicleDeliveryQuantity([
        { deliveryQuantity: '1000' },
        { deliveryQuantity: '' },
      ]),
    ).toBe('送货件数未填全')
    expect(
      summarizeVehicleDeliveryQuantity([
        { deliveryQuantity: '' },
      ]),
    ).toBe('件数未填')
  })
})
