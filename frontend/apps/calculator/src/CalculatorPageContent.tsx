import { Plus, Save, Trash2 } from 'lucide-react'
import { Button, RollingNumber } from '@trada/ui/controls'
import { Field, FormGrid, NumericField, SelectField } from '@trada/ui/form'
import { PageActions } from '@trada/ui/layout'
import { Page, Panel } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { formatQuantity } from '@trada/ui/format'
import type { AdditionalCost, CalculationInput, CalculationResult, Unit } from './api'

const UNIT_OPTIONS = [{ value: 'kg', label: '每 KG' }, { value: 'ton', label: '每吨' }, { value: 'piece', label: '每件' }, { value: 'carton', label: '每箱' }]
const CURRENCY_OPTIONS = ['CNY', 'USD', 'EUR', 'HKD'].map((value) => ({ value, label: value }))
const PREPAYMENT_OPTIONS = [{ value: '0', label: '交货时付款（不提前）' }, { value: '15', label: '提前 15 天付款' }, { value: '30', label: '提前 30 天付款' }, { value: '45', label: '提前 45 天付款' }, { value: '60', label: '提前 60 天付款' }, { value: '90', label: '提前 90 天付款' }, { value: 'custom', label: '自定义提前天数' }]
const RECEIVABLE_OPTIONS = [{ value: '0', label: '现款（0 天）' }, { value: '15', label: '账期 15 天' }, { value: '30', label: '账期 30 天' }, { value: '45', label: '账期 45 天' }, { value: '60', label: '账期 60 天' }, { value: '90', label: '账期 90 天' }, { value: 'custom', label: '自定义账期' }]
const COST_TYPES = [{ value: 'freight', label: '运费' }, { value: 'warehouse', label: '仓储费' }, { value: 'insurance', label: '保险费' }, { value: 'handling', label: '装卸费' }, { value: 'tax', label: '税费' }, { value: 'other', label: '其他成本' }]
const METHOD_OPTIONS = [{ value: 'per_unit', label: '按计价单位' }, { value: 'fixed', label: '整份合同固定金额' }, { value: 'per_vehicle', label: '按车计费' }]
const unitLabel: Record<Unit, string> = { kg: 'KG', ton: '吨', piece: '件', carton: '箱' }
const costId = () => globalThis.crypto?.randomUUID?.() ?? `cost-${Date.now()}-${Math.random()}`

function amount(value: number, currency: string) {
  return new Intl.NumberFormat('zh-CN', { style: 'currency', currency, maximumFractionDigits: 2 }).format(value)
}
/** 按显示精度取整后的值：样式与显示同口径，且不出现 -0。 */
function displayed(value: string, digits: number) {
  const rounded = Number(Number(value).toFixed(digits))
  return Number.isFinite(rounded) && rounded !== 0 ? rounded : 0
}
const UNIT_PROFIT_DIGITS = 4

export interface CalculatorPageContentProps {
  selectedId: string | null
  saving: boolean
  feedbackAction: string
  error: string
  name: string
  nameError: string
  input: CalculationInput
  customDays: { purchase: boolean; sale: boolean }
  result: CalculationResult | null
  calculationError: string
  onClearError: () => void
  onNameChange: (value: string) => void
  onUpdate: <K extends keyof CalculationInput>(key: K, value: CalculationInput[K]) => void
  onUpdateCost: (id: string, patch: Partial<AdditionalCost>) => void
  onCustomDaysChange: (updater: (current: { purchase: boolean; sale: boolean }) => { purchase: boolean; sale: boolean }) => void
  onSave: () => void
  onRemoveRecord: () => void
}

