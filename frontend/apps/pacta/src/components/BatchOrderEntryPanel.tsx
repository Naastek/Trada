import { useEffect, useMemo, useRef, useState, type ClipboardEvent } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ClipboardPaste,
  Copy,
  Plus,
  Save,
  Trash2,
  Wand2,
} from 'lucide-react'
import { CheckboxField } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, CopyButton, IconButton } from '@trada/ui/controls'
import { FloatingPopover } from '@trada/ui/floating'
import { TextAreaControl } from '@trada/ui/form'
import { ScrollArea } from '@trada/ui/scrollArea'
import { MicroStatus } from '@trada/ui/states'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { api, ApiError, toast } from '../api'
import {
  BATCH_ORDER_STANDARD_COLUMNS,
  buildBatchOrderPayloads,
  buildExcelTemplateTsv,
  createEmptyBatchOrderRow,
  isRowBlank,
  isStrictValidIsoDate,
  parseExcelPasteToBatchRows,
  resolveAutoPairedPurchaseContractId,
  validateBatchOrderRows,
  type BatchOrderColumnKey,
  type BatchOrderDraftRow,
} from '../batchOrderModel'
import { todayDateString } from '../draftBuilder'
import { formatContractRemaining } from '../draftLaunch'
import type { PactaCatalog, PactaContractSummary } from '../types'
import { formatBoxQty, formatTonQty } from '../utils/format'

const INITIAL_ROW_COUNT = 5

function createInitialRows(): BatchOrderDraftRow[] {
  return Array.from({ length: INITIAL_ROW_COUNT }, () => createEmptyBatchOrderRow())
}

