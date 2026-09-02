import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CalendarCheck, Check, Download, Edit3, History, Minus, Plus, ReceiptText, Save, Trash2, Upload, X } from 'lucide-react'
import { ActualPickupRow, AppData, User } from '../../types'
import { deleteJson, downloadXlsx, patchJson, postJson, requestJson } from '../../api/client'
import { DEFAULT_PLAN_MODEL, type PlanModel } from '../../planModel'
import { activeProducts, activeWarehouses, customerProducts, displayDate, n, productName, todayLocalDate, ton, warehouseName } from '../../utils/format'
import {
  Button,
  Checkbox,
  CheckboxField,
  ChoiceSelectControl,
  CustomerContextBar,
  DataTable,
  DateInput,
  Field,
  FormActions,
  FormGrid,
  FormSummary,
  IconButton,
  ImportForm,
  Message,
  Modal,
  Page,
  Panel,
  RowActions,
  Stack,
  SummaryStrip,
  useXlsxImport,
} from '../../components/Primitives'
import { Badge } from '../../components/Badge'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { PermissionGate } from '@trada/ui/states'
import { PlanOrderComparisonPanel } from '../../components/PlanOrderComparisonPanel'
import { OperationHistoryDialog, type OperationHistoryTarget } from '../../components/OperationHistoryDialog'
import { hasStokaPermission } from '../../navigation'
import { parseNumeric12Scale3Text, parseOptionalPositiveInt32Text } from '../../businessInputValidation'
import { pruneSelection, toggleAllSelection, toggleSelection } from '../../demandBulkSelection'

type OrderEditForm = {
  warehouseId: string
  productId: string
  outboundDate: string
  qtyTon: string
  boxQty: string
  remark: string
}

type EditableOrder = {
  id: string | null
  customerId: string
  form: OrderEditForm
}

type BulkOrderEditForm = {
  warehouseId: string
  productId: string
  outboundDate: string
  qtyTon: string
  boxQty: string
  updateRemark: boolean
  remark: string
}

type OrderTableRow = ActualPickupRow

type PickupImportSummary = {
  totalRows: number
  importRows: number
  overwriteRows: number
  skippedRows: number
  errorRows: number
}

