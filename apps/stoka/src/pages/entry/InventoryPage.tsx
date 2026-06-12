import { useMemo, useState } from 'react'
import { Download, Pencil, Upload } from 'lucide-react'
import { InventoryRow, Product, WarehouseRow, AppData } from '../../types'
import { downloadXlsx, requestJson } from '../../api/client'
import { n, ton, compactDateTime, inventoryStatusOptions, productName, formatWarehouseName, warehouseName, activeProducts, activeWarehouses, optionLabel, todayLocalDate } from '../../utils/format'
import { Page, Panel, Modal, DataTable, TableFilterSelect, TableFilterChip, TableControlSummary, Message, StatGrid } from '../../components/Primitives'
import { filterAndSortInventoryRows, InventorySortField, InventoryTableFilters, InventoryTableSort } from '../../inventoryTable'
import { moveTableSort, nextTableSort, removeTableSort, sameTableSortStack } from '../../tableControls'
import { Badge } from '../../components/Badge'

function displayUnallocated(row: Pick<InventoryRow, 'on_hand_qty_ton' | 'allocated_qty_ton'>) {
  return n(row.on_hand_qty_ton) - n(row.allocated_qty_ton)
}

function scrollToSection(id: string) {
  document.getElementById(id)?.scrollIntoView?.({ block: 'start' })
}

const defaultInventorySorts: InventoryTableSort[] = [{ field: 'warehouse', direction: 'asc' }]

function inventorySortLabel(sorts: InventoryTableSort[], labels: Record<InventorySortField, string>) {
  if (sorts.length === 0) return '无'
  return sorts.map((sort) => `${labels[sort.field]}${sort.direction === 'asc' ? '升序' : '降序'}`).join(' > ')
}

