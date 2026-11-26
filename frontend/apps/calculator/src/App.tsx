import { AccountThemeProvider } from '../../../integrations/themePreference'
import { FeishuSettingsProvider, FeishuSettingsSidebarAction, FeishuSettingsMobileAction } from '../../../integrations/feishuIdentity'
import { SidebarUserMenu, SidebarUserMenuAction } from '@trada/ui/shell'
import { useEffect, useMemo, useState } from 'react'
import { Calculator, FilePlus2, LogOut, Plus, Save, Trash2 } from 'lucide-react'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { appBrandFor, appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { AccessDeniedScreen, PassAuthRedirectScreen, SessionExpiredDialog } from '@trada/ui/authScreens'
import { Button, RollingNumber } from '@trada/ui/controls'
import { Field, FormGrid, NumericField, SearchField, SelectField } from '@trada/ui/form'
import { PageActions } from '@trada/ui/layout'
import { AppShell, MobileMenuLogoutAction } from '@trada/ui/shell'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { Page, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, FullscreenState, LoadingState } from '@trada/ui/states'
import { notifySessionRevoked, useIdleSessionGuard, useUnsavedChangesGuard } from '@trada/ui/sessionGuard'
import { createToastDispatcher } from '@trada/ui/toast'
import { checkPassAuthSession } from '../../../integrations/passAuthSession'

import { ApiError, CALCULATOR_SESSION_EXPIRED_EVENT, calculatorApi, type AdditionalCost, type CalculationInput, type CalculationResult, type SavedCalculation, type Unit } from './api'

const UNIT_OPTIONS = [{ value: 'kg', label: '每 KG' }, { value: 'ton', label: '每吨' }, { value: 'piece', label: '每件' }, { value: 'carton', label: '每箱' }]
const CURRENCY_OPTIONS = ['CNY', 'USD', 'EUR', 'HKD'].map((value) => ({ value, label: value }))
const PREPAYMENT_OPTIONS = [{ value: '0', label: '交货时付款（不提前）' }, { value: '15', label: '提前 15 天付款' }, { value: '30', label: '提前 30 天付款' }, { value: '45', label: '提前 45 天付款' }, { value: '60', label: '提前 60 天付款' }, { value: '90', label: '提前 90 天付款' }, { value: 'custom', label: '自定义提前天数' }]
const RECEIVABLE_OPTIONS = [{ value: '0', label: '现款（0 天）' }, { value: '15', label: '账期 15 天' }, { value: '30', label: '账期 30 天' }, { value: '45', label: '账期 45 天' }, { value: '60', label: '账期 60 天' }, { value: '90', label: '账期 90 天' }, { value: 'custom', label: '自定义账期' }]
const COST_TYPES = [{ value: 'freight', label: '运费' }, { value: 'warehouse', label: '仓储费' }, { value: 'insurance', label: '保险费' }, { value: 'handling', label: '装卸费' }, { value: 'tax', label: '税费' }, { value: 'other', label: '其他成本' }]
const METHOD_OPTIONS = [{ value: 'per_unit', label: '按计价单位' }, { value: 'fixed', label: '整份合同固定金额' }, { value: 'per_vehicle', label: '按车计费' }]
const APP_BRAND = appBrandFor('calculator')
const APP_SWITCH_OPTIONS = appSwitchOptionsFor('calculator')
const unitLabel: Record<Unit, string> = { kg: 'KG', ton: '吨', piece: '件', carton: '箱' }
const id = () => globalThis.crypto?.randomUUID?.() ?? `cost-${Date.now()}-${Math.random()}`
const defaultCosts = (): AdditionalCost[] => [
  { id: id(), type: 'freight', name: '运费', method: 'per_vehicle', amount: '0', vehicleLoad: '30', vehicleLoadUnit: 'ton' },
  { id: id(), type: 'warehouse', name: '仓储费', method: 'per_unit', amount: '0' },
]
const emptyInput = (): CalculationInput => ({ currency: 'CNY', unit: 'ton', quantity: '1', purchasePrice: '0', purchaseTerms: { prepaymentDays: 0, annualRate: '6' }, salePrice: '0', saleTerms: { days: 0, annualRate: '6' }, costs: defaultCosts() })
const standardDays = [0, 15, 30, 45, 60, 90]
function customDayModes(input: CalculationInput) {
  return {
    purchase: !standardDays.includes(input.purchaseTerms.prepaymentDays),
    sale: !standardDays.includes(input.saleTerms.days),
  }
}
function amount(value: number, currency: string) { return new Intl.NumberFormat('zh-CN', { style: 'currency', currency, maximumFractionDigits: 2 }).format(value) }
function normalizeSavedInput(value: CalculationInput): CalculationInput {
  const legacyPurchaseTerms = value.purchaseTerms as CalculationInput['purchaseTerms'] & { days?: number }
  return { ...value, purchaseTerms: { prepaymentDays: legacyPurchaseTerms.prepaymentDays ?? 0, annualRate: legacyPurchaseTerms.annualRate ?? '6' } }
}
function requestedCalculationId() { return new URLSearchParams(window.location.search).get('record') }
function replaceCalculationId(recordId: string | null) {
  const params = new URLSearchParams(window.location.search)
  if (recordId) params.set('record', recordId)
  else params.delete('record')
  const search = params.toString()
  window.history.replaceState(window.history.state, '', `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`)
}

const notifyCalculatorToast = createToastDispatcher('calculator:toast')

export default function App() {
  const [authUserId, setAuthUserId] = useState<string | null>(null)
  const [input, setInput] = useState<CalculationInput>(emptyInput)
  const [customDays, setCustomDays] = useState({ purchase: false, sale: false })
  const [records, setRecords] = useState<SavedCalculation[]>([]); const [selectedId, setSelectedId] = useState<string | null>(null); const [name, setName] = useState('')
  const [recordQuery, setRecordQuery] = useState('')
  const [dirty, setDirty] = useState(false)
  const [actorName, setActorName] = useState(''); const [admin, setAdmin] = useState(false); const [collapsed, setCollapsed] = useState(false); const [menuOpen, setMenuOpen] = useState(false)
  const [loading, setLoading] = useState(true); const [authStatus, setAuthStatus] = useState<number | null>(null); const [error, setError] = useState(''); const [saving, setSaving] = useState(false); const [feedbackAction, setFeedbackAction] = useState('save'); const [nameError, setNameError] = useState('')
  const [loggingOut, setLoggingOut] = useState(false); const [logoutError, setLogoutError] = useState('')
  const [result, setResult] = useState<CalculationResult | null>(null); const [calculationError, setCalculationError] = useState('')
  const { confirm, confirmDialog } = useConfirmDialog()
  useUnsavedChangesGuard(dirty)
  const sessionExpired = useIdleSessionGuard({ checkSession: checkPassAuthSession, enabled: Boolean(actorName) && !loggingOut, passAuthKeepAlive: calculatorApi.refreshPassAuthSession, sessionExpiredEventName: CALCULATOR_SESSION_EXPIRED_EVENT })
  useEffect(() => { void calculatorApi.bootstrap().then((data) => { const requestedId = requestedCalculationId(); const requestedRecord = data.calculations.find((record) => record.id === requestedId); setRecords(data.calculations); setAuthUserId(data.actor.authUserId); setActorName(data.actor.displayName); setAdmin(data.actor.isPlatformAdmin); if (requestedRecord) { setSelectedId(requestedRecord.id); setName(requestedRecord.name); const savedInput = normalizeSavedInput(requestedRecord.input); setInput(savedInput); setCustomDays(customDayModes(savedInput)); setResult(requestedRecord.result); setDirty(false) } else if (requestedId) replaceCalculationId(null) }).catch((cause: unknown) => { if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) setAuthStatus(cause.status); else setError((cause instanceof ApiError && cause.message) || 'Calculator 加载失败') }).finally(() => setLoading(false)) }, [])
  useEffect(() => {
    if (!actorName) return undefined
    let active = true
    const timer = window.setTimeout(() => { void calculatorApi.calculate(input).then(({ result: next }) => { if (active) { setResult(next); setCalculationError('') } }).catch((cause: unknown) => { if (active) { setCalculationError((cause instanceof ApiError && cause.message) || '计算失败') } }) }, 180)
    return () => { active = false; window.clearTimeout(timer) }
  }, [actorName, input])
  function update<K extends keyof CalculationInput>(key: K, value: CalculationInput[K]) { setInput((current) => ({ ...current, [key]: value })); setDirty(true) }
  function updateCost(costId: string, patch: Partial<AdditionalCost>) { update('costs', input.costs.map((cost) => cost.id === costId ? { ...cost, ...patch } : cost)) }
  async function chooseRecord(record: SavedCalculation) {
    if (dirty && !(await confirm({ title: '放弃未保存的测算修改？', message: '当前测算内容尚未保存，切换记录将丢失未保存修改。', confirmLabel: '确认放弃' }))) return
    setNameError(''); setSelectedId(record.id); setName(record.name); const savedInput = normalizeSavedInput(record.input); setInput(savedInput); setCustomDays(customDayModes(savedInput)); setResult(record.result); setCalculationError(''); setMenuOpen(false); setDirty(false); replaceCalculationId(record.id)
  }
  async function newCalculation(skipConfirm = false) {
    if (!skipConfirm && dirty && !(await confirm({ title: '放弃未保存的测算修改？', message: '当前测算内容尚未保存，新建计算将清空当前输入。', confirmLabel: '确认放弃' }))) return
    setNameError(''); setSelectedId(null); setName(''); setInput(emptyInput()); setCustomDays({ purchase: false, sale: false }); setResult(null); setCalculationError(''); setDirty(false); setMenuOpen(false); replaceCalculationId(null)
  }
  async function save() {
    if (saving) return
    if (!name.trim()) { setNameError('请填写测算名称'); return }
    const selected = records.find(record => record.id === selectedId)
    if (selectedId && !selected) { setError('保存记录不存在，请重新打开记录'); return }
    setNameError('')
    setFeedbackAction('save')
    setSaving(true)
    setError('')
    try {
      const payload = selected
        ? await calculatorApi.update(selected.id, selected.version, name, input)
        : await calculatorApi.create(name, input)
      const saved = payload.calculation
      setRecords(current => [saved, ...current.filter(record => record.id !== saved.id)])
      setSelectedId(saved.id)
      setResult(saved.result)
      setDirty(false)
      notifyCalculatorToast('计算记录已保存', 'success')
      replaceCalculationId(saved.id)
    } catch (cause) {
      setError((cause instanceof ApiError && cause.message) || '保存失败')
    } finally {
      setSaving(false)
    }
  }
  async function removeRecord() { if (!selectedId || saving) return; const recordId = selectedId; const recordName = name || '当前记录'; if (!(await confirm({ title: '删除盈利测算记录', message: `确定删除“${recordName}”吗？`, impact: ['删除后无法恢复该份盈利测算记录。'], confirmLabel: '删除记录' }))) return; setFeedbackAction('delete'); setSaving(true); setError(''); try { await calculatorApi.remove(recordId); setRecords((current) => current.filter((record) => record.id !== recordId)); await newCalculation(true) } catch (cause) { setError((cause instanceof ApiError && cause.message) || '删除失败') } finally { setSaving(false) } }
  async function logout() { if (loggingOut) return; setLoggingOut(true); setLogoutError(''); try { await calculatorApi.logout(); notifySessionRevoked(); window.location.assign(`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.calculator}`) } catch { setLogoutError('退出失败，请重试。') } finally { setLoggingOut(false) } }
  const filteredRecords = useMemo(() => {
    const q = recordQuery.trim().toLowerCase()
    return q ? records.filter((record) => record.name.toLowerCase().includes(q)) : records
  }, [recordQuery, records])
  const recordNav = (mobile = false) => {
    const itemClass = mobile ? 'mobile-menu__item' : 'nav-item'
    return <><button className={itemClass} type="button" title="新建计算" onClick={() => void newCalculation()}><FilePlus2 size={15} /><span>新建计算</span></button>{!mobile && !collapsed && records.length > 0 ? <div className="calculator-nav-search"><SearchField ariaLabel="搜索历史测算" clearable placeholder="搜索记录" size="compact" value={recordQuery} onValueChange={setRecordQuery} /></div> : null}{filteredRecords.length ? filteredRecords.map((record) => <button aria-current={record.id === selectedId ? 'page' : undefined} className={record.id === selectedId ? `${itemClass} ${itemClass}--active` : itemClass} key={record.id} title={record.name} type="button" onClick={() => void chooseRecord(record)}><Calculator size={15} /><span className="nav-item__label">{record.name}</span></button>) : <span className="calculator-nav-empty">{records.length ? '无匹配记录' : '尚无保存记录'}</span>}</>
  }
  if (loading) return <FullscreenState loading><LoadingState message="Calculator 正在加载" /></FullscreenState>
  if (authStatus === 401) return <PassAuthRedirectScreen eyebrow={APP_BRAND.subtitle} module="calculator" />
  if (authStatus === 403) return <AccessDeniedScreen eyebrow={APP_BRAND.subtitle} heading="尚未开通 Calculator" message="请联系平台管理员在账号中心开通 Calculator 访问权限。" />
  if (!actorName) return <FullscreenState><ErrorState message={error || 'Calculator 加载失败'} action={<Button onClick={() => window.location.reload()}>重试</Button>} /></FullscreenState>
  return <AccountThemeProvider toastEventName="calculator:toast" authUserId={authUserId}><FeishuSettingsProvider key={actorName} disabled={sessionExpired}><AppShell collapsed={collapsed} onToggleCollapsed={() => setCollapsed((value) => !value)} brand={APP_BRAND} appSwitchOptions={APP_SWITCH_OPTIONS} version={getAppReleaseVersion('calculator')}
    nav={<nav aria-label="Calculator 保存记录" className="nav-list calculator-records">{recordNav()}</nav>}
    footer={<SidebarUserMenu productActions={<FeishuSettingsSidebarAction />} userIdentity={{ displayName: actorName, role: admin ? '管理员' : '普通用户' }}>
<SidebarUserMenuAction disabled={loggingOut} icon={<LogOut size={15} />} label="退出到登录页" onClick={() => void logout()} />
</SidebarUserMenu>}
    mobile={{ productActions: <FeishuSettingsMobileAction />, menuOpen, onToggleMenu: () => setMenuOpen((value) => !value), subtitle: selectedId ? name : '新建计算', menu: <>{recordNav(true)}<MobileMenuLogoutAction disabled={loggingOut} onLogout={() => void logout()} /></> }}
    overlay={<>{logoutError && !sessionExpired ? <ErrorState className="logout-error-banner" message={logoutError} action={<Button disabled={loggingOut} onClick={() => void logout()}>重试退出</Button>} /> : null}<SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.calculator}`} />{confirmDialog}</>}>
    <ContentRefreshTransition preserveScroll={false} transitionKey={selectedId ?? 'new'}>
    <Page title="盈利测算" action={<PageActions><Button disabled={saving || !result} icon={<Save size={15} />} variant="primary" onClick={() => void save()} loading={saving && feedbackAction === "save"}>{selectedId ? '更新记录' : '保存记录'}</Button></PageActions>}>
      {error ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
      <Panel title="计算设置" titleHint="资金成本 = 占用金额 × 年利率 × 天数 ÷ 365">
        <FormGrid onSubmit={(event) => event.preventDefault()}>
          <Field label="记录名称" error={nameError} value={name} onChange={(value) => { setName(value); setDirty(true); if (nameError) setNameError('') }} placeholder="例如：华东客户 8 月订单" required />
          <SelectField label="币种" value={input.currency} onChange={(value) => update('currency', value as CalculationInput['currency'])} options={CURRENCY_OPTIONS} sortOptions={false} />
          <SelectField label="计价单位" value={input.unit} onChange={(value) => update('unit', value as Unit)} options={UNIT_OPTIONS} sortOptions={false} />
          <NumericField allowNegative={false} min={0} showStepper step={1} label={`合同数量（${unitLabel[input.unit]}）`} suffix={unitLabel[input.unit]} value={input.quantity} onChange={(value) => update('quantity', value)} />
        </FormGrid>
      </Panel>
      <div className="calculator-two-column">
        <Panel title="买入条件" titleHint="只有提前付款才产生资金成本">
          <FormGrid onSubmit={(event) => event.preventDefault()}>
            <NumericField allowNegative={false} label={`买入单价（${input.currency} / ${unitLabel[input.unit]}）`} suffix={`${input.currency}/${unitLabel[input.unit]}`} value={input.purchasePrice} onChange={(value) => update('purchasePrice', value)} />
            <SelectField label="采购付款时间" value={customDays.purchase ? 'custom' : String(input.purchaseTerms.prepaymentDays)} onChange={(value) => { setCustomDays((current) => ({ ...current, purchase: value === 'custom' })); if (value !== 'custom') update('purchaseTerms', { ...input.purchaseTerms, prepaymentDays: Number(value) }) }} options={PREPAYMENT_OPTIONS} sortOptions={false} />
            {customDays.purchase ? <NumericField allowNegative={false} integer label="提前付款天数" suffix="天" value={input.purchaseTerms.prepaymentDays} onChange={() => undefined} onValueChange={(num) => { if (num !== null) update('purchaseTerms', { ...input.purchaseTerms, prepaymentDays: num }) }} /> : null}
            {input.purchaseTerms.prepaymentDays > 0 ? <NumericField allowNegative={false} label="预付款资金年利率（%）" suffix="%" value={input.purchaseTerms.annualRate} onChange={(value) => update('purchaseTerms', { ...input.purchaseTerms, annualRate: value })} /> : null}
          </FormGrid>
        </Panel>
        <Panel title="卖出条件" titleHint="回款账期占用资金时计算成本">
          <FormGrid onSubmit={(event) => event.preventDefault()}>
            <NumericField allowNegative={false} label={`卖出单价（${input.currency} / ${unitLabel[input.unit]}）`} suffix={`${input.currency}/${unitLabel[input.unit]}`} value={input.salePrice} onChange={(value) => update('salePrice', value)} />
            <SelectField label="销售回款时间" value={customDays.sale ? 'custom' : String(input.saleTerms.days)} onChange={(value) => { setCustomDays((current) => ({ ...current, sale: value === 'custom' })); if (value !== 'custom') update('saleTerms', { ...input.saleTerms, days: Number(value) }) }} options={RECEIVABLE_OPTIONS} sortOptions={false} />
            {customDays.sale ? <NumericField allowNegative={false} integer label="回款账期（天）" suffix="天" value={input.saleTerms.days} onChange={() => undefined} onValueChange={(num) => { if (num !== null) update('saleTerms', { ...input.saleTerms, days: num }) }} /> : null}
            {input.saleTerms.days > 0 ? <NumericField allowNegative={false} label="回款资金年利率（%）" suffix="%" value={input.saleTerms.annualRate} onChange={(value) => update('saleTerms', { ...input.saleTerms, annualRate: value })} /> : null}
          </FormGrid>
        </Panel>
      </div>
      <Panel title="其他成本" actions={<Button icon={<Plus size={15} />} onClick={() => update('costs', [...input.costs, { id: id(), type: 'other', name: '其他成本', method: 'per_unit', amount: '0' }])}>增加成本项目</Button>}>
        <div className="cost-list">{input.costs.map((cost) => <div className="cost-row" key={cost.id}><SelectField label="成本项目" value={cost.type} onChange={(value) => { const label = COST_TYPES.find((option) => option.value === value)?.label || '其他成本'; updateCost(cost.id, { type: value, name: label, ...(value === 'freight' ? { method: 'per_vehicle' } : {}) }) }} options={COST_TYPES} sortOptions={false} /><Field label="项目名称" value={cost.name} onChange={(value) => updateCost(cost.id, { name: value })} /><SelectField label="计费方式" value={cost.method} onChange={(value) => updateCost(cost.id, { method: value as AdditionalCost['method'] })} options={METHOD_OPTIONS} sortOptions={false} /><NumericField allowNegative={false} label={cost.method === 'per_vehicle' ? `每车费用（${input.currency}）` : `成本金额（${input.currency}）`} suffix={input.currency} value={cost.amount} onChange={(value) => updateCost(cost.id, { amount: value })} />{cost.method === 'per_vehicle' ? <><NumericField allowNegative={false} label="单车载重" suffix={cost.vehicleLoadUnit === 'kg' ? 'KG' : '吨'} value={cost.vehicleLoad || ''} onChange={(value) => updateCost(cost.id, { vehicleLoad: value })} /><SelectField label="载重单位" value={cost.vehicleLoadUnit || 'ton'} onChange={(value) => updateCost(cost.id, { vehicleLoadUnit: value as 'kg' | 'ton' })} options={[{ value: 'kg', label: 'KG' }, { value: 'ton', label: '吨' }]} sortOptions={false} /></> : null}<Button aria-label={`移除成本项目：${cost.name}`} disabled={saving} icon={<Trash2 size={15} />} variant="danger" onClick={() => update('costs', input.costs.filter((item) => item.id !== cost.id))}>移除成本项目</Button></div>)}</div>
      </Panel>
      <Panel title="盈利结果" hint={`按 ${input.quantity || 0} ${unitLabel[input.unit]}计算`}>
        {calculationError ? <ErrorState message={calculationError} /> : null}
        {result ? (
        <div className={calculationError ? 'result-layout result-layout--stale' : 'result-layout'}>
          <div className="result-overview">
            <div className={Number(result.contractProfit) < 0 ? 'result-primary result-primary--negative' : 'result-primary'}><span>总合同盈利</span><strong><RollingNumber formatOptions={{ style: 'currency', currency: input.currency, maximumFractionDigits: 2 }} locale="zh-CN" value={Number(result.contractProfit)} /></strong></div>
            <div className={Number(result.profitPerUnit) < 0 ? 'result-primary result-primary--negative' : 'result-primary'}><span>单位盈利</span><strong><RollingNumber formatOptions={{ style: 'currency', currency: input.currency, maximumFractionDigits: 2 }} locale="zh-CN" suffix={` / ${unitLabel[input.unit]}`} value={Number(result.profitPerUnit)} /></strong></div>
            <div className={Number(result.marginRate) < 0 ? 'result-primary result-primary--negative' : 'result-primary'}><span>销售利润率</span><strong><RollingNumber decimals={2} suffix="%" value={Number(result.marginRate)} /></strong></div>
          </div>
          <div className="result-breakdown">
            <article className="result-category">
              <h3>收入</h3>
              <div className="result-line"><span>销售收入</span><strong>{amount(Number(result.revenueAmount), input.currency)}</strong></div>
            </article>
            <article className="result-category">
              <h3>商品成本</h3>
              <div className="result-line"><span>采购金额</span><strong>{amount(Number(result.purchaseAmount), input.currency)}</strong></div>
            </article>
            <article className="result-category">
              <h3>资金成本</h3>
              <div className="result-line"><span>采购预付款资金成本</span><strong>{amount(Number(result.purchasePrepaymentFinancingCost), input.currency)}</strong></div>
              <div className="result-line"><span>销售回款资金成本</span><strong>{amount(Number(result.saleFinancingCost), input.currency)}</strong></div>
              <div className="result-line result-line--total"><span>资金成本小计</span><strong>{amount(Number(result.purchasePrepaymentFinancingCost) + Number(result.saleFinancingCost), input.currency)}</strong></div>
            </article>
            <article className="result-category">
              <h3>其他成本</h3>
              {result.costBreakdown.length ? result.costBreakdown.map((cost) => <div className="result-line" key={cost.id}><span>{cost.name}</span><strong>{amount(Number(cost.amount), input.currency)}</strong></div>) : <EmptyState title="没有其他成本" />}
              <div className="result-line result-line--total"><span>其他成本小计</span><strong>{amount(Number(result.additionalCostAmount), input.currency)}</strong></div>
            </article>
          </div>
          <div className="result-cost-total"><span>全部成本合计</span><strong>{amount(Number(result.totalCostAmount), input.currency)}</strong></div>
        </div>) : calculationError ? null : <LoadingState message="正在计算盈利结果" />}
      </Panel>
      {selectedId ? <Panel title="记录管理"><Button disabled={saving} loading={saving && feedbackAction === 'delete'} icon={<Trash2 size={15} />} variant="danger" onClick={() => void removeRecord()}>删除记录</Button></Panel> : null}
    </Page>
    </ContentRefreshTransition>
  </AppShell></FeishuSettingsProvider></AccountThemeProvider>
}
