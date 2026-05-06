import { useEffect, useMemo, useState } from 'react'
import { Save, Search } from 'lucide-react'
import { AppData } from '../../types'
import { postJson, requestJson } from '../../api/client'
import { cleanDcDisplay, customerDcs, customerName, customerProducts, n, productName, todayLocalDate, ton, warehouseName } from '../../utils/format'
import { Page, Panel, DataTable, Field, SelectField, Message } from '../../components/Primitives'
import { Badge } from '../../components/Badge'

type Feasibility = {
  canSave: boolean
  warehouseId: string
  requestedQtyTon: string
  availableQtyTon: string
  shortageQtyTon: string
  currentStockQtyTon: string
  inboundBeforeOutboundQtyTon: string
  alreadyPostedPickupQtyTon: string
}

export function OutboundRegistrationPage({
  data,
  reload,
  onRecalculate,
}: {
  data: AppData
  reload: () => Promise<void>
  onRecalculate: () => Promise<void>
}) {
  const customerOptions = data.customers
  const [form, setForm] = useState({
    customerId: customerOptions[0]?.id ?? '',
    dcId: '',
    productId: '',
    outboundDate: todayLocalDate(),
    qtyTon: '',
    remark: '',
  })
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [feasibility, setFeasibility] = useState<Feasibility | null>(null)
  const dcOptions = useMemo(() => customerDcs(data, form.customerId), [data, form.customerId])
  const productOptions = useMemo(() => customerProducts(data, form.customerId), [data, form.customerId])
  const route = data.routes.find((row) => row.customer_id === form.customerId && row.dc_id === form.dcId && row.status === 'active')
  const rows = useMemo(
    () => [...data.actualPickups].sort((left, right) => `${right.outboundDate}${right.createdAt}`.localeCompare(`${left.outboundDate}${left.createdAt}`)),
    [data.actualPickups],
  )
  const canSubmit = Boolean(form.customerId && form.dcId && form.productId && form.outboundDate && n(form.qtyTon) > 0)

  useEffect(() => {
    if (!form.customerId && customerOptions[0]) {
      setForm((prev) => ({ ...prev, customerId: customerOptions[0].id }))
    }
  }, [customerOptions, form.customerId])

  useEffect(() => {
    if (form.dcId && !dcOptions.some((row) => row.id === form.dcId)) {
      setForm((prev) => ({ ...prev, dcId: '' }))
    }
    if (form.productId && !productOptions.some((row) => row.id === form.productId)) {
      setForm((prev) => ({ ...prev, productId: '' }))
    }
    setFeasibility(null)
  }, [dcOptions, form.dcId, form.productId, productOptions])

  async function checkFeasibility() {
    setMessage('')
    const result = await requestJson<Feasibility>('/api/actual-pickups/feasibility', {
      method: 'POST',
      body: JSON.stringify(form),
    })
    setFeasibility(result)
    setMessage(result.canSave ? '库存满足实际提货' : '库存不足，请先手动调拨或修改大仓库存')
    return result
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    setBusy(true)
    try {
      await postJson('/api/actual-pickups', form)
      await onRecalculate()
      await reload()
      setForm((prev) => ({ ...prev, qtyTon: '', remark: '' }))
      setFeasibility(null)
      setMessage('实际提货已保存')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Page
      eyebrow="ACTUAL PICKUP"
      title="实际提货"
      action={<span className="muted">库存不足时不能保存，只能先手动调拨或修改大仓库存</span>}
    >
      <div className="stack">
        <Message value={message} />
        <Panel title="实际提货录入" hint="发货日期指我方大仓出库日期；服务大仓由客户 DC 映射自动确定">
          <form className="form-grid" onSubmit={(event) => void submit(event)}>
            <SelectField
              label="客户"
              required
              value={form.customerId}
              onChange={(customerId) => setForm({ ...form, customerId, dcId: '', productId: '' })}
              options={customerOptions.map((row) => ({ value: row.id, label: row.customer_name }))}
            />
            <SelectField
              label="客户 DC"
              required
              value={form.dcId}
              onChange={(dcId) => setForm({ ...form, dcId })}
              options={dcOptions.map((row) => ({ value: row.id, label: cleanDcDisplay(row.dc_name, customerName(data, row.customer_id)) }))}
            />
            <SelectField
              label="SKU"
              required
              value={form.productId}
              onChange={(productId) => setForm({ ...form, productId })}
              options={productOptions.map((row) => ({ value: row.id, label: `${row.product_name} / ${row.specification}` }))}
            />
            <Field label="发货日期" required type="date" value={form.outboundDate} onChange={(outboundDate) => setForm({ ...form, outboundDate })} />
            <Field label="提货吨数" required type="number" value={form.qtyTon} onChange={(qtyTon) => setForm({ ...form, qtyTon })} />
            <Field label="备注" value={form.remark} onChange={(remark) => setForm({ ...form, remark })} />
            <div className="form-summary">
              服务大仓：<strong>{route ? warehouseName(data, route.warehouse_id) : '-'}</strong>
              {feasibility ? (
                <span>
                  可用 {ton(feasibility.availableQtyTon)} 吨，缺口 {ton(feasibility.shortageQtyTon)} 吨
                </span>
              ) : null}
            </div>
            {feasibility ? (
              <div className="form-summary">
                当前库存 {ton(feasibility.currentStockQtyTon)} 吨 / 已入仓船期 {ton(feasibility.inboundBeforeOutboundQtyTon)} 吨 / 已保存提货 {ton(feasibility.alreadyPostedPickupQtyTon)} 吨
              </div>
            ) : null}
            <div className="form-actions">
              <button className="secondary-button" type="button" disabled={!canSubmit} onClick={() => void checkFeasibility()}><Search size={15} />校验库存</button>
              <button className="primary-button" type="submit" disabled={!canSubmit || busy}><Save size={15} />{busy ? '保存中' : '保存实际提货'}</button>
            </div>
          </form>
        </Panel>
        <Panel title="实际提货记录" hint="记录只用于计算，不自动扣减库存；库存调整由人工库存修改完成">
          <DataTable
            rows={rows as unknown as Record<string, unknown>[]}
            columns={[
              { key: 'date', title: '发货日期', render: (row) => String(row.outboundDate).slice(0, 10) },
              { key: 'customer', title: '客户', render: (row) => customerName(data, String(row.customerId)) },
              { key: 'dc', title: 'DC', render: (row) => cleanDcDisplay(data.dcs.find((dc) => dc.id === row.dcId)?.dc_name, customerName(data, String(row.customerId))) },
              { key: 'product', title: 'SKU', render: (row) => productName(data, String(row.productId)) },
              { key: 'warehouse', title: '服务大仓', render: (row) => warehouseName(data, String(row.warehouseId)) },
              { key: 'qty', title: '吨数', render: (row) => ton(row.qtyTon) },
              { key: 'boxes', title: '箱数', render: (row) => Number(row.boxQty ?? 0).toLocaleString('zh-CN') },
              { key: 'status', title: '状态', render: (row) => <Badge value={String(row.status)} /> },
            ]}
          />
        </Panel>
      </div>
    </Page>
  )
}
