import { Checkbox } from '@trada/ui/checkbox'
import { HelpTip } from '@trada/ui/surfaces'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Gauge, Minus, Plus, RefreshCw, RotateCcw } from 'lucide-react'
import { Button, IconButton } from '@trada/ui/controls'
import { FloatingAction, FloatingPopover } from '@trada/ui/floating'
import { Field } from '@trada/ui/form'
import { ScrollArea } from '@trada/ui/scrollArea'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { parsePlanAmplificationPercentText } from '../businessInputValidation'
import { formatPlanPeriod } from '../demandOrderWorkspace'
import { productSpecification } from '../productSpecification'
import type { Customer, CustomerPlanRow, Product, WarehouseRow } from '../types'
import './planScenario.css'

type DraftRow = { amplificationPct: string; expectedRevision: number; originalPct: string }
type PlanChange = { planId: string; amplificationPct: string; expectedRevision: number }
export type PlanScenarioEditorRequest = { planId?: string; customerId?: string; requestId: number }

function displayPercent(value: string | undefined) {
  return `${Number(value ?? 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}%`
}

function displayTon(value: string | undefined) {
  if (value === undefined || value === null || value === '') return '待确认'
  const number = Number(value)
  return Number.isFinite(number) ? `${number.toLocaleString('zh-CN', { maximumFractionDigits: 3 })} 吨` : '待确认'
}

function sumPlanSplit(plan: CustomerPlanRow, field: 'remainingQtyTon' | 'adjustedQtyTon' | 'extraQtyTon') {
  if (!plan.splits.length || plan.splits.some((split) => split[field] === undefined)) return undefined
  return String(plan.splits.reduce((total, split) => total + Number(split[field]), 0))
}

function normalizedPercent(value: string) {
  const parsed = parsePlanAmplificationPercentText(value)
  return parsed.ok ? parsed.value : null
}

function stepPercent(value: string, direction: -1 | 1) {
  const parsed = normalizedPercent(value)
  const base = parsed === null ? 100 : Number(parsed)
  return Math.min(9999.99, Math.max(100, Math.round((base + direction * 10) * 100) / 100)).toFixed(2)
}

function snapshotPlans(plans: CustomerPlanRow[]): Record<string, DraftRow> {
  return Object.fromEntries(plans.map((plan) => [plan.id, {
    amplificationPct: String(plan.amplificationPct ?? '100.00'),
    expectedRevision: plan.amplificationRevision ?? 0,
    originalPct: String(plan.amplificationPct ?? '100.00'),
  }]))
}


function warehouseSummary(plan: CustomerPlanRow, warehouses: WarehouseRow[]) {
  const names = new Map(warehouses.map((warehouse) => [warehouse.id, warehouse.warehouse_name]))
  return plan.splits.map((split) => names.get(split.warehouseId) ?? '港口大仓待确认')
    .filter((name, index, all) => all.indexOf(name) === index).join('、') || '港口大仓待确认'
}

