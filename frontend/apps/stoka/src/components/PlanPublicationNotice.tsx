import { useState } from 'react'
import { Gauge } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState } from '@trada/ui/states'
import { requestErrorMessage, requestJson } from '../api/client'
import type { PlanPublication } from '../hooks/usePlanPublication'

export function PlanPublicationNotice({ notice, onAcknowledged, onChanged }: {
  notice: PlanPublication | null
  onAcknowledged: () => void
  onChanged: () => Promise<unknown>
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function acknowledge() {
    if (!notice || saving) return
    setSaving(true); setError('')
    try {
      await requestJson('/api/plan-amplifications/publication/ack', { method: 'POST', body: JSON.stringify({ revision: notice.revision }) })
      onAcknowledged()
    } catch (error) {
      setError(requestErrorMessage(error, '确认失败，请重试'))
      await onChanged().catch(() => undefined)
    } finally { setSaving(false) }
  }
  return <Modal open={Boolean(notice)} onClose={() => { void acknowledge() }} title="计划放大设置已更新" titleIcon={<Gauge size={18} aria-hidden="true" />}>
    {notice ? <>
      <p>{notice.publisherName} 推送了全员计划放大设置，当前页面已采用这些比例。</p>
      {notice.items.length ? <ScrollArea viewportClassName="stoka-plan-publication__list"><ul>
        {notice.items.map((plan) => <li key={plan.planId}><span>{plan.customerName} · {plan.productName} · {plan.start.slice(0, 10)}—{plan.end.slice(0, 10)}</span><strong>{Number(plan.amplificationPct).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}%</strong></li>)}
      </ul></ScrollArea> : null}
      {error ? <ErrorState message={error} /> : null}
      <ModalActions align="end"><Button disabled={saving} variant="primary" onClick={() => void acknowledge()}>{saving ? '正在确认…' : '知道了'}</Button></ModalActions>
    </> : null}
  </Modal>
}
