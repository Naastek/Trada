import { useMemo, useState } from 'react'
import { AlertTriangle, Download, PackageCheck, Pencil, Upload, Warehouse } from 'lucide-react'
import type { InventoryRow, Product, WarehouseRow, AppData } from '../../types'
import { downloadXlsx, requestJson } from '../../api/client'
import { n, ton, compactDateTime, inventoryStatusOptions, productName, formatWarehouseName, warehouseName, activeProducts, activeWarehouses, optionLabel, todayLocalDate } from '../../utils/format'
import {
  Button,
  DataTable,
  Field,
  FormActions,
  FormGrid,
  FormSummary,
  IconButton,
  ImportForm,
  Message,
  Modal,
  Page,
  PageActions,
  Panel,
  Stack,
  SummaryStrip,
  TableControlSummary,
  TableFilterChip,
  TableFilterSelect,
  useXlsxImport,
  type DataTableColumn,
} from '../../components/Primitives'
import { filterAndSortInventoryRows, InventorySortField, InventoryTableFilters, InventoryTableSort } from '../../inventoryTable'
import { createTableSortChips, moveTableSort, nextTableSort, removeTableSort, sameTableSortStack, tableSortLabelFromColumns } from '../../tableControls'
import { Badge } from '../../components/Badge'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { parseNumeric12Scale3Text } from '../../businessInputValidation'

function scrollToSection(id: string) {
  document.getElementById(id)?.scrollIntoView?.({ block: 'start' })
}

const defaultInventorySorts: InventoryTableSort[] = [{ field: 'warehouse', direction: 'asc' }]

