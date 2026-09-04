import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { replaceSearchParams } from '@trada/shared/navigationState'
import { parsePlanningBufferPercentText } from './businessInputValidation'

export type PlanScenario = Record<string, string>
const CHANGE_EVENT = 'stoka:plan-amplification-change'

export function normalizePlanScenario(raw: unknown, customerIds: readonly string[]): PlanScenario {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const allowed = new Set(customerIds)
  return Object.fromEntries(Object.entries(raw).sort(([a], [b]) => a.localeCompare(b)).flatMap(([id, value]) => {
    if (!allowed.has(id) || typeof value !== 'string') return []
    const parsed = parsePlanningBufferPercentText(value)
    return parsed.ok && Number(parsed.value) > 100 ? [[id, parsed.value]] : []
  }))
}

function subscribe(callback: () => void) {
  window.addEventListener(CHANGE_EVENT, callback)
  window.addEventListener('popstate', callback)
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback)
    window.removeEventListener('popstate', callback)
  }
}

function snapshot() { return new URLSearchParams(window.location.search).get('planScenario') ?? '' }

/** One URL-backed, read-only scenario across Stoka pages. Never persists business quantities. */
export function usePlanScenario(customers: readonly { id: string }[]) {
  const raw = useSyncExternalStore(subscribe, snapshot, () => '')
  const scenario = useMemo(() => {
    try { return normalizePlanScenario(JSON.parse(raw || '{}'), customers.map(({ id }) => id)) }
    catch { return {} }
  }, [raw, customers])
  const changeScenario = useCallback((next: PlanScenario) => {
    const normalized = normalizePlanScenario(next, customers.map(({ id }) => id))
    replaceSearchParams({ planScenario: Object.keys(normalized).length ? JSON.stringify(normalized) : null })
    window.dispatchEvent(new Event(CHANGE_EVENT))
  }, [customers])
  return { scenario, changeScenario }
}
