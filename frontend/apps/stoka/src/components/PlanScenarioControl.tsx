import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Percent } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { Field } from '@trada/ui/form'
import { ErrorState, EmptyState } from '@trada/ui/states'
import type { Customer } from '../types'
import { parsePlanningBufferPercentText } from '../businessInputValidation'
import { useFloatingLayerPosition } from './floatingLayer'
import { DataTable } from './TableSystem'
import './planScenario.css'

export type PlanScenario = Record<string, string>
export function PlanScenarioControl({ customers, value, onChange }: {
  customers: Customer[]
  value: PlanScenario
  onChange: (next: PlanScenario) => void
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<PlanScenario>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const id = useId()
  const trigger = useRef<HTMLSpanElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const insidePointer = useRef<Event | null>(null)
  const floating = useFloatingLayerPosition(open, trigger, panel, { placement: 'bottom-end', fallbackWidth: 520, fallbackHeight: 460 })
  const count = Object.keys(value).length

  function close() { setOpen(false); trigger.current?.querySelector('button')?.focus() }
  function beginEditing() {
    setDraft(Object.fromEntries(customers.map((customer) => [customer.id, String(Number(value[customer.id] ?? 100))])))
    setErrors({})
    setOpen(true)
  }

  const changedCount = customers.filter((customer) =>
    Number(draft[customer.id] ?? value[customer.id] ?? 100) !== Number(value[customer.id] ?? 100),
  ).length

  useEffect(() => {
    if (!open) return
    panel.current?.querySelector<HTMLInputElement>('input')?.focus()
    function pointerDown(event: PointerEvent) {
      // React capture follows nested SelectField portals too.
      if (insidePointer.current !== event) setOpen(false)
    }
    function keyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        setOpen(false)
        trigger.current?.querySelector('button')?.focus()
      }
    }
    document.addEventListener('pointerdown', pointerDown)
    document.addEventListener('keydown', keyDown)
    return () => {
      document.removeEventListener('pointerdown', pointerDown)
      document.removeEventListener('keydown', keyDown)
    }
  }, [open])

  function apply() {
    if (!customers.length) return
    const next = { ...value }
    const nextErrors: Record<string, string> = {}
    for (const customer of customers) {
      const parsed = parsePlanningBufferPercentText(draft[customer.id] ?? value[customer.id] ?? '100')
      if (!parsed.ok) {
        nextErrors[customer.id] = parsed.message.replace('预留库存百分比', '试算比例')
      } else if (Number(parsed.value) === 100) {
        delete next[customer.id]
      } else {
        next[customer.id] = parsed.value
      }
    }
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length) {
      const firstInvalid = customers.find((customer) => nextErrors[customer.id])
      document.getElementById(`${id}-${firstInvalid?.id}`)?.focus()
      return
    }
    onChange(next)
    close()
  }

  return (
    <aside className="stoka-plan-scenario" aria-label="客户计划试算" onPointerDownCapture={(event) => { insidePointer.current = event.nativeEvent }}>
      <span ref={trigger}><Button className="stoka-plan-scenario__trigger" aria-label={`计划试算${count ? ` · ${count}` : ''}`} icon={<Percent size={14} aria-hidden="true" />} aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => { if (open) close(); else beginEditing() }}>
        <strong>计划试算{count ? ` · ${count}` : ''}</strong><ChevronDown size={14} aria-hidden="true" />
      </Button></span>
      {open ? createPortal(
        <div className="stoka-plan-scenario-panel" ref={panel} style={floating.style} id={id} role="group" aria-label="按客户放大计划">
          <div className="stoka-plan-scenario-heading">
            <strong>按客户放大计划</strong>
            <small>{customers.length} 个客户</small>
          </div>
          <p>统一查看和调整客户比例，100% 为原始计划，120% 表示按剩余计划的 1.2 倍试算。</p>
          {customers.length ? <>
            <div className="stoka-plan-scenario-list" aria-label="客户试算比例列表">
              <DataTable
                ariaLabel="客户计划试算比例"
                controlMode={false}
                rows={customers}
                rowClassName={(row) => Number(draft[String(row.id)] ?? value[String(row.id)] ?? 100) !== Number(value[String(row.id)] ?? 100) ? 'stoka-plan-scenario-row--changed' : undefined}
                columns={[
                  { key: 'customer', title: '客户', width: 'identity', render: (row) => <strong>{String(row.customer_name)}</strong> },
                  { key: 'current', title: '当前比例', width: 'quantity', render: (row) => <span>{Number(value[String(row.id)] ?? 100)}%</span> },
                  { key: 'draft', title: '调整后（%）', width: 'compact-control', render: (row) => {
                    const customerId = String(row.id)
                    return <Field label={`${String(row.customer_name)}试算比例（%）`} id={`${id}-${customerId}`}
                      value={draft[customerId] ?? String(Number(value[customerId] ?? 100))} inputMode="decimal" highlight={Boolean(errors[customerId])}
                      onChange={(next) => {
                        setDraft((current) => ({ ...current, [customerId]: next }))
                        setErrors((current) => { const updated = { ...current }; delete updated[customerId]; return updated })
                      }} />
                  } },
                ]}
              />
            </div>
            {Object.keys(errors).length ? <ErrorState message={customers.filter((customer) => errors[customer.id]).map((customer) => `${customer.customer_name}：${errors[customer.id]}`).join('；')} /> : null}
            <div className="stoka-plan-scenario-summary">
              <small aria-live="polite">已修改 {changedCount} 个客户，应用后生效</small>
              <Button onClick={() => { setDraft(Object.fromEntries(customers.map((customer) => [customer.id, '100']))); setErrors({}) }}>全部恢复 100%</Button>
            </div>
            <small>支持 100%–9999.99%，最多两位小数。仅影响矩阵试算，原始计划、订单及库存保持不变。</small>
            <div className="stoka-plan-scenario-actions">
              <Button onClick={close}>取消</Button>
              <Button variant="primary" onClick={apply}>应用到库存试算</Button>
            </div>
          </> : <EmptyState message="当前没有可试算的客户" />}

        </div>, document.body,
      ) : null}
    </aside>
  )
}