export function InventoryPage({ data, reload, canEdit = true }: { data: AppData; reload: () => Promise<void>; canEdit?: boolean }) {
  type InventoryImportSummary = {
    totalRows: number
    updateRows: number
    zeroRows: number
    skippedRows: number
    missingSystemRows: number
    errorRows: number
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
  const [editingRow, setEditingRow] = useState<InventoryDisplayRow | null>(null)
  const [editingOnHandQtyTon, setEditingOnHandQtyTon] = useState('')
  const [editingReason, setEditingReason] = useState('')
  const [editingBusy, setEditingBusy] = useState(false)
  const [message, setMessage] = useState('')
  const { confirm, confirmDialog } = useConfirmDialog()
  const importFlow = useXlsxImport<InventoryImportSummary>({
    previewEndpoint: () => '/api/inventories/import/preview',
    confirmEndpoint: () => '/api/inventories/import/confirm',
    previewErrorFallback: '库存数据预检失败',
    confirmErrorFallback: '库存数据同步失败',
    onMessage: setMessage,
  })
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
      available_qty_ton: String(existing.available_qty_ton),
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

  function openInventoryEditor(row: InventoryDisplayRow) {
    setMessage('')
    setEditingRow(row)
    setEditingOnHandQtyTon(row.on_hand_qty_ton)
    setEditingReason('')
  }

  async function saveInventoryBalance(event: React.FormEvent) {
    event.preventDefault()
    if (!editingRow) return
    const reason = editingReason.trim()
    if (!reason) {
      setMessage('请填写手动对齐原因')
      return
    }
    const parsedOnHandQty = parseNumeric12Scale3Text(editingOnHandQtyTon, '库存余量', true)
    if (!parsedOnHandQty.ok) {
      setMessage(parsedOnHandQty.message)
      return
    }
    const confirmed = await confirm({
      title: '确认手动对齐库存',
      message: `确认将 ${editingRow.warehouse_name} / ${editingRow.product_name} 库存手动对齐为 ${ton(parsedOnHandQty.value)} 吨？`,
      impact: [
        `原因：${reason}`,
        '保存后会写入库存快照并触发相关计算刷新。',
      ],
      confirmLabel: '确认对齐',
    })
    if (!confirmed) return
    setMessage('')
    setEditingBusy(true)
    try {
      const balanceDate = todayLocalDate()
      await requestJson('/api/inventories/align', {
        method: 'POST',
        body: JSON.stringify({
          ...(editingRow.hasRecord ? { id: editingRow.id } : {}),
          warehouseId: editingRow.warehouse_id,
          productId: editingRow.product_id,
          onHandQtyTon: parsedOnHandQty.value,
          balanceDate,
          reason,
        }),
      })
      await reload()
      setEditingRow(null)
      setEditingOnHandQtyTon('')
      setEditingReason('')
      setMessage('库存已手动对齐，更新时间已同步')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '库存手动对齐失败')
    } finally {
      setEditingBusy(false)
    }
  }

  async function confirmImport() {
    if (!importFlow.preview || importFlow.preview.summary.errorRows > 0) return
    const confirmed = await confirm({
      title: '确认同步库存数据',
      message: `确认同步 ${importFlow.preview.summary.updateRows} 条库存余量？`,
      impact: [
        `清零 ${importFlow.preview.summary.zeroRows} 条，跳过 ${importFlow.preview.summary.skippedRows} 条。`,
        '同步后后端会按库存对齐来源记录快照。',
      ],
      confirmLabel: '确认同步',
    })
    if (!confirmed) return
    const result = await importFlow.runConfirm<{ summary: InventoryImportSummary }>()
    if (!result) return
    await reload()
    setShowImportModal(false)
    importFlow.reset()
    setMessage(`库存数据已同步：更新 ${result.summary.updateRows} 条，清零 ${result.summary.zeroRows} 条`)
  }

  async function downloadTemplate() {
    setMessage('')
    try {
      await downloadXlsx('/api/inventories/template', 'stoka-inventory-template.xlsx')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '下载库存模板失败')
    }
  }

  const inventoryTableColumns = [
    {
      key: 'warehouse',
      title: '仓库',
      width: 'identity',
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
      width: 'identity',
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
    { key: 'onHand', title: '库存余量', width: 'quantity', sortField: 'onHand', render: (row) => ton(row.on_hand_qty_ton) },
    { key: 'allocated', title: '已分配', width: 'quantity', sortField: 'allocated', render: (row) => ton(row.allocated_qty_ton) },
    { key: 'available', title: '未分配', width: 'quantity', sortField: 'available', render: (row) => ton(row.available_qty_ton) },
    { key: 'updated', title: '更新', width: 'date', sortField: 'updated', render: (row) => compactDateTime(String(row.update_time)) },
    {
      key: 'status',
      title: '状态',
      width: 'status',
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
          width: 'actions' as const,
          render: (row: Record<string, unknown>) => (
            <IconButton
              icon={<Pencil size={15} />}
              label="手动对齐库存"
              onClick={() => openInventoryEditor(row as unknown as InventoryDisplayRow)}
            />
          ),
        }]
      : []),
  ] satisfies Array<DataTableColumn<Record<string, unknown>>>

  return (
    <Page
      title="库存录入"
    >
      <Stack>
        <SummaryStrip
          label="库存录入概览"
          items={[
            {
              key: 'attention',
              label: '待确认项',
              value: inventoryAttention.total,
              tone: inventoryAttentionTone === 'warn' ? 'warning' : inventoryAttentionTone,
              note: inventoryAttentionDescription,
              icon: <AlertTriangle size={14} aria-hidden="true" />,
              onClick: () => scrollToSection('inventory-table-panel'),
            },
            {
              key: 'available',
              label: '可用库存',
              value: `${ton(tableInventoryTotals.unallocatedQtyTon)} 吨`,
              note: '账面库存扣除已分配后的可用量。',
              icon: <PackageCheck size={14} aria-hidden="true" />,
              onClick: () => scrollToSection('inventory-table-panel'),
            },
            {
              key: 'on-hand',
              label: '账面库存',
              value: `${ton(tableInventoryTotals.onHandQtyTon)} 吨`,
              note: '当前筛选范围内的库存余量合计。',
              icon: <Warehouse size={14} aria-hidden="true" />,
              onClick: () => scrollToSection('inventory-table-panel'),
            },
          ]}
        />
        <Message value={message} />
        <Modal title="上传库存数据" open={showImportModal} onClose={() => setShowImportModal(false)}>
          <ImportForm
            busy={importFlow.busy}
            confirmDisabled={!importFlow.preview || importFlow.preview.summary.errorRows > 0 || importFlow.preview.summary.updateRows === 0}
            errors={importFlow.preview?.errors}
            file={importFlow.file}
            fileLabel="已填写库存数据文件"
            filePlaceholder="请选择按当前库存模板填写后的 XLSX 文件"
            previewLabel="预检库存数据"
            summary={importFlow.preview ? [
              { label: '总行数', value: importFlow.preview.summary.totalRows },
              { label: '更新', value: importFlow.preview.summary.updateRows },
              { label: '清零', value: importFlow.preview.summary.zeroRows },
              { label: '跳过', value: importFlow.preview.summary.skippedRows },
              { label: '缺少组合', value: importFlow.preview.summary.missingSystemRows },
              { label: '错误', value: importFlow.preview.summary.errorRows },
            ] : null}
            onCancel={() => setShowImportModal(false)}
            onConfirm={() => void confirmImport()}
            onFileSelect={importFlow.selectFile}
            onPreview={(event) => void importFlow.runPreview(event)}
          />
        </Modal>
        <Modal title="手动对齐库存" open={Boolean(editingRow)} onClose={() => {
          if (editingBusy) return
          setEditingRow(null)
          setEditingOnHandQtyTon('')
          setEditingReason('')
        }}>
          {editingRow ? (
            <FormGrid onSubmit={(event) => void saveInventoryBalance(event)}>
              <Field disabled label="仓库" value={editingRow.warehouse_name} onChange={() => undefined} />
              <Field disabled label="产品" value={editingRow.product_name} onChange={() => undefined} />
              <label className="field">
                <span>库存余量</span>
                <input
                  required
                  type="number"
                  min="0"
                  max="999999999.999"
                  step="0.001"
                  value={editingOnHandQtyTon}
                  onChange={(event) => setEditingOnHandQtyTon(event.target.value)}
                />
              </label>
              <label className="field">
                <span>对齐原因</span>
                <input
                  required
                  value={editingReason}
                  onChange={(event) => setEditingReason(event.target.value)}
                  placeholder="例如：月末盘点对齐"
                />
              </label>
              <FormSummary>
                <span>已分配：<strong>{ton(editingRow.allocated_qty_ton)}</strong></span>
                <span>手动对齐会记录原因并刷新本行更新时间。</span>
              </FormSummary>
              <FormActions>
                <Button disabled={editingBusy} type="submit" variant="primary">保存对齐</Button>
                <Button
                  disabled={editingBusy}
                  onClick={() => {
                    setEditingRow(null)
                    setEditingOnHandQtyTon('')
                    setEditingReason('')
                  }}
                >
                  取消
                </Button>
              </FormActions>
            </FormGrid>
          ) : null}
        </Modal>
        <div id="inventory-table-panel">
          <Panel
            title="所有仓库 / 产品库存"
            titleHint={canEdit ? '库存以系统固定模板整体上传；缺行或空数量会报错，填 0 表示清零' : undefined}
            hint={canEdit ? undefined : '当前账号仅可查看库存，不能修改'}
            actions={(
              <PageActions>
                {canEdit ? (
                  <>
                    <Button icon={<Download size={15} />} onClick={() => void downloadTemplate()}>下载库存模板</Button>
                    <Button
                      icon={<Upload size={15} />}
                      onClick={() => {
                        importFlow.reset()
                        setShowImportModal(true)
                      }}
                    >
                      上传库存数据
                    </Button>
                  </>
                ) : null}
                <Button
                  disabled={!hasInventoryControls}
                  onClick={() => {
                    setFilters({ warehouseId: '', productId: '', status: '' })
                    setSort(defaultInventorySorts)
                  }}
                >
                  清除筛选
                </Button>
              </PageActions>
            )}
          >
          <DataTable
            rows={visibleInventoryRows as unknown as Record<string, unknown>[]}
            controlMode
            sort={sort}
            onSort={(field) => setSort((prev) => nextTableSort(prev, field as InventorySortField))}
            controlSummary={(
              <TableControlSummary
                sortLabel={tableSortLabelFromColumns(sort, inventoryTableColumns)}
                sortChips={createTableSortChips(sort, inventoryTableColumns, (field) => setSort((prev) => removeTableSort(prev, field)))}
                onSortReorder={(fromIndex, toIndex) => setSort((prev) => moveTableSort(prev, fromIndex, toIndex))}
                filters={activeInventoryFilters}
              />
            )}
            columns={inventoryTableColumns}
          />
          </Panel>
        </div>
        {confirmDialog}
      </Stack>
    </Page>
  )
}
