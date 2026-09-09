/** Presentation metadata only. Apps own evidence, permissions and business urgency. */
export type SummarySeverity = 'critical' | 'warning' | 'attention' | 'info' | 'normal'
export type SummaryDataState = 'ready' | 'unknown' | 'stale' | 'error' | 'loading' | 'not-applicable'

export interface SummaryOrderingItem {
  id: string
  severity?: SummarySeverity
  state?: SummaryDataState
  active?: boolean
  dueAt?: string
  priority?: number
}

/** Store identifiers and display preferences only; never store metric values or labels. */
export interface SummaryPreferences {
  version: 1
  visibleCount: number
  urgentFirst: boolean
  inactiveLast: boolean
  order: string[]
  pinnedIds: string[]
  detailOnlyIds: string[]
}

const MAX_PREFERENCE_IDS = 200
const defaultCount = (count: number) => Number.isInteger(count) && count >= 4 && count <= 6 ? count : 5

export function defaultSummaryPreferences(visibleCount = 5): SummaryPreferences {
  return { version: 1, visibleCount: defaultCount(visibleCount), urgentFirst: true, inactiveLast: true, order: [], pinnedIds: [], detailOnlyIds: [] }
}

function identifiers(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 160))].slice(0, MAX_PREFERENCE_IDS)
    : []
}

/** Untrusted browser storage is bounded, versioned and projected onto the known schema. */
export function parseSummaryPreferences(value: unknown, visibleCount = 5): SummaryPreferences {
  const defaults = defaultSummaryPreferences(visibleCount)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaults
  const input = value as Record<string, unknown>
  if (input.version !== 1) return defaults
  const detailOnlyIds = identifiers(input.detailOnlyIds)
  return {
    version: 1,
    visibleCount: typeof input.visibleCount === 'number' && [4, 5, 6].includes(input.visibleCount) ? input.visibleCount : defaults.visibleCount,
    urgentFirst: typeof input.urgentFirst === 'boolean' ? input.urgentFirst : defaults.urgentFirst,
    inactiveLast: typeof input.inactiveLast === 'boolean' ? input.inactiveLast : defaults.inactiveLast,
    order: identifiers(input.order),
    pinnedIds: identifiers(input.pinnedIds).filter((id) => !detailOnlyIds.includes(id)),
    detailOnlyIds,
  }
}

export function summaryPreferenceStorageKey(appId: string, userId: string | null, pageKey: string): string | null {
  if (!appId.trim() || !userId?.trim() || !pageKey.trim()) return null
  return `trada.summary.v1:${encodeURIComponent(appId)}:${encodeURIComponent(userId)}:${encodeURIComponent(pageKey)}`
}

export function summaryNeedsAttention(item: SummaryOrderingItem): boolean {
  const state = item.state ?? 'ready'
  if (state === 'unknown' || state === 'error' || state === 'stale') return true
  return state === 'ready' && item.active !== false && (item.severity === 'critical' || item.severity === 'warning')
}

export function summarySortTier(item: SummaryOrderingItem, preferences: SummaryPreferences): number {
  const state = item.state ?? 'ready'
  if (state === 'not-applicable') return 9
  if (preferences.urgentFirst) {
    if (state === 'ready' && item.active !== false && item.severity === 'critical') return 0
    if (state === 'ready' && item.active !== false && item.severity === 'warning') return 1
    if (state === 'unknown' || state === 'error' || state === 'stale') return 2
    if (state === 'loading') return 3
    if (item.active !== false && item.severity === 'attention') return 4
    if (item.active !== false && item.severity === 'info') return 5
  }
  return preferences.inactiveLast && item.active === false ? 7 : 6
}

function dueTime(value?: string): number {
  if (!value || !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value)) return Infinity
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : Infinity
}

/** Stable for equal business ranks, deterministic across refreshes, never mutates caller input. */
export function orderSummaryItems<T extends SummaryOrderingItem>(items: readonly T[], preferences: SummaryPreferences): T[] {
  const userOrder = new Map(preferences.order.map((id, index) => [id, index]))
  const pinned = new Set(preferences.pinnedIds)
  const unique = new Map<string, { item: T; index: number }>()
  items.forEach((item, index) => { if (item.id && !unique.has(item.id)) unique.set(item.id, { item, index }) })
  return [...unique.values()].sort((a, b) => {
    const tierA = summarySortTier(a.item, preferences)
    const tierB = summarySortTier(b.item, preferences)
    if (tierA !== tierB) return tierA - tierB
    // Only business alerts/events use dates; routine dates must not defeat personal ordering.
    if (preferences.urgentFirst && tierA <= 5) {
      const timeA = dueTime(a.item.dueAt)
      const timeB = dueTime(b.item.dueAt)
      if (timeA !== timeB) return timeA < timeB ? -1 : 1
    }
    const pinDifference = Number(pinned.has(b.item.id)) - Number(pinned.has(a.item.id))
    if (pinDifference) return pinDifference
    const rankA = userOrder.get(a.item.id) ?? Infinity
    const rankB = userOrder.get(b.item.id) ?? Infinity
    if (rankA !== rankB) return rankA < rankB ? -1 : 1
    const priorityA = Number.isFinite(a.item.priority) ? a.item.priority! : 100
    const priorityB = Number.isFinite(b.item.priority) ? b.item.priority! : 100
    return priorityA - priorityB || a.index - b.index
  }).map(({ item }) => item)
}

export function summaryVisibleItems<T extends SummaryOrderingItem>(ordered: readonly T[], preferences: SummaryPreferences, expanded: boolean): T[] {
  if (expanded) return [...ordered]
  const detailOnly = new Set(preferences.detailOnlyIds)
  return ordered.filter((item) => item.state !== 'not-applicable'
    && (!detailOnly.has(item.id) || (preferences.urgentFirst && summaryNeedsAttention(item))))
    .slice(0, preferences.visibleCount)
}

export function moveSummaryPreference(order: readonly string[], id: string, targetId: string): string[] {
  if (id === targetId || !order.includes(id) || !order.includes(targetId)) return [...order]
  const result = order.filter((entry) => entry !== id)
  result.splice(order.indexOf(targetId), 0, id)
  return result
}
