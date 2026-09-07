export type InventoryEvent = { type: 'inbound' | 'order' | 'plan'; id: string; label: string; qtyTon: number }
export type InventoryPoint = {
  isInventoryBaseline?: boolean
  date: string; openingQtyTon: number | null; inboundQtyTon: number | null; orderQtyTon: number
  planQtyTon: number; balanceQtyTon: number | null; events: InventoryEvent[]
}
export type DynamicWarehouse = {
  warehouseId: string; name: string; inventoryDate: string | null; inventoryUpdatedAt: string | null
  openingQtyTon: number | null; warning: string | null; points: InventoryPoint[]
  projectionStartDate?: string | null; carriedInEstimate?: boolean
  rollforwardOpeningQtyTon?: number | null; rollforwardInboundQtyTon?: number | null
  rollforwardOrderQtyTon?: number | null; rollforwardPlanQtyTon?: number | null
}
export type DynamicInventoryResponse = {
  productId: string; today: string; from: string; to: string; generatedAt: string
  scoped: boolean; scopeWarning?: string | null; transitWarning?: string | null
  transitSnapshot: { snapshotDate: string; confirmedAt: string | null } | null
  warehouses: DynamicWarehouse[]
}
export type DynamicViewState = {
  productId: string; warehouseId: string; date: string; days: 30 | 60 | 90; mode: 'snapshot' | 'day' | 'week'
}
export function inventoryTimestamp(value: string | null | undefined) {
  if (!value || !Number.isFinite(Date.parse(value))) return '待确认'
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value))
}
export function inventoryBusinessDate(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(value)
  const part = (type: string) => parts.find((entry) => entry.type === type)!.value
  return `${part('year')}-${part('month')}-${part('day')}`
}
export function addInventoryDays(date: string, count: number) {
  const parsed = new Date(`${date}T00:00:00Z`)
  parsed.setUTCDate(parsed.getUTCDate() + count)
  return parsed.toISOString().slice(0, 10)
}
export function validInventoryDate(value: string | null): value is string {
  return Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value)
}
export function readDynamicState(search: string, today: string): DynamicViewState {
  const params = new URLSearchParams(search)
  const days = params.get('diDays') === '60' ? 60 : params.get('diDays') === '90' ? 90 : 30
  const date = params.get('diDate')
  const end = addInventoryDays(today, days - 1)
  return {
    productId: params.get('diSku') ?? '', warehouseId: params.get('diWh') ?? '', days,
    date: validInventoryDate(date) ? (date < today ? today : date > end ? end : date) : today,
    mode: params.get('diMode') === 'week' ? 'week' : params.get('diMode') === 'day' ? 'day' : 'snapshot',
  }
}
export function inventoryPeriods(points: InventoryPoint[], mode: 'day' | 'week') {
  const periods: { key: string; start: number; end: number; label: string }[] = []
  points.forEach((point, index) => {
    const day = new Date(`${point.date}T00:00:00Z`).getUTCDay() || 7
    const key = mode === 'week' ? addInventoryDays(point.date, 1 - day) : point.date
    const previous = periods[periods.length - 1]
    if (previous?.key === key) {
      previous.end = index
      previous.label = `${points[previous.start].date.slice(5)}～${point.date.slice(5)}`
    } else periods.push({ key, start: index, end: index, label: point.date.slice(5) })
  })
  return periods
}
export function periodBalance(points: InventoryPoint[], start: number, end: number) {
  const slice = points.slice(start, end + 1)
  return {
    balance: slice.at(-1)?.balanceQtyTon ?? null,
    firstShortage: slice.find((point) => point.balanceQtyTon !== null && point.balanceQtyTon < 0)?.date ?? null,
  }
}