function orderStatus(row: ActualPickupRow) {
  if (row.isExpired) return '已过期'
  if (row.status === 'posted') return '有效'
  if (row.status === 'cancelled') return '已取消'
  return row.status
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00.000Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

function startOfIsoWeek(date: string) {
  const value = new Date(`${date}T00:00:00.000Z`)
  const day = value.getUTCDay() || 7
  value.setUTCDate(value.getUTCDate() - day + 1)
  return value.toISOString().slice(0, 10)
}

function scrollToOrders() {
  const panel = document.getElementById('customer-order-table-panel')
  if (!panel) return
  const top = Math.max(0, panel.getBoundingClientRect().top + window.scrollY - 16)
  document.documentElement.scrollTop = top
  document.body.scrollTop = top
}

function isOrderCoverageRisk(row: ActualPickupRow) {
  return !row.isExpired && row.status === 'posted' && Boolean(row.hasCoverageRisk)
}

function OrderCoverageChip({ row }: { row: OrderTableRow }) {
  if (row.isExpired || row.status !== 'posted') return <span className="order-coverage-chip order-coverage-chip--na"><Minus size={13} aria-hidden="true" />无需覆盖</span>
  if (row.hasCoverageRisk) {
    return (
      <span className="order-coverage-chip order-coverage-chip--low" title="近两周订单覆盖不足，确认调货或补充船期安排">
        <AlertTriangle size={13} aria-hidden="true" />
        缺 {Number(row.coverageShortageQtyTon ?? 0).toLocaleString('zh-CN')} 吨
      </span>
    )
  }
  return <span className="order-coverage-chip order-coverage-chip--ok"><Check size={13} aria-hidden="true" />覆盖正常</span>
}

export function OutboundRegistrationPage({
  data,
  reload,
  user,
  planModel = DEFAULT_PLAN_MODEL,
  canEdit = true,
}: {
  data: AppData
  reload: () => Promise<void>
  user?: User
  planModel?: PlanModel
  canEdit?: boolean
}) {
  const customerOptions = data.customers
  const preferredCustomerId = (
    (user?.defaultCustomerId && customerOptions.some((row) => row.id === user.defaultCustomerId)
      ? user.defaultCustomerId
      : '') ||
    user?.defaultManagedCustomerIds?.find((customerId) => customerOptions.some((row) => row.id === customerId))
  ) || (customerOptions[0]?.id ?? '')
  const warehouseOptions = useMemo(() => activeWarehouses(data), [data])
  const [customerId, setCustomerId] = useState(preferredCustomerId)
  const selectedCustomer = customerOptions.find((row) => row.id === customerId)
  const activeCustomerId = selectedCustomer?.id ?? (
    preferredCustomerId && customerOptions.some((row) => row.id === preferredCustomerId)
      ? preferredCustomerId
      : ''
  )
  const activeCustomer = selectedCustomer ?? customerOptions.find((row) => row.id === activeCustomerId)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [showImportModal, setShowImportModal] = useState(false)
  const importFlow = useXlsxImport<PickupImportSummary>({
    previewEndpoint: () => importEndpoint('/api/customer-orders/import/preview'),
    confirmEndpoint: () => importEndpoint('/api/customer-orders/import/confirm'),
    previewErrorFallback: '客户订单数据预检失败',
    confirmErrorFallback: '客户订单数据同步失败',
    onMessage: setMessage,
  })
  const [editingOrder, setEditingOrder] = useState<EditableOrder | null>(null)
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([])
  const [bulkEditingOrders, setBulkEditingOrders] = useState(false)
  const [bulkOrderEditForm, setBulkOrderEditForm] = useState<BulkOrderEditForm>({
    warehouseId: '', productId: '', outboundDate: '', qtyTon: '', boxQty: '', updateRemark: false, remark: '',
  })
  const [historyTarget, setHistoryTarget] = useState<OperationHistoryTarget | null>(null)
  const { confirm, confirmDialog } = useConfirmDialog()
  const canReadOperationHistory = user
    ? hasStokaPermission(user, 'system.operation_logs.read', ['admin', 'planner'])
    : false
  const rows = useMemo(
    () => data.actualPickups
      .filter((row) => row.customerId === activeCustomerId)
      .sort((left, right) => `${right.outboundDate}${right.createdAt}`.localeCompare(`${left.outboundDate}${left.createdAt}`)),
    [activeCustomerId, data.actualPickups],
  )
  const visibleOrderIds = useMemo(() => rows.map((row) => row.id), [rows])
  const visibleOrderIdSet = useMemo(() => new Set(visibleOrderIds), [visibleOrderIds])
  const selectedOrderIdSet = useMemo(() => new Set(selectedOrderIds), [selectedOrderIds])
  const selectedVisibleOrderIds = useMemo(() => selectedOrderIds.filter((id) => visibleOrderIdSet.has(id)), [selectedOrderIds, visibleOrderIdSet])
  const allVisibleSelected = visibleOrderIds.length > 0 && selectedVisibleOrderIds.length === visibleOrderIds.length
  const tableRows = rows
  const canSaveEdit = editingOrder ? canSubmitForm(editingOrder.customerId, editingOrder.form) : false
  const orderSummary = useMemo(() => {
    const currentWeekStart = startOfIsoWeek(todayLocalDate())
    const currentWeekEnd = addDays(currentWeekStart, 6)
    const activeRows = rows.filter((row) => !row.isExpired && row.status === 'posted')
    const totalQtyTon = rows.reduce((sum, row) => sum + n(row.qtyTon), 0)
    const riskRows = activeRows.filter(isOrderCoverageRisk)
    const riskShortageQtyTon = riskRows.reduce((sum, row) => sum + n(row.coverageShortageQtyTon ?? 0), 0)
    const weekRows = activeRows.filter((row) => row.outboundDate >= currentWeekStart && row.outboundDate <= currentWeekEnd)
    const weekQtyTon = weekRows.reduce((sum, row) => sum + n(row.qtyTon), 0)

    return {
      currentWeekEnd,
      currentWeekStart,
      riskRows,
      riskShortageQtyTon,
      totalQtyTon,
      weekQtyTon,
      weekRows,
    }
  }, [rows])

  useEffect(() => {
    if (!customerId && preferredCustomerId) {
      setCustomerId(preferredCustomerId)
      return
    }
    if (customerId && !customerOptions.some((row) => row.id === customerId)) {
      setCustomerId(preferredCustomerId)
    }
  }, [customerOptions, customerId, preferredCustomerId])

  useEffect(() => {
    setSelectedOrderIds((current) => {
      const next = pruneSelection(current, visibleOrderIds)
      return next.length === current.length ? current : next
    })
  }, [visibleOrderIds])

  function payload(value: OrderEditForm, selectedCustomerId = activeCustomerId) {
    const { boxQty, ...rest } = value
    const parsedQty = parseNumeric12Scale3Text(value.qtyTon, '订单吨数', false)
    if (!parsedQty.ok) throw new Error(parsedQty.message)
    const parsedBoxes = parseOptionalPositiveInt32Text(boxQty, '订单箱数')
    if (!parsedBoxes.ok) throw new Error(parsedBoxes.message)
    return {
      customerId: selectedCustomerId,
      ...rest,
      qtyTon: parsedQty.value,
      ...(parsedBoxes.value === null ? {} : { boxQty: parsedBoxes.value }),
    }
  }

  function canSubmitForm(selectedCustomerId: string, value: OrderEditForm) {
    return Boolean(selectedCustomerId && value.warehouseId && value.productId && value.outboundDate && n(value.qtyTon) > 0)
  }

  async function saveEdit() {
    if (!editingOrder) return
    setMessage('')
    setBusy(true)
    try {
      if (editingOrder.id === null) {
        await postJson('/api/customer-orders', payload(editingOrder.form, editingOrder.customerId))
      } else {
        await patchJson(`/api/customer-orders/${editingOrder.id}`, payload(editingOrder.form, editingOrder.customerId))
      }
      await reload()
      setEditingOrder(null)
      if (editingOrder.id === null) setSelectedOrderIds([])
      setMessage(editingOrder.id === null ? '客户订单已新增' : '客户订单已更新')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  function updateEditForm(patch: Partial<OrderEditForm>) {
    setEditingOrder((prev) => prev ? { ...prev, form: { ...prev.form, ...patch } } : prev)
  }

  async function deleteOrder(id: string) {
    const confirmed = await confirm({
      title: '确认删除订单',
      message: '确认删除这条客户订单？',
      confirmLabel: '删除订单',
    })
    if (!confirmed) return
    setMessage('')
    setBusy(true)
    try {
      await deleteJson(`/api/customer-orders/${id}`)
      await reload()
      setSelectedOrderIds((current) => current.filter((selectedId) => selectedId !== id))
      setMessage('客户订单已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    } finally {
      setBusy(false)
    }
  }

  async function bulkDeleteOrders() {
    if (!selectedVisibleOrderIds.length) return
    const confirmed = await confirm({
      title: '确认批量删除',
      message: `确认删除 ${selectedVisibleOrderIds.length} 条客户订单？`,
      impact: ['删除后这些订单将不再参与库存预测。'],
      confirmLabel: '删除所选订单',
    })
    if (!confirmed) return
    setMessage('')
    setBusy(true)
    try {
      const result = await requestJson<{ deletedCount: number }>('/api/customer-orders/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ ids: selectedVisibleOrderIds }),
      })
      await reload()
      setSelectedOrderIds([])
      setMessage(`已删除 ${result.deletedCount} 条客户订单`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '批量删除失败')
    } finally {
      setBusy(false)
    }
  }

  function startBulkEditOrders() {
    if (!selectedVisibleOrderIds.length) return
    setBulkOrderEditForm({ warehouseId: '', productId: '', outboundDate: '', qtyTon: '', boxQty: '', updateRemark: false, remark: '' })
    setBulkEditingOrders(true)
  }

  async function saveBulkOrderEdit(event: React.FormEvent) {
    event.preventDefault()
    if (!selectedVisibleOrderIds.length) return
    const patch: Record<string, string | number | null> = {}
    if (bulkOrderEditForm.warehouseId) patch.warehouseId = bulkOrderEditForm.warehouseId
    if (bulkOrderEditForm.productId) patch.productId = bulkOrderEditForm.productId
    if (bulkOrderEditForm.outboundDate) patch.outboundDate = bulkOrderEditForm.outboundDate
    if (bulkOrderEditForm.qtyTon) {
      const parsedQty = parseNumeric12Scale3Text(bulkOrderEditForm.qtyTon, '订单吨数', false)
      if (!parsedQty.ok) {
        setMessage(parsedQty.message)
        return
      }
      patch.qtyTon = parsedQty.value
    }
    if (bulkOrderEditForm.boxQty) {
      const parsedBoxes = parseOptionalPositiveInt32Text(bulkOrderEditForm.boxQty, '订单箱数')
      if (!parsedBoxes.ok || parsedBoxes.value === null) {
        setMessage(parsedBoxes.ok ? '订单箱数必须为正整数' : parsedBoxes.message)
        return
      }
      patch.boxQty = parsedBoxes.value
    }
    if (bulkOrderEditForm.updateRemark) patch.remark = bulkOrderEditForm.remark
    if (!Object.keys(patch).length) {
      setMessage('请至少选择一项需要修改的订单字段')
      return
    }
    setMessage('')
    setBusy(true)
    try {
      await requestJson('/api/customer-orders/bulk-update', {
        method: 'POST',
        body: JSON.stringify({ ids: selectedVisibleOrderIds, patch }),
      })
      await reload()
      setSelectedOrderIds([])
      setBulkEditingOrders(false)
      setMessage(`已修改 ${selectedVisibleOrderIds.length} 条客户订单`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '批量修改失败')
    } finally {
      setBusy(false)
    }
  }

  function toggleOrderSelection(id: string) {
    setSelectedOrderIds((current) => toggleSelection(current, id))
  }

  function toggleAllOrders() {
    setSelectedOrderIds((current) => toggleAllSelection(current, visibleOrderIds))
  }

  function importEndpoint(path: string) {
    if (!activeCustomerId) throw new Error('请选择客户')
    return `${path}?customerId=${encodeURIComponent(activeCustomerId)}`
  }

  async function confirmImport() {
    if (!importFlow.preview || importFlow.preview.summary.errorRows > 0) return
    const confirmed = await confirm({
      title: '确认同步客户订单',
      message: `确认覆盖同步 ${importFlow.preview.summary.importRows} 条客户订单记录？`,
      impact: importFlow.preview.summary.overwriteRows > 0
        ? [`将覆盖 ${importFlow.preview.summary.overwriteRows} 条同客户、仓库、SKU 和日期的订单。`]
        : undefined,
      confirmLabel: '同步订单',
    })
    if (!confirmed) return
    const result = await importFlow.runConfirm<{ summary: PickupImportSummary }>()
    if (!result) return
    await reload()
    setSelectedOrderIds([])
    setShowImportModal(false)
    importFlow.reset()
    setMessage(`客户订单数据已同步：导入 ${result.summary.importRows} 条，覆盖 ${result.summary.overwriteRows} 条`)
  }

  async function downloadTemplate() {
    setMessage('')
    if (!activeCustomerId) {
      setMessage('请选择客户')
      return
    }
    try {
      await downloadXlsx(importEndpoint('/api/customer-orders/template'), `stoka-customer-order-template-${activeCustomerId}.xlsx`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '下载订单模板失败')
    }
  }

  function startEdit(row: ActualPickupRow) {
    setEditingOrder({
      id: row.id,
      customerId: row.customerId,
      form: {
        warehouseId: row.warehouseId,
        productId: row.productId,
        outboundDate: row.outboundDate,
        qtyTon: String(row.qtyTon ?? ''),
        boxQty: String(row.boxQty ?? ''),
        remark: row.remark ?? '',
      },
    })
  }

  function startCreate() {
    if (!activeCustomerId) {
      setMessage('请选择客户')
      return
    }
    const products = customerProducts(data, activeCustomerId)
    setSelectedOrderIds([])
    setEditingOrder({
      id: null,
      customerId: activeCustomerId,
      form: {
        warehouseId: warehouseOptions[0]?.id ?? '',
        productId: products[0]?.id ?? '',
        outboundDate: '',
        qtyTon: '',
        boxQty: '',
        remark: '',
      },
    })
  }

  function isEditing(row: OrderTableRow) {
    if (!editingOrder) return false
    return editingOrder.id === row.id
  }

  function editableDate(row: OrderTableRow) {
    if (!isEditing(row) || !editingOrder) return displayDate(row.outboundDate)
    return (
      <DateInput
        className="table-input"
        ariaLabel="编辑出货日期"
        value={editingOrder.form.outboundDate}
        onChange={(outboundDate) => updateEditForm({ outboundDate })}
      />
    )
  }

  function editableWarehouse(row: OrderTableRow) {
    if (!isEditing(row) || !editingOrder) return warehouseName(data, row.warehouseId)
    return (
      <ChoiceSelectControl
        label="港口大仓"
        ariaLabel="编辑港口大仓"
        selectedValues={editingOrder.form.warehouseId ? [editingOrder.form.warehouseId] : []}
        onSelectedValuesChange={(values) => updateEditForm({ warehouseId: values[0] ?? '' })}
        options={warehouseOptions.map((warehouse) => ({ value: warehouse.id, label: warehouse.warehouse_name }))}
        allLabel="请选择"
        triggerClassName="choice-select-trigger table-input table-input--wide"
      />
    )
  }

  function editableProduct(row: OrderTableRow) {
    if (!isEditing(row) || !editingOrder) return productName(data, row.productId)
    return (
      <ChoiceSelectControl
        label="SKU"
        ariaLabel="编辑 SKU"
        selectedValues={editingOrder.form.productId ? [editingOrder.form.productId] : []}
        onSelectedValuesChange={(values) => updateEditForm({ productId: values[0] ?? '' })}
        options={customerProducts(data, editingOrder.customerId).map((product) => ({ value: product.id, label: `${product.product_name} / ${product.specification}` }))}
        allLabel="请选择"
        triggerClassName="choice-select-trigger table-input table-input--wide"
      />
    )
  }

  function editableQty(row: OrderTableRow) {
    if (!isEditing(row) || !editingOrder) return ton(row.qtyTon)
    return (
      <input
        className="table-input table-input--number"
        aria-label="编辑订单吨数"
        type="number"
        min="0.001"
        max="999999999.999"
        step="0.001"
        value={editingOrder.form.qtyTon}
        onChange={(event) => updateEditForm({ qtyTon: event.target.value, boxQty: '' })}
      />
    )
  }

  function editableBoxQty(row: OrderTableRow) {
    if (!isEditing(row) || !editingOrder) return Number(row.boxQty ?? 0).toLocaleString('zh-CN')
    return (
      <input
        className="table-input table-input--number"
        aria-label="编辑订单箱数"
        type="number"
        min="1"
        max="2147483647"
        step="1"
        value={editingOrder.form.boxQty}
        onChange={(event) => updateEditForm({ boxQty: event.target.value })}
      />
    )
  }

  function editableRemark(row: OrderTableRow) {
    if (!isEditing(row) || !editingOrder) return row.remark || '-'
    return (
      <input
        className="table-input table-input--wide"
        aria-label="编辑备注"
        value={editingOrder.form.remark}
        onChange={(event) => updateEditForm({ remark: event.target.value })}
      />
    )
  }

  return (
    <Page
      title="订单录入"
      action={(
        <>
          {canEdit ? <Button disabled={!activeCustomerId} icon={<Download size={15} />} onClick={() => void downloadTemplate()}>下载订单模板</Button> : null}
          {canEdit ? <Button
            disabled={!activeCustomerId}
            icon={<Upload size={15} />}
            onClick={() => {
              importFlow.reset()
              setShowImportModal(true)
            }}
          >
            上传订单数据
          </Button> : null}
          {canEdit ? <Button disabled={!activeCustomerId || Boolean(editingOrder)} icon={<Plus size={15} />} variant="primary" onClick={startCreate}>新增订单</Button> : null}
        </>
      )}
    >
      <Stack>
        <Message value={message} />
        <Modal title="上传客户订单数据" open={showImportModal} onClose={() => setShowImportModal(false)}>
          <ImportForm
            busy={importFlow.busy}
            confirmDisabled={!importFlow.preview || importFlow.preview.summary.errorRows > 0 || importFlow.preview.summary.importRows === 0}
            errors={importFlow.preview?.errors}
            file={importFlow.file}
            fileLabel="已填写订单数据文件"
            filePlaceholder="请选择按客户订单模板填写后的 XLSX 文件"
            previewLabel="预检订单数据"
            summary={importFlow.preview ? [
              { label: '有效填写行', value: importFlow.preview.summary.totalRows },
              { label: '同步订单', value: importFlow.preview.summary.importRows },
              { label: '覆盖', value: importFlow.preview.summary.overwriteRows },
              { label: '忽略预留行', value: importFlow.preview.summary.skippedRows },
              { label: '错误', value: importFlow.preview.summary.errorRows },
            ] : null}
            notes={importFlow.preview ? (
              <>
                <span>没有到货日期和订单数量的模板预留行会被忽略，不参与同步和计算。</span>
                {importFlow.preview.summary.importRows < importFlow.preview.summary.totalRows ? (
                  <span>同一客户、仓库、SKU 和出库日期的多行会合并为一条订单。</span>
                ) : null}
              </>
            ) : null}
            onCancel={() => setShowImportModal(false)}
            onConfirm={() => void confirmImport()}
            onFileSelect={importFlow.selectFile}
            onPreview={(event) => void importFlow.runPreview(event)}
          />
        </Modal>
        <Modal title="修改所选订单" open={bulkEditingOrders} onClose={() => {
          if (!busy) setBulkEditingOrders(false)
        }}>
          <FormGrid onSubmit={(event) => void saveBulkOrderEdit(event)}>
            <FormSummary>共同修改当前表中已选择的 {selectedVisibleOrderIds.length} 条订单；留空字段不会修改。</FormSummary>
            <div className="field choice-select-field field--wide">
              <span>港口大仓</span>
              <ChoiceSelectControl
                label="港口大仓"
                ariaLabel="批量修改港口大仓"
                selectedValues={bulkOrderEditForm.warehouseId ? [bulkOrderEditForm.warehouseId] : []}
                onSelectedValuesChange={(values) => setBulkOrderEditForm((current) => ({ ...current, warehouseId: values[0] ?? '' }))}
                options={warehouseOptions.map((warehouse) => ({ value: warehouse.id, label: warehouse.warehouse_name }))}
                allLabel="不修改"
              />
            </div>
            <div className="field choice-select-field field--wide">
              <span>SKU</span>
              <ChoiceSelectControl
                label="SKU"
                ariaLabel="批量修改 SKU"
                selectedValues={bulkOrderEditForm.productId ? [bulkOrderEditForm.productId] : []}
                onSelectedValuesChange={(values) => setBulkOrderEditForm((current) => ({ ...current, productId: values[0] ?? '' }))}
                options={customerProducts(data, activeCustomerId).map((product) => ({ value: product.id, label: `${product.product_name} / ${product.specification}` }))}
                allLabel="不修改"
              />
            </div>
            <Field label="出货日期" type="date" value={bulkOrderEditForm.outboundDate} onChange={(outboundDate) => setBulkOrderEditForm((current) => ({ ...current, outboundDate }))} />
            <label className="field"><span>订单吨数</span><input aria-label="批量修改订单吨数" type="number" min="0.001" max="999999999.999" step="0.001" value={bulkOrderEditForm.qtyTon} onChange={(event) => setBulkOrderEditForm((current) => ({ ...current, qtyTon: event.target.value }))} /></label>
            <label className="field"><span>订单箱数</span><input aria-label="批量修改订单箱数" type="number" min="1" max="2147483647" step="1" value={bulkOrderEditForm.boxQty} onChange={(event) => setBulkOrderEditForm((current) => ({ ...current, boxQty: event.target.value }))} /></label>
            <CheckboxField label="修改备注" checked={bulkOrderEditForm.updateRemark} onCheckedChange={(updateRemark) => setBulkOrderEditForm((current) => ({ ...current, updateRemark: Boolean(updateRemark) }))} />
            <Field disabled={!bulkOrderEditForm.updateRemark} label="备注" value={bulkOrderEditForm.remark} onChange={(remark) => setBulkOrderEditForm((current) => ({ ...current, remark }))} />
            <FormActions><Button disabled={busy} type="submit" variant="primary">修改所选订单</Button><Button disabled={busy} onClick={() => setBulkEditingOrders(false)}>取消</Button></FormActions>
          </FormGrid>
        </Modal>
        <Modal title="新增客户订单" open={editingOrder?.id === null} onClose={() => setEditingOrder(null)}>
          {editingOrder?.id === null ? (
            <FormGrid onSubmit={(event) => {
              event.preventDefault()
              void saveEdit()
            }}>
              <div className="field choice-select-field field--wide">
                <span>港口大仓</span>
                <ChoiceSelectControl
                  label="港口大仓"
                  ariaLabel="订单港口大仓"
                  selectedValues={editingOrder.form.warehouseId ? [editingOrder.form.warehouseId] : []}
                  onSelectedValuesChange={(values) => updateEditForm({ warehouseId: values[0] ?? '' })}
                  options={warehouseOptions.map((warehouse) => ({ value: warehouse.id, label: warehouse.warehouse_name }))}
                  allLabel="请选择"
                />
              </div>
              <div className="field choice-select-field field--wide">
                <span>SKU</span>
                <ChoiceSelectControl
                  label="SKU"
                  ariaLabel="订单 SKU"
                  selectedValues={editingOrder.form.productId ? [editingOrder.form.productId] : []}
                  onSelectedValuesChange={(values) => updateEditForm({ productId: values[0] ?? '' })}
                  options={customerProducts(data, editingOrder.customerId).map((product) => ({ value: product.id, label: `${product.product_name} / ${product.specification}` }))}
                  allLabel="请选择"
                />
              </div>
              <Field label="订单出货日期" required type="date" value={editingOrder.form.outboundDate} onChange={(outboundDate) => updateEditForm({ outboundDate })} />
              <label className="field">
                <span>订单吨数</span>
                <input required aria-label="订单吨数" type="number" min="0.001" max="999999999.999" step="0.001" value={editingOrder.form.qtyTon} onChange={(event) => updateEditForm({ qtyTon: event.target.value, boxQty: '' })} />
              </label>
              <label className="field">
                <span>订单箱数</span>
                <input aria-label="订单箱数" type="number" min="1" max="2147483647" step="1" value={editingOrder.form.boxQty} onChange={(event) => updateEditForm({ boxQty: event.target.value })} />
              </label>
              <Field label="订单备注" value={editingOrder.form.remark} onChange={(remark) => updateEditForm({ remark })} />
              <FormActions>
                <Button disabled={!canSaveEdit || busy} icon={<Save size={15} />} type="submit" variant="primary">保存订单</Button>
                <Button onClick={() => setEditingOrder(null)}>取消</Button>
              </FormActions>
            </FormGrid>
          ) : null}
        </Modal>
        {historyTarget ? <OperationHistoryDialog target={historyTarget} onClose={() => setHistoryTarget(null)} /> : null}
        {confirmDialog}
        <SummaryStrip
          label="订单录入概览"
          items={[
            {
              key: 'orders',
              label: '当前客户订单',
              value: `${rows.length} 条 · ${ton(orderSummary.totalQtyTon)} 吨`,
              note: `${activeCustomer?.customer_name ?? '未选择客户'} · 全部记录`,
              icon: <ReceiptText size={14} aria-hidden="true" />,
              onClick: scrollToOrders,
            },
            {
              key: 'coverage',
              label: '近两周覆盖不足',
              value: `${orderSummary.riskRows.length} 条订单`,
              tone: orderSummary.riskRows.length > 0 ? 'danger' : 'ok',
              note: orderSummary.riskRows.length > 0 ? `缺 ${ton(orderSummary.riskShortageQtyTon)} 吨，需确认调货或补船期` : '覆盖正常',
              icon: <AlertTriangle size={14} aria-hidden="true" />,
              onClick: scrollToOrders,
            },
            {
              key: 'week',
              label: '本周出货',
              value: `${orderSummary.weekRows.length} 条 · ${ton(orderSummary.weekQtyTon)} 吨`,
              tone: orderSummary.weekRows.length > 0 ? 'ok' : 'neutral',
              note: `${displayDate(orderSummary.currentWeekStart)} → ${displayDate(orderSummary.currentWeekEnd)}`,
              icon: <CalendarCheck size={14} aria-hidden="true" />,
              onClick: scrollToOrders,
            },
          ]}
        />
        <CustomerContextBar
          currentCustomerName={activeCustomer?.customer_name ?? ''}
          value={activeCustomerId}
          options={customerOptions.map((row) => ({ value: row.id, label: row.customer_name }))}
          facts={[{ label: '订单记录', value: `${rows.length} 条` }]}
          onChange={(nextCustomerId) => {
            setCustomerId(nextCustomerId)
            setEditingOrder(null)
            setSelectedOrderIds([])
          }}
        />
        {activeCustomerId ? (
          <PlanOrderComparisonPanel
            customerId={activeCustomerId}
            planModel={planModel}
            customers={customerOptions}
            products={activeProducts(data)}
            warehouses={warehouseOptions}
          />
        ) : null}
        <div id="customer-order-table-panel">
          <Panel
            title="客户订单记录"
            hint="订单用于预测库存波动；实际库存仍以库存录入模块同步的数据为准。同一客户 / 仓库 / SKU / 出库日期的多行会合并为一条。"
          >
          <DataTable
            rows={tableRows as unknown as Record<string, unknown>[]}
            bulkSelection={canEdit ? {
              selectAllLabel: '选择全部订单',
              selectedCount: selectedVisibleOrderIds.length,
              totalCount: visibleOrderIds.length,
              allSelected: allVisibleSelected,
              disabled: !visibleOrderIds.length || Boolean(editingOrder) || bulkEditingOrders,
              onToggleAll: toggleAllOrders,
              actions: [{
                key: 'edit-orders',
                label: '修改所选订单',
                icon: <Edit3 size={15} />,
                disabled: !selectedVisibleOrderIds.length || busy || Boolean(editingOrder),
                onClick: startBulkEditOrders,
              }, {
                key: 'delete-orders',
                label: '删除所选订单',
                icon: <Trash2 size={15} />,
                variant: 'danger',
                disabled: !selectedVisibleOrderIds.length || busy || Boolean(editingOrder),
                onClick: () => void bulkDeleteOrders(),
              }],
            } : undefined}
            rowClassName={(row) => {
              const order = row as unknown as OrderTableRow
              if (isEditing(order)) return 'data-row--editing'
              if (isOrderCoverageRisk(order)) return 'table-row--danger'
              return order.isExpired ? 'data-row--muted' : undefined
            }}
            columns={[
              ...(canEdit ? [{
                key: 'select',
                title: '选择',
                width: 'compact-control' as const,
                render: (row: Record<string, unknown>) => {
                  const order = row as unknown as OrderTableRow
                  return (
                    <Checkbox
                      ariaLabel={`选择订单 ${order.id}`}
                      checked={selectedOrderIdSet.has(order.id)}
                      disabled={Boolean(editingOrder)}
                      onCheckedChange={() => toggleOrderSelection(order.id)}
                    />
                  )
                },
              }] : []),
              { key: 'date', title: '出货日期', width: 'date', render: (row) => editableDate(row as unknown as OrderTableRow) },
              { key: 'warehouse', title: '港口大仓', width: 'identity', render: (row) => editableWarehouse(row as unknown as OrderTableRow) },
              { key: 'product', title: 'SKU', width: 'identity', render: (row) => editableProduct(row as unknown as OrderTableRow) },
              { key: 'qty', title: '订单吨数', width: 'quantity', render: (row) => editableQty(row as unknown as OrderTableRow) },
              { key: 'boxes', title: '箱数', width: 'quantity', render: (row) => editableBoxQty(row as unknown as OrderTableRow) },
              { key: 'remark', title: '备注', width: 'wide-content', render: (row) => editableRemark(row as unknown as OrderTableRow) },
              {
                key: 'status',
                title: '状态',
                width: 'status',
                render: (row) => <Badge value={orderStatus(row as unknown as ActualPickupRow)} />,
              },
              {
                key: 'coverage',
                title: '订单覆盖',
                width: 'status',
                render: (row) => <OrderCoverageChip row={row as unknown as OrderTableRow} />,
              },
              {
                key: 'actions',
                title: '操作',
                width: 'wide-actions' as const,
                render: (row: Record<string, unknown>) => {
                  const order = row as unknown as OrderTableRow
                  if (canEdit && isEditing(order)) {
                    return (
                      <RowActions>
                        <IconButton disabled={!canSaveEdit || busy} icon={<Save size={14} />} label="保存订单" onClick={() => void saveEdit()} />
                        <IconButton icon={<X size={14} />} label="取消编辑" onClick={() => setEditingOrder(null)} />
                      </RowActions>
                    )
                  }
                  return (
                    <RowActions>
                      <PermissionGate allowed={canReadOperationHistory}>
                        <IconButton
                          icon={<History size={14} />}
                          label="查看订单历史"
                          onClick={() => setHistoryTarget({
                            objectType: 'customer_order',
                            objectId: order.id,
                            title: '客户订单操作历史',
                          })}
                        />
                      </PermissionGate>
                      {canEdit ? <IconButton icon={<Edit3 size={14} />} label="编辑订单" onClick={() => startEdit(order)} /> : null}
                      {canEdit ? <IconButton disabled={busy} icon={<Trash2 size={14} />} label="删除订单" onClick={() => void deleteOrder(order.id)} /> : null}
                    </RowActions>
                  )
                },
              },
            ]}
          />
          </Panel>
        </div>
      </Stack>
    </Page>
  )
}
