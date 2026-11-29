import { formatDecimal } from '@trada/ui/format'

export function parsePositiveQuantity(raw: string | undefined): number | null {
  const cleaned = String(raw ?? '').replaceAll(',', '').trim()
  if (!cleaned) return null
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null
  const parsed = Number(cleaned)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

export function tonnageInputValue(raw: string | undefined): string {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  return text.replace(/吨$/u, '').trim()
}

export function tonnageStorageValue(input: string): string {
  const cleaned = input.replace(/吨$/u, '').trim()
  if (!cleaned) return ''
  return `${cleaned}吨`
}

export function summarizeVehicleDeliveryQuantity(
  items: ReadonlyArray<{ deliveryQuantity?: string }>,
): string {
  if (items.length === 0) return '件数未填'
  let total = 0
  let filledCount = 0
  for (const item of items) {
    const qty = parsePositiveQuantity(item.deliveryQuantity)
    if (qty === null) continue
    total += qty
    filledCount += 1
  }
  if (filledCount === 0) return '件数未填'
  if (filledCount < items.length) return '送货件数未填全'
  return `${formatDecimal(total, { scale: 0 })} 件`
}
