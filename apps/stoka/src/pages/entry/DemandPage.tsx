import { useEffect, useMemo, useState } from 'react'
import { Plus, Split, Trash2 } from 'lucide-react'
import { AppData, CustomerPlanRow } from '../../types'
import { deleteJson, postJson } from '../../api/client'
import {
  activeCustomers,
  box,
  cleanDcDisplay,
  customerDcs,
  customerName,
  customerProducts,
  dateOnly,
  n,
  numberInputText,
  parameterInputText,
  productName,
  todayLocalDate,
  ton,
  warehouseName,
} from '../../utils/format'
import { Page, Panel, DataTable, Field, SelectField, Message } from '../../components/Primitives'

type PlanForm = {
  customerId: string
  productId: string
  planStartDate: string
  planEndDate: string
  totalQtyTon: string
  planningBufferPct: string
}

type SplitForm = {
  dcId: string
  splitQtyTon: string
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00.000Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

function boxesForQty(qtyTon: string, conversionRate: number) {
  const boxes = n(qtyTon) * conversionRate
  return Number.isFinite(boxes) ? boxes : 0
}

export function DemandPage({ data, reload, onOpenOutbound }: { data: AppData; reload: () => Promise<void>; onOpenOutbound?: () => void }) {
  const customerOptions = activeCustomers(data)
  const defaultCustomerId = customerOptions[0]?.id ?? ''
  const defaultProductId = customerProducts(data, defaultCustomerId)[0]?.id ?? ''
  const [form, setForm] = useState<PlanForm>({
    customerId: defaultCustomerId,
    productId: defaultProductId,
    planStartDate: todayLocalDate(),
    planEndDate: addDays(todayLocalDate(), 89),
    totalQtyTon: '',
    planningBufferPct: parameterInputText(data, 'planning_buffer_pct', 120),
  })
  const [splits, setSplits] = useState<SplitForm[]>([])
  const [message, setMessage] = useState('')
  const productOptions = customerProducts(data, form.customerId)
  const product = data.products.find((row) => row.id === form.productId)
  const conversionRate = n(product?.box_conversion_rate)
  const totalBoxes = boxesForQty(form.totalQtyTon, conversionRate)
  const splitTotalQty = splits.reduce((sum, split) => sum + n(split.splitQtyTon), 0)
  const splitTotalBoxes = splits.reduce((sum, split) => sum + Math.round(boxesForQty(split.splitQtyTon, conversionRate)), 0)
  const totalBufferExtra = data.customerPlans.reduce((sum, row) => sum + n(row.totalBufferExtraQtyTon), 0)
  const rows = useMemo(
    () => [...data.customerPlans].sort((left, right) => `${right.planStartDate}${right.createdAt}`.localeCompare(`${left.planStartDate}${left.createdAt}`)),
    [data.customerPlans],
  )

  useEffect(() => {
    if (!form.customerId && defaultCustomerId) {
      setForm((prev) => ({ ...prev, customerId: defaultCustomerId, productId: customerProducts(data, defaultCustomerId)[0]?.id ?? '' }))
    }
  }, [data, defaultCustomerId, form.customerId])

  useEffect(() => {
    const nextDcs = customerDcs(data, form.customerId)
    setSplits((prev) => {
      const existing = new Map(prev.map((row) => [row.dcId, row.splitQtyTon]))
      return nextDcs.map((dc) => ({ dcId: dc.id, splitQtyTon: existing.get(dc.id) ?? '' }))
    })
  }, [data, form.customerId])

  function averageSplit() {
    setMessage('')
    if (!product || conversionRate <= 0 || n(form.totalQtyTon) <= 0) {
      setMessage('请先选择 SKU 并填写计划总量')
      return
    }
    const totalBoxQty = totalBoxes
    if (Math.abs(totalBoxQty - Math.round(totalBoxQty)) > 1e-6) {
      setMessage('计划总量必须符合整箱后才能平均分摊')
      return
    }
    if (splits.length === 0) {
      setMessage('该客户没有可用 DC')
      return
    }
    const wholeBoxes = Math.round(totalBoxQty)
    const base = Math.floor(wholeBoxes / splits.length)
    const remainder = wholeBoxes % splits.length
    setSplits((prev) =>
      prev.map((split, index) => {
        const boxes = base + (index < remainder ? 1 : 0)
        return { ...split, splitQtyTon: numberInputText((boxes / conversionRate).toFixed(3)) }
      }),
    )
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    try {
      await postJson('/api/customer-plans', {
        ...form,
        splits: splits.filter((split) => split.dcId && split.splitQtyTon !== ''),
      })
      await reload()
      setForm((prev) => ({ ...prev, totalQtyTon: '' }))
      setSplits((prev) => prev.map((split) => ({ ...split, splitQtyTon: '' })))
      setMessage('客户计划已保存')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function deletePlan(row: CustomerPlanRow) {
    setMessage('')
    if (!window.confirm(`确认删除 ${productName(data, row.productId)} ${row.planStartDate} 至 ${row.planEndDate} 的客户计划？`)) return
    try {
      await deleteJson(`/api/customer-plans/${row.id}`)
      await reload()
      setMessage('客户计划已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
  }

  return (
    <Page
      eyebrow="CUSTOMER PLAN"
      title="客户计划"
      action={<button className="secondary-button" type="button" onClick={onOpenOutbound}><Plus size={15} />实际提货</button>}
    >
      <div className="stack">
        <Message value={message} />
        <Panel title="计划录入" hint="每次仅录入一个客户的一个 SKU；DC 拆分总量必须等于计划总量，且所有数量必须符合整箱">
          <form className="form-grid" onSubmit={(event) => void submit(event)}>
            <SelectField
              label="客户"
              required
              value={form.customerId}
              onChange={(customerId) => setForm({ ...form, customerId, productId: customerProducts(data, customerId)[0]?.id ?? '' })}
              options={customerOptions.map((row) => ({ value: row.id, label: row.customer_name }))}
            />
            <SelectField
              label="SKU"
              required
              value={form.productId}
              onChange={(productId) => setForm({ ...form, productId })}
              options={productOptions.map((row) => ({ value: row.id, label: `${row.product_name} / ${row.specification}` }))}
            />
            <Field label="计划开始" required type="date" value={form.planStartDate} onChange={(planStartDate) => setForm({ ...form, planStartDate })} />
            <Field label="计划结束" required type="date" value={form.planEndDate} onChange={(planEndDate) => setForm({ ...form, planEndDate })} />
            <Field label="计划总量吨" required type="number" value={form.totalQtyTon} onChange={(totalQtyTon) => setForm({ ...form, totalQtyTon })} />
            <Field label="计划放大比例 %" required type="number" value={form.planningBufferPct} onChange={(planningBufferPct) => setForm({ ...form, planningBufferPct })} />
            <div className="form-summary">
              总箱数：<strong>{Number.isFinite(totalBoxes) ? totalBoxes.toLocaleString('zh-CN', { maximumFractionDigits: 3 }) : '-'}</strong>
              <span>已拆分 {ton(splitTotalQty)} 吨 / {splitTotalBoxes.toLocaleString('zh-CN')} 箱</span>
            </div>
            <div className="form-actions">
              <button className="secondary-button" type="button" onClick={averageSplit}><Split size={15} />平均分摊</button>
              <button className="primary-button" type="submit"><Plus size={15} />保存客户计划</button>
            </div>
          </form>
        </Panel>
        <Panel title="DC 拆分" hint="每个 DC 独立放大，保存后会显示各 DC 放大量和总放大量">
          <DataTable
            rows={splits as unknown as Record<string, unknown>[]}
            columns={[
              { key: 'dc', title: 'DC', render: (row) => cleanDcDisplay(data.dcs.find((dc) => dc.id === row.dcId)?.dc_name, customerName(data, form.customerId)) },
              { key: 'warehouse', title: '服务大仓', render: (row) => {
                const route = data.routes.find((item) => item.customer_id === form.customerId && item.dc_id === row.dcId && item.status === 'active')
                return route ? warehouseName(data, route.warehouse_id) : '-'
              } },
              { key: 'qty', title: '拆分吨数', render: (row) => (
                <input
                  className="field-input"
                  type="number"
                  value={String(row.splitQtyTon ?? '')}
                  onChange={(event) => {
                    const dcId = String(row.dcId)
                    setSplits((prev) => prev.map((split) => split.dcId === dcId ? { ...split, splitQtyTon: event.target.value } : split))
                  }}
                />
              ) },
              { key: 'box', title: '箱数', render: (row) => box(row.splitQtyTon, product) },
            ]}
          />
        </Panel>
        <Panel title="已保存计划" hint={`总放大量 ${ton(totalBufferExtra)} 吨`}>
          <DataTable
            rows={rows as unknown as Record<string, unknown>[]}
            columns={[
              { key: 'period', title: '周期', render: (row) => `${dateOnly(String(row.planStartDate))} 至 ${dateOnly(String(row.planEndDate))}` },
              { key: 'customer', title: '客户', render: (row) => customerName(data, String(row.customerId)) },
              { key: 'product', title: 'SKU', render: (row) => productName(data, String(row.productId)) },
              { key: 'qty', title: '计划吨数', render: (row) => ton(row.totalQtyTon) },
              { key: 'boxes', title: '箱数', render: (row) => Number(row.totalBoxQty ?? 0).toLocaleString('zh-CN') },
              { key: 'buffer', title: '放大后', render: (row) => `${ton(row.totalBufferedQtyTon)} 吨 (+${ton(row.totalBufferExtraQtyTon)})` },
              { key: 'split', title: 'DC 明细', render: (row) => (row as unknown as CustomerPlanRow).splits.map((split) => `${cleanDcDisplay(data.dcs.find((dc) => dc.id === split.dcId)?.dc_name, customerName(data, split.customerId))} +${ton(split.bufferExtraQtyTon)}`).join(' / ') },
              { key: 'action', title: '操作', render: (row) => (
                <button className="text-action text-action--danger" type="button" onClick={() => void deletePlan(row as unknown as CustomerPlanRow)}>
                  <Trash2 size={13} />删除
                </button>
              ) },
            ]}
          />
        </Panel>
      </div>
    </Page>
  )
}
