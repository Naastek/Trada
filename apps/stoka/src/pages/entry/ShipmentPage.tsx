import { useMemo, useState } from 'react'
import { Download, Edit3, Plus, Trash2, Upload } from 'lucide-react'
import { ShipmentRow, AppData } from '../../types'
import { deleteJson, downloadXlsx, patchJson, postJson, requestJson } from '../../api/client'
import { dateOnly, todayLocalDate, numberInputText, ton, parameterInputText, compactDateTime, shipmentStatusOptions, productName, formatWarehouseName, warehouseName, warehousePortName, activeProducts, activeWarehouses, includeSelectedById, optionLabel } from '../../utils/format'
import { Page, Panel, Modal, DataTable, TableFilterSelect, TableFilterChip, TableControlSummary, Field, SelectField, Message } from '../../components/Primitives'
import { filterAndSortShipmentRows, ShipmentSortField, ShipmentTableFilters, ShipmentTableSort } from '../../shipmentTable'
import { nextTableSort } from '../../tableControls'
import { Badge } from '../../components/Badge'
export function ShipmentPage({ data, reload }: { data: AppData; reload: () => Promise<void> }) {
  type ShipmentForm = {
    shipmentCode: string
    vesselCode: string
    origin: string
    destinationPort: string
    targetWarehouseId: string
    plannedProductionDate: string
    etd: string
    atd: string
    eta: string
    ata: string
    productionDays: string
    oceanDays: string
    customsDays: string
    ciqDays: string
    portToWarehouseDays: string
    status: string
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

  const warehouseOptions = activeWarehouses(data)
  const productOptions = activeProducts(data)
  const defaultWarehouse = warehouseOptions[0]
  const blankForm: ShipmentForm = {
    shipmentCode: '',
    vesselCode: '',
    origin: '印尼',
    destinationPort: defaultWarehouse?.port_name ?? '',
    targetWarehouseId: defaultWarehouse?.id ?? '',
    plannedProductionDate: '',
    etd: '',
    atd: '',
    eta: '',
    ata: '',
    productionDays: parameterInputText(data, 'production_days', 15),
    oceanDays: parameterInputText(data, 'ocean_days', 30),
    customsDays: parameterInputText(data, 'customs_days', 7),
    ciqDays: parameterInputText(data, 'ciq_days', 0),
    portToWarehouseDays: parameterInputText(data, 'port_to_warehouse_days', 3),
    status: 'planned',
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
  const [message, setMessage] = useState('')
  const [filters, setFilters] = useState<ShipmentTableFilters>({
    vesselCode: '',
    productId: '',
    origin: '',
    destinationPort: '',
    warehouseId: '',
    status: '',
  })
  const [sort, setSort] = useState<ShipmentTableSort>({ field: 'eta_available', direction: 'asc' })
  const vesselOptions = useMemo(
    () => Array.from(new Set(data.shipments.map((row) => row.vessel_code).filter(Boolean))),
    [data.shipments],
  )
  const originOptions = useMemo(
    () => Array.from(new Set(data.shipments.map((row) => String(row.origin ?? '')).filter(Boolean))),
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
  const shipmentSortLabels: Record<ShipmentSortField, string> = {
    vessel: '船只编号',
    product: '产品',
    quantity: '数量吨',
    origin: '起运地',
    destination: '到港港口',
    warehouse: '目标仓',
    etd: '预计开船',
    eta_available: '预计到港 + 预计入仓',
    eta: '预计到港',
    available: '预计入仓',
    status: '状态',
    updated: '更新时间',
  }
  const activeShipmentFilters = [
    filters.vesselCode
      ? {
          key: 'vessel',
          label: `船只：${filters.vesselCode}`,
          onClear: () => setFilters((prev) => ({ ...prev, vesselCode: '' })),
        }
      : null,
    filters.productId
      ? {
          key: 'product',
          label: `产品：${productName(data, filters.productId)}`,
          onClear: () => setFilters((prev) => ({ ...prev, productId: '' })),
        }
      : null,
    filters.origin
      ? {
          key: 'origin',
          label: `起运地：${filters.origin}`,
          onClear: () => setFilters((prev) => ({ ...prev, origin: '' })),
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
    filters.status
      ? {
          key: 'status',
          label: `状态：${optionLabel(shipmentStatusOptions, filters.status)}`,
          onClear: () => setFilters((prev) => ({ ...prev, status: '' })),
        }
      : null,
  ].filter((filter): filter is TableFilterChip => Boolean(filter))
  const hasShipmentControls = Boolean(
    filters.vesselCode ||
    filters.productId ||
      filters.origin ||
      filters.destinationPort ||
      filters.warehouseId ||
      filters.status ||
      sort.field !== 'eta_available' ||
      sort.direction !== 'asc',
  )

  function openCreate() {
    setEditingId(null)
    setForm({
      ...blankForm,
      origin: '印尼',
      destinationPort: defaultWarehouse?.port_name ?? '',
      targetWarehouseId: defaultWarehouse?.id ?? '',
      plannedProductionDate: '',
      eta: todayLocalDate(),
    })
    setShipmentLines([blankLine()])
    setShowModal(true)
  }

  function openEdit(row: ShipmentRow) {
    const targetWarehouse = data.warehouses.find((warehouse) => warehouse.id === row.target_warehouse_id)
    setEditingId(row.id)
    setForm({
      shipmentCode: row.shipment_code,
      vesselCode: row.vessel_code,
      origin: row.origin ?? '印尼',
      destinationPort: targetWarehouse?.port_name ?? row.destination_port,
      targetWarehouseId: row.target_warehouse_id,
      plannedProductionDate: dateOnly(row.planned_production_date),
      etd: dateOnly(row.etd),
      atd: dateOnly(row.atd),
      eta: dateOnly(row.eta),
      ata: dateOnly(row.ata),
      productionDays: String(row.production_days),
      oceanDays: String(row.ocean_days),
      customsDays: String(row.customs_days),
      ciqDays: String(row.ciq_days ?? 0),
      portToWarehouseDays: String(row.port_to_warehouse_days),
      status: row.status,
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
        await postJson('/api/shipments/bulk', { ...form, shipmentCode: '', lines: validLines })
      }
      await reload()
      setShowModal(false)
      setMessage(editingId ? '未来供应已更新' : '未来供应已新增')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function deleteRow(id: string) {
    setMessage('')
    if (!window.confirm('确认删除这条未来供应记录？')) return
    try {
      await deleteJson(`/api/shipments/${id}`)
      await reload()
      setMessage('未来供应记录已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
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
      setMessage(error instanceof Error ? error.message : '下载未来供应模板失败')
    }
  }

  async function previewImport(event: React.FormEvent) {
    event.preventDefault()
    if (!importFile) return
    setMessage('')
    setImportBusy(true)
    setImportPreview(null)
    try {
      setImportPreview(await requestJson<ShipmentImportPreview>('/api/shipments/import/preview', {
        method: 'POST',
        body: importFormData(),
      }))
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '未来供应数据预检失败')
    } finally {
      setImportBusy(false)
    }
  }

  async function confirmImport() {
    if (!importFile || !importPreview || importPreview.summary.errorRows > 0) return
    if (!window.confirm(`确认同步 ${importPreview.summary.importRows} 条未来供应记录？`)) return
    setMessage('')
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
      setMessage(`未来供应数据已同步：新增 ${result.summary.createRows} 条，更新 ${result.summary.updateRows} 条`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '未来供应数据同步失败')
    } finally {
      setImportBusy(false)
    }
  }

  return (
    <Page
      eyebrow="NEW SUPPLY"
      title="未来供应"
      action={(
        <div className="page-actions">
          <button className="secondary-button" type="button" onClick={() => void downloadTemplate()}><Download size={15} />下载未来供应模板</button>
          <button className="secondary-button" type="button" onClick={() => {
            setImportFile(null)
            setImportPreview(null)
            setShowImportModal(true)
          }}><Upload size={15} />上传未来供应数据</button>
          <button className="primary-button" type="button" onClick={openCreate}><Plus size={15} />新增未来供应</button>
        </div>
      )}
    >
      <div className="stack">
        <Message value={message} />
        <Modal title={editingId ? '编辑未来供应' : '新增未来供应'} open={showModal} onClose={() => setShowModal(false)}>
          <form className="form-grid" onSubmit={(event) => void submit(event)}>
            <Field label="船只编号" required value={form.vesselCode} onChange={(vesselCode) => setForm({ ...form, vesselCode })} placeholder="VESSEL-001" />
            <Field label="起运地" value={form.origin} onChange={(origin) => setForm({ ...form, origin })} />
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
            <Field label="计划生产日期" type="date" value={form.plannedProductionDate} onChange={(plannedProductionDate) => setForm({ ...form, plannedProductionDate })} />
            <Field label="海运天数" type="number" value={form.oceanDays} onChange={(oceanDays) => setForm({ ...form, oceanDays })} />
            <Field label="预计开船日期" type="date" value={form.etd} onChange={(etd) => setForm({ ...form, etd })} />
            <Field label="实际开船日期" type="date" value={form.atd} onChange={(atd) => setForm({ ...form, atd })} />
            <Field label="预计到港日期" type="date" value={form.eta} onChange={(eta) => setForm({ ...form, eta })} />
            <Field label="实际到港日期" type="date" value={form.ata} onChange={(ata) => setForm({ ...form, ata })} />
            <Field label="清关天数" type="number" value={form.customsDays} onChange={(customsDays) => setForm({ ...form, customsDays })} />
            <Field label="CIQ 发证天数" type="number" value={form.ciqDays} onChange={(ciqDays) => setForm({ ...form, ciqDays })} />
            <Field label="港到仓天数" type="number" value={form.portToWarehouseDays} onChange={(portToWarehouseDays) => setForm({ ...form, portToWarehouseDays })} />
            <SelectField label="状态" value={form.status} onChange={(status) => setForm({ ...form, status })} options={shipmentStatusOptions} />
            <Field label="备注" value={form.remark} onChange={(remark) => setForm({ ...form, remark })} />
            <div className="form-actions">
              <button className="primary-button">保存未来供应</button>
              <button className="secondary-button" type="button" onClick={() => setShowModal(false)}>取消</button>
            </div>
          </form>
        </Modal>
        <Modal title="上传未来供应数据" open={showImportModal} onClose={() => setShowImportModal(false)}>
          <form className="form-grid" onSubmit={(event) => void previewImport(event)}>
            <label className="field">
              <span>已填写未来供应数据文件</span>
              <input
                type="file"
                accept=".xlsx"
                onChange={(event) => {
                  setImportFile(event.target.files?.[0] ?? null)
                  setImportPreview(null)
                }}
              />
            </label>
            <div className="form-summary">{importFile ? importFile.name : '请选择按未来供应模板填写后的 XLSX 文件'}</div>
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
              <button className="secondary-button" type="submit" disabled={!importFile || importBusy}>预检未来供应数据</button>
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
        <Panel
          title="未来供应列表"
          hint={`显示 ${visibleShipmentRows.length} / ${shipmentRows.length} 条`}
          actions={(
            <button
              className="secondary-button"
              type="button"
              disabled={!hasShipmentControls}
              onClick={() => {
                setFilters({ vesselCode: '', productId: '', origin: '', destinationPort: '', warehouseId: '', status: '' })
                setSort({ field: 'eta_available', direction: 'asc' })
              }}
            >
              清除
            </button>
          )}
        >
          <DataTable
            rows={visibleShipmentRows as unknown as Record<string, unknown>[]}
            controlMode
            sort={sort}
            onSort={(field) => setSort((prev) => nextTableSort(prev, field as ShipmentSortField))}
            controlSummary={(
              <TableControlSummary
                sortLabel={`${shipmentSortLabels[sort.field]}${sort.direction === 'asc' ? '升序' : '降序'}`}
                filters={activeShipmentFilters}
              />
            )}
            columns={[
              {
                key: 'vessel',
                title: '船只编号',
                sortField: 'vessel',
                filterActive: Boolean(filters.vesselCode),
                filterControl: (
                  <TableFilterSelect
                    label="筛选船只编号"
                    value={filters.vesselCode}
                    onChange={(vesselCode) => setFilters((prev) => ({ ...prev, vesselCode }))}
                    options={vesselOptions.map((vesselCode) => ({ value: vesselCode, label: vesselCode }))}
                    allLabel="全部船只"
                  />
                ),
                render: (row) => String(row.vessel_code || '-'),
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
                key: 'origin',
                title: '起运地',
                sortField: 'origin',
                filterActive: Boolean(filters.origin),
                filterControl: (
                  <TableFilterSelect
                    label="筛选起运地"
                    value={filters.origin}
                    onChange={(origin) => setFilters((prev) => ({ ...prev, origin }))}
                    options={originOptions.map((origin) => ({ value: origin, label: origin }))}
                    allLabel="全部起运地"
                  />
                ),
                render: (row) => String(row.origin ?? '-'),
              },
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
              { key: 'etd', title: '预计开船', sortField: 'etd', render: (row) => dateOnly(String(row.etd ?? '')) || '-' },
              { key: 'eta', title: '预计到港', sortField: 'eta_available', render: (row) => dateOnly(String(row.eta ?? '')) || '-' },
              { key: 'customs', title: '清关完成', render: (row) => dateOnly(String(row.expected_customs_complete_date ?? row.expected_available_date)) },
              { key: 'ciq', title: 'CIQ 发证', render: (row) => dateOnly(String(row.expected_ciq_certification_date ?? row.expected_available_date)) },
              { key: 'available', title: '预计入仓', sortField: 'available', render: (row) => dateOnly(String(row.expected_warehouse_date ?? row.expected_available_date)) },
              { key: 'updated', title: '更新', sortField: 'updated', render: (row) => compactDateTime(String(row.updated_at ?? '')) },
              {
                key: 'status',
                title: '状态',
                sortField: 'status',
                filterActive: Boolean(filters.status),
                filterControl: (
                  <TableFilterSelect
                    label="筛选状态"
                    value={filters.status}
                    onChange={(status) => setFilters((prev) => ({ ...prev, status }))}
                    options={shipmentStatusOptions}
                    allLabel="全部状态"
                  />
                ),
                render: (row) => <Badge value={String(row.status)} />,
              },
              { key: 'action', title: '操作', render: (row) => (
                <span className="table-actions">
                  <button className="text-action" type="button" onClick={() => openEdit(row as unknown as ShipmentRow)}><Edit3 size={13} />编辑</button>
                  <button className="text-action text-action--danger" type="button" onClick={() => void deleteRow(String(row.id))}><Trash2 size={13} />删除</button>
                </span>
              ) },
            ]}
          />
        </Panel>
      </div>
    </Page>
  )
}
