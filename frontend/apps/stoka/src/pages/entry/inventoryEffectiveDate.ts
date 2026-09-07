/** Inventory imports default to the last completed business day in Shanghai. */
export function defaultInventoryEffectiveDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now)
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((entry) => entry.type === type)!.value)
  return new Date(Date.UTC(part('year'), part('month') - 1, part('day') - 1)).toISOString().slice(0, 10)
}
