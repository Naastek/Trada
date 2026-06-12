import { useEffect, useMemo, useState } from 'react'
import { BellRing, Download, Edit3, Plus, Trash2, Upload } from 'lucide-react'
import { ShipmentRow, AppData } from '../../types'
import { deleteJson, downloadXlsx, patchJson, postJson, requestJson } from '../../api/client'
import { dateOnly, displayDate, todayLocalDate, numberInputText, ton, parameterInputText, compactDateTime, productName, formatWarehouseName, warehouseName, warehousePortName, activeProducts, activeWarehouses, includeSelectedById, n } from '../../utils/format'
import { Page, Panel, Modal, DataTable, DateInput, TableFilterSelect, TableFilterChip, TableControlSummary, Field, SelectField, Message } from '../../components/Primitives'
import { filterAndSortShipmentRows, ShipmentSortField, ShipmentTableFilters, ShipmentTableSort } from '../../shipmentTable'
import { moveTableSort, nextTableSort, removeTableSort, sameTableSortStack } from '../../tableControls'
import { pruneSelection, toggleAllSelection, toggleSelection } from '../../demandBulkSelection'
import { useConfirmDialog } from '../../hooks/useConfirmDialog'

function shipmentInboundDate(row: Pick<ShipmentRow, 'expected_warehouse_date' | 'expected_available_date'>): string {
  return dateOnly(row.expected_warehouse_date ?? row.expected_available_date)
}

function shipmentInboundDateLabel(row: Pick<ShipmentRow, 'expected_warehouse_date' | 'expected_available_date'>): string {
  return displayDate(shipmentInboundDate(row))
}

function isInboundReady(row: Pick<ShipmentRow, 'expected_warehouse_date' | 'expected_available_date'>, today: string): boolean {
  const inboundDate = shipmentInboundDate(row)
  return Boolean(inboundDate && inboundDate <= today)
}

function scheduleDaysLabel(days: unknown): string {
  const parsed = Number(days ?? 0)
  return `${Number.isFinite(parsed) ? parsed : 0}天`
}

function ScheduleDateCell({ daysLabel, date }: { daysLabel: string; date: unknown }) {
  const dateLabel = displayDate(date)

  return (
    <span className="shipment-schedule-cell" aria-label={`${daysLabel} ${dateLabel}`}>
      <span className="shipment-schedule-cell__days">{daysLabel}</span>
      {' '}
      <span className="shipment-schedule-cell__date">{dateLabel}</span>
    </span>
  )
}

const defaultShipmentSorts: ShipmentTableSort[] = [{ field: 'eta_available', direction: 'asc' }]

function shipmentSortLabel(sorts: ShipmentTableSort[], labels: Record<ShipmentSortField, string>) {
  if (sorts.length === 0) return '无'
  return sorts.map((sort) => `${labels[sort.field]}${sort.direction === 'asc' ? '升序' : '降序'}`).join(' > ')
}

