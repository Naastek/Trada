import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Percent } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { Field, SelectField } from '@trada/ui/form'
import { ErrorState, EmptyState } from '@trada/ui/states'
import type { Customer } from '../types'
import { parsePlanningBufferPercentText } from '../businessInputValidation'
import { useFloatingLayerPosition } from './floatingLayer'
import './planScenario.css'

export type PlanScenario = Record<string, string>
const presets = ['100', '110', '120', '130', '150', '200']
const options = [...presets.map((value) => ({ value, label: `${value}%${value === '100' ? ' · 原始计划' : ''}` })), { value: 'custom', label: '自定义比例' }]

export function PlanScenarioControl({ customers, value, onChange }: {
  customers: Customer[]
  value: PlanScenario
  onChange: (next: PlanScenario) => void
}) {
  const [open, setOpen] = useState(false)
  const [customerId, setCustomerId] = useState('')
  const [percent, setPercent] = useState('120')
  const [custom, setCustom] = useState(false)
  const [error, setError] = useState('')
  const id = useId()
  const trigger = useRef<HTMLSpanElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const insidePointer = useRef<Event | null>(null)
  const floating = useFloatingLayerPosition(open, trigger, panel, { placement: 'bottom-end', fallbackWidth: 320, fallbackHeight: 380 })
  const count = Object.keys(value).length

  function close() { setOpen(false); trigger.current?.querySelector('button')?.focus() }
  function chooseCustomer(next: string) {
    setCustomerId(next)
    const nextPercent = String(Number(value[next] ?? 120))
    setPercent(nextPercent)
    setCustom(!presets.includes(nextPercent))
    setError('')
  }

  useEffect(() => {
    if (!open) return
    panel.current?.querySelector<HTMLButtonElement>('button')?.focus()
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
    if (!customers.some((customer) => customer.id === customerId)) { setError('请选择客户'); return }
    const parsed = parsePlanningBufferPercentText(percent)
    if (!parsed.ok) { setError(parsed.message); return }
    const next = { ...value }
    if (Number(parsed.value) === 100) delete next[customerId]
    else next[customerId] = parsed.value
    onChange(next)
    close()
  }

  return (
    <aside className="stoka-plan-scenario" aria-label="客户计划试算" onPointerDownCapture={(event) => { insidePointer.current = event.nativeEvent }}>
      <span ref={trigger}><Button icon={<Percent size={16} aria-hidden="true" />} aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => { if (!open) chooseCustomer(customers.some((row) => row.id === customerId) ? customerId : customers[0]?.id ?? ''); setOpen(!open) }}>
        计划试算{count ? ` · ${count}` : ''}<ChevronDown size={14} aria-hidden="true" />
      </Button></span>
      {open ? createPortal(
        <div className="stoka-plan-scenario-panel" ref={panel} style={floating.style} id={id} role="group" aria-label="按客户放大计划">
          <strong>按客户放大计划</strong>
          <p>120% 表示按剩余计划的 1.2 倍预测。仅影响矩阵试算，原始计划、订单及库存保持不变。</p>
          {customers.length ? <>
            <SelectField label="试算客户" value={customerId} onChange={chooseCustomer} options={customers.map((row) => ({ value: row.id, label: row.customer_name }))} />
            <SelectField label="计划放大比例" value={custom ? 'custom' : percent} sortOptions={false} options={options}
              onChange={(next) => { setCustom(next === 'custom'); if (next !== 'custom') setPercent(next); setError('') }} />
            {custom ? <Field label="自定义百分比（%）" value={percent} inputMode="decimal" onChange={setPercent} /> : null}
            <small>范围 100%–9999.99%；未调整客户按 100% 计算，不叠加预留库存比例。</small>
            {error ? <ErrorState message={error} /> : null}
            <Button variant="primary" onClick={apply}>应用到库存试算</Button>
          </> : <EmptyState message="当前没有可试算的客户" />}
          {count ? <>
            <ul aria-label="已应用的客户比例">{customers.filter((row) => value[row.id]).map((row) => <li key={row.id}><span>{row.customer_name}</span><strong>{Number(value[row.id])}%</strong></li>)}</ul>
            <Button onClick={() => { onChange({}); close() }}>恢复原始计划</Button>
          </> : null}
        </div>, document.body,
      ) : null}
    </aside>
  )
}
