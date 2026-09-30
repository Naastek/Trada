import { useCallback, useEffect, useRef, useState } from 'react'
import { requestJson, STOKA_DATA_CHANGED_EVENT } from '../api/client'
import type { PlanModel } from '../planModel'

export type MatrixAlertKind = 'missing' | 'plan_risk' | 'critical' | 'risk'

export type RiskBadgeTarget = { rowKey: string; productId: string; warehouseId: string; periodKey: string }

export type RiskBadges = {
  from: string
  to: string
  grain: 'week'
  counts: Record<MatrixAlertKind, number>
  firstTargets: Record<MatrixAlertKind, RiskBadgeTarget | null>
  incomplete: boolean
}

const emptyBadges: RiskBadges = {
  from: '', to: '', grain: 'week',
  counts: { missing: 0, plan_risk: 0, critical: 0, risk: 0 },
  firstTargets: { missing: null, plan_risk: null, critical: null, risk: null },
  incomplete: true,
}

function normalizeRiskBadges(value: unknown): RiskBadges {
  if (!value || typeof value !== 'object') throw new Error('风险计数响应无效')
  const payload = value as Partial<RiskBadges>
  const counts = payload.counts
  const firstTargets = payload.firstTargets
  if (!counts || !firstTargets || !['missing', 'plan_risk', 'critical', 'risk'].every((key) => Number.isFinite(counts[key as MatrixAlertKind]))) throw new Error('风险计数响应无效')
  return {
    from: typeof payload.from === 'string' ? payload.from : '', to: typeof payload.to === 'string' ? payload.to : '', grain: 'week',
    counts: { missing: Number(counts.missing), plan_risk: Number(counts.plan_risk), critical: Number(counts.critical), risk: Number(counts.risk) },
    firstTargets: {
      missing: firstTargets.missing ?? null,
      plan_risk: firstTargets.plan_risk ?? null,
      critical: firstTargets.critical ?? null, risk: firstTargets.risk ?? null,
    },
    incomplete: payload.incomplete === true,
  }
}

/** Sidebar counts come from the all-scope endpoint, never a rendered matrix page. */
export function useRiskBadges(enabled: boolean, planModel: PlanModel) {
  const [state, setState] = useState<{ data: RiskBadges; loading: boolean; error: boolean }>({ data: emptyBadges, loading: enabled, error: false })
  const requestVersion = useRef(0)
  const reload = useCallback(async () => {
    const version = ++requestVersion.current
    if (!enabled) { setState({ data: emptyBadges, loading: false, error: false }); return }
    setState((current) => ({ ...current, loading: true, error: false }))
    try {
      const data = normalizeRiskBadges(await requestJson<unknown>(`/api/inspection/risk-badges?${new URLSearchParams({ planModel })}`))
      if (version === requestVersion.current) setState({ data, loading: false, error: false })
    } catch {
      // A failed/incomplete read must not become a misleading zero-risk badge.
      if (version === requestVersion.current) setState((current) => ({ ...current, loading: false, error: true }))
    }
  }, [enabled, planModel])
  useEffect(() => { void reload() }, [reload])
  useEffect(() => {
    const handleChange = () => { void reload() }
    window.addEventListener(STOKA_DATA_CHANGED_EVENT, handleChange)
    return () => window.removeEventListener(STOKA_DATA_CHANGED_EVENT, handleChange)
  }, [reload])
  return { ...state, reload }
}
