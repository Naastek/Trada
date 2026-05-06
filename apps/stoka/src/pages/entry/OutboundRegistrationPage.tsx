import { useEffect, useMemo, useState } from 'react'
import { RotateCcw, Save } from 'lucide-react'
import { AppData, OutboundLogRow } from '../../types'
import { postJson, requestJson } from '../../api/client'
import { cleanDcDisplay, customerDcs, customerName, customerProducts, n, productName, todayLocalDate, warehouseName } from '../../utils/format'
import { useApi } from '../../hooks/useApi'
import { Page, Panel, DataTable, Field, SelectField, Message } from '../../components/Primitives'
import { ToastContainer } from '../../components/Toast'
import { useToast } from '../../hooks/useToast'
import { Badge } from '../../components/Badge'
import { ConfirmDialog } from '../../components/ConfirmDialog'

const emptyOutbound: { rows: OutboundLogRow[] } = { rows: [] }

function isWithinUndoWindow(row: OutboundLogRow) {
  const createdAt = Date.parse(String(row.createdAt))
  return Number.isFinite(createdAt) && Date.now() - createdAt <= 24 * 60 * 60 * 1000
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
    warehouseId: '',
    inventoryId: '',
    pickupDate: todayLocalDate(),
    quantityTon: '',
    remark: '',
  })
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [pendingUndo, setPendingUndo] = useState<OutboundLogRow | null>(null)
  const logs = useApi<{ rows: OutboundLogRow[] }>('/api/outbound', emptyOutbound)
  const { toasts, pushToast } = useToast()
  const dcOptions = customerDcs(data, form.customerId)
  const productOptions = customerProducts(data, form.customerId)
  const inventoryOptions = useMemo(
    () => data.inventories.filter((row) =>
      row.status === 'normal' &&
      (!form.productId || row.product_id === form.productId) &&
      (!form.warehouseId || row.warehouse_id === form.warehouseId) &&
      n(row.available_qty_ton) > 0,
    ),
    [data.inventories, form.productId, form.warehouseId],
  )
  const warehouseOptions = useMemo(() => {
    const ids = new Set(data.inventories
      .filter((row) => !form.productId || row.product_id === form.productId)
      .map((row) => row.warehouse_id))
    return data.warehouses.filter((row) => row.status === 'active' && ids.has(row.id))
  }, [data.inventories, data.warehouses, form.productId])
  const selectedInventory = data.inventories.find((row) => row.id === form.inventoryId)
  const availableQtyTon = selectedInventory
    ? n(selectedInventory.available_qty_ton)
    : inventoryOptions.reduce((sum, row) => sum + n(row.available_qty_ton), 0)
  const requestedQtyTon = n(form.quantityTon)
  const stockShortageMessage = requestedQtyTon > 0 && availableQtyTon < requestedQtyTon
    ? `库存不足，当前 ${availableQtyTon.toLocaleString('zh-CN')} 吨，需 ${requestedQtyTon.toLocaleString('zh-CN')} 吨`
    : ''
  const canSubmit = Boolean(form.customerId && form.dcId && form.productId && form.warehouseId && form.pickupDate && requestedQtyTon > 0 && !stockShortageMessage)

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
      setForm((prev) => ({ ...prev, productId: '', warehouseId: '', inventoryId: '' }))
    }
  }, [dcOptions, form.dcId, form.productId, productOptions])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    if (stockShortageMessage) {
      setMessage(stockShortageMessage)
      pushToast(stockShortageMessage, 'error')
      return
    }
    setBusy(true)
    try {
      await postJson('/api/outbound', {
        ...form,
        qtyTon: form.quantityTon,
        occurredOn: form.pickupDate,
        inventoryId: form.inventoryId || undefined,
      })
      await onRecalculate()
      await Promise.all([reload(), logs.reload()])
      setForm((prev) => ({ ...prev, quantityTon: '', remark: '' }))
      pushToast('出库登记已完成', 'success')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '出库登记失败')
      pushToast(error instanceof Error ? error.message : '出库登记失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  async function undo(row: OutboundLogRow) {
    setMessage('')
    try {
      if (!isWithinUndoWindow(row)) {
        throw new Error('已超撤销窗口，请联系管理员')
      }
      await requestJson(`/api/outbound/${row.id}/undo`, { method: 'POST', body: JSON.stringify({}) })
      await onRecalculate()
      await Promise.all([reload(), logs.reload()])
      pushToast('出库登记已撤销', 'success')
      setPendingUndo(null)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '撤销失败')
      pushToast(error instanceof Error ? error.message : '撤销失败', 'error')
    }
  }

  return (
    <Page
      eyebrow="OUTBOUND"
      title="出库登记"
      action={<span className="muted">实际提货会同步写入最高优先级需求</span>}
    >
      <ToastContainer toasts={toasts} />
      <div className="stack">
        <Message value={message} />
        <Panel title="登记出库" hint="库存不足时后端会拒绝提交，避免库存被扣成负数">
          <form className="form-grid" onSubmit={(event) => void submit(event)}>
            <SelectField
              label="客户"
              required
              value={form.customerId}
              onChange={(customerId) => setForm({ ...form, customerId, dcId: '', productId: '', warehouseId: '', inventoryId: '' })}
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
              onChange={(productId) => setForm({ ...form, productId, warehouseId: '', inventoryId: '' })}
              options={productOptions.map((row) => ({ value: row.id, label: row.product_name }))}
            />
            <SelectField
              label="港口大仓"
              required
              value={form.warehouseId}
              onChange={(warehouseId) => setForm({ ...form, warehouseId, inventoryId: '' })}
              options={warehouseOptions.map((row) => ({ value: row.id, label: warehouseName(data, row.id) }))}
            />
            <SelectField
              label="库存行"
              value={form.inventoryId}
              onChange={(inventoryId) => setForm({ ...form, inventoryId })}
              options={inventoryOptions.map((row) => ({ value: row.id, label: `${warehouseName(data, row.warehouse_id)} / 可用 ${n(row.available_qty_ton).toLocaleString('zh-CN')} 吨` }))}
            />
            <Field label="提货日期" required type="date" value={form.pickupDate} onChange={(pickupDate) => setForm({ ...form, pickupDate })} />
            <Field label="出库吨数" required type="number" value={form.quantityTon} onChange={(quantityTon) => setForm({ ...form, quantityTon })} />
            <Field label="备注" value={form.remark} onChange={(remark) => setForm({ ...form, remark })} />
            <div className="form-summary">
              当前可用：<strong>{availableQtyTon.toLocaleString('zh-CN')}</strong> 吨
            </div>
            {stockShortageMessage ? <Message value={stockShortageMessage} /> : null}
            <div className="form-actions">
              <button className="primary-button" type="submit" disabled={!canSubmit || busy}><Save size={15} />{busy ? '提交中' : '登记出库'}</button>
            </div>
          </form>
        </Panel>
        <Panel title="最近出库记录" hint="24 小时内可撤销；创建者本人或管理员可操作">
          <DataTable rows={logs.data.rows as unknown as Record<string, unknown>[]} columns={[
            { key: 'date', title: '提货日期', render: (row) => String(row.pickupDate).slice(0, 10) },
            { key: 'customer', title: '客户', render: (row) => customerName(data, String(row.customerId)) },
            { key: 'dc', title: 'DC', render: (row) => cleanDcDisplay(data.dcs.find((dc) => dc.id === row.dcId)?.dc_name, customerName(data, String(row.customerId))) },
            { key: 'product', title: 'SKU', render: (row) => productName(data, String(row.productId)) },
            { key: 'warehouse', title: '仓库', render: (row) => warehouseName(data, String(row.warehouseId)) },
            { key: 'qty', title: '吨数', render: (row) => n(row.quantityTon).toLocaleString('zh-CN') },
            { key: 'status', title: '状态', render: (row) => <Badge value={String(row.status)} /> },
            {
              key: 'action',
              title: '操作',
              render: (row) => {
                const outbound = row as unknown as OutboundLogRow
                if (outbound.status !== 'posted') return '-'
                if (!isWithinUndoWindow(outbound)) return <span className="muted">已超撤销窗口，请联系管理员</span>
                return (
                  <button className="text-action" type="button" onClick={() => setPendingUndo(outbound)}>
                    <RotateCcw size={13} />撤销
                  </button>
                )
              },
            },
          ]} />
        </Panel>
      </div>
      <ConfirmDialog
        open={Boolean(pendingUndo)}
        title="确认撤销出库"
        message="撤销后会把库存数字加回，并取消这条出库对应的 actual_pickup 需求。"
        impact={pendingUndo ? [
          `${warehouseName(data, pendingUndo.warehouseId)} / ${productName(data, pendingUndo.productId)} +${n(pendingUndo.quantityTon).toLocaleString('zh-CN')} 吨`,
          `${customerName(data, pendingUndo.customerId)} / ${cleanDcDisplay(data.dcs.find((dc) => dc.id === pendingUndo.dcId)?.dc_name, customerName(data, pendingUndo.customerId))} 的实际提货需求将标记为 cancelled`,
        ] : []}
        requiredText="确认"
        confirmLabel="撤销出库"
        onCancel={() => setPendingUndo(null)}
        onConfirm={() => {
          if (pendingUndo) void undo(pendingUndo)
        }}
      />
    </Page>
  )
}