export function ShipmentPage({
  data,
  reload,
  initialContext,
  canEdit = true,
}: {
  data: AppData
  reload: () => Promise<void>
  initialContext?: { productId?: string | null; warehouseId?: string | null }
  canEdit?: boolean
}) {
  type ShipmentForm = {
    destinationPort: string
    targetWarehouseId: string
    eta: string
    arrivalDelayDays: string
    customsDays: string
    customsInspectionDays: string
    ciqDays: string
    portToWarehouseDays: string
    remark: string
  }
  type ShipmentLine = {
    productId: string
    quantityTon: string
  }
  type ShipmentImportSummary = {
    totalRows: number
    importRows: number
    createRows: number
    updateRows: number
    skippedRows: number
    errorRows: number
  }
  type ShipmentImportPreview = {
    summary: ShipmentImportSummary
    errors: Array<{ rowNumber: number; message: string }>
  }

  const warehouseOptions = useMemo(() => activeWarehouses(data), [data])
  const productOptions = activeProducts(data)
  const defaultWarehouse = warehouseOptions[0]
  const blankForm: ShipmentForm = {
    destinationPort: defaultWarehouse?.port_name ?? '',
    targetWarehouseId: defaultWarehouse?.id ?? '',
    eta: '',
    arrivalDelayDays: parameterInputText(data, 'arrival_delay_days', 0),
    customsDays: parameterInputText(data, 'customs_days', 7),
    customsInspectionDays: parameterInputText(data, 'customs_inspection_days', 0),
    ciqDays: parameterInputText(data, 'ciq_days', 0),
    portToWarehouseDays: parameterInputText(data, 'port_to_warehouse_days', 3),
    remark: '',
  }
  const blankLine = (): ShipmentLine => ({ productId: productOptions[0]?.id ?? '', quantityTon: '' })
  const [form, setForm] = useState(blankForm)
  const [shipmentLines, setShipmentLines] = useState<ShipmentLine[]>([blankLine()])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [showModal, setShowModal] = useState(false)
  const [showImportModal, setShowImportModal] = useState(false)
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importPreview, setImportPreview] = useState<ShipmentImportPreview | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  const [importMessage, setImportMessage] = useState('')
  const [message, setMessage] = useState('')
  const [dismissedReminderIds, setDismissedReminderIds] = useState<Set<string>>(() => new Set())
  const { confirm, confirmDialog } = useConfirmDialog()
  const [filters, setFilters] = useState<ShipmentTableFilters>({
    supplyCode: '',
    productId: initialContext?.productId ?? '',
    destinationPort: '',
    warehouseId: initialContext?.warehouseId ?? '',
    inboundAvailableDate: '',
  })
  const [sort, setSort] = useState<ShipmentTableSort[]>(defaultShipmentSorts)
  const [selectedShipmentIds, setSelectedShipmentIds] = useState<string[]>([])
  const [bulkDeleting, setBulkDeleting] = useState(false)
  const supplyOptions = useMemo(
    () => Array.from(new Set(data.shipments.map((row) => row.shipment_code).filter(Boolean))),
    [data.shipments],
  )
  const destinationPortOptions = useMemo(
    () => Array.from(new Set(warehouseOptions.map((row) => row.port_name).filter(Boolean))),
    [warehouseOptions],
  )
  const destinationPortFormOptions =
    form.destinationPort && !destinationPortOptions.includes(form.destinationPort)
      ? [...destinationPortOptions, form.destinationPort]
      : destinationPortOptions
  const today = todayLocalDate()
  const shipmentRows = useMemo(
    () =>
      data.shipments.map((row) => ({
        ...row,
        destination_port: warehousePortName(data, row.target_warehouse_id) || row.destination_port,
        warehouse_name: warehouseName(data, row.target_warehouse_id),
      })),
    [data],
  )
  const visibleShipmentRows = useMemo(
    () => filterAndSortShipmentRows(shipmentRows, { filters, sort }),
    [filters, shipmentRows, sort],
  )
  const visibleShipmentIds = useMemo(() => visibleShipmentRows.map((row) => row.id), [visibleShipmentRows])
  const visibleShipmentIdSet = useMemo(() => new Set(visibleShipmentIds), [visibleShipmentIds])
  const selectedShipmentIdSet = useMemo(() => new Set(selectedShipmentIds), [selectedShipmentIds])
  const selectedVisibleShipmentIds = selectedShipmentIds.filter((id) => visibleShipmentIdSet.has(id))
  const allVisibleSelected = visibleShipmentIds.length > 0 && selectedVisibleShipmentIds.length === visibleShipmentIds.length
  const allShipmentTotals = useMemo(
    () => shipmentRows.reduce((sum, row) => sum + n(row.quantity_ton), 0),
    [shipmentRows],
  )
  const visibleShipmentTotals = useMemo(
    () => visibleShipmentRows.reduce((sum, row) => sum + n(row.quantity_ton), 0),
    [visibleShipmentRows],
  )
  const activeReminder = useMemo(
    () =>
      shipmentRows.find((row) =>
        isInboundReady(row, today) &&
        !row.inventory_reminder_notified_at &&
        !dismissedReminderIds.has(row.id),
      ),
    [dismissedReminderIds, shipmentRows, today],
  )
  const shipmentSortLabels: Record<ShipmentSortField, string> = {
    supply: '船期编号',
    product: '产品',
    quantity: '数量吨',
    destination: '到港港口',
    warehouse: '目标仓',
    eta_available: '预计到港 + 入仓可发货',
    eta: '预计到港',
    arrivalDelay: '延迟天数',
    arrival: '延迟后到港',
    customs: '清关完成',
    inspection: '查验完成',
    ciq: 'CIQ 发证',
    available: '入仓可发货',
    updated: '更新时间',
  }
  const activeShipmentFilters = [
    filters.supplyCode
      ? {
          key: 'supply',
          label: `船期编号：${filters.supplyCode}`,
          onClear: () => setFilters((prev) => ({ ...prev, supplyCode: '' })),
        }
      : null,
    filters.productId
      ? {
          key: 'product',
          label: `产品：${productName(data, filters.productId)}`,
          onClear: () => setFilters((prev) => ({ ...prev, productId: '' })),
        }
      : null,
    filters.destinationPort
      ? {
          key: 'destination',
          label: `港口：${filters.destinationPort}`,
          onClear: () => setFilters((prev) => ({ ...prev, destinationPort: '' })),
        }
      : null,
    filters.warehouseId
      ? {
          key: 'warehouse',
          label: `目标仓：${warehouseName(data, filters.warehouseId)}`,
          onClear: () => setFilters((prev) => ({ ...prev, warehouseId: '' })),
        }
      : null,
    filters.inboundAvailableDate
      ? {
          key: 'inboundAvailableDate',
          label: `入仓可发货：${displayDate(filters.inboundAvailableDate)}`,
          onClear: () => setFilters((prev) => ({ ...prev, inboundAvailableDate: '' })),
        }
      : null,
    ].filter((filter): filter is TableFilterChip => Boolean(filter))
  const hasShipmentFilters = Boolean(
    filters.supplyCode ||
      filters.productId ||
      filters.destinationPort ||
      filters.warehouseId ||
      filters.inboundAvailableDate,
  )
  const tableShipmentTotals = hasShipmentFilters ? visibleShipmentTotals : allShipmentTotals
  const hasShipmentControls = Boolean(
    filters.supplyCode ||
      filters.productId ||
      filters.destinationPort ||
      filters.warehouseId ||
      filters.inboundAvailableDate ||
      !sameTableSortStack(sort, defaultShipmentSorts),
  )

  useEffect(() => {
    setSelectedShipmentIds((current) => {
      const next = pruneSelection(current, visibleShipmentIds)
      return next.length === current.length ? current : next
    })
  }, [visibleShipmentIds])

  function openCreate() {
    setEditingId(null)
    setForm({
      ...blankForm,
      destinationPort: defaultWarehouse?.port_name ?? '',
      targetWarehouseId: defaultWarehouse?.id ?? '',
      eta: todayLocalDate(),
    })
    setShipmentLines([blankLine()])
    setShowModal(true)
  }

  function openEdit(row: ShipmentRow) {
    const targetWarehouse = data.warehouses.find((warehouse) => warehouse.id === row.target_warehouse_id)
    setEditingId(row.id)
    setForm({
      destinationPort: targetWarehouse?.port_name ?? row.destination_port,
      targetWarehouseId: row.target_warehouse_id,
      eta: dateOnly(row.eta),
      arrivalDelayDays: String(row.arrival_delay_days ?? 0),
      customsDays: String(row.customs_days),
      customsInspectionDays: String(row.customs_inspection_days ?? 0),
      ciqDays: String(row.ciq_days ?? 0),
      portToWarehouseDays: String(row.port_to_warehouse_days),
      remark: row.remark ?? '',
    })
    setShipmentLines([{ productId: row.product_id, quantityTon: numberInputText(row.quantity_ton) }])
    setShowModal(true)
  }

  function selectDestinationPort(destinationPort: string) {
    const matchedWarehouse = warehouseOptions.find((warehouse) => warehouse.port_name === destinationPort)
    setForm((prev) => ({
      ...prev,
      destinationPort,
      targetWarehouseId: matchedWarehouse?.id ?? prev.targetWarehouseId,
    }))
  }

  function selectTargetWarehouse(targetWarehouseId: string) {
    const matchedWarehouse = warehouseOptions.find((warehouse) => warehouse.id === targetWarehouseId)
    setForm((prev) => ({
      ...prev,
      targetWarehouseId,
      destinationPort: matchedWarehouse?.port_name ?? prev.destinationPort,
    }))
  }

  function updateShipmentLine(index: number, patch: Partial<ShipmentLine>) {
    setShipmentLines((prev) => prev.map((line, lineIndex) => (lineIndex === index ? { ...line, ...patch } : line)))
  }

  function addShipmentLine() {
    setShipmentLines((prev) => [...prev, blankLine()])
  }

  function removeShipmentLine(index: number) {
    setShipmentLines((prev) => prev.filter((_, lineIndex) => lineIndex !== index))
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    try {
      const validLines = shipmentLines.filter((line) => line.productId && line.quantityTon !== '')
      if (validLines.length === 0) {
        throw new Error('请至少填写一个产品和数量')
      }
      if (editingId) {
        await patchJson(`/api/shipments/${editingId}`, { ...form, ...validLines[0] })
      } else {
        await postJson('/api/shipments/bulk', { ...form, lines: validLines })
      }
      await reload()
      setShowModal(false)
      setMessage(editingId ? '船期安排已更新' : '船期安排已新增')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function deleteRow(id: string) {
    setMessage('')
    const confirmed = await confirm({
      title: '确认删除船期安排',
      message: '确认删除这条船期安排记录？',
      confirmLabel: '删除记录',
    })
    if (!confirmed) return
    try {
      await deleteJson(`/api/shipments/${id}`)
      await reload()
      setSelectedShipmentIds((current) => current.filter((selectedId) => selectedId !== id))
      setMessage('船期安排记录已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
  }

  async function bulkDeleteRows() {
    if (!selectedVisibleShipmentIds.length) return
    const confirmed = await confirm({
      title: '确认批量删除船期安排',
      message: `确认删除 ${selectedVisibleShipmentIds.length} 条船期安排记录？`,
      impact: ['删除后这些船期安排将不再参与库存覆盖和补货计算。'],
      confirmLabel: '删除所选',
    })
    if (!confirmed) return
    setMessage('')
    setBulkDeleting(true)
    try {
      const result = await requestJson<{ deletedCount: number }>('/api/shipments/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ ids: selectedVisibleShipmentIds }),
      })
      await reload()
      setSelectedShipmentIds([])
      setMessage(`已删除 ${result.deletedCount} 条船期安排记录`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '批量删除失败')
    } finally {
      setBulkDeleting(false)
    }
  }

  function toggleShipmentSelection(id: string) {
    setSelectedShipmentIds((current) => toggleSelection(current, id))
  }

  function toggleAllShipments() {
    setSelectedShipmentIds((current) => toggleAllSelection(current, visibleShipmentIds))
  }

  function dismissReminder(id: string) {
    setDismissedReminderIds((prev) => new Set([...prev, id]))
  }

  async function confirmInventoryReminder(row: ShipmentRow) {
    setMessage('')
    try {
      await postJson(`/api/shipments/${row.id}/inventory-reminder/notify`, {})
      dismissReminder(row.id)
      await reload()
      setMessage('已记录库存通知')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '库存通知确认失败')
    }
  }

  function importFormData() {
    const body = new FormData()
    if (importFile) body.append('file', importFile)
    return body
  }

  async function downloadTemplate() {
    setMessage('')
    try {
      await downloadXlsx('/api/shipments/template', 'stoka-shipment-template.xlsx')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '下载船期安排模板失败')
    }
  }

  async function previewImport(event: React.FormEvent) {
    event.preventDefault()
    if (!importFile) return
    setMessage('')
    setImportMessage('')
    setImportBusy(true)
    setImportPreview(null)
    try {
      setImportPreview(await requestJson<ShipmentImportPreview>('/api/shipments/import/preview', {
        method: 'POST',
        body: importFormData(),
      }))
    } catch (error) {
      setImportMessage(error instanceof Error ? error.message : '船期安排数据预检失败')
    } finally {
      setImportBusy(false)
    }
  }

  async function confirmImport() {
    if (!importFile || !importPreview || importPreview.summary.errorRows > 0) return
    const confirmed = await confirm({
      title: '确认同步船期安排',
      message: `确认同步 ${importPreview.summary.importRows} 条船期安排记录？`,
      impact: ['确认后会写入船期安排，并立即刷新库存覆盖和补货计算。'],
      confirmLabel: '确认同步',
    })
    if (!confirmed) return
    setMessage('')
    setImportMessage('')
    setImportBusy(true)
    try {
      const result = await requestJson<{ summary: ShipmentImportSummary }>('/api/shipments/import/confirm', {
        method: 'POST',
        body: importFormData(),
      })
      await reload()
      setShowImportModal(false)
      setImportFile(null)
      setImportPreview(null)
      setImportMessage('')
      setMessage(`船期安排数据已同步：新增 ${result.summary.createRows} 条，更新 ${result.summary.updateRows} 条`)
    } catch (error) {
      setImportMessage(error instanceof Error ? error.message : '船期安排数据同步失败')
    } finally {
      setImportBusy(false)
    }
  }

  return (
    <Page
      eyebrow="SHIP SCHEDULE"
      title="船期安排"
      description="维护从预计到港到入仓可发货的船期节点，支撑库存入仓预测。"
    >
      <div className="stack">
        <Message value={message} />
        {canEdit && activeReminder ? (
          <div className="modal-backdrop shipment-reminder-backdrop" role="presentation">
            <section className="modal-panel shipment-reminder-modal" role="dialog" aria-modal="true" aria-label="入仓可发货提醒">
              <div className="shipment-reminder-title">
                <BellRing size={18} />
                <h2>入仓可发货提醒</h2>
              </div>
              <p className="shipment-reminder-copy">
                供应 {activeReminder.shipment_code} 的货物已到达{activeReminder.warehouse_name}，请立即通知库存管理员更新库存
              </p>
              <div className="shipment-reminder-meta">
                <span>{String(activeReminder.product_name ?? '-')}</span>
                <span>{ton(activeReminder.quantity_ton)} 吨</span>
                <span>入仓可发货：{shipmentInboundDateLabel(activeReminder)}</span>
              </div>
              <div className="form-actions shipment-reminder-actions">
                <button className="danger-button shipment-reminder-confirm" type="button" onClick={() => void confirmInventoryReminder(activeReminder)}>
                  我已通知
                </button>
                <button className="black-button" type="button" onClick={() => dismissReminder(activeReminder.id)}>
                  知道了，暂不处理
                </button>
              </div>
            </section>
          </div>
        ) : null}
        <Modal title={editingId ? '编辑船期安排' : '新增船期安排'} open={showModal} onClose={() => setShowModal(false)}>
          <form className="form-grid" onSubmit={(event) => void submit(event)}>
            <SelectField label="到港港口" required value={form.destinationPort} onChange={selectDestinationPort} options={destinationPortFormOptions.map((portName) => ({ value: portName, label: portName }))} />
            <SelectField label="目标仓库" required value={form.targetWarehouseId} onChange={selectTargetWarehouse} options={includeSelectedById(warehouseOptions, data.warehouses, form.targetWarehouseId).map((row) => ({ value: row.id, label: formatWarehouseName(row) }))} />
            <div className="line-items">
              <div className="line-items__header">
                <span>产品</span>
                {!editingId ? <button className="text-action" type="button" onClick={addShipmentLine}><Plus size={13} />添加产品</button> : null}
              </div>
              {shipmentLines.map((line, index) => (
                <div className="line-item-row" key={`${line.productId}-${index}`}>
                  <SelectField
                    label={`产品 ${index + 1}`}
                    required
                    value={line.productId}
                    onChange={(productId) => updateShipmentLine(index, { productId })}
                    options={includeSelectedById(productOptions, data.products, line.productId).map((row) => ({ value: row.id, label: row.product_name }))}
                  />
                  <Field
                    label="数量吨"
                    required
                    type="number"
                    value={line.quantityTon}
                    onChange={(quantityTon) => updateShipmentLine(index, { quantityTon })}
                  />
                  {!editingId && shipmentLines.length > 1 ? (
                    <button className="text-action text-action--danger line-remove" type="button" onClick={() => removeShipmentLine(index)}>
                      <Trash2 size={13} />移除
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
            <Field label="预计到港日期" required type="date" value={form.eta} onChange={(eta) => setForm({ ...form, eta })} />
            <Field label="可能延迟到港天数" type="number" value={form.arrivalDelayDays} onChange={(arrivalDelayDays) => setForm({ ...form, arrivalDelayDays })} />
            <Field label="清关时间天数" type="number" value={form.customsDays} onChange={(customsDays) => setForm({ ...form, customsDays })} />
            <Field label="海关抽检查验天数" type="number" value={form.customsInspectionDays} onChange={(customsInspectionDays) => setForm({ ...form, customsInspectionDays })} />
            <Field label="CIQ 发证过程天数" type="number" value={form.ciqDays} onChange={(ciqDays) => setForm({ ...form, ciqDays })} />
            <Field label="港口运输入仓天数" type="number" value={form.portToWarehouseDays} onChange={(portToWarehouseDays) => setForm({ ...form, portToWarehouseDays })} />
            <Field label="备注" value={form.remark} onChange={(remark) => setForm({ ...form, remark })} />
            <div className="form-actions">
              <button className="primary-button">保存船期安排</button>
              <button className="secondary-button" type="button" onClick={() => setShowModal(false)}>取消</button>
            </div>
          </form>
        </Modal>
        <Modal title="上传船期安排数据" open={showImportModal} onClose={() => setShowImportModal(false)}>
          <form className="form-grid" onSubmit={(event) => void previewImport(event)}>
            <label className="field">
              <span>已填写船期安排数据文件</span>
              <input
                type="file"
                accept=".xlsx"
                onChange={(event) => {
                  setImportFile(event.target.files?.[0] ?? null)
                  setImportPreview(null)
                  setImportMessage('')
                }}
              />
            </label>
            <div className="form-summary">{importFile ? importFile.name : '请选择按船期安排模板填写后的 XLSX 文件'}</div>
            <Message value={importMessage} />
            {importPreview ? (
              <div className="form-summary inventory-import-summary">
                <span>总行数：<strong>{importPreview.summary.totalRows}</strong></span>
                <span>导入：<strong>{importPreview.summary.importRows}</strong></span>
                <span>新增：<strong>{importPreview.summary.createRows}</strong></span>
                <span>更新：<strong>{importPreview.summary.updateRows}</strong></span>
                <span>跳过：<strong>{importPreview.summary.skippedRows}</strong></span>
                <span>错误：<strong>{importPreview.summary.errorRows}</strong></span>
              </div>
            ) : null}
            {importPreview?.errors.length ? (
              <div className="form-summary inventory-import-errors">
                {importPreview.errors.slice(0, 5).map((error) => (
                  <span key={`${error.rowNumber}-${error.message}`}>第 {error.rowNumber} 行：{error.message}</span>
                ))}
              </div>
            ) : null}
            <div className="form-actions">
              <button className="secondary-button" type="submit" disabled={!importFile || importBusy}>预检船期安排数据</button>
              <button
                className="primary-button"
                type="button"
                disabled={!importPreview || importPreview.summary.errorRows > 0 || importPreview.summary.importRows === 0 || importBusy}
                onClick={() => void confirmImport()}
              >
                确认同步
              </button>
              <button className="secondary-button" type="button" onClick={() => setShowImportModal(false)}>取消</button>
            </div>
          </form>
        </Modal>
        {confirmDialog}
        <Panel
          title="船期安排列表"
          hint={`显示 ${visibleShipmentRows.length} / ${shipmentRows.length} 条 · 总船期量 ${ton(tableShipmentTotals)} 吨`}
          actions={(
            <div className="page-actions">
              {canEdit ? (
                <>
                  <button className="secondary-button" type="button" onClick={() => void downloadTemplate()}><Download size={15} />下载模板</button>
                  <button className="secondary-button" type="button" onClick={() => {
                    setImportFile(null)
                    setImportPreview(null)
                    setShowImportModal(true)
                  }}><Upload size={15} />上传数据</button>
                </>
              ) : null}
              <button
                className="secondary-button"
                type="button"
                disabled={!hasShipmentControls}
                onClick={() => {
                  setFilters({
                    supplyCode: '',
                    productId: '',
                    destinationPort: '',
                    warehouseId: '',
                    inboundAvailableDate: '',
                  })
                  setSort(defaultShipmentSorts)
                }}
              >
                清除筛选
              </button>
              {canEdit ? (
                <button className="primary-button" type="button" onClick={openCreate}><Plus size={15} />新增船期安排</button>
              ) : null}
            </div>
          )}
        >
          <DataTable
            rows={visibleShipmentRows as unknown as Record<string, unknown>[]}
            controlMode
            sort={sort}
            onSort={(field) => setSort((prev) => nextTableSort(prev, field as ShipmentSortField))}
            bulkSelection={canEdit
              ? {
                  selectAllLabel: '选择全部船期安排',
                  selectedCount: selectedVisibleShipmentIds.length,
                  totalCount: visibleShipmentIds.length,
                  allSelected: allVisibleSelected,
                  disabled: !visibleShipmentIds.length || bulkDeleting,
                  onToggleAll: toggleAllShipments,
                  actions: [{
                    key: 'delete-shipments',
                    label: '删除所选船期安排',
                    icon: <Trash2 size={15} />,
                    variant: 'danger',
                    disabled: !selectedVisibleShipmentIds.length || bulkDeleting,
                    onClick: () => void bulkDeleteRows(),
                  }],
                }
              : undefined}
            rowClassName={(row) =>
              row.inventory_reminder_notified_at && isInboundReady(row as unknown as ShipmentRow, today)
                ? 'table-row--inbound-ready'
                : undefined
            }
            controlSummary={(
              <TableControlSummary
                sortLabel={shipmentSortLabel(sort, shipmentSortLabels)}
                sortChips={sort.map((sortItem) => ({
                  key: sortItem.field,
                  label: shipmentSortLabels[sortItem.field],
                  direction: sortItem.direction,
                  onClear: () => setSort((prev) => removeTableSort(prev, sortItem.field)),
                }))}
                onSortReorder={(fromIndex, toIndex) => setSort((prev) => moveTableSort(prev, fromIndex, toIndex))}
                filters={activeShipmentFilters}
              />
            )}
            columns={[
              ...(canEdit
                ? [{
                    key: 'select',
                    title: '选择',
                    render: (row: Record<string, unknown>) => {
                      const shipment = row as unknown as ShipmentRow
                      return (
                        <input
                          className="row-checkbox"
                          type="checkbox"
                          aria-label={`选择船期安排 ${shipment.shipment_code || shipment.id}`}
                          checked={selectedShipmentIdSet.has(shipment.id)}
                          disabled={bulkDeleting}
                          onChange={() => toggleShipmentSelection(shipment.id)}
                        />
                      )
                    },
                  }]
                : []),
              {
                key: 'supply',
                title: '船期编号',
                sortField: 'supply',
                filterActive: Boolean(filters.supplyCode),
                filterControl: (
                  <TableFilterSelect
                    label="筛选船期编号"
                    value={filters.supplyCode}
                    onChange={(supplyCode) => setFilters((prev) => ({ ...prev, supplyCode }))}
                    options={supplyOptions.map((supplyCode) => ({ value: supplyCode, label: supplyCode }))}
                    allLabel="全部船期编号"
                  />
                ),
                render: (row) => String(row.shipment_code || '-'),
              },
              {
                key: 'product',
                title: '产品',
                sortField: 'product',
                filterActive: Boolean(filters.productId),
                filterControl: (
                  <TableFilterSelect
                    label="筛选产品"
                    value={filters.productId}
                    onChange={(productId) => setFilters((prev) => ({ ...prev, productId }))}
                    options={data.products.map((row) => ({ value: row.id, label: row.product_name }))}
                    allLabel="全部产品"
                  />
                ),
                render: (row) => String(row.product_name),
              },
              { key: 'qty', title: '数量吨', sortField: 'quantity', render: (row) => ton(row.quantity_ton) },
              {
                key: 'destination',
                title: '到港港口',
                sortField: 'destination',
                filterActive: Boolean(filters.destinationPort),
                filterControl: (
                  <TableFilterSelect
                    label="筛选到港港口"
                    value={filters.destinationPort}
                    onChange={(destinationPort) => setFilters((prev) => ({ ...prev, destinationPort }))}
                    options={destinationPortOptions.map((portName) => ({ value: portName, label: portName }))}
                    allLabel="全部港口"
                  />
                ),
                render: (row) => String(row.destination_port),
              },
              {
                key: 'warehouse',
                title: '目标仓',
                sortField: 'warehouse',
                filterActive: Boolean(filters.warehouseId),
                filterControl: (
                  <TableFilterSelect
                    label="筛选目标仓库"
                    value={filters.warehouseId}
                    onChange={(warehouseId) => setFilters((prev) => ({ ...prev, warehouseId }))}
                    options={data.warehouses.map((row) => ({ value: row.id, label: formatWarehouseName(row) }))}
                    allLabel="全部仓库"
                  />
                ),
                render: (row) => warehouseName(data, String(row.target_warehouse_id)),
              },
              { key: 'eta', title: '预计到港', sortField: 'eta_available', render: (row) => displayDate(row.eta) },
              {
                key: 'arrival',
                title: '延迟后到港',
                sortField: 'arrival',
                render: (row) => (
                  <ScheduleDateCell
                    daysLabel={scheduleDaysLabel(row.arrival_delay_days)}
                    date={row.expected_arrival_date ?? row.eta}
                  />
                ),
              },
              {
                key: 'customs',
                title: '清关完成',
                sortField: 'customs',
                render: (row) => (
                  <ScheduleDateCell
                    daysLabel={scheduleDaysLabel(row.customs_days)}
                    date={row.expected_customs_complete_date ?? row.expected_available_date}
                  />
                ),
              },
              {
                key: 'inspection',
                title: '查验完成',
                sortField: 'inspection',
                render: (row) => (
                  <ScheduleDateCell
                    daysLabel={scheduleDaysLabel(row.customs_inspection_days)}
                    date={row.expected_customs_inspection_complete_date ?? row.expected_customs_complete_date ?? row.expected_available_date}
                  />
                ),
              },
              {
                key: 'ciq',
                title: 'CIQ 发证',
                sortField: 'ciq',
                render: (row) => (
                  <ScheduleDateCell
                    daysLabel={scheduleDaysLabel(row.ciq_days)}
                    date={row.expected_ciq_certification_date ?? row.expected_available_date}
                  />
                ),
              },
              {
                key: 'available',
                title: '入仓可发货',
                sortField: 'available',
                filterActive: Boolean(filters.inboundAvailableDate),
                filterControl: (
                  <DateInput
                    ariaLabel="筛选入仓可发货"
                    value={filters.inboundAvailableDate}
                    onChange={(inboundAvailableDate) => setFilters((prev) => ({ ...prev, inboundAvailableDate }))}
                  />
                ),
                render: (row) => (
                  <ScheduleDateCell
                    daysLabel={scheduleDaysLabel(row.port_to_warehouse_days)}
                    date={row.expected_warehouse_date ?? row.expected_available_date}
                  />
                ),
              },
              { key: 'updated', title: '更新', sortField: 'updated', render: (row) => compactDateTime(String(row.updated_at ?? '')) },
              ...(canEdit
                ? [{
                    key: 'action',
                    title: '操作',
                    render: (row: Record<string, unknown>) => (
                      <span className="table-actions">
                        <button className="text-action" type="button" onClick={() => openEdit(row as unknown as ShipmentRow)}><Edit3 size={13} />编辑</button>
                        <button className="text-action text-action--danger" type="button" onClick={() => void deleteRow(String(row.id))}><Trash2 size={13} />删除</button>
                      </span>
                    ),
                  }]
                : []),
            ]}
          />
        </Panel>
      </div>
    </Page>
  )
}