export function CalculatorPageContent({
  selectedId,
  saving,
  feedbackAction,
  error,
  name,
  nameError,
  input,
  customDays,
  result,
  calculationError,
  onClearError,
  onNameChange,
  onUpdate,
  onUpdateCost,
  onCustomDaysChange,
  onSave,
  onRemoveRecord,
}: CalculatorPageContentProps) {
  const contractProfit = result ? displayed(result.contractProfit, 2) : 0
  const profitPerUnit = result ? displayed(result.profitPerUnit, UNIT_PROFIT_DIGITS) : 0
  const marginRate = result ? displayed(result.marginRate, 2) : 0
  return (
    <Page title="盈利测算" action={<PageActions><Button disabled={saving || !result} icon={<Save size={15} />} variant="primary" onClick={onSave} loading={saving && feedbackAction === 'save'}>{selectedId ? '更新记录' : '保存记录'}</Button></PageActions>}>
        {error ? <ErrorState message={error} action={<Button onClick={onClearError}>关闭</Button>} /> : null}
        <Panel title="计算设置" titleHint="资金成本 = 占用金额 × 年利率 × 天数 ÷ 365">
          <FormGrid onSubmit={(event) => event.preventDefault()}>
            <Field label="测算名称" error={nameError} value={name} onChange={onNameChange} placeholder="例如：华东客户 8 月订单" required />
            <SelectField label="币种" value={input.currency} onChange={(value) => onUpdate('currency', value as CalculationInput['currency'])} options={CURRENCY_OPTIONS} sortOptions={false} />
            <SelectField label="计价单位" value={input.unit} onChange={(value) => onUpdate('unit', value as Unit)} options={UNIT_OPTIONS} sortOptions={false} />
            <NumericField allowNegative={false} min={0} showStepper step={1} label={`合同数量（${unitLabel[input.unit]}）`} suffix={unitLabel[input.unit]} value={input.quantity} onChange={(value) => onUpdate('quantity', value)} />
          </FormGrid>
        </Panel>
        <div className="calculator-two-column">
          <Panel title="买入条件" titleHint="只有提前付款才产生资金成本">
            <FormGrid onSubmit={(event) => event.preventDefault()}>
              <NumericField allowNegative={false} label={`买入单价（${input.currency} / ${unitLabel[input.unit]}）`} suffix={`${input.currency}/${unitLabel[input.unit]}`} value={input.purchasePrice} onChange={(value) => onUpdate('purchasePrice', value)} />
              <SelectField label="采购付款时间" value={customDays.purchase ? 'custom' : String(input.purchaseTerms.prepaymentDays)} onChange={(value) => { onCustomDaysChange((current) => ({ ...current, purchase: value === 'custom' })); if (value !== 'custom') onUpdate('purchaseTerms', { ...input.purchaseTerms, prepaymentDays: Number(value) }) }} options={PREPAYMENT_OPTIONS} sortOptions={false} />
              {customDays.purchase ? <NumericField allowNegative={false} integer min={0} showStepper step={1} label="提前付款天数" suffix="天" value={input.purchaseTerms.prepaymentDays} onChange={() => undefined} onValueChange={(num) => { if (num !== null) onUpdate('purchaseTerms', { ...input.purchaseTerms, prepaymentDays: num }) }} /> : null}
              {input.purchaseTerms.prepaymentDays > 0 ? <NumericField allowNegative={false} label="预付款资金年利率（%）" suffix="%" value={input.purchaseTerms.annualRate} onChange={(value) => onUpdate('purchaseTerms', { ...input.purchaseTerms, annualRate: value })} /> : null}
            </FormGrid>
          </Panel>
          <Panel title="卖出条件" titleHint="回款账期占用资金时计算成本">
            <FormGrid onSubmit={(event) => event.preventDefault()}>
              <NumericField allowNegative={false} label={`卖出单价（${input.currency} / ${unitLabel[input.unit]}）`} suffix={`${input.currency}/${unitLabel[input.unit]}`} value={input.salePrice} onChange={(value) => onUpdate('salePrice', value)} />
              <SelectField label="销售回款时间" value={customDays.sale ? 'custom' : String(input.saleTerms.days)} onChange={(value) => { onCustomDaysChange((current) => ({ ...current, sale: value === 'custom' })); if (value !== 'custom') onUpdate('saleTerms', { ...input.saleTerms, days: Number(value) }) }} options={RECEIVABLE_OPTIONS} sortOptions={false} />
              {customDays.sale ? <NumericField allowNegative={false} integer min={0} showStepper step={1} label="回款账期（天）" suffix="天" value={input.saleTerms.days} onChange={() => undefined} onValueChange={(num) => { if (num !== null) onUpdate('saleTerms', { ...input.saleTerms, days: num }) }} /> : null}
              {input.saleTerms.days > 0 ? <NumericField allowNegative={false} label="回款资金年利率（%）" suffix="%" value={input.saleTerms.annualRate} onChange={(value) => onUpdate('saleTerms', { ...input.saleTerms, annualRate: value })} /> : null}
            </FormGrid>
          </Panel>
        </div>
        <Panel title="其他成本" actions={<Button icon={<Plus size={15} />} onClick={() => onUpdate('costs', [...input.costs, { id: costId(), type: 'other', name: '其他成本', method: 'per_unit', amount: '0' }])}>添加成本项目</Button>}>
          <div className="cost-list">{input.costs.map((cost) => <div className="cost-row" key={cost.id}><SelectField label="成本项目" value={cost.type} onChange={(value) => { const label = COST_TYPES.find((option) => option.value === value)?.label || '其他成本'; onUpdateCost(cost.id, { type: value, name: label, ...(value === 'freight' ? { method: 'per_vehicle' } : {}) }) }} options={COST_TYPES} sortOptions={false} /><Field label="项目名称" value={cost.name} onChange={(value) => onUpdateCost(cost.id, { name: value })} /><SelectField label="计费方式" value={cost.method} onChange={(value) => onUpdateCost(cost.id, { method: value as AdditionalCost['method'] })} options={METHOD_OPTIONS} sortOptions={false} /><NumericField allowNegative={false} label={cost.method === 'per_vehicle' ? `每车费用（${input.currency}）` : `成本金额（${input.currency}）`} suffix={input.currency} value={cost.amount} onChange={(value) => onUpdateCost(cost.id, { amount: value })} />{cost.method === 'per_vehicle' ? <><NumericField allowNegative={false} label="单车载重" suffix={cost.vehicleLoadUnit === 'kg' ? 'KG' : '吨'} value={cost.vehicleLoad || ''} onChange={(value) => onUpdateCost(cost.id, { vehicleLoad: value })} /><SelectField label="载重单位" value={cost.vehicleLoadUnit || 'ton'} onChange={(value) => onUpdateCost(cost.id, { vehicleLoadUnit: value as 'kg' | 'ton' })} options={[{ value: 'kg', label: 'KG' }, { value: 'ton', label: '吨' }]} sortOptions={false} /></> : null}<Button aria-label={`移除成本项目：${cost.name}`} disabled={saving} icon={<Trash2 size={15} />} variant="danger-subtle" onClick={() => onUpdate('costs', input.costs.filter((item) => item.id !== cost.id))}>移除成本项目</Button></div>)}</div>
        </Panel>
        <Panel title="盈利结果" hint={Number(input.quantity) > 0 ? `按 ${formatQuantity(input.quantity, { scale: 6, trimZeros: true, unit: unitLabel[input.unit] })} 计算` : undefined}>
          {calculationError ? <ErrorState message={calculationError} /> : null}
          {result ? (
          <div className={calculationError ? 'result-layout result-layout--stale' : 'result-layout'}>
            <div className="result-overview">
              <div className={contractProfit < 0 ? 'result-primary result-primary--negative' : 'result-primary'}><span>总合同盈利</span><strong><RollingNumber formatOptions={{ style: 'currency', currency: input.currency, maximumFractionDigits: 2 }} locale="zh-CN" value={contractProfit} /></strong></div>
              <div className={profitPerUnit < 0 ? 'result-primary result-primary--negative' : 'result-primary'}><span>单位盈利</span><strong><RollingNumber formatOptions={{ style: 'currency', currency: input.currency, minimumFractionDigits: 2, maximumFractionDigits: UNIT_PROFIT_DIGITS }} locale="zh-CN" suffix={` / ${unitLabel[input.unit]}`} value={profitPerUnit} /></strong></div>
              <div className={marginRate < 0 ? 'result-primary result-primary--negative' : 'result-primary'}><span>销售利润率</span><strong><RollingNumber decimals={2} suffix="%" value={marginRate} /></strong></div>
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
                <div className="result-line result-line--total"><span>资金成本小计</span><strong>{result.financingCostAmount === undefined ? '—' : amount(Number(result.financingCostAmount), input.currency)}</strong></div>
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
        {selectedId ? <Panel title="记录管理"><Button disabled={saving} loading={saving && feedbackAction === 'delete'} icon={<Trash2 size={15} />} variant="danger-subtle" onClick={onRemoveRecord}>删除记录</Button></Panel> : null}
    </Page>
  )
}
