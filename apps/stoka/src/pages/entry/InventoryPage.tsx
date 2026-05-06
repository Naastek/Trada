import { useMemo, useState } from 'react'
import { Edit3, Plus, Trash2 } from 'lucide-react'
import { Product, WarehouseRow, InventoryRow, AppData } from '../../types'
import { postJson, patchJson, deleteJson } from '../../api/client'
import { n, numberInputText, ton, compactDateTime, inventoryStatusOptions, productName, formatWarehouseName, warehouseName, activeProducts, activeWarehouses, includeSelectedById, optionLabel } from '../../utils/format'
import { Page, Panel, Modal, DataTable, TableFilterSelect, TableFilterChip, TableControlSummary, Field, SelectField, Message, StatGrid } from '../../components/Primitives'
import { filterAndSortInventoryRows, InventorySortField, InventoryTableFilters, InventoryTableSort } from '../../inventoryTable'
import { nextTableSort } from '../../tableControls'
import { Badge } from '../../components/Badge'
export function InventoryPage({ data, reload }: { data: AppData; reload: () => Promise<void> }) {
  type InventoryForm = {
    id: string
    warehouseId: string
    productId: string
    onHandQtyTon: string
    allocatedQtyTon: string
    frozenQtyTon: string
    safetyStockQtyTon: string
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
    frozen_qty_ton: string
    safety_stock_qty_ton: string
    daily_consumption_ton: string
    runway_days: string | null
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
    frozenQtyTon: '0',
    safetyStockQtyTon: '0',
    status: 'normal',
  }
  const [form, setForm] = useState({
    ...blankForm,
  })
  const [filters, setFilters] = useState<InventoryTableFilters>({ warehouseId: '', productId: '', status: '' })
  const [sort, setSort] = useState<InventoryTableSort>({ field: 'warehouse', direction: 'asc' })
  const [viewMode, setViewMode] = useState<'list' | 'matrix'>('list')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [showModal, setShowModal] = useState(false)
  const [message, setMessage] = useState('')
  const warehouseOptions = activeWarehouses(data)
  const productOptions = activeProducts(data)
  const unallocated = n(form.onHandQtyTon) - n(form.allocatedQtyTon) - n(form.frozenQtyTon) - n(form.safetyStockQtyTon)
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
      available_qty_ton: existing.available_qty_ton,
      allocated_qty_ton: existing.allocated_qty_ton,
      frozen_qty_ton: existing.frozen_qty_ton,
      safety_stock_qty_ton: existing.safety_stock_qty_ton,
      daily_consumption_ton: existing.daily_consumption_ton,
      runway_days: existing.runway_days,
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
            frozen_qty_ton: '0',
            safety_stock_qty_ton: '0',
            daily_consumption_ton: '0',
            runway_days: null,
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
      frozenQtyTon: numberInputText(row.frozen_qty_ton),
      safetyStockQtyTon: numberInputText(row.safety_stock_qty_ton),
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
        frozenQtyTon: form.frozenQtyTon,
        safetyStockQtyTon: form.safetyStockQtyTon,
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

  return (
    <Page
      eyebrow="INVENTORY"
      title="当前库存"
      action={<button className="primary-button" type="button" onClick={() => openInventory()}><Plus size={15} />新增库存记录</button>}
    >
      <div className="stack">
        <StatGrid
          stats={[
            { label: '库存组合', value: inventoryRows.length },
            { label: '库存余量', value: ton(data.inventories.reduce((sum, row) => sum + n(row.on_hand_qty_ton), 0)) },
            { label: '未分配', value: ton(data.inventories.reduce((sum, row) => sum + n(row.available_qty_ton), 0)) },
          ]}
        />
        <Message value={message} />
        <Modal title={editingId ? '编辑库存记录' : '录入库存记录'} open={showModal} onClose={() => setShowModal(false)}>
          <form className="form-grid" onSubmit={(event) => void submit(event)}>
            <SelectField label="仓库" required value={form.warehouseId} onChange={(warehouseId) => setForm({ ...form, warehouseId })} options={includeSelectedById(warehouseOptions, data.warehouses, form.warehouseId).map((row) => ({ value: row.id, label: formatWarehouseName(row) }))} />
            <SelectField label="产品" required value={form.productId} onChange={(productId) => setForm({ ...form, productId })} options={includeSelectedById(productOptions, data.products, form.productId).map((row) => ({ value: row.id, label: row.product_name }))} />
            <Field label="库存余量（吨）" required type="number" value={form.onHandQtyTon} onChange={(onHandQtyTon) => setForm({ ...form, onHandQtyTon })} />
            <Field label="已分配（吨）" type="number" value={form.allocatedQtyTon} onChange={(allocatedQtyTon) => setForm({ ...form, allocatedQtyTon })} />
            <Field label="冻结（吨）" type="number" value={form.frozenQtyTon} onChange={(frozenQtyTon) => setForm({ ...form, frozenQtyTon })} />
            <Field label="安全库存（吨）" type="number" value={form.safetyStockQtyTon} onChange={(safetyStockQtyTon) => setForm({ ...form, safetyStockQtyTon })} />
            <SelectField label="状态" value={form.status} onChange={(status) => setForm({ ...form, status })} options={inventoryStatusOptions} />
            <div className="form-summary">未分配：<strong>{ton(unallocated)}</strong> 吨</div>
            <div className="form-actions">
              <button className="primary-button">保存库存</button>
              <button className="secondary-button" type="button" onClick={() => setShowModal(false)}>取消</button>
            </div>
          </form>
        </Modal>
        <Panel
          title="所有仓库 / 产品库存"
          hint={`显示 ${visibleInventoryRows.length} / ${inventoryRows.length} 条`}
          actions={(
            <div className="page-actions">
              <div className="result-tabs" role="tablist" aria-label="库存视图">
                <button className={viewMode === 'list' ? 'result-tab result-tab--active' : 'result-tab'} type="button" onClick={() => setViewMode('list')}>列表</button>
                <button className={viewMode === 'matrix' ? 'result-tab result-tab--active' : 'result-tab'} type="button" onClick={() => setViewMode('matrix')}>矩阵</button>
              </div>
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
          {viewMode === 'list' ? (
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
              { key: 'frozen', title: '冻结', render: (row) => ton(row.frozen_qty_ton) },
              { key: 'available', title: '未分配', render: (row) => ton(row.available_qty_ton) },
              { key: 'safety', title: '安全库存', render: (row) => ton(row.safety_stock_qty_ton) },
              { key: 'consumption', title: '日消耗', render: (row) => ton(row.daily_consumption_ton) },
              { key: 'runway', title: '见底天数', render: (row) => row.runway_days ? `${row.runway_days} 天` : '-' },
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
          ) : (
            <DataTable
              rows={productOptions as unknown as Record<string, unknown>[]}
              columns={[
                { key: 'product', title: '产品', render: (row) => String(row.product_name) },
                ...warehouseOptions.map((warehouse) => ({
                  key: warehouse.id,
                  title: warehouse.warehouse_name,
                  render: (row: Record<string, unknown>) => {
                    const inventory = inventoryRows.find((item) => item.product_id === row.id && item.warehouse_id === warehouse.id)
                    return inventory?.runway_days ? `${inventory.runway_days} 天` : '-'
                  },
                })),
              ]}
            />
          )}
        </Panel>
      </div>
    </Page>
  )
}
