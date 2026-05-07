import { useMemo, useState } from 'react'
import { Download, Edit3, Plus, Trash2, Upload } from 'lucide-react'
import { Product, WarehouseRow, InventoryRow, AppData } from '../../types'
import { postJson, patchJson, deleteJson, requestJson, apiUrl } from '../../api/client'
import { n, numberInputText, ton, compactDateTime, inventoryStatusOptions, productName, formatWarehouseName, warehouseName, activeProducts, activeWarehouses, includeSelectedById, optionLabel } from '../../utils/format'
import { Page, Panel, Modal, DataTable, TableFilterSelect, TableFilterChip, TableControlSummary, Field, SelectField, Message, StatGrid } from '../../components/Primitives'
import { filterAndSortInventoryRows, InventorySortField, InventoryTableFilters, InventoryTableSort } from '../../inventoryTable'
import { nextTableSort } from '../../tableControls'
import { Badge } from '../../components/Badge'

function displayUnallocated(row: Pick<InventoryRow, 'on_hand_qty_ton' | 'allocated_qty_ton'>) {
  return n(row.on_hand_qty_ton) - n(row.allocated_qty_ton)
}

export function InventoryPage({ data, reload }: { data: AppData; reload: () => Promise<void> }) {
  type InventoryImportSummary = {
    totalRows: number
    updateRows: number
    zeroRows: number
    skippedRows: number
    missingSystemRows: number
    errorRows: number
  }

  type InventoryImportPreview = {
    summary: InventoryImportSummary
    errors: Array<{ rowNumber: number; message: string }>
  }

  type InventoryForm = {
    id: string
    warehouseId: string
    productId: string
    onHandQtyTon: string
    allocatedQtyTon: string
    status: string
  }

  type InventoryDisplayRow = {
    key: string
    id: string
    warehouse_id: string
    product_id: string
    warehouse_name: string
    product_name: string
    on_hand_qty_ton: string
    available_qty_ton: string
    allocated_qty_ton: string
    update_time: string
    status: string
    hasRecord: boolean
  }

  const blankForm: InventoryForm = {
    id: '',
    warehouseId: '',
    productId: '',
    onHandQtyTon: '0',
    allocatedQtyTon: '0',
    status: 'normal',
  }
  const [form, setForm] = useState({
    ...blankForm,
  })
  const [filters, setFilters] = useState<InventoryTableFilters>({ warehouseId: '', productId: '', status: '' })
  const [sort, setSort] = useState<InventoryTableSort>({ field: 'warehouse', direction: 'asc' })
  const [editingId, setEditingId] = useState<string | null>(null)
  const [showModal, setShowModal] = useState(false)
  const [showImportModal, setShowImportModal] = useState(false)
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importPreview, setImportPreview] = useState<InventoryImportPreview | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  const [message, setMessage] = useState('')
  const warehouseOptions = activeWarehouses(data)
  const productOptions = activeProducts(data)
  const unallocated = n(form.onHandQtyTon) - n(form.allocatedQtyTon)
  const inventoryRows = useMemo<InventoryDisplayRow[]>(() => {
    const byPair = new Map<string, InventoryRow[]>()
    for (const row of data.inventories) {
      const pairKey = `${row.warehouse_id}:${row.product_id}`
      byPair.set(pairKey, [...(byPair.get(pairKey) ?? []), row])
    }
    const toDisplayRow = (existing: InventoryRow, warehouse?: WarehouseRow, product?: Product): InventoryDisplayRow => ({
      key: existing.id,
      id: existing.id,
      warehouse_id: existing.warehouse_id,
      product_id: existing.product_id,
      warehouse_name: warehouse ? formatWarehouseName(warehouse) : String(existing.warehouse_name ?? existing.warehouse_id),
      product_name: product?.product_name ?? String(existing.product_name ?? existing.product_id),
      on_hand_qty_ton: existing.on_hand_qty_ton,
      available_qty_ton: String(displayUnallocated(existing)),
      allocated_qty_ton: existing.allocated_qty_ton,
      update_time: existing.update_time,
      status: existing.status,
      hasRecord: true,
    })
    const activePairs = new Set<string>()
    const activePairRows = warehouseOptions.flatMap((warehouse) =>
      productOptions.flatMap((product) => {
        const pairKey = `${warehouse.id}:${product.id}`
        activePairs.add(pairKey)
        const existingRows = byPair.get(pairKey) ?? []
        if (existingRows.length === 0) {
          const placeholder: InventoryDisplayRow = {
            key: `${warehouse.id}:${product.id}`,
            id: '',
            warehouse_id: warehouse.id,
            product_id: product.id,
            warehouse_name: warehouse.warehouse_name,
            product_name: product.product_name,
            on_hand_qty_ton: '0',
            available_qty_ton: '0',
            allocated_qty_ton: '0',
            update_time: '',
            status: 'normal',
            hasRecord: false,
          }
          return [placeholder]
        }
        return existingRows.map((existing) => toDisplayRow(existing, warehouse, product))
      }),
    )
    const inactivePairRows = data.inventories
      .filter((existing) => !activePairs.has(`${existing.warehouse_id}:${existing.product_id}`))
      .map((existing) =>
        toDisplayRow(
          existing,
          data.warehouses.find((warehouse) => warehouse.id === existing.warehouse_id),
          data.products.find((product) => product.id === existing.product_id),
        ),
      )
    return [...activePairRows, ...inactivePairRows]
  }, [data.inventories, data.products, data.warehouses, productOptions, warehouseOptions])

  function openInventory(row?: InventoryDisplayRow) {
    if (!row) {
      setEditingId(null)
      setForm({ ...blankForm, warehouseId: warehouseOptions[0]?.id ?? '', productId: productOptions[0]?.id ?? '' })
      setShowModal(true)
      return
    }
    setEditingId(row.id || null)
    setForm({
      id: row.id,
      warehouseId: row.warehouse_id,
      productId: row.product_id,
      onHandQtyTon: numberInputText(row.on_hand_qty_ton),
      allocatedQtyTon: numberInputText(row.allocated_qty_ton),
      status: row.status,
    })
    setShowModal(true)
  }

  const visibleInventoryRows = useMemo(
    () => filterAndSortInventoryRows(inventoryRows, { filters, sort }),
    [filters, inventoryRows, sort],
  )
  const inventorySortLabels: Record<InventorySortField, string> = {
    warehouse: '仓库',
    product: '产品',
    updated: '更新时间',
    status: '状态',
  }
  const activeInventoryFilters = [
    filters.warehouseId
      ? {
          key: 'warehouse',
          label: `仓库：${warehouseName(data, filters.warehouseId)}`,
          onClear: () => setFilters((prev) => ({ ...prev, warehouseId: '' })),
        }
      : null,
    filters.productId
      ? {
          key: 'product',
          label: `产品：${productName(data, filters.productId)}`,
          onClear: () => setFilters((prev) => ({ ...prev, productId: '' })),
        }
      : null,
    filters.status
      ? {
          key: 'status',
          label: `状态：${optionLabel(inventoryStatusOptions, filters.status)}`,
          onClear: () => setFilters((prev) => ({ ...prev, status: '' })),
        }
      : null,
  ].filter((filter): filter is TableFilterChip => Boolean(filter))
  const hasInventoryControls = Boolean(
    filters.warehouseId ||
      filters.productId ||
      filters.status ||
      sort.field !== 'warehouse' ||
      sort.direction !== 'asc',
  )

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    try {
      const payload = {
        warehouseId: form.warehouseId,
        productId: form.productId,
        onHandQtyTon: form.onHandQtyTon,
        allocatedQtyTon: form.allocatedQtyTon,
        frozenQtyTon: '0',
        safetyStockQtyTon: '0',
        status: form.status,
      }
      if (!window.confirm(`确认保存 ${warehouseName(data, form.warehouseId)} / ${productName(data, form.productId)} 的库存？`)) return
      if (editingId) {
        await patchJson(`/api/inventories/${editingId}`, payload)
      } else {
        await postJson('/api/inventories', payload)
      }
      await reload()
      setShowModal(false)
      setMessage(editingId ? '库存记录已更新' : '库存记录已录入')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function deleteRow(row: InventoryDisplayRow) {
    if (!row.id) return
    setMessage('')
    if (!window.confirm('确认删除这条库存记录？')) return
    try {
      await deleteJson(`/api/inventories/${row.id}`)
      await reload()
      setMessage('库存记录已删除')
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
      const response = await fetch(apiUrl('/api/inventories/template'), { credentials: 'include' })
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null
        throw new Error(body?.message ?? '下载失败')
      }
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = 'stoka-inventory-template.xlsx'
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      setMessage('库存模板已下载')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '下载失败')
    }
  }

  async function previewImport(event: React.FormEvent) {
    event.preventDefault()
    if (!importFile) return
    setMessage('')
    setImportBusy(true)
    setImportPreview(null)
    try {
      const preview = await requestJson<InventoryImportPreview>('/api/inventories/import/preview', {
        method: 'POST',
        body: importFormData(),
      })
      setImportPreview(preview)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '预检失败')
    } finally {
      setImportBusy(false)
    }
  }

  async function confirmImport() {
    if (!importFile || !importPreview || importPreview.summary.errorRows > 0) return
    if (!window.confirm(`确认同步 ${importPreview.summary.updateRows} 条库存余量？`)) return
    setMessage('')
    setImportBusy(true)
    try {
      const result = await requestJson<{ summary: InventoryImportSummary }>('/api/inventories/import/confirm', {
        method: 'POST',
        body: importFormData(),
      })
      await reload()
      setShowImportModal(false)
      setImportFile(null)
      setImportPreview(null)
      setMessage(`库存模板已同步：更新 ${result.summary.updateRows} 条，清零 ${result.summary.zeroRows} 条`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '同步失败')
    } finally {
      setImportBusy(false)
    }
  }

  return (
    <Page
      eyebrow="INVENTORY"
      title="当前库存"
      action={(
        <div className="page-actions">
          <button className="secondary-button" type="button" onClick={() => void downloadTemplate()}><Download size={15} />下载库存模板</button>
          <button className="secondary-button" type="button" onClick={() => {
            setImportFile(null)
            setImportPreview(null)
            setShowImportModal(true)
          }}><Upload size={15} />上传库存模板</button>
          <button className="primary-button" type="button" onClick={() => openInventory()}><Plus size={15} />新增库存记录</button>
        </div>
      )}
    >
      <div className="stack">
        <StatGrid
          stats={[
            { label: '库存组合', value: inventoryRows.length },
            { label: '库存余量', value: ton(data.inventories.reduce((sum, row) => sum + n(row.on_hand_qty_ton), 0)) },
            { label: '未分配', value: ton(data.inventories.reduce((sum, row) => sum + displayUnallocated(row), 0)) },
          ]}
        />
        <Message value={message} />
        <Modal title={editingId ? '编辑库存记录' : '录入库存记录'} open={showModal} onClose={() => setShowModal(false)}>
          <form className="form-grid" onSubmit={(event) => void submit(event)}>
            <SelectField label="仓库" required value={form.warehouseId} onChange={(warehouseId) => setForm({ ...form, warehouseId })} options={includeSelectedById(warehouseOptions, data.warehouses, form.warehouseId).map((row) => ({ value: row.id, label: formatWarehouseName(row) }))} />
            <SelectField label="产品" required value={form.productId} onChange={(productId) => setForm({ ...form, productId })} options={includeSelectedById(productOptions, data.products, form.productId).map((row) => ({ value: row.id, label: row.product_name }))} />
            <Field label="库存余量（吨）" required type="number" value={form.onHandQtyTon} onChange={(onHandQtyTon) => setForm({ ...form, onHandQtyTon })} />
            <Field label="已分配（吨）" type="number" value={form.allocatedQtyTon} onChange={(allocatedQtyTon) => setForm({ ...form, allocatedQtyTon })} />
            <SelectField label="状态" value={form.status} onChange={(status) => setForm({ ...form, status })} options={inventoryStatusOptions} />
            <div className="form-summary">未分配：<strong>{ton(unallocated)}</strong> 吨</div>
            <div className="form-actions">
              <button className="primary-button">保存库存</button>
              <button className="secondary-button" type="button" onClick={() => setShowModal(false)}>取消</button>
            </div>
          </form>
        </Modal>
        <Modal title="上传库存模板" open={showImportModal} onClose={() => setShowImportModal(false)}>
          <form className="form-grid" onSubmit={(event) => void previewImport(event)}>
            <label className="field">
              <span>库存模板文件</span>
              <input
                type="file"
                accept=".xlsx"
                onChange={(event) => {
                  setImportFile(event.target.files?.[0] ?? null)
                  setImportPreview(null)
                }}
              />
            </label>
            <div className="form-summary">
              {importFile ? importFile.name : '请选择从当前库存页下载的 XLSX 模板'}
            </div>
            {importPreview ? (
              <div className="form-summary inventory-import-summary">
                <span>总行数：<strong>{importPreview.summary.totalRows}</strong></span>
                <span>更新：<strong>{importPreview.summary.updateRows}</strong></span>
                <span>清零：<strong>{importPreview.summary.zeroRows}</strong></span>
                <span>跳过：<strong>{importPreview.summary.skippedRows}</strong></span>
                <span>缺行保留：<strong>{importPreview.summary.missingSystemRows}</strong></span>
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
              <button className="secondary-button" type="submit" disabled={!importFile || importBusy}>预检库存模板</button>
              <button
                className="primary-button"
                type="button"
                disabled={!importPreview || importPreview.summary.errorRows > 0 || importPreview.summary.updateRows === 0 || importBusy}
                onClick={() => void confirmImport()}
              >
                确认同步
              </button>
              <button className="secondary-button" type="button" onClick={() => setShowImportModal(false)}>取消</button>
            </div>
          </form>
        </Modal>
        <Panel
          title="所有仓库 / 产品库存"
          hint={`显示 ${visibleInventoryRows.length} / ${inventoryRows.length} 条`}
          actions={(
            <div className="page-actions">
              <button
                className="secondary-button"
                type="button"
                disabled={!hasInventoryControls}
                onClick={() => {
                  setFilters({ warehouseId: '', productId: '', status: '' })
                  setSort({ field: 'warehouse', direction: 'asc' })
                }}
              >
                清除
              </button>
            </div>
          )}
        >
          <DataTable
            rows={visibleInventoryRows as unknown as Record<string, unknown>[]}
            controlMode
            sort={sort}
            onSort={(field) => setSort((prev) => nextTableSort(prev, field as InventorySortField))}
            controlSummary={(
              <TableControlSummary
                sortLabel={`${inventorySortLabels[sort.field]}${sort.direction === 'asc' ? '升序' : '降序'}`}
                filters={activeInventoryFilters}
              />
            )}
            columns={[
              {
                key: 'warehouse',
                title: '仓库',
                sortField: 'warehouse',
                filterActive: Boolean(filters.warehouseId),
                filterControl: (
                  <TableFilterSelect
                    label="筛选仓库"
                    value={filters.warehouseId}
                    onChange={(warehouseId) => setFilters((prev) => ({ ...prev, warehouseId }))}
                    options={data.warehouses.map((row) => ({ value: row.id, label: formatWarehouseName(row) }))}
                    allLabel="全部仓库"
                  />
                ),
                render: (row) => warehouseName(data, String(row.warehouse_id)),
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
              { key: 'onHand', title: '库存余量', render: (row) => <button className="cell-edit-button" type="button" onClick={() => openInventory(row as unknown as InventoryDisplayRow)}>{ton(row.on_hand_qty_ton)}</button> },
              { key: 'allocated', title: '已分配', render: (row) => ton(row.allocated_qty_ton) },
              { key: 'available', title: '未分配', render: (row) => ton(row.available_qty_ton) },
              { key: 'updated', title: '更新', sortField: 'updated', render: (row) => compactDateTime(String(row.update_time)) },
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
                    options={inventoryStatusOptions}
                    allLabel="全部状态"
                  />
                ),
                render: (row) => <Badge value={String(row.status)} />,
              },
              { key: 'action', title: '操作', render: (row) => (
                <span className="table-actions">
                  <button className="text-action" type="button" onClick={() => openInventory(row as unknown as InventoryDisplayRow)}><Edit3 size={13} />{row.id ? '编辑' : '录入'}</button>
                  {row.id ? <button className="text-action text-action--danger" type="button" onClick={() => void deleteRow(row as unknown as InventoryDisplayRow)}><Trash2 size={13} />删除</button> : null}
                </span>
              ) },
              ]}
          />
        </Panel>
      </div>
    </Page>
  )
}
