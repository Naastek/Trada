import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronDown, Gauge, RotateCcw } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { Field } from '@trada/ui/form'
import { ScrollArea } from '@trada/ui/scrollArea'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { ErrorState, EmptyState } from '@trada/ui/states'
import type { AppData, Customer, Product } from '../types'
import { parsePlanningBufferPercentText } from '../businessInputValidation'
import './planScenario.css'

export type PlanScenario = Record<string, string>

type CustomerSummary = { customer: Customer; productNames: string[]; ratio: string }

function displayPercent(value: string | undefined) { return `${Number(value ?? 100)}%` }

function customerProducts(customerId: string, products: Product[], bindings: AppData['bindings'], plans: AppData['customerPlans']) {
  const productIds = new Set<string>()
  for (const plan of plans) if (plan.customerId === customerId) productIds.add(plan.productId)
  for (const binding of bindings) if (binding.customer_id === customerId) productIds.add(binding.product_id)
  return products.filter((product) => productIds.has(product.id)).map((product) => product.product_name)
}

export function PlanScenarioControl({
  customers, value, onChange, products = [], bindings = [], plans = [],
}: {
  customers: Customer[]
  value: PlanScenario
  onChange: (next: PlanScenario) => void
  products?: Product[]
  bindings?: AppData['bindings']
  plans?: AppData['customerPlans']
}) {
  const [editorOpen, setEditorOpen] = useState(false)
  const [showSummary, setShowSummary] = useState(false)
  const [draft, setDraft] = useState<PlanScenario>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const leaveTimer = useRef<number | null>(null)
  const count = customers.filter((customer) => Number(value[customer.id] ?? 100) !== 100).length
  const summaries = useMemo<CustomerSummary[]>(() => customers.map((customer) => ({
    customer,
    productNames: customerProducts(customer.id, products, bindings, plans),
    ratio: value[customer.id] ?? '100',
  })), [bindings, customers, plans, products, value])

  useEffect(() => () => {
    if (leaveTimer.current !== null) window.clearTimeout(leaveTimer.current)
  }, [])

  useEffect(() => {
    if (editorOpen && customers[0]) document.getElementById(`${id}-${customers[0].id}`)?.focus()
  }, [customers, editorOpen, id])

  function clearLeaveTimer() {
    if (leaveTimer.current !== null) window.clearTimeout(leaveTimer.current)
    leaveTimer.current = null
  }
  function beginEditing() {
    clearLeaveTimer()
    setShowSummary(false)
    setDraft(Object.fromEntries(customers.map((customer) => [customer.id, String(Number(value[customer.id] ?? 100))])))
    setErrors({})
    setEditorOpen(true)
  }
  function closeEditor() {
    setEditorOpen(false)
    setErrors({})
    window.setTimeout(() => trigger.current?.focus(), 0)
  }
  function apply() {
    if (!customers.length) return
    const next = { ...value }
    const nextErrors: Record<string, string> = {}
    for (const customer of customers) {
      const parsed = parsePlanningBufferPercentText(draft[customer.id] ?? value[customer.id] ?? '100')
      if (!parsed.ok) nextErrors[customer.id] = parsed.message.replace('预留库存百分比', '计划放大比例')
      else if (Number(parsed.value) === 100) delete next[customer.id]
      else next[customer.id] = parsed.value
    }
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length) {
      const invalid = customers.find((customer) => nextErrors[customer.id])
      document.getElementById(`${id}-${invalid?.id}`)?.focus()
      return
    }
    onChange(next)
    closeEditor()
  }

  const changedCount = customers.filter((customer) => Number(draft[customer.id] ?? value[customer.id] ?? 100) !== Number(value[customer.id] ?? 100)).length
  const triggerText = count ? `${count} 个客户已放大` : '原始计划 100%'

  return (
    <aside className="stoka-plan-scenario" aria-label="客户计划放大"
      onPointerEnter={() => { clearLeaveTimer(); if (!editorOpen) setShowSummary(true) }}
      onPointerLeave={() => { clearLeaveTimer(); leaveTimer.current = window.setTimeout(() => setShowSummary(false), 120) }}
      onFocusCapture={() => { clearLeaveTimer(); if (!editorOpen) setShowSummary(true) }}
      onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) { clearLeaveTimer(); leaveTimer.current = window.setTimeout(() => setShowSummary(false), 120) } }}
    >
      <button ref={trigger} aria-controls={showSummary ? `${id}-summary` : undefined} aria-expanded={showSummary || editorOpen} aria-haspopup="dialog" aria-label={`计划放大，${triggerText}`} className="stoka-plan-scenario__trigger" onClick={beginEditing} type="button">
        <span className="stoka-plan-scenario__icon"><Gauge aria-hidden="true" size={16} /></span>
        <span className="stoka-plan-scenario__copy"><strong>计划放大</strong><small>{triggerText}</small></span>
        <ChevronDown aria-hidden="true" className="stoka-plan-scenario__chevron" size={14} />
      </button>
      {showSummary && !editorOpen ? <div className="stoka-plan-scenario__summary" id={`${id}-summary`} role="tooltip">
        <div className="stoka-plan-scenario__summary-heading"><strong>客户计划放大</strong><small>点击编辑</small></div>
        {summaries.length ? <ScrollArea className="stoka-plan-scenario__summary-scroll"><ul>{summaries.map(({ customer, productNames, ratio }) => <li key={customer.id}><strong>{customer.customer_name}</strong><span>{productNames.length ? productNames.join('、') : '暂无可见产品关联'}</span><em>{displayPercent(ratio)}</em></li>)}</ul></ScrollArea> : <small>当前没有可试算的客户</small>}
      </div> : null}
      <Modal className="stoka-plan-scenario-modal" open={editorOpen} onClose={closeEditor} title="计划放大" titleIcon={<Gauge aria-hidden="true" size={18} />}>
        <p className="stoka-plan-scenario-modal__intro">100% 为原始计划。调整后实时反映在全盘透视、SKU 时间线和计划明细中，不改写已保存计划、订单或库存。</p>
        {customers.length ? <>
          <div className="stoka-plan-scenario-editor" aria-label="客户计划放大比例">
            {summaries.map(({ customer, productNames }) => {
              const customerId = customer.id
              return <div className="stoka-plan-scenario-editor__row" key={customerId}>
                <div><strong>{customer.customer_name}</strong><small>{productNames.length ? productNames.join('、') : '暂无可见产品关联'}</small></div>
                <span className="stoka-plan-scenario-editor__current">当前 {displayPercent(value[customerId])}</span>
                <Field id={`${id}-${customerId}`} inputMode="decimal" label={`${customer.customer_name}计划放大比例（%）`} highlight={Boolean(errors[customerId])} value={draft[customerId] ?? String(Number(value[customerId] ?? 100))} onChange={(next) => {
                  setDraft((current) => ({ ...current, [customerId]: next }))
                  setErrors((current) => { const updated = { ...current }; delete updated[customerId]; return updated })
                }} />
              </div>
            })}
          </div>
          {Object.keys(errors).length ? <ErrorState message={customers.filter((customer) => errors[customer.id]).map((customer) => `${customer.customer_name}：${errors[customer.id]}`).join('；')} /> : null}
          <div className="stoka-plan-scenario-modal__meta"><small aria-live="polite">已修改 {changedCount} 个客户；支持 100%–9999.99%，最多两位小数。</small><Button icon={<RotateCcw aria-hidden="true" size={14} />} onClick={() => { setDraft(Object.fromEntries(customers.map((customer) => [customer.id, '100']))); setErrors({}) }}>全部恢复 100%</Button></div>
          <ModalActions align="end"><Button onClick={closeEditor}>取消</Button><Button variant="primary" onClick={apply}>应用计划放大</Button></ModalActions>
        </> : <EmptyState message="当前没有可试算的客户" />}
      </Modal>
    </aside>
  )
}
