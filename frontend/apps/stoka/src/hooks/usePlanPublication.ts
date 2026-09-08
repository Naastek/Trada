import { useCallback, useEffect, useState } from 'react'
import { requestErrorMessage, requestJson } from '../api/client'
import { useAutoDataSync } from './useAutoDataSync'

type PublishedPlan = { planId: string; customerName: string; productName: string; start: string; end: string; amplificationPct: string }
export type PlanPublication = { revision: string; publisherName: string; publishedAt: string; unread: boolean; items: PublishedPlan[] }
export type PlanPublicationStatus = { version: number; publication: PlanPublication | null }

export function usePlanPublication(ownerId: string, ready: boolean) {
  const [status, setStatus] = useState<PlanPublicationStatus | null>(null)
  const [notice, setNotice] = useState<PlanPublication | null>(null)
  const [error, setError] = useState('')
  const reload = useCallback(async (showNotice = false) => {
    try {
      const next = await requestJson<PlanPublicationStatus>('/api/plan-amplifications/publication')
      setStatus(next)
      setError('')
      if (showNotice && next.publication?.unread) setNotice(next.publication)
      return next
    } catch (error) { setError(requestErrorMessage(error, '全员计划放大设置读取失败')); throw error }
  }, [])
  useEffect(() => {
    if (!ready) return
    let active = true
    void requestJson<PlanPublicationStatus>('/api/plan-amplifications/publication').then((next) => {
      if (!active) return
      setStatus(next); setError('')
      if (next.publication?.unread) setNotice(next.publication)
    }).catch((error) => { if (active) setError(requestErrorMessage(error, '全员计划放大设置读取失败')) })
    return () => { active = false }
  }, [ownerId, ready])
  useAutoDataSync(async (change) => { if (change?.reason === 'plan-amplification') await reload() }, { enabled: ready })
  return { status, notice, error, reload, setNotice, setStatus }
}
