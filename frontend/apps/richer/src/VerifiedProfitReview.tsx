import { errorMessage } from './errorMessage'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button } from '@trada/ui/controls'
import { CheckboxField, Field, FormGrid, SelectField, TextAreaField } from '@trada/ui/form'
import { Stack } from '@trada/ui/layout'
import { Modal, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import type { Bootstrap, Currency, TradeDeal } from './api'
import { verifiedProfitApi, type VerifiedProfitAdjustmentTreatment, type VerifiedProfitComponentDeclaration, type VerifiedProfitComponentState, type VerifiedProfitReview } from './verifiedProfitApi'
import { contributionApi, type ContributionReport } from './contributionApi'
import './verifiedProfitReview.css'

type ComponentKey = 'freight' | 'directCost' | 'otherCost' | 'adjustments' | 'specialLoss'
type UiComponent = Omit<VerifiedProfitComponentDeclaration, 'state'> & { state: VerifiedProfitComponentState | '' }
type Draft = Record<ComponentKey, UiComponent> & { adjustments: UiComponent & { decisions: Array<{ itemId: string; treatment: VerifiedProfitAdjustmentTreatment | '' }> } }
const states: Array<{ value: VerifiedProfitComponentState; label: string }> = [{ value: 'verified_complete', label: '已核实' }, { value: 'verified_zero', label: '核实为零' }, { value: 'not_applicable', label: '不适用' }]
const labels: Record<ComponentKey, string> = { freight: '运费', directCost: '直接成本', otherCost: '其他费用', adjustments: '差异调整', specialLoss: '特殊损失' }
const sourceLabels = { freight_orders: '运费单', profit_snapshots: '直接成本快照', other_costs: '其他费用', contract_amount_items: '合同额外金额', none: '无来源' } as const

function monthNow() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit' }).format(new Date()) }
function blank(source: VerifiedProfitComponentDeclaration['source']): UiComponent { return { state: '', source, sourceIds: [], verificationBasis: '', evidenceDocumentIds: [] } }
function amount(value: string, currency: Currency) { const [whole = '0', fraction = ''] = value.split('.'); return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${fraction ? `.${fraction}` : ''} ${currency}` }
function uuid() { return globalThis.crypto?.randomUUID?.() ?? `verified-profit-${Date.now()}-${Math.random().toString(36).slice(2)}` }

function draftFor(review: VerifiedProfitReview): Draft {
  if (review.currentDeclaration) return review.currentDeclaration.components
  return { freight: blank('none'), directCost: blank('none'), otherCost: blank('none'), adjustments: { ...blank('none'), decisions: review.components.adjustments.items.map(row => ({ itemId: row.id, treatment: '' })) }, specialLoss: blank('none') }
}

function ComponentReview({ name, value, documents, candidates = [], readOnly, onChange, children, currency }: { currency: Currency; name: ComponentKey; value: UiComponent | Draft['adjustments']; documents: Bootstrap['documents']; candidates?: VerifiedProfitReview['components']['freight']['candidates']; readOnly: boolean; onChange: (next: UiComponent | Draft['adjustments']) => void; children?: ReactNode }) {
  const available = documents
  const chooseState = (state: VerifiedProfitComponentState | '') => onChange(state === 'verified_zero' || state === 'not_applicable' ? { ...value, state, source: 'none', sourceIds: [], evidenceDocumentIds: [] } : { ...value, state })
  const chooseSource = (source: VerifiedProfitComponentDeclaration['source']) => { const candidate = candidates.find(row => row.source === source); onChange({ ...value, source, sourceIds: candidate?.sourceIds ?? [], evidenceDocumentIds: candidate?.evidenceDocumentIds ?? [] }) }
  return <section className="richer-verified-profit-component" aria-labelledby={`verified-profit-${name}`}><div><strong id={`verified-profit-${name}`}>{labels[name]}</strong><span>{sourceLabels[value.source]}</span></div><FormGrid onSubmit={event => event.preventDefault()}>
    <SelectField disabled={readOnly} label="核实结论" value={value.state} options={[{ value: '', label: '请选择核实结论' }, ...(name === 'specialLoss' ? states.filter(row => row.value !== 'verified_complete') : states)]} onChange={state => chooseState(state as VerifiedProfitComponentState | '')} sortOptions={false} />
    {value.state === 'verified_complete' && candidates.length ? <SelectField disabled={readOnly} label="核实来源" value={value.source === 'none' ? '' : value.source} options={[{ value: '', label: '请选择核实来源' }, ...candidates.map(row => ({ value: row.source, label: `${sourceLabels[row.source]}，${amount(row.amount, currency)}` }))]} onChange={source => chooseSource(source as VerifiedProfitComponentDeclaration['source'])} sortOptions={false} /> : null}
    <TextAreaField disabled={readOnly} label="核实依据" required value={value.verificationBasis} onChange={verificationBasis => onChange({ ...value, verificationBasis })} />
  </FormGrid>
  {children}
  <fieldset disabled={readOnly}><legend>明确证据</legend>{available.length ? available.map(document => <CheckboxField key={document.id} label={document.fileName} checked={value.evidenceDocumentIds.includes(document.id)} onCheckedChange={checked => onChange({ ...value, evidenceDocumentIds: checked ? [...value.evidenceDocumentIds, document.id] : value.evidenceDocumentIds.filter(id => id !== document.id) })} />) : <p>当前业务暂无可选附件。</p>}</fieldset></section>
}

export function VerifiedProfitReview({ boot, deal, onSaved, compact = false, initialMonth, initialCurrency, onSavingChange }: { boot: Bootstrap; deal: TradeDeal; onSaved: (declaration: import('./verifiedProfitApi').VerifiedProfitDeclaration) => void; compact?: boolean; initialMonth?: string; initialCurrency?: Currency; onSavingChange?: (saving: boolean) => void }) {
  const [opened, setOpened] = useState(false)
  const [innerSaving, setInnerSaving] = useState(false)
  const query = new URLSearchParams(window.location.search)
  const [month, setMonth] = useState(initialMonth ?? (/^\d{4}-(0[1-9]|1[0-2])$/.test(query.get('verifiedMonth') ?? '') ? query.get('verifiedMonth')! : monthNow()))
  const [currency, setCurrency] = useState<Currency>(initialCurrency ?? (boot.currencies.includes(query.get('verifiedCurrency') as Currency) ? query.get('verifiedCurrency') as Currency : deal.currency ?? boot.currencies[0] ?? 'CNY'))
  const [review, setReview] = useState<VerifiedProfitReview | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [contribution, setContribution] = useState<ContributionReport | null>(null)
  const [contributionError, setContributionError] = useState('')
  const [contributionReload, setContributionReload] = useState(0)
  const [dirty, setDirty] = useState(false)
  const { confirm, confirmDialog: confirmScopeDialog } = useConfirmDialog()
  const idempotency = useRef({ fingerprint: '', key: uuid() })
  const canEdit = Boolean(boot.capabilities.settle && (boot.actor.role === 'finance' || boot.actor.role === 'admin') && deal.status === 'active')
  const relatedIds = new Set([deal.id, ...boot.executions.filter(execution => execution.dealId === deal.id).map(execution => execution.id), ...boot.legalContracts.filter(contract => contract.dealId === deal.id).map(contract => contract.id), ...boot.settlementPeriods.filter(period => period.dealId === deal.id).map(period => period.id)])
  const dealDocuments = boot.documents.filter(document => relatedIds.has(document.linkedId))
  useEffect(() => { let live = true; setLoading(true); setError(''); setReview(null); setDraft(null); setDirty(false); void verifiedProfitApi.review(deal.id, month, currency).then(value => { if (!live) return; setReview(value); setDraft(draftFor(value)); setReason(value.currentDeclaration?.reason ?? ''); setDirty(false) }).catch(cause => live && setError(errorMessage(cause, '核实资料加载失败'))).finally(() => live && setLoading(false)); return () => { live = false } }, [deal.id, month, currency])
  useEffect(() => { if (!compact) return; let live = true; setContribution(null); setContributionError(''); void contributionApi.report({ mode: 'verified', dimension: 'trade_deal', dealId: deal.id, month, currency }).then(value => live && setContribution(value)).catch(cause => live && setContributionError(errorMessage(cause, '已核实结果加载失败'))); return () => { live = false } }, [compact, contributionReload, deal.id, month, currency])
  useEffect(() => { onSavingChange?.(saving); return () => onSavingChange?.(false) }, [onSavingChange, saving])
  const update = (key: ComponentKey, value: UiComponent | Draft['adjustments']) => { setDirty(true); setDraft(current => current ? { ...current, [key]: value } as Draft : current) }
  const evidenceDocumentIds = useMemo(() => [...new Set(draft ? Object.values(draft).flatMap(component => component.evidenceDocumentIds) : [])], [draft])
  const save = async () => { if (!review || !draft) return; const values = Object.values(draft); if (!reason.trim() || values.some(component => !component.verificationBasis.trim() || !component.state || (component.state === 'verified_complete' && component.source === 'none') || ('decisions' in component && component.decisions.some(decision => !decision.treatment)))) { setError('请明确每项结论、来源/调整处理方式和核实依据。'); return } const fingerprint = JSON.stringify({ month, currency, baseRevision: review.baseRevision, reason, evidenceDocumentIds, draft }); if (idempotency.current.fingerprint !== fingerprint) idempotency.current = { fingerprint, key: uuid() }; setSaving(true); setError(''); try { const declaration = await verifiedProfitApi.create(deal.id, { month, currency, baseRevision: review.baseRevision, reason: reason.trim(), evidenceDocumentIds, components: draft as unknown as import('./verifiedProfitApi').VerifiedProfitDeclaration['components'], idempotencyKey: idempotency.current.key }); setReview(current => current ? { ...current, currentDeclaration: declaration, baseRevision: declaration.revision } : current); setDirty(false); onSaved(declaration) } catch (cause) { setError(errorMessage(cause, '保存核实利润失败')) } finally { setSaving(false) } }
  const changeScope = (nextMonth: string, nextCurrency: Currency) => { const next = new URLSearchParams(window.location.search); next.set('verifiedMonth', nextMonth); next.set('verifiedCurrency', nextCurrency); window.history.replaceState(null, '', `${window.location.pathname}?${next}${window.location.hash}`); setMonth(nextMonth); setCurrency(nextCurrency) }
  const requestScopeChange = async (nextMonth: string, nextCurrency: Currency) => {
    if (nextMonth === month && nextCurrency === currency) return
    if (dirty && !saving) {
      const ok = await confirm({ title: '放弃未保存的核实修改？', message: '切换业务月份或币种将放弃当前尚未保存的核实选择，是否继续？', confirmLabel: '继续切换', cancelLabel: '留在当前' })
      if (!ok) return
    }
    setMonth(nextMonth)
    setCurrency(nextCurrency)
  }
  if (compact) { const bucket = contribution?.buckets.find(row => row.currency === currency); const row = bucket?.rows.find(item => item.dealId === deal.id); return <><Panel title="核实利润" actions={<Button onClick={() => setOpened(true)}>{canEdit ? '核实利润' : '查看核实结果'}</Button>}><FormGrid onSubmit={event => event.preventDefault()}><Field label="业务月份" type="month" value={month} onChange={value => changeScope(value, currency)} /><SelectField label="币种" value={currency} options={boot.currencies.map(value => ({ value, label: value }))} onChange={value => changeScope(month, value as Currency)} sortOptions={false} /></FormGrid>{contributionError ? <ErrorState message={contributionError} action={<Button onClick={() => setContributionReload(value => value + 1)}>重试</Button>} /> : !contribution ? <LoadingState message="正在加载已核实结果…" /> : row?.includedDealCount ? <div className="richer-verified-profit-result"><span>销售额 {amount(row.salesAmount, currency)}</span><span>实际业务利润 {amount(row.profitAmount, currency)}</span><span>利润率 {row.profitRate === null ? '不适用' : `${row.profitRate}%`}</span><strong>已纳入执行 {row.includedExecutionCount} / {row.selectedExecutionCount}</strong></div> : <EmptyState title="待核实" message="当前月份尚无完整核实证据。" />}</Panel><Modal mobilePresentation="sheet" open={opened} title="业务利润核实" hideCloseButton={innerSaving} closeOnEscape={!innerSaving} onClose={() => !innerSaving && setOpened(false)}><VerifiedProfitReview boot={boot} deal={deal} initialMonth={month} initialCurrency={currency} onSavingChange={setInnerSaving} onSaved={declaration => { setContribution(null); setContributionReload(value => value + 1); onSaved(declaration); setOpened(false) }} /></Modal></> }
  return <Panel title={compact ? '核实利润' : '业务利润核实'}><Stack compact>
    {confirmScopeDialog}
    <FormGrid onSubmit={event => event.preventDefault()}><Field disabled={saving} label="业务月份" type="month" value={month} onChange={value => void requestScopeChange(value, currency)} /><SelectField disabled={saving} label="币种" value={currency} options={boot.currencies.map(value => ({ value, label: value }))} onChange={value => void requestScopeChange(month, value as Currency)} sortOptions={false} /></FormGrid>
    {dirty && !saving ? <p role="status">当前有未保存的核实修改，切换月份或币种前会先提醒确认。</p> : null}
    {loading ? <LoadingState message="正在加载核实资料…" /> : error && !draft ? <ErrorState message={error} /> : review && draft ? <><div className="richer-verified-profit-result"><span>已对账应收 {amount(review.settlement.revenueAmount, currency)}</span><span>已对账应付 {amount(review.settlement.purchaseAmount, currency)}</span>{review.currentDeclaration ? <strong>当前已核实声明：第 {review.currentDeclaration.revision} 版</strong> : <strong>尚未生成已核实声明</strong>}</div>{review.blockers.length ? <ErrorState message={review.blockers.map(row => row.message).join('；')} /> : null}
      <ComponentReview currency={currency} name="freight" value={draft.freight} documents={dealDocuments} candidates={review.components.freight.candidates} readOnly={!canEdit || saving} onChange={value => update('freight', value)} />
      <ComponentReview currency={currency} name="directCost" value={draft.directCost} documents={dealDocuments} candidates={review.components.directCost.candidates} readOnly={!canEdit || saving} onChange={value => update('directCost', value)} />
      <ComponentReview currency={currency} name="otherCost" value={draft.otherCost} documents={dealDocuments} candidates={review.components.otherCost.candidates} readOnly={!canEdit || saving} onChange={value => update('otherCost', value)} />
      <ComponentReview currency={currency} name="adjustments" value={draft.adjustments} documents={dealDocuments} candidates={[{ source: 'contract_amount_items', sourceIds: review.components.adjustments.sourceIds, evidenceDocumentIds: review.components.adjustments.items.flatMap(item => item.evidenceDocumentId ? [item.evidenceDocumentId] : []), amount: '' }]} readOnly={!canEdit || saving} onChange={value => update('adjustments', { ...value, decisions: 'decisions' in value ? value.decisions : draft.adjustments.decisions })}>{review.components.adjustments.items.map(item => <div className="richer-verified-profit-adjustment" key={item.id}><span>{amount(item.amount, currency)}</span><SelectField disabled={!canEdit || saving} label="处理方式" value={draft.adjustments.decisions.find(row => row.itemId === item.id)?.treatment ?? ''} options={[{ value: '', label: '请选择处理方式' }, ...item.allowedTreatments.map(value => ({ value, label: ({ included_in_receivable: '计入应收', included_in_payable: '计入应付', sales_adjustment: '调整销售额', purchase_adjustment: '调整采购额', profit_increase: '增加利润', profit_decrease: '减少利润' })[value] }))]} onChange={treatment => update('adjustments', { ...draft.adjustments, decisions: draft.adjustments.decisions.map(row => row.itemId === item.id ? { ...row, treatment: treatment as VerifiedProfitAdjustmentTreatment | '' } : row) })} sortOptions={false} /></div>)}</ComponentReview>
      <ComponentReview currency={currency} name="specialLoss" value={draft.specialLoss} documents={dealDocuments} readOnly={!canEdit || saving} onChange={value => update('specialLoss', value)} />
      <TextAreaField disabled={!canEdit || saving} label="本次核实说明" required value={reason} onChange={setReason} />
      {error ? <ErrorState message={error} /> : null}{review.currentDeclaration ? <p>当前为第 {review.currentDeclaration.revision} 次核实版本。</p> : null}
      {canEdit ? <Button disabled={!review.canSubmit} loading={saving} loadingLabel="正在保存核实结果…" variant="primary" onClick={() => void save()}>保存核实利润</Button> : <p>当前账号仅可查看核实结果。</p>}
    </> : <EmptyState title="暂无核实资料" message="选择业务月份和币种后重试。" />}
  </Stack></Panel>
}

export function VerifiedProfitReviewEntry(props: Parameters<typeof VerifiedProfitReview>[0]) { return <VerifiedProfitReview {...props} compact /> }
