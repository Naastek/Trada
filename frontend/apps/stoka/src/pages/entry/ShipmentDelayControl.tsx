import { useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import { Button } from '../../components/Primitives'
import { requestErrorMessage, notifyDataChanged, requestJson } from '../../api/client'
import type { ShipmentRow } from '../../types'
import './shipmentDelay.css'

export function ShipmentDelayControl({ row, canEdit }: { row: ShipmentRow; canEdit: boolean }) {
  const [saved, setSaved] = useState(row.delay_days ?? 0)
  const [days, setDays] = useState(saved)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function save() {
    setSaving(true)
    setError('')
    try {
      const result = await requestJson<{ calculation: { calculationRunId: string } }>(`/api/shipments/${encodeURIComponent(row.id)}/delay`, {
        method: 'PATCH', body: JSON.stringify({ delayDays: days, expectedDelayDays: saved }),
      })
      setSaved(days)
      notifyDataChanged(result.calculation.calculationRunId, 'shipment-delay')
    } catch (cause) {
      setError(requestErrorMessage(cause, '延迟保存失败，请重试'))
    } finally { setSaving(false) }
  }
  if (!canEdit) return <span>{saved} 天</span>
  return <div>
    <div className="shipment-delay-control" role="group" aria-label={`${row.product_name} ${row.warehouse_name} 第 ${row.schedule_week} 周延迟`}>
      <Button aria-label="减少延迟天数" icon={<Minus size={14} />} disabled={saving || days === 0} onClick={() => setDays((value) => value - 1)}><span className="sr-only">减少延迟天数</span></Button>
      <span aria-live="polite">{days} 天</span>
      <Button aria-label="增加延迟天数" icon={<Plus size={14} />} disabled={saving} onClick={() => setDays((value) => value + 1)}><span className="sr-only">增加延迟天数</span></Button>
      <Button disabled={saving || days === saved} onClick={() => void save()} loading={saving}>{'保存'}</Button>
    </div>
    {error ? <div role="alert">{error}</div> : null}
  </div>
}