export function PlanScenarioControl({
  customers,
  products = [],
  warehouses = [],
  plans = [],
  canEdit,
  canPush = false,
  publicationVersion = 0,
  personal = false,
  loading = false,
  loadError,
  onReload,
  onApply,
  onPreview,
  editorRequest,
}: {
  customers: Customer[]
  products?: Product[]
  warehouses?: WarehouseRow[]
  plans?: CustomerPlanRow[]
  canEdit: boolean
  canPush?: boolean
  publicationVersion?: number
  personal?: boolean
  loading?: boolean
  loadError?: string
  onReload?: () => void
  onApply: (changes: PlanChange[], publish?: { publishToAll: true; expectedVersion: number }) => Promise<void>
  onPreview?: (change: PlanChange) => Promise<CustomerPlanRow>
  /** Opens the shared editor from another Stoka workspace without duplicating its settings UI. */
  editorRequest?: PlanScenarioEditorRequest
}) {
  const [pushToAll, setPushToAll] = useState(false)
  const [openingPublicationVersion, setOpeningPublicationVersion] = useState(0)
  const [editorOpen, setEditorOpen] = useState(false)
  const [showSummary, setShowSummary] = useState(false)
  const [draft, setDraft] = useState<Record<string, DraftRow>>({})
  const [editingPlans, setEditingPlans] = useState<CustomerPlanRow[]>([])
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [previews, setPreviews] = useState<Record<string, { pct: string; row?: CustomerPlanRow; failed?: boolean }>>({})
  const previewRequests = useRef(new Map<string, Promise<CustomerPlanRow>>())
  const previewLanes = useRef({ next: 0, tails: Array.from({ length: 4 }, () => Promise.resolve()) })
  const [activeCustomerId, setActiveCustomerId] = useState<string | null>(null)
  const [focusVersion, setFocusVersion] = useState(0)
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const leaveTimer = useRef<number | null>(null)
  const suppressSummaryRef = useRef(false)
  const focusPlanId = useRef<string | null>(null)
  const handledEditorRequestId = useRef<number | null>(null)
  const customerById = useMemo(() => new Map(customers.map((customer) => [customer.id, customer])), [customers])
  const productById = useMemo(() => new Map(products.map((product) => [product.id, product])), [products])
  const sortedPlans = useMemo(() => plans.filter((plan) => plan.status === 'active').sort((left, right) => {
    const customer = (customerById.get(left.customerId)?.customer_name ?? '').localeCompare(customerById.get(right.customerId)?.customer_name ?? '', 'zh-Hans-CN')
    return customer || left.planStartDate.localeCompare(right.planStartDate) || left.id.localeCompare(right.id)
  }), [customerById, plans])
  const amplifiedCount = sortedPlans.filter((plan) => Number(plan.amplificationPct ?? 100) !== 100).length

  useEffect(() => () => {
    if (leaveTimer.current !== null) window.clearTimeout(leaveTimer.current)
  }, [])
  useEffect(() => {
    if (!editorOpen || !focusPlanId.current) return
    document.getElementById(`${id}-${focusPlanId.current}`)?.focus()
    focusPlanId.current = null
  }, [activeCustomerId, editorOpen, focusVersion, id])

  function clearLeaveTimer() {
    if (leaveTimer.current !== null) window.clearTimeout(leaveTimer.current)
    leaveTimer.current = null
  }
  const targetPlanFor = useCallback((request?: Omit<PlanScenarioEditorRequest, 'requestId'>) => {
    return request?.planId ? sortedPlans.find((plan) => plan.id === request.planId)
      : request?.customerId ? sortedPlans.find((plan) => plan.customerId === request.customerId)
        : sortedPlans[0]
  }, [sortedPlans])
  const beginEditing = useCallback((request?: Omit<PlanScenarioEditorRequest, 'requestId'>) => {
    if (leaveTimer.current !== null) window.clearTimeout(leaveTimer.current)
    leaveTimer.current = null
    setShowSummary(false)
    const target = targetPlanFor(request)
    focusPlanId.current = target?.id ?? null
    setFocusVersion((version) => version + 1)
    if (editorOpen) {
      if (target) setActiveCustomerId(target.customerId)
      return
    }
    previewRequests.current.clear()
    setPreviews({})
    setPushToAll(false)
    setOpeningPublicationVersion(publicationVersion)
    setEditingPlans(sortedPlans)
    setDraft(snapshotPlans(sortedPlans))
    setErrors({})
    setSaveError(null)
    setActiveCustomerId(target?.customerId ?? sortedPlans[0]?.customerId ?? null)
    setEditorOpen(true)
  }, [editorOpen, publicationVersion, sortedPlans, targetPlanFor])
  useEffect(() => {
    if (!editorRequest || handledEditorRequestId.current === editorRequest.requestId) return
    handledEditorRequestId.current = editorRequest.requestId
    beginEditing(editorRequest)
  }, [beginEditing, editorRequest])
  function closeEditor(force = false) {
    if (saving && !force) return
    setEditorOpen(false)
    setActiveCustomerId(null)
    setErrors({})
    setSaveError(null)
    suppressSummaryRef.current = true
    window.setTimeout(() => {
      trigger.current?.focus()
      window.setTimeout(() => { suppressSummaryRef.current = false }, 0)
    }, 0)
  }
  function setPlanPercent(planId: string, amplificationPct: string, openingRow?: DraftRow) {
    setDraft((current) => ({ ...current, [planId]: current[planId] ? { ...current[planId], amplificationPct } : openingRow ?? { amplificationPct, expectedRevision: 0, originalPct: amplificationPct } }))
    setErrors((current) => {
      const next = { ...current }
      delete next[planId]
      return next
    })
    setSaveError(null)
  }
  async function apply() {
    const nextErrors: Record<string, string> = {}
    const changes: PlanChange[] = []
    for (const plan of editingPlans) {
      const current = draft[plan.id]
      if (!current) continue
      const parsed = normalizedPercent(current.amplificationPct)
      if (parsed === null) {
        nextErrors[plan.id] = '计划放大比例需为 100%–9999.99%，最多两位小数。'
      } else if (pushToAll || parsed !== current.originalPct) {
        changes.push({ planId: plan.id, amplificationPct: parsed, expectedRevision: current.expectedRevision })
      }
    }
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length) {
      const invalid = editingPlans.find((plan) => nextErrors[plan.id])
      if (invalid) {
        focusPlanId.current = invalid.id
        setFocusVersion((version) => version + 1)
        setActiveCustomerId(invalid.customerId)
      }
      return
    }
    if (!changes.length) return closeEditor()
    setSaving(true)
    setSaveError(null)
    try {
      if (pushToAll) await onApply(changes, { publishToAll: true, expectedVersion: openingPublicationVersion })
      else await onApply(changes)
      closeEditor(true)
    } catch {
      setSaveError('未能确认保存结果。请关闭弹窗并重新读取，核对最新计划后再调整。')
    } finally {
      setSaving(false)
    }
  }

  const changedCount = Object.values(draft).filter((row) => normalizedPercent(row.amplificationPct) !== row.originalPct).length
  const triggerText = loadError ? '读取失败' : loading ? '正在读取计划' : amplifiedCount ? `${amplifiedCount} 条计划已放大` : '全部计划为 100%'
  const customerTabs = useMemo(() => {
    const grouped = new Map<string, CustomerPlanRow[]>()
    for (const plan of editingPlans) grouped.set(plan.customerId, [...(grouped.get(plan.customerId) ?? []), plan])
    return [...grouped.entries()].map(([customerId, customerPlans]) => ({
      customerId,
      label: customerById.get(customerId)?.customer_name ?? '客户待确认',
      count: customerPlans.length,
    }))
  }, [customerById, editingPlans])
  const displayedPlans = useMemo(() => editingPlans.filter((plan) => plan.customerId === (activeCustomerId ?? customerTabs[0]?.customerId)), [activeCustomerId, customerTabs, editingPlans])
  useEffect(() => {
    if (!editorOpen || !onPreview) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      for (const plan of displayedPlans) {
        const current = draft[plan.id]
        const pct = current && normalizedPercent(current.amplificationPct)
        if (!pct || Number(pct) === Number(current.originalPct)) continue
        const key = JSON.stringify([plan.id, pct, current.expectedRevision])
        let pending = previewRequests.current.get(key)
        if (!pending) {
          const lane = previewLanes.current.next++ % previewLanes.current.tails.length
          pending = previewLanes.current.tails[lane].then(() => onPreview({ planId: plan.id, amplificationPct: pct, expectedRevision: current.expectedRevision }))
          previewLanes.current.tails[lane] = pending.then(() => undefined, () => undefined)
          previewRequests.current.set(key, pending)
        }
        void pending
          .then((row) => { if (!cancelled) setPreviews((previous) => ({ ...previous, [plan.id]: { pct, row } })) })
          .catch(() => {
            if (previewRequests.current.get(key) === pending) previewRequests.current.delete(key)
            if (!cancelled) setPreviews((previous) => ({ ...previous, [plan.id]: { pct, failed: true } }))
          })
      }
    }, 200)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [displayedPlans, draft, editorOpen, onPreview])

  return <>
    <FloatingAction
      active={showSummary || editorOpen}
      className="stoka-plan-scenario__trigger"
      aria-controls={`${id}-summary`}
      aria-expanded={showSummary || editorOpen}
      aria-haspopup="dialog"
      disabled={loading || Boolean(loadError)}
      icon={<Gauge aria-hidden="true" size={16} />}
      label="计划放大"
      ref={trigger}
      title={`计划放大设置，${triggerText}`}
      onBlur={() => { clearLeaveTimer(); leaveTimer.current = window.setTimeout(() => setShowSummary(false), 120) }}
      onClick={() => beginEditing()}
      onFocus={() => { if (loading || loadError || suppressSummaryRef.current) return; clearLeaveTimer(); if (!editorOpen) setShowSummary(true) }}
      onPointerEnter={() => { if (loading || loadError) return; clearLeaveTimer(); if (!editorOpen) setShowSummary(true) }}
      onPointerLeave={() => { clearLeaveTimer(); leaveTimer.current = window.setTimeout(() => setShowSummary(false), 120) }}
    />
    <FloatingPopover
      anchorRef={trigger}
      className="stoka-plan-scenario__summary"
      exclusiveGroup="stoka-tools"
      id={`${id}-summary`}
      label="计划放大概览"
      open={showSummary && !editorOpen}
      placement="bottom-end"
      role="dialog"
      width={420}
      onClose={() => setShowSummary(false)}
      onPointerEnter={clearLeaveTimer}
      onPointerLeave={() => { clearLeaveTimer(); leaveTimer.current = window.setTimeout(() => setShowSummary(false), 120) }}
    >
      <div className="stoka-plan-scenario__summary-heading"><strong>{personal ? '当前页面计划放大' : '全员计划放大'}</strong><small>{personal ? '个人临时设置' : '尚未推送的计划使用原始量'}</small></div>
      {loadError ? <div className="stoka-plan-scenario__summary-error"><span>计划放大读取失败</span>{onReload ? <Button icon={<RefreshCw aria-hidden="true" size={14} />} onClick={onReload}>重新读取</Button> : null}</div> : loading ? <LoadingState message="正在读取已保存计划" /> : sortedPlans.length ? <ScrollArea className="stoka-plan-scenario__summary-scroll" viewportClassName="stoka-plan-scenario__summary-viewport"><ul>{sortedPlans.map((plan) => {
        const customer = customerById.get(plan.customerId)
        const product = productById.get(plan.productId)
        return <li key={plan.id} className="stoka-plan-scenario__summary-row"><div className="stoka-plan-scenario__summary-identity"><strong>{customer?.customer_name ?? '客户待确认'}</strong><span className="stoka-plan-scenario__summary-detail">{formatPlanPeriod(plan.planStartDate, plan.planEndDate)} · {product?.product_name ?? '产品待确认'}{product ? ` · ${productSpecification(product) || '规格待确认'}` : ''}</span><span className="stoka-plan-scenario__summary-detail">仓库：{warehouseSummary(plan, warehouses)}</span></div><span className="stoka-plan-scenario__summary-percent">{displayPercent(plan.amplificationPct)}</span></li>
      })}</ul></ScrollArea> : <small>当前没有可查看的已保存计划</small>}
      <Button disabled={loading || Boolean(loadError)} className="stoka-plan-scenario__summary-action" icon={<Gauge aria-hidden="true" size={14} />} onClick={() => beginEditing()}>{canEdit ? '打开计划放大设置' : '查看计划放大设置'}</Button>
    </FloatingPopover>
    {createPortal(<Modal className="stoka-plan-scenario-modal" open={editorOpen} onClose={closeEditor} title="计划放大设置" titleIcon={<Gauge aria-hidden="true" size={18} />}>
      <p className="stoka-plan-scenario-modal__intro">{pushToAll ? '推送后所有用户将采用这些设置。' : '仅当前页面生效，刷新后恢复全员设置。'}<HelpTip label="计划放大作用说明" content="原始计划保持不变，调整后的比例用于库存透视。" /></p>
      {loadError ? <ErrorState message="无法读取计划放大设置，请重新读取后再调整。" action={onReload ? <Button icon={<RefreshCw aria-hidden="true" size={14} />} onClick={onReload}>重新读取</Button> : undefined} /> : loading ? <LoadingState message="正在读取已保存计划" /> : editingPlans.length ? <>
        <div className="stoka-plan-scenario-editor-tabs" role="tablist" aria-label="按客户切换计划">
          {customerTabs.map((tab) => <Button aria-controls={`${id}-customer-panel`} aria-selected={tab.customerId === activeCustomerId} className="stoka-plan-scenario-editor-tabs__tab" id={`${id}-customer-tab-${tab.customerId}`} key={tab.customerId} onClick={() => setActiveCustomerId(tab.customerId)} onKeyDown={(event) => {
            const index = customerTabs.findIndex((item) => item.customerId === tab.customerId)
            const next = event.key === 'ArrowRight' ? (index + 1) % customerTabs.length : event.key === 'ArrowLeft' ? (index - 1 + customerTabs.length) % customerTabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? customerTabs.length - 1 : null
            if (next === null) return
            event.preventDefault()
            const nextTab = customerTabs[next]
            setActiveCustomerId(nextTab.customerId)
            document.getElementById(`${id}-customer-tab-${nextTab.customerId}`)?.focus()
          }} role="tab" tabIndex={tab.customerId === activeCustomerId ? 0 : -1} variant={tab.customerId === activeCustomerId ? 'primary' : 'secondary'}>{tab.label}<span aria-label={`${tab.count} 条计划`}> {tab.count}</span></Button>)}
        </div>
        <ScrollArea className="stoka-plan-scenario-editor-scroll" viewportClassName="stoka-plan-scenario-editor-viewport"><div aria-labelledby={activeCustomerId ? `${id}-customer-tab-${activeCustomerId}` : undefined} className="stoka-plan-scenario-editor" id={`${id}-customer-panel`} role="tabpanel">{displayedPlans.map((plan) => {
          const customer = customerById.get(plan.customerId)
          const product = productById.get(plan.productId)
          const current = draft[plan.id]?.amplificationPct ?? String(plan.amplificationPct ?? '100.00')
          const remaining = sumPlanSplit(plan, 'remainingQtyTon')
          const normalized = normalizedPercent(current)
          const isSaved = normalized !== null && Number(normalized) === Number(plan.amplificationPct ?? 100)
          const preview = previews[plan.id]?.pct === normalized ? previews[plan.id] : undefined
          const amountPlan = isSaved ? plan : preview?.row
          const adjusted = {
            adjusted: amountPlan ? sumPlanSplit(amountPlan, 'adjustedQtyTon') : undefined,
            extra: amountPlan ? sumPlanSplit(amountPlan, 'extraQtyTon') : undefined,
          }
          return <section className="stoka-plan-scenario-editor__row" key={plan.id}>
            <div className="stoka-plan-scenario-editor__identity"><span>{formatPlanPeriod(plan.planStartDate, plan.planEndDate)} · {product?.product_name ?? '产品待确认'}{product ? ` · ${productSpecification(product) || '规格待确认'}` : ''}</span><small>仓库：{warehouseSummary(plan, warehouses)}</small></div>
            <dl className="stoka-plan-scenario-editor__amounts"><div><dt>原始计划</dt><dd>{displayTon(plan.totalQtyTon)}</dd></div><div><dt>剩余计划</dt><dd>{displayTon(remaining)}</dd></div><div><dt>调整后剩余</dt><dd>{displayTon(adjusted.adjusted)}</dd></div><div><dt>放大新增</dt><dd>{displayTon(adjusted.extra)}</dd></div></dl>
            {!isSaved && preview?.failed ? <ErrorState message="预览读取失败，请重新输入比例或关闭后重试。" /> : null}
            <div className="stoka-plan-scenario-editor__input"><span className="stoka-plan-scenario-editor__input-label">计划放大比例</span><div className="stoka-plan-scenario-editor__stepper"><IconButton disabled={!canEdit || saving} icon={<Minus aria-hidden="true" size={15} />} label="计划放大减少 10%" onClick={() => setPlanPercent(plan.id, stepPercent(current, -1), draft[plan.id])} /><Field disabled={!canEdit || saving} highlight={Boolean(errors[plan.id])} id={`${id}-${plan.id}`} inputMode="decimal" label={`${customer?.customer_name ?? '客户'} ${formatPlanPeriod(plan.planStartDate, plan.planEndDate)}计划放大比例（%）`} onChange={(value) => setPlanPercent(plan.id, value, draft[plan.id])} value={current} /><IconButton disabled={!canEdit || saving} icon={<Plus aria-hidden="true" size={15} />} label="计划放大增加 10%" onClick={() => setPlanPercent(plan.id, stepPercent(current, 1), draft[plan.id])} /></div>{errors[plan.id] ? <small className="stoka-plan-scenario-editor__error">{errors[plan.id]}</small> : null}</div>
          </section>
        })}</div></ScrollArea>
        {saveError ? <ErrorState message={saveError} /> : null}{Object.keys(errors).length ? <ErrorState message="请先修正标记的计划放大比例，再保存。" /> : null}
        <div className="stoka-plan-scenario-modal__meta"><Button disabled={!canEdit || saving} icon={<RotateCcw aria-hidden="true" size={14} />} onClick={() => { setDraft((current) => Object.fromEntries(Object.entries(current).map(([planId, row]) => [planId, { ...row, amplificationPct: '100.00' }]))); setErrors({}); setSaveError(null) }}>全部恢复 100%</Button><small aria-live="polite">已修改 {changedCount} 条计划；支持 100%–9999.99%，最多两位小数。</small></div>
        <ModalActions align="end" className="stoka-plan-scenario-modal__actions">{canPush ? <Checkbox className="stoka-plan-scenario__push" checked={pushToAll} disabled={saving} onCheckedChange={(value) => setPushToAll(value === true)}>推送给所有人</Checkbox> : null}<Button disabled={saving} onClick={() => closeEditor()}>取消</Button>{canEdit ? <Button disabled={saving || (!changedCount && !pushToAll)} variant="primary" onClick={() => void apply()}>{saving ? '正在应用…' : pushToAll ? '保存并推送' : '应用到当前页面'}</Button> : null}</ModalActions>
      </> : <EmptyState message="当前没有可调整的已保存计划" />}
    </Modal>, document.body)}
  </>
}