export function BatchOrderEntryPanel({
  catalog,
  contracts,
  onDirtyChange,
  onSaved,
}: {
  catalog: PactaCatalog
  contracts: PactaContractSummary[]
  onDirtyChange?: (dirty: boolean) => void
  onSaved: (result: { createdCount: number; pendingAttributionCount: number }) => void
}) {
  const [rows, setRows] = useState<BatchOrderDraftRow[]>(createInitialRows)
  const [defaultPurchaseContractId, setDefaultPurchaseContractId] = useState('')
  const [defaultSaleContractId, setDefaultSaleContractId] = useState('')
  const [defaultShipFromWarehouseId, setDefaultShipFromWarehouseId] = useState('')
  const [orderDate, setOrderDate] = useState(todayDateString)
  const [saving, setSaving] = useState(false)

  // Excel paste modal state
  const [pasteModalOpen, setPasteModalOpen] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [skipReceivedRows, setSkipReceivedRows] = useState(true)

  // Validation popover in sticky delivery dock
  const [checkPopoverOpen, setCheckPopoverOpen] = useState(false)
  const checkTriggerRef = useRef<HTMLButtonElement>(null)

  const activePurchaseContracts = useMemo(
    () =>
      contracts.filter(
        (c) =>
          c.contractKind === 'purchase' &&
          c.status === 'active' &&
          c.documentNature !== 'framework' &&
          c.addendumMode !== 'override',
      ),
    [contracts],
  )
  const activeSaleContracts = useMemo(
    () =>
      contracts.filter(
        (c) =>
          c.contractKind === 'sale' &&
          c.status === 'active' &&
          c.documentNature !== 'framework' &&
          c.addendumMode !== 'override',
      ),
    [contracts],
  )
  const contractById = useMemo(
    () => new Map(contracts.map((c) => [c.contractId, c])),
    [contracts],
  )
  const receivingLocations = catalog.receivingWarehouses

  const groupOptions = useMemo(
    () =>
      catalog.groups.map((g) => ({
        value: g.id,
        label: g.name,
        searchText: `${g.name} ${g.code ?? ''}`,
      })),
    [catalog.groups],
  )

  const purchaseContractOptions = useMemo(
    () =>
      activePurchaseContracts.map((c) => {
        const ref = c.title || c.code
        const party = c.counterpartyEntityNames[0] || c.title
        const rem = formatContractRemaining(c, '')
        return {
          value: c.contractId,
          label: `${ref} · ${party}（${rem}）`,
          searchText: `${ref} ${c.code} ${c.title} ${party} ${c.customerGroupName ?? ''}`,
        }
      }),
    [activePurchaseContracts],
  )

  const saleContractOptions = useMemo(
    () =>
      activeSaleContracts.map((c) => {
        const ref = c.title || c.code
        const party = c.counterpartyEntityNames[0] || c.title
        const rem = formatContractRemaining(c, '')
        return {
          value: c.contractId,
          label: `${ref} · ${party}（${rem}）`,
          searchText: `${ref} ${c.code} ${c.title} ${party} ${c.customerGroupName ?? ''}`,
        }
      }),
    [activeSaleContracts],
  )

  const productOptions = useMemo(
    () =>
      catalog.products.map((p) => ({
        value: p.id,
        label: p.specification ? `${p.officialName}（${p.specification}）` : p.officialName,
        searchText: `${p.officialName} ${p.aliasName} ${p.specification} ${p.code ?? ''}`,
      })),
    [catalog.products],
  )

  const shipFromOptions = useMemo(
    () =>
      catalog.shipFromWarehouses.map((w) => ({
        value: w.id,
        label: w.region && !w.name.includes(w.region) ? `${w.name} · ${w.region}` : w.name,
        searchText: `${w.name} ${w.region} ${w.code ?? ''}`,
      })),
    [catalog.shipFromWarehouses],
  )

  const customerOptions = useMemo(
    () =>
      catalog.customers.map((c) => ({
        value: c.id,
        label: c.shortName && c.shortName !== c.name ? `${c.shortName}（${c.name}）` : c.name,
        searchText: `${c.name} ${c.shortName} ${c.code ?? ''}`,
      })),
    [catalog.customers],
  )

  const getShipToOptions = (customerEntityId: string) => {
    const sorted = [...receivingLocations].sort((a, b) => {
      const aMatch = customerEntityId && a.entityIds.includes(customerEntityId) ? 1 : 0
      const bMatch = customerEntityId && b.entityIds.includes(customerEntityId) ? 1 : 0
      return bMatch - aMatch
    })
    return sorted.map((l) => ({
      value: l.id,
      label: l.region && !l.name.includes(l.region) ? `${l.name}（${l.region}）` : l.name,
      searchText: `${l.name} ${l.region} ${l.address} ${l.receiverAddress} ${l.code ?? ''}`,
    }))
  }

  const validation = useMemo(
    () => validateBatchOrderRows(rows, contracts, catalog),
    [rows, contracts, catalog],
  )

  const isDirty = validation.nonBlankCount > 0

  useEffect(() => {
    onDirtyChange?.(isDirty)
  }, [isDirty, onDirtyChange])

  const pastePreview = useMemo(() => {
    if (!pasteText.trim()) return null
    return parseExcelPasteToBatchRows(pasteText, {
      catalog,
      contracts,
      defaults: {
        purchaseContractId: defaultPurchaseContractId || undefined,
        saleContractId: defaultSaleContractId || undefined,
        shipFromWarehouseId: defaultShipFromWarehouseId || undefined,
      },
      skipReceivedRows,
    })
  }, [pasteText, catalog, contracts, defaultPurchaseContractId, defaultSaleContractId, defaultShipFromWarehouseId, skipReceivedRows])

  const updateRow = (rowId: string, updater: (row: BatchOrderDraftRow) => BatchOrderDraftRow) => {
    setRows((prev) => prev.map((row) => (row.id === rowId ? updater(row) : row)))
  }

  const handlePurchaseContractChange = (rowId: string, purchaseContractId: string) => {
    const contract = purchaseContractId ? contractById.get(purchaseContractId) ?? null : null
    updateRow(rowId, (row) => {
      const nextGroupId = row.customerGroupId || contract?.customerGroupId || ''
      const nextProductId =
        row.productId ||
        (contract && contract.productProgress.length === 1 ? contract.productProgress[0]!.productId : '')
      return {
        ...row,
        purchaseContractId,
        customerGroupId: nextGroupId,
        productId: nextProductId,
      }
    })
  }

  const handleSaleContractChange = (rowId: string, saleContractId: string) => {
    const contract = saleContractId ? contractById.get(saleContractId) ?? null : null
    const pairedPurchaseId = resolveAutoPairedPurchaseContractId(contract, contracts)
    updateRow(rowId, (row) => {
      const nextHints = { ...row.unmatchedHints }
      delete nextHints.saleContract
      const nextCustomerId = contract?.counterpartyEntityIds[0] ?? row.customerEntityId
      const nextGroupId = contract?.customerGroupId ?? (saleContractId ? '' : row.customerGroupId)
      const nextProductId =
        row.productId ||
        (contract && contract.productProgress.length === 1 ? contract.productProgress[0]!.productId : '')
      return {
        ...row,
        saleContractId,
        purchaseContractId: pairedPurchaseId || row.purchaseContractId,
        customerGroupId: nextGroupId,
        customerEntityId: nextCustomerId,
        productId: nextProductId,
        unmatchedHints: nextHints,
      }
    })
  }

  const handleProductChange = (rowId: string, productId: string) => {
    updateRow(rowId, (row) => {
      const nextHints = { ...row.unmatchedHints }
      delete nextHints.product
      return { ...row, productId, unmatchedHints: nextHints }
    })
  }

  const handleShipFromChange = (rowId: string, shipFromWarehouseId: string) => {
    const wh = catalog.shipFromWarehouses.find((w) => w.id === shipFromWarehouseId)
    updateRow(rowId, (row) => {
      const nextHints = { ...row.unmatchedHints }
      delete nextHints.shipFromWarehouse
      return {
        ...row,
        shipFromWarehouseId,
        shipFromWarehouseRaw: wh?.name ?? '',
        unmatchedHints: nextHints,
      }
    })
  }

  const handleCustomerChange = (rowId: string, customerEntityId: string) => {
    const customer = catalog.customers.find((c) => c.id === customerEntityId) ?? null
    updateRow(rowId, (row) => {
      const nextHints = { ...row.unmatchedHints }
      delete nextHints.customerEntity
      const nextGroupId =
        customer && customer.groupIds.length === 1
          ? customer.groupIds[0]!
          : customer && customer.groupIds.length > 1
            ? customer.groupIds.includes(row.customerGroupId)
              ? row.customerGroupId
              : ''
            : row.customerGroupId
      return { ...row, customerEntityId, customerGroupId: nextGroupId, unmatchedHints: nextHints }
    })
  }

  const handleCustomerGroupChange = (rowId: string, customerGroupId: string) => {
    updateRow(rowId, (row) => ({ ...row, customerGroupId }))
  }

  const handleShipToChange = (rowId: string, shipToLocationId: string) => {
    const loc = receivingLocations.find((l) => l.id === shipToLocationId)
    updateRow(rowId, (row) => {
      const nextHints = { ...row.unmatchedHints }
      delete nextHints.shipToLocation
      return {
        ...row,
        shipToLocationId,
        shipToWarehouseRaw: loc?.name ?? '',
        customerEntityId: row.customerEntityId || (loc?.entityIds.length === 1 ? loc.entityIds[0]! : ''),
        customerGroupId: row.customerGroupId || (loc?.groupIds.length === 1 ? loc.groupIds[0]! : ''),
        unmatchedHints: nextHints,
      }
    })
  }

  const handleAddRow = () => {
    const defaultSaleContract = defaultSaleContractId ? contractById.get(defaultSaleContractId) ?? null : null
    const effectivePurchaseId =
      defaultPurchaseContractId || resolveAutoPairedPurchaseContractId(defaultSaleContract, contracts)
    const defaultPurchaseContract = effectivePurchaseId ? contractById.get(effectivePurchaseId) ?? null : null
    const singleProdId =
      defaultPurchaseContract && defaultPurchaseContract.productProgress.length === 1
        ? defaultPurchaseContract.productProgress[0]!.productId
        : defaultSaleContract && defaultSaleContract.productProgress.length === 1
          ? defaultSaleContract.productProgress[0]!.productId
          : ''
    setRows((prev) => [
      ...prev,
      createEmptyBatchOrderRow({
        saleContractId: defaultSaleContractId,
        purchaseContractId: effectivePurchaseId,
        productId: singleProdId,
        shipFromWarehouseId: defaultShipFromWarehouseId,
        customerEntityId: defaultSaleContract?.counterpartyEntityIds[0] ?? '',
      }),
    ])
  }

  const handleDuplicateRow = (row: BatchOrderDraftRow) => {
    const clone = createEmptyBatchOrderRow()
    setRows((prev) => {
      const idx = prev.findIndex((r) => r.id === row.id)
      const nextRow: BatchOrderDraftRow = {
        ...row,
        id: clone.id,
        unmatchedHints: { ...row.unmatchedHints },
      }
      if (idx < 0) return [...prev, nextRow]
      const copy = [...prev]
      copy.splice(idx + 1, 0, nextRow)
      return copy
    })
  }

  const handleDeleteRow = (rowId: string) => {
    setRows((prev) => {
      const remaining = prev.filter((r) => r.id !== rowId)
      return remaining.length > 0 ? remaining : [createEmptyBatchOrderRow()]
    })
  }

  const handleApplyDefaultsToEmpty = () => {
    if (!defaultPurchaseContractId && !defaultSaleContractId && !defaultShipFromWarehouseId) {
      toast('请先在上方选择默认采购合同、销售合同或发货大仓', 'info')
      return
    }
    const defaultPurchase = defaultPurchaseContractId ? contractById.get(defaultPurchaseContractId) ?? null : null
    const defaultContract = defaultSaleContractId ? contractById.get(defaultSaleContractId) ?? null : null
    const pairedPurchaseId = resolveAutoPairedPurchaseContractId(defaultContract, contracts)
    const defaultWh = catalog.shipFromWarehouses.find((w) => w.id === defaultShipFromWarehouseId)
    let updatedCount = 0
    setRows((prev) =>
      prev.map((row) => {
        if (isRowBlank(row)) return row
        let changed = false
        const next = { ...row }
        if (defaultPurchaseContractId && !row.purchaseContractId) {
          next.purchaseContractId = defaultPurchaseContractId
          if (!next.customerGroupId && defaultPurchase?.customerGroupId) {
            next.customerGroupId = defaultPurchase.customerGroupId
          }
          if (!next.productId && defaultPurchase?.productProgress.length === 1) {
            next.productId = defaultPurchase.productProgress[0]!.productId
          }
          changed = true
        }
        if (defaultSaleContractId && !row.saleContractId) {
          next.saleContractId = defaultSaleContractId
          if (!next.purchaseContractId && pairedPurchaseId) {
            next.purchaseContractId = pairedPurchaseId
          }
          if (!next.customerEntityId && defaultContract?.counterpartyEntityIds[0]) {
            next.customerEntityId = defaultContract.counterpartyEntityIds[0]
          }
          if (!next.productId && defaultContract?.productProgress.length === 1) {
            next.productId = defaultContract.productProgress[0]!.productId
          }
          changed = true
        }
        if (defaultShipFromWarehouseId && !row.shipFromWarehouseId) {
          next.shipFromWarehouseId = defaultShipFromWarehouseId
          next.shipFromWarehouseRaw = defaultWh?.name ?? ''
          changed = true
        }
        if (changed) updatedCount += 1
        return next
      }),
    )
    toast(updatedCount > 0 ? `已将默认值填充到 ${updatedCount} 行空缺单元格` : '当前已有行均已填写，无需补填', 'info')
  }

  const mergeImportedRows = (imported: BatchOrderDraftRow[], mode: 'append' | 'replace') => {
    if (imported.length === 0) {
      toast('未识别到可导入的待排车订单行', 'info')
      return
    }
    setRows((prev) => {
      if (mode === 'replace') return imported
      const nonBlankExisting = prev.filter((r) => !isRowBlank(r))
      return [...nonBlankExisting, ...imported]
    })
  }

  const handleConfirmPasteModal = (mode: 'append' | 'replace') => {
    if (!pastePreview || pastePreview.rows.length === 0) {
      toast('未解析到可导入的订单行，请检查粘贴内容', 'info')
      return
    }
    mergeImportedRows(pastePreview.rows, mode)
    const parts = [`已导入 ${pastePreview.rows.length} 行待排车订单`]
    if (pastePreview.skippedReceivedCount > 0) {
      parts.push(`自动过滤 ${pastePreview.skippedReceivedCount} 行已实收记录`)
    }
    if (pastePreview.unmatchedCellCount > 0) {
      parts.push(`${pastePreview.unmatchedCellCount} 处文本待手动核对`)
    }
    toast(parts.join('，'))
    setPasteText('')
    setPasteModalOpen(false)
  }

  const handleGridCellPaste = (colKey: BatchOrderColumnKey, event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData('text/plain')
    if (!text || (!text.includes('\t') && !text.includes('\n'))) {
      return
    }
    event.preventDefault()
    const startColIndex = BATCH_ORDER_STANDARD_COLUMNS.indexOf(colKey)
    const result = parseExcelPasteToBatchRows(text, {
      catalog,
      contracts,
      defaults: {
        saleContractId: defaultSaleContractId || undefined,
        shipFromWarehouseId: defaultShipFromWarehouseId || undefined,
      },
      skipReceivedRows: true,
      startColIndex: startColIndex >= 0 ? startColIndex : 0,
    })
    if (result.rows.length === 0) {
      toast('剪贴板中未发现可导入的待发订单行', 'info')
      return
    }
    mergeImportedRows(result.rows, 'append')
    const parts = [`已从剪贴板导入 ${result.rows.length} 行`]
    if (result.skippedReceivedCount > 0) {
      parts.push(`跳过 ${result.skippedReceivedCount} 行已实收`)
    }
    if (result.unmatchedCellCount > 0) {
      parts.push(`${result.unmatchedCellCount} 处待核对`)
    }
    toast(parts.join('，'))
  }

  const handleClearDraft = () => {
    setRows(createInitialRows())
    setCheckPopoverOpen(false)
  }

  const handleSubmitBatch = async () => {
    if (validation.nonBlankCount === 0) {
      toast('请先录入或粘贴至少一笔订单', 'info')
      return
    }
    if (validation.errorRowCount > 0) {
      setCheckPopoverOpen(true)
      toast(`还有 ${validation.errorRowCount} 行存在必填或格式错误，请先修正`, 'error')
      return
    }
    const payloads = buildBatchOrderPayloads({
      rows,
      contracts,
      catalog,
      orderDate,
    })
    if (payloads.length === 0) {
      toast('没有可保存的有效订单行', 'info')
      return
    }

    setSaving(true)
    try {
      const result = await api.createOrdersBatch(payloads)
      toast(`已批量保存 ${result.createdCount} 笔待排车订单，已同步 Stoka 预测`)
      setRows(createInitialRows())
      setCheckPopoverOpen(false)
      onSaved({
        createdCount: result.createdCount,
        pendingAttributionCount: result.pendingAttributionCount,
      })
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '批量保存订单失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  const issueRows = useMemo(
    () =>
      [...validation.rowsById.values()].filter(
        (v) => !v.isBlank && (v.errors.length > 0 || v.warnings.length > 0),
      ),
    [validation.rowsById],
  )

  const readyPercent =
    validation.nonBlankCount === 0
      ? 0
      : Math.round((validation.validCount / validation.nonBlankCount) * 100)

  return (
    <div className="pacta-batch-entry">
      <section className="panel pacta-batch-panel">
        <div className="pacta-batch-rail" role="group" aria-label="批量录单默认项与粘贴工具">
          <div className="pacta-batch-rail__defaults">
            <ChoiceSelectControl
              ariaLabel="默认采购合同"
              allLabel="默认采购合同 *"
              label="默认采购合同"
              options={purchaseContractOptions}
              rootClassName="pacta-batch-default-select"
              selectedValues={defaultPurchaseContractId ? [defaultPurchaseContractId] : []}
              onSelectedValuesChange={(vals) => setDefaultPurchaseContractId(vals[0] ?? '')}
            />
            <ChoiceSelectControl
              ariaLabel="默认销售合同"
              allLabel="默认销售合同（可选）"
              label="默认销售合同"
              options={saleContractOptions}
              rootClassName="pacta-batch-default-select"
              selectedValues={defaultSaleContractId ? [defaultSaleContractId] : []}
              onSelectedValuesChange={(vals) => setDefaultSaleContractId(vals[0] ?? '')}
            />
            <ChoiceSelectControl
              ariaLabel="默认发货大仓"
              allLabel="默认发货大仓（库存仓）"
              label="默认发货大仓"
              options={shipFromOptions}
              rootClassName="pacta-batch-default-select pacta-batch-default-select--wh"
              selectedValues={defaultShipFromWarehouseId ? [defaultShipFromWarehouseId] : []}
              onSelectedValuesChange={(vals) => setDefaultShipFromWarehouseId(vals[0] ?? '')}
            />
            <input
              type="date"
              aria-label="默认下单日期"
              className="pacta-batch-date-input"
              value={orderDate}
              onChange={(e) => setOrderDate(e.target.value)}
            />
            <Button
              variant="secondary"
              icon={<Wand2 size={13} aria-hidden="true" />}
              disabled={!defaultPurchaseContractId && !defaultSaleContractId && !defaultShipFromWarehouseId}
              onClick={handleApplyDefaultsToEmpty}
            >
              填入空行
            </Button>
          </div>
          <div className="pacta-batch-rail__actions">
            <CopyButton
              label="复制表头"
              copiedLabel="已复制表头"
              getValue={buildExcelTemplateTsv}
            />
            <Button
              variant="secondary"
              icon={<ClipboardPaste size={14} aria-hidden="true" />}
              onClick={() => setPasteModalOpen(true)}
            >
              粘贴 Excel
            </Button>
            <Button
              variant="secondary"
              icon={<Plus size={14} aria-hidden="true" />}
              onClick={handleAddRow}
            >
              添加行
            </Button>
          </div>
        </div>

        <ScrollArea className="pacta-batch-scroll" viewportClassName="table-viewport">
          {/* 批量录单保持固定列序以保障 Excel TSV 粘贴对齐，不接入列序/隐藏/分组视图变换 */}
          <table className="pacta-batch-table" aria-label="批量录入待排车订单表" data-fixed-entry-columns="true">
            <thead>
              <tr>
                <th className="pacta-batch-col--idx">#</th>
                <th className="pacta-batch-col--contract">采购合同 *</th>
                <th className="pacta-batch-col--contract">销售合同（可空）</th>
                <th className="pacta-batch-col--product">产品 *</th>
                <th className="pacta-batch-col--qty">订单箱数 *</th>
                <th className="pacta-batch-col--wh">发货大仓（库存仓）</th>
                <th className="pacta-batch-col--customer">收货客户</th>
                <th className="pacta-batch-col--shipto">客户收货地点</th>
                <th className="pacta-batch-col--date">预计到货日</th>
                <th className="pacta-batch-col--notes">备注</th>
                <th className="pacta-batch-col--status">状态</th>
                <th className="pacta-batch-col--ops">操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, idx) => {
                const rowVal = validation.rowsById.get(row.id)
                const hasError = Boolean(rowVal && !rowVal.isBlank && rowVal.errors.length > 0)
                const shipToOptions = getShipToOptions(row.customerEntityId)
                return (
                  <tr
                    key={row.id}
                    className={
                      hasError
                        ? 'pacta-batch-row pacta-batch-row--error'
                        : rowVal && !rowVal.isBlank
                          ? 'pacta-batch-row pacta-batch-row--active'
                          : 'pacta-batch-row'
                    }
                  >
                    <td className="pacta-batch-col--idx">
                      <span className="pacta-row-code">{idx + 1}</span>
                    </td>
                    <td className="pacta-batch-col--contract">
                      <div className="pacta-batch-cell">
                        <ChoiceSelectControl
                          ariaLabel={`第 ${idx + 1} 行采购合同`}
                          allLabel="选择采购合同 *"
                          label="采购合同"
                          options={purchaseContractOptions}
                          selectedValues={row.purchaseContractId ? [row.purchaseContractId] : []}
                          onSelectedValuesChange={(vals) => handlePurchaseContractChange(row.id, vals[0] ?? '')}
                        />
                      </div>
                    </td>
                    <td className="pacta-batch-col--contract">
                      <div className="pacta-batch-cell">
                        <ChoiceSelectControl
                          ariaLabel={`第 ${idx + 1} 行销售合同`}
                          allLabel="不绑销售合同（可选）"
                          label="销售合同"
                          options={saleContractOptions}
                          selectedValues={row.saleContractId ? [row.saleContractId] : []}
                          onSelectedValuesChange={(vals) => handleSaleContractChange(row.id, vals[0] ?? '')}
                        />
                        {row.unmatchedHints.saleContract && !row.saleContractId ? (
                          <span className="pacta-batch-hint pacta-batch-hint--warn">
                            原值：{row.unmatchedHints.saleContract}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="pacta-batch-col--product">
                      <div className="pacta-batch-cell">
                        <ChoiceSelectControl
                          ariaLabel={`第 ${idx + 1} 行产品`}
                          allLabel="选择产品"
                          label="产品"
                          options={productOptions}
                          selectedValues={row.productId ? [row.productId] : []}
                          onSelectedValuesChange={(vals) => handleProductChange(row.id, vals[0] ?? '')}
                        />
                        {row.unmatchedHints.product && !row.productId ? (
                          <span className="pacta-batch-hint pacta-batch-hint--error">
                            未匹配：{row.unmatchedHints.product}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="pacta-batch-col--qty">
                      <div className="pacta-batch-cell">
                        <input
                          type="text"
                          inputMode="numeric"
                          aria-label={`第 ${idx + 1} 行订单箱数`}
                          className="pacta-batch-input pacta-batch-input--num"
                          placeholder="箱数"
                          value={row.orderedBoxQtyInput}
                          onChange={(e) =>
                            updateRow(row.id, (cur) => ({ ...cur, orderedBoxQtyInput: e.target.value }))
                          }
                          onPaste={(e) => handleGridCellPaste('orderedBoxQty', e)}
                        />
                        {rowVal && rowVal.orderedBoxQty !== null ? (
                          <span className="pacta-batch-hint">
                            {rowVal.orderedQtyTon != null ? `${formatTonQty(rowVal.orderedQtyTon)} 吨` : ''}
                            {rowVal.overQuotaBoxQty > 0 ? (
                              <strong className="pacta-remaining-over">
                                {rowVal.orderedQtyTon != null ? ' · ' : ''}超发 {formatBoxQty(rowVal.overQuotaBoxQty, rowVal.packageUnit)}
                              </strong>
                            ) : rowVal.remainingAfterRow != null ? (
                              <span>
                                {rowVal.orderedQtyTon != null ? ' · ' : ''}余 {formatBoxQty(rowVal.remainingAfterRow, rowVal.packageUnit)}
                              </span>
                            ) : null}
                          </span>
                        ) : row.orderedBoxQtyInput.trim() ? (
                          <span className="pacta-batch-hint pacta-batch-hint--error">
                            格式无效：{row.orderedBoxQtyInput.trim()}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="pacta-batch-col--wh">
                      <div className="pacta-batch-cell">
                        <ChoiceSelectControl
                          ariaLabel={`第 ${idx + 1} 行发货大仓`}
                          allLabel="选择发货大仓"
                          label="发货大仓"
                          options={shipFromOptions}
                          selectedValues={row.shipFromWarehouseId ? [row.shipFromWarehouseId] : []}
                          onSelectedValuesChange={(vals) => handleShipFromChange(row.id, vals[0] ?? '')}
                        />
                        {row.unmatchedHints.shipFromWarehouse && !row.shipFromWarehouseId ? (
                          <span className="pacta-batch-hint pacta-batch-hint--warn">
                            原值：{row.unmatchedHints.shipFromWarehouse}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="pacta-batch-col--customer">
                      <div className="pacta-batch-cell">
                        <ChoiceSelectControl
                          ariaLabel={`第 ${idx + 1} 行收货客户`}
                          allLabel="选择收货客户"
                          label="收货客户"
                          options={customerOptions}
                          selectedValues={row.customerEntityId ? [row.customerEntityId] : []}
                          onSelectedValuesChange={(vals) => handleCustomerChange(row.id, vals[0] ?? '')}
                        />
                        {rowVal?.needsCustomerGroupSelection || (row.customerGroupId && !row.saleContractId) ? (
                          <ChoiceSelectControl
                            ariaLabel={`第 ${idx + 1} 行客户集团`}
                            allLabel="必选：指定客户集团"
                            label="客户集团"
                            options={groupOptions}
                            selectedValues={row.customerGroupId ? [row.customerGroupId] : []}
                            onSelectedValuesChange={(vals) => handleCustomerGroupChange(row.id, vals[0] ?? '')}
                          />
                        ) : null}
                        {row.unmatchedHints.customerEntity && !row.customerEntityId ? (
                          <span className="pacta-batch-hint pacta-batch-hint--warn">
                            原值：{row.unmatchedHints.customerEntity}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="pacta-batch-col--shipto">
                      <div className="pacta-batch-cell">
                        <ChoiceSelectControl
                          ariaLabel={`第 ${idx + 1} 行客户收货地点`}
                          allLabel="选择收货地点"
                          label="客户收货地点"
                          options={shipToOptions}
                          selectedValues={row.shipToLocationId ? [row.shipToLocationId] : []}
                          onSelectedValuesChange={(vals) => handleShipToChange(row.id, vals[0] ?? '')}
                        />
                        {row.unmatchedHints.shipToLocation && !row.shipToLocationId ? (
                          <span className="pacta-batch-hint pacta-batch-hint--warn">
                            原值：{row.unmatchedHints.shipToLocation}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="pacta-batch-col--date">
                      <div className="pacta-batch-cell">
                        <input
                          type="date"
                          aria-label={`第 ${idx + 1} 行预计到货日`}
                          className="pacta-batch-input"
                          value={isStrictValidIsoDate(row.arrivalDate) ? row.arrivalDate : ''}
                          onChange={(e) => updateRow(row.id, (cur) => ({ ...cur, arrivalDate: e.target.value }))}
                          onPaste={(e) => handleGridCellPaste('arrivalDate', e)}
                        />
                        {row.arrivalDate.trim() && !isStrictValidIsoDate(row.arrivalDate) ? (
                          <span className="pacta-batch-hint pacta-batch-hint--error">
                            无效日期：{row.arrivalDate.trim()}
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="pacta-batch-col--notes">
                      <input
                        type="text"
                        aria-label={`第 ${idx + 1} 行备注`}
                        className="pacta-batch-input"
                        placeholder="备注 / 预约要求"
                        value={row.notes}
                        onChange={(e) => updateRow(row.id, (cur) => ({ ...cur, notes: e.target.value }))}
                        onPaste={(e) => handleGridCellPaste('notes', e)}
                      />
                    </td>
                    <td className="pacta-batch-col--status">
                      {!rowVal || rowVal.isBlank ? (
                        <span className="pacta-cell-secondary">—</span>
                      ) : rowVal.errors.length > 0 ? (
                        <MicroStatus tone="danger">{rowVal.errors[0]}</MicroStatus>
                      ) : rowVal.overQuotaBoxQty > 0 ? (
                        <MicroStatus tone="warning">超发 {rowVal.overQuotaBoxQty}</MicroStatus>
                      ) : (
                        <MicroStatus tone="ok">就绪</MicroStatus>
                      )}
                    </td>
                    <td className="pacta-batch-col--ops">
                      <div className="pacta-row-actions">
                        <IconButton
                          icon={<Copy size={13} aria-hidden="true" />}
                          label={`复制第 ${idx + 1} 行`}
                          onClick={() => handleDuplicateRow(row)}
                        />
                        <IconButton
                          danger
                          icon={<Trash2 size={13} aria-hidden="true" />}
                          label={`删除第 ${idx + 1} 行`}
                          onClick={() => handleDeleteRow(row.id)}
                        />
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </ScrollArea>
      </section>

      <div className="draft-delivery-dock" role="group" aria-label="批量录单交付栏">
        <div className="draft-delivery-dock__left">
          <div
            className={
              validation.errorRowCount > 0
                ? 'draft-delivery-dock__progress draft-delivery-dock__progress--warn'
                : 'draft-delivery-dock__progress'
            }
            aria-hidden="true"
          >
            <span style={{ width: `${readyPercent}%` }} />
          </div>
          <span className="draft-delivery-dock__status">
            {validation.nonBlankCount === 0
              ? '可直接逐行填写，或粘贴 Excel 排期区域'
              : `有效 ${validation.validCount} / ${validation.nonBlankCount} 笔 · 合计 ${formatBoxQty(validation.totalBoxQty, '箱')}${
                  validation.totalTon > 0 ? ` / ${formatTonQty(validation.totalTon)} 吨` : ''
                }`}
          </span>
        </div>

        <div className="draft-delivery-dock__right">
          <button
            type="button"
            ref={checkTriggerRef}
            aria-label="校验明细"
            aria-expanded={checkPopoverOpen}
            aria-haspopup="dialog"
            disabled={validation.nonBlankCount === 0}
            className={`draft-dock-action ${
              validation.errorRowCount > 0
                ? 'draft-dock-action--danger'
                : validation.nonBlankCount > 0
                  ? 'draft-dock-action--ok'
                  : ''
            }${checkPopoverOpen ? ' is-open' : ''}`}
            onClick={() => setCheckPopoverOpen((v) => !v)}
          >
            {validation.errorRowCount > 0 ? (
              <AlertCircle size={14} aria-hidden="true" />
            ) : (
              <CheckCircle2 size={14} aria-hidden="true" />
            )}
            <span>
              {validation.errorRowCount > 0
                ? `${validation.errorRowCount} 行待修正`
                : validation.warningRowCount > 0
                  ? `${validation.warningRowCount} 项提示`
                  : '校验通过'}
            </span>
          </button>

          <span className="draft-dock-sep" aria-hidden="true" />

          <button
            type="button"
            className="draft-dock-action draft-dock-action--danger"
            disabled={validation.nonBlankCount === 0 || saving}
            onClick={handleClearDraft}
          >
            清空草稿
          </button>

          <Button
            variant="primary"
            className="draft-dock-primary"
            icon={<Save size={14} aria-hidden="true" />}
            disabled={validation.validCount === 0 || validation.errorRowCount > 0 || saving}
            onClick={() => void handleSubmitBatch()}
          >
            {saving
              ? '保存中…'
              : `批量保存待排车订单${validation.validCount > 0 ? ` (${validation.validCount})` : ''}`}
          </Button>
        </div>
      </div>

      <FloatingPopover
        anchorRef={checkTriggerRef}
        exclusiveGroup="pacta-batch-tools"
        label="批量录单校验明细"
        open={checkPopoverOpen}
        placement="top-end"
        returnFocusRef={checkTriggerRef}
        role="dialog"
        width={360}
        onClose={() => setCheckPopoverOpen(false)}
      >
        <div className="pacta-batch-check-popover">
          {issueRows.length === 0 ? (
            <MicroStatus tone="ok">全部 {validation.validCount} 笔订单校验通过，可直接保存为待排车状态</MicroStatus>
          ) : (
            <ul className="pacta-batch-check-list">
              {issueRows.map((item) => (
                <li key={item.rowId} className="pacta-batch-check-item">
                  <span className="pacta-row-code">第 {item.rowNumber} 行</span>
                  <div className="pacta-cell-stack">
                    {item.errors.map((err) => (
                      <MicroStatus key={err} tone="danger">
                        {err}
                      </MicroStatus>
                    ))}
                    {item.warnings.map((warn) => (
                      <MicroStatus key={warn} tone="warning">
                        {warn}
                      </MicroStatus>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </FloatingPopover>

      <Modal
        open={pasteModalOpen}
        onClose={() => setPasteModalOpen(false)}
        title="从 Excel 粘贴订单区域"
        mobilePresentation="sheet"
      >
        <div className="pacta-batch-paste-modal">
          <TextAreaControl
            aria-label="粘贴 Excel 表格区域"
            rows={10}
            placeholder={`直接从 Excel 复制多行粘贴到此处（支持带表头自动识别列，或按「销售合同号 / 产品 / 订单箱数 / 发货大仓 / 收货客户 / 客户收货地点 / 预计到货日 / 备注」顺序粘贴）`}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
          />

          <CheckboxField
            checked={skipReceivedRows}
            onCheckedChange={setSkipReceivedRows}
            label="包含「实收」列时自动跳过已实收的历史行（仅导入待排期待发订单）"
          />

          {pastePreview ? (
            <div className="pacta-summary-strip" role="status">
              <div className="pacta-summary-metric">
                <span>可导入行</span>
                <strong>{pastePreview.rows.length} 笔</strong>
              </div>
              <div className="pacta-summary-metric">
                <span>表头识别</span>
                <strong>
                  {pastePreview.detectedHeader
                    ? `已识别 ${pastePreview.matchedColumnCount} 列`
                    : '按标准列序'}
                </strong>
              </div>
              <div className="pacta-summary-metric">
                <span>已过滤实收行</span>
                <strong>{pastePreview.skippedReceivedCount} 行</strong>
              </div>
              <div className="pacta-summary-metric">
                <span>待核对项</span>
                <strong>{pastePreview.unmatchedCellCount} 处</strong>
              </div>
            </div>
          ) : null}

          <ModalActions>
            <Button variant="secondary" onClick={() => setPasteModalOpen(false)}>
              取消
            </Button>
            <Button
              variant="secondary"
              disabled={!pastePreview || pastePreview.rows.length === 0}
              onClick={() => handleConfirmPasteModal('replace')}
            >
              替换当前草稿
            </Button>
            <Button
              variant="primary"
              disabled={!pastePreview || pastePreview.rows.length === 0}
              onClick={() => handleConfirmPasteModal('append')}
            >
              追加到工作表 ({pastePreview?.rows.length ?? 0})
            </Button>
          </ModalActions>
        </div>
      </Modal>
    </div>
  )
}