export function InventoryPage({ data, reload, canEdit = true }: { data: AppData; reload: () => Promise<void>; canEdit?: boolean }) {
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

  const [filters, setFilters] = useState<InventoryTableFilters>({ warehouseId: '', productId: '', status: '' })
  const [sort, setSort] = useState<InventoryTableSort[]>(defaultInventorySorts)
  const [showImportModal, setShowImportModal] = useState(false)
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importPreview, setImportPreview] = useState<InventoryImportPreview | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  const [editingRow, setEditingRow] = useState<InventoryDisplayRow | null>(null)
  const [editingOnHandQtyTon, setEditingOnHandQtyTon] = useState('')
  const [editingBusy, setEditingBusy] = useState(false)
  const [message, setMessage] = useState('')
  const warehouseOptions = activeWarehouses(data)
  const productOptions = activeProducts(data)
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

  const visibleInventoryRows = useMemo(
    () => filterAndSortInventoryRows(inventoryRows, { filters, sort }),
    [filters, inventoryRows, sort],
  )
  const allInventoryTotals = useMemo(
    () => inventoryRows.reduce(
      (summary, row) => ({
        onHandQtyTon: summary.onHandQtyTon + n(row.on_hand_qty_ton),
        unallocatedQtyTon: summary.unallocatedQtyTon + n(row.available_qty_ton),
        allocatedQtyTon: summary.allocatedQtyTon + n(row.allocated_qty_ton),
      }),
      { onHandQtyTon: 0, unallocatedQtyTon: 0, allocatedQtyTon: 0 },
    ),
    [inventoryRows],
  )
  const visibleInventoryTotals = useMemo(
    () => visibleInventoryRows.reduce(
      (summary, row) => ({
        onHandQtyTon: summary.onHandQtyTon + n(row.on_hand_qty_ton),
        unallocatedQtyTon: summary.unallocatedQtyTon + n(row.available_qty_ton),
        allocatedQtyTon: summary.allocatedQtyTon + n(row.allocated_qty_ton),
      }),
      { onHandQtyTon: 0, unallocatedQtyTon: 0, allocatedQtyTon: 0 },
    ),
    [visibleInventoryRows],
  )
  const inventorySortLabels: Record<InventorySortField, string> = {
    warehouse: '仓库',
    product: '产品',
    onHand: '库存余量',
    allocated: '已分配',
    available: '未分配',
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
  const hasInventoryFilters = Boolean(filters.warehouseId || filters.productId || filters.status)
  const tableInventoryTotals = hasInventoryFilters ? visibleInventoryTotals : allInventoryTotals
  const hasInventoryControls = Boolean(
    filters.warehouseId ||
      filters.productId ||
      filters.status ||
      !sameTableSortStack(sort, defaultInventorySorts),
  )
  const inventoryAttention = useMemo(() => {
    const missingCount = visibleInventoryRows.filter((row) => !row.hasRecord).length
    const staleCount = visibleInventoryRows.filter((row) => row.status === 'stale').length
    const exceptionCount = visibleInventoryRows.filter((row) => row.status === 'exception').length

    return {
      missingCount,
      staleCount,
      exceptionCount,
      total: missingCount + staleCount + exceptionCount,
    }
  }, [visibleInventoryRows])
  const inventoryAttentionDescription = inventoryAttention.total > 0
    ? `${inventoryAttention.missingCount} 组未建记录，${inventoryAttention.staleCount} 组待确认，${inventoryAttention.exceptionCount} 组异常`
    : '筛选范围内库存记录齐全'
  const inventoryAttentionTone = inventoryAttention.exceptionCount > 0
    ? 'danger'
    : inventoryAttention.total > 0 ? 'warn' : 'ok'

  function importFormData() {
    const body = new FormData()
    if (importFile) body.append('file', importFile)
    return body
  }

  function openInventoryEditor(row: InventoryDisplayRow) {
    setMessage('')
    setEditingRow(row)
    setEditingOnHandQtyTon(row.on_hand_qty_ton)
  }

  async function saveInventoryBalance(event: React.FormEvent) {
    event.preventDefault()
    if (!editingRow) return
    setMessage('')
    setEditingBusy(true)
    try {
      const balanceDate = todayLocalDate()
      if (editingRow.hasRecord) {
        await requestJson(`/api/inventories/${editingRow.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ onHandQtyTon: editingOnHandQtyTon, balanceDate }),
        })
      } else {
        await requestJson('/api/inventories', {
          method: 'POST',
          body: JSON.stringify({
            warehouseId: editingRow.warehouse_id,
            productId: editingRow.product_id,
            onHandQtyTon: editingOnHandQtyTon,
            balanceDate,
            allocatedQtyTon: '0',
            frozenQtyTon: '0',
            safetyStockQtyTon: '0',
            updateSource: 'manual',
            status: 'normal',
          }),
        })
      }
      await reload()
      setEditingRow(null)
      setEditingOnHandQtyTon('')
      setMessage('库存余量已更新，更新时间已同步')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '库存余量更新失败')
    } finally {
      setEditingBusy(false)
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
      setMessage(error instanceof Error ? error.message : '库存数据预检失败')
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
      setMessage(`库存数据已同步：更新 ${result.summary.updateRows} 条，清零 ${result.summary.zeroRows} 条`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '库存数据同步失败')
    } finally {
      setImportBusy(false)
    }
  }

  async function downloadTemplate() {
    setMessage('')
    try {
      await downloadXlsx('/api/inventories/template', 'stoka-inventory-template.xlsx')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '下载库存模板失败')
    }
  }

  return (
    <Page
      eyebrow="INVENTORY"
      title="库存录入"
      description="维护各仓库 SKU 的账面库存；库存、分配和追溯仍按具体 SKU 记录。"
    >
      <div className="stack">
        <StatGrid
          stats={[
            {
              label: '待确认项',
              value: inventoryAttention.total,
              tone: inventoryAttentionTone,
              description: inventoryAttentionDescription,
              onClick: () => scrollToSection('inventory-table-panel'),
            },
            {
              label: '可用库存',
              value: `${ton(tableInventoryTotals.unallocatedQtyTon)} 吨`,
              description: '账面库存扣除已分配后的可用量。',
              onClick: () => scrollToSection('inventory-table-panel'),
            },
            {
              label: '账面库存',
              value: `${ton(tableInventoryTotals.onHandQtyTon)} 吨`,
              description: '当前筛选范围内的库存余量合计。',
              onClick: () => scrollToSection('inventory-table-panel'),
            },
            {
              label: '库存组合',
              value: `${visibleInventoryRows.length} / ${inventoryRows.length}`,
              description: '当前筛选 / 全部仓库 + SKU 组合。',
              onClick: () => scrollToSection('inventory-table-panel'),
            },
          ]}
        />
        <Message value={message} />
        <Modal title="上传库存数据" open={showImportModal} onClose={() => setShowImportModal(false)}>
          <form className="form-grid" onSubmit={(event) => void previewImport(event)}>
            <label className="field">
              <span>已填写库存数据文件</span>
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
              {importFile ? importFile.name : '请选择按当前库存模板填写后的 XLSX 文件'}
            </div>
            {importPreview ? (
              <div className="form-summary inventory-import-summary">
                <span>总行数：<strong>{importPreview.summary.totalRows}</strong></span>
                <span>更新：<strong>{importPreview.summary.updateRows}</strong></span>
                <span>清零：<strong>{importPreview.summary.zeroRows}</strong></span>
                <span>跳过：<strong>{importPreview.summary.skippedRows}</strong></span>
                <span>缺少组合：<strong>{importPreview.summary.missingSystemRows}</strong></span>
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
              <button className="secondary-button" type="submit" disabled={!importFile || importBusy}>预检库存数据</button>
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
        <Modal title="编辑库存余量" open={Boolean(editingRow)} onClose={() => {
          if (editingBusy) return
          setEditingRow(null)
          setEditingOnHandQtyTon('')
        }}>
          {editingRow ? (
            <form className="form-grid" onSubmit={(event) => void saveInventoryBalance(event)}>
              <label className="field">
                <span>仓库</span>
                <input value={editingRow.warehouse_name} disabled readOnly />
              </label>
              <label className="field">
                <span>产品</span>
                <input value={editingRow.product_name} disabled readOnly />
              </label>
              <label className="field">
                <span>库存余量</span>
                <input
                  required
                  type="number"
                  min="0"
                  step="0.001"
                  value={editingOnHandQtyTon}
                  onChange={(event) => setEditingOnHandQtyTon(event.target.value)}
                />
              </label>
              <div className="form-summary">
                <span>已分配：<strong>{ton(editingRow.allocated_qty_ton)}</strong></span>
                <span>修改后保存会刷新本行更新时间。</span>
              </div>
              <div className="form-actions">
                <button className="primary-button" disabled={editingBusy}>保存库存余量</button>
                <button
                  className="secondary-button"
                  type="button"
                  disabled={editingBusy}
                  onClick={() => {
                    setEditingRow(null)
                    setEditingOnHandQtyTon('')
                  }}
                >
                  取消
                </button>
              </div>
            </form>
          ) : null}
        </Modal>
        <div id="inventory-table-panel">
          <Panel
            title="所有仓库 / 产品库存"
            hint={canEdit ? '库存以系统固定模板整体上传；缺行或空数量会报错，填 0 表示清零' : '当前账号仅可查看库存，不能修改'}
            actions={(
              <div className="page-actions">
                {canEdit ? (
                  <>
                    <button className="secondary-button" type="button" onClick={() => void downloadTemplate()}><Download size={15} />下载库存模板</button>
                    <button className="secondary-button" type="button" onClick={() => {
                      setImportFile(null)
                      setImportPreview(null)
                      setShowImportModal(true)
                    }}><Upload size={15} />上传库存数据</button>
                  </>
                ) : null}
                <button
                  className="secondary-button"
                  type="button"
                  disabled={!hasInventoryControls}
                  onClick={() => {
                    setFilters({ warehouseId: '', productId: '', status: '' })
                    setSort(defaultInventorySorts)
                  }}
                >
                  清除筛选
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
                sortLabel={inventorySortLabel(sort, inventorySortLabels)}
                sortChips={sort.map((sortItem) => ({
                  key: sortItem.field,
                  label: inventorySortLabels[sortItem.field],
                  direction: sortItem.direction,
                  onClear: () => setSort((prev) => removeTableSort(prev, sortItem.field)),
                }))}
                onSortReorder={(fromIndex, toIndex) => setSort((prev) => moveTableSort(prev, fromIndex, toIndex))}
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
              { key: 'onHand', title: '库存余量', sortField: 'onHand', render: (row) => ton(row.on_hand_qty_ton) },
              { key: 'allocated', title: '已分配', sortField: 'allocated', render: (row) => ton(row.allocated_qty_ton) },
              { key: 'available', title: '未分配', sortField: 'available', render: (row) => ton(row.available_qty_ton) },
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
              ...(canEdit
                ? [{
                    key: 'actions',
                    title: '操作',
                    render: (row: Record<string, unknown>) => (
                      <button
                        className="icon-button icon-button--light"
                        type="button"
                        aria-label="编辑库存余量"
                        title="编辑库存余量"
                        onClick={() => openInventoryEditor(row as unknown as InventoryDisplayRow)}
                      >
                        <Pencil size={15} />
                      </button>
                    ),
                  }]
                : []),
              ]}
          />
          </Panel>
        </div>
      </div>
    </Page>
  )
}
