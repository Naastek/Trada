import { badRequest } from './errors.js'
import { toFixedTon, toNumber } from './numbers.js'

type ProductBoxRow = {
  id: string
  box_conversion_rate: string | number
}

export function positiveTon(value: unknown, label: string): number {
  const parsed = toNumber(value)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    badRequest(`${label}必须大于 0`)
  }
  return parsed
}

export function nonNegativePercent(value: unknown, fallback: number, label: string): number {
  const parsed = value === undefined || value === null || value === '' ? fallback : Number(value)
  if (!Number.isFinite(parsed) || parsed < 0) {
    badRequest(`${label}不能小于 0`)
  }
  return parsed
}

export function tonToBoxQty(qtyTon: number, product: ProductBoxRow, label: string): number {
  const conversionRate = Number(product.box_conversion_rate)
  if (!Number.isFinite(conversionRate) || conversionRate <= 0) {
    badRequest('产品箱规换算率未配置')
  }
  const boxes = qtyTon * conversionRate
  const rounded = Math.round(boxes)
  if (Math.abs(boxes - rounded) > 1e-6) {
    badRequest(`${label}必须符合整箱，不能出现小数箱`)
  }
  return rounded
}

export function boxQtyToTon(boxQty: number, product: ProductBoxRow): number {
  const conversionRate = Number(product.box_conversion_rate)
  if (!Number.isFinite(conversionRate) || conversionRate <= 0) {
    badRequest('产品箱规换算率未配置')
  }
  return Number(toFixedTon(boxQty / conversionRate))
}

export function ceilBufferedBoxes(splitBoxQty: number, planningBufferPct: number): number {
  return Math.ceil((splitBoxQty * planningBufferPct) / 100 - 1e-9)
}

export function tonMillis(qtyTon: number): number {
  return Math.round(qtyTon * 1000)
}
