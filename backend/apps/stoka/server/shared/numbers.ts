export function toNumber(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value === 'string') return Number(value)
  if (value == null) return 0
  return Number(value)
}

export function toFixedTon(value: number): string {
  return value.toFixed(3)
}

