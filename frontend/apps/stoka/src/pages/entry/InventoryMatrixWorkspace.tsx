import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, GripVertical, Minus, Plus, RotateCcw, Save, Trash2, Undo2 } from 'lucide-react'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { replaceSearchParams } from '@trada/shared/navigationState'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import {
  Button,
  DateInput,
  Modal,
  ModalActions,
  PageActions,
  Panel,
  SearchField,
  Stack,
  TextAction,
} from '../../components/Primitives'
import { Badge } from '../../components/Badge'
import { TableSystem } from '../../components/TableSystem'
import { dispatchToast } from '../../components/toastEvents'
import { notifyDataChanged, postJson, requestErrorMessage, requestJson } from '../../api/client'
import { useAutoDataSync } from '../../hooks/useAutoDataSync'
import {
  applyClipboardPaste,
  buildConsecutiveWeeks,
  computeMatrixTotals,
  createDraftFromProduct,
  formatTotalMillis,
  isoSundayForWeek,
  isValidNonNegativeTon,
  nextIsoWeek,
  normalizeCellInput,
  prevIsoWeek,
  reorderRows,
  serializeDraftForCompare,
  weekColumnKey,
  type InventoryMatrixPayload,
  type MatrixRowDraft,
  type PasteTargetColumn,
  type ProductMatrixDraft,
  type XsyWarehouseCandidate,
} from './inventoryMatrixModel'
import './inventoryMatrix.css'

function readUrlProductId(): string {
  return new URLSearchParams(window.location.search).get('productId')?.trim() ?? ''
}

function shortDate(dateOnly: string): string {
  return dateOnly.length >= 10 ? `${dateOnly.slice(5, 7)}/${dateOnly.slice(8, 10)}` : dateOnly
}

function formatSavedAt(value: string | null | undefined): string {
  if (!value) return '尚未保存'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

export function InventoryMatrixWorkspace({
  canReadInventory,
  canWriteInventory,
  canReadTransit,
  canWriteTransit,
  onSaved,
}: {
  canReadInventory: boolean
  canWriteInventory: boolean
  canReadTransit: boolean
  canWriteTransit: boolean
  onSaved: () => Promise<void>
}) {
  const readonlyPreview = isReadOnlyPreviewActive()
  const [payload, setPayload] = useState<InventoryMatrixPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [selectedProductId, setSelectedProductId] = useState(() => readUrlProductId())
  const [draft, setDraft] = useState<ProductMatrixDraft | null>(null)
  const [baselineHash, setBaselineHash] = useState('')
  const [undoSnapshot, setUndoSnapshot] = useState<ProductMatrixDraft | null>(null)
  const [pastedCells, setPastedCells] = useState<Set<string>>(() => new Set())
  const [statusNotice, setStatusNotice] = useState<{ tone: 'info' | 'warning' | 'error'; message: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [warehousePickerOpen, setWarehousePickerOpen] = useState(false)
  const [warehouseQuery, setWarehouseQuery] = useState('')
  const [adoptingId, setAdoptingId] = useState<string | null>(null)
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [dropIndex, setDropIndex] = useState<number | null>(null)
  const { confirm, confirmDialog } = useConfirmDialog()
  const inputRefs = useRef<Map<string, HTMLInputElement>>(new Map())
  const requestSeq = useRef(0)

  const permissions = payload?.permissions
  const effectiveCanReadInventory = permissions ? permissions.canReadInventory && canReadInventory : canReadInventory
  const effectiveCanReadTransit = permissions ? permissions.canReadShipments && canReadTransit : canReadTransit
  const effectiveCanWriteInventory = !readonlyPreview && (permissions ? permissions.canWriteInventory && canWriteInventory : canWriteInventory)
  const effectiveCanWriteTransit = !readonlyPreview && (permissions ? permissions.canWriteShipments && canWriteTransit : canWriteTransit)
  const canEditAny = effectiveCanWriteInventory || effectiveCanWriteTransit

  const applyLoadedPayload = useCallback((next: InventoryMatrixPayload, preferredProductId?: string) => {
    const products = Array.isArray(next?.products) ? next.products : []
    const normalized: InventoryMatrixPayload = {
      today: next?.today ?? new Date().toISOString().slice(0, 10),
      snapshot: next?.snapshot ?? null,
      permissions: next?.permissions ?? {
        canReadInventory: true,
        canWriteInventory: false,
        canReadShipments: true,
        canWriteShipments: false,
      },
      products,
      availableWarehouses: Array.isArray(next?.availableWarehouses) ? next.availableWarehouses : [],
    }
    setPayload(normalized)
    const targetId = preferredProductId || readUrlProductId()
    const product = products.find((item) => item.productId === targetId) ?? products[0] ?? null
    if (product) {
      const nextDraft = createDraftFromProduct(product, normalized.today)
      setSelectedProductId(product.productId)
      setDraft(nextDraft)
      setBaselineHash(serializeDraftForCompare(nextDraft))
      setUndoSnapshot(null)
      setPastedCells(new Set())
      replaceSearchParams({ productId: product.productId })
    } else {
      setSelectedProductId('')
      setDraft(null)
      setBaselineHash('')
    }
  }, [])

  const loadMatrix = useCallback(async (preferredProductId?: string) => {
    const seq = ++requestSeq.current
    setLoading((prev) => (payload ? prev : true))
    setLoadError('')
    try {
      const next = await requestJson<InventoryMatrixPayload>('/api/inventory-matrix')
      if (seq !== requestSeq.current) return
      applyLoadedPayload(next, preferredProductId ?? selectedProductId)
    } catch (error) {
      if (seq !== requestSeq.current) return
      setLoadError(requestErrorMessage(error, '加载库存与船期矩阵失败，请重试'))
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [applyLoadedPayload, payload, selectedProductId])

  useEffect(() => {
    void loadMatrix()
    // Initial load only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const isDirty = useMemo(() => {
    if (!draft) return false
    return serializeDraftForCompare(draft) !== baselineHash
  }, [baselineHash, draft])

  useAutoDataSync(async (change) => {
    if (isDirty || saving) return
    if (change?.reason === 'inventory-matrix' || change?.reason === 'shipment-delay' || change?.reason === 'feishu-sync') {
      await loadMatrix(selectedProductId)
    }
  }, { enabled: !loading })

  const activeProduct = useMemo(
    () => payload?.products.find((p) => p.productId === selectedProductId) ?? null,
    [payload, selectedProductId],
  )

  const totals = useMemo(() => (draft ? computeMatrixTotals(draft) : null), [draft])

  const cellErrors = useMemo(() => {
    const errors = new Map<string, string>()
    if (!draft) return errors
    for (const row of draft.rows) {
      if (effectiveCanWriteInventory) {
        const clean = normalizeCellInput(row.onHandQty)
        if (clean === '') {
          errors.set(`${row.warehouseId}::inventory`, '库存必填，无库存请填 0')
        } else if (!isValidNonNegativeTon(clean)) {
          errors.set(`${row.warehouseId}::inventory`, '须为非负数字（最多 3 位小数）')
        }
      }
      if (effectiveCanWriteTransit) {
        for (const week of draft.weeks) {
          const clean = normalizeCellInput(row.transitByWeek[week.key] ?? '')
          if (!clean) continue
          if (!isValidNonNegativeTon(clean)) {
            errors.set(`${row.warehouseId}::${week.key}`, '须为非负数字（最多 3 位小数）')
          } else if (Number(clean) > 0 && draft.transitDate && week.availableDate < draft.transitDate) {
            errors.set(`${row.warehouseId}::${week.key}`, `周日 ${week.availableDate} 早于船期更新日期`)
          }
        }
      }
    }
    return errors
  }, [draft, effectiveCanWriteInventory, effectiveCanWriteTransit])

  async function selectProduct(productId: string) {
    if (!payload || productId === selectedProductId) return
    if (isDirty) {
      const ok = await confirm({
        title: '切换产品确认',
        message: '当前产品存在未保存的库存或船期修改，切换后将放弃这些修改。',
        confirmLabel: '放弃修改并切换',
        confirmVariant: 'danger',
      })
      if (!ok) return
    }
    const target = payload.products.find((p) => p.productId === productId)
    if (!target) return
    const nextDraft = createDraftFromProduct(target, payload.today)
    setSelectedProductId(productId)
    setDraft(nextDraft)
    setBaselineHash(serializeDraftForCompare(nextDraft))
    setUndoSnapshot(null)
    setPastedCells(new Set())
    setStatusNotice(null)
    replaceSearchParams({ productId })
  }

  function resetDraft() {
    if (!payload || !activeProduct) return
    const nextDraft = createDraftFromProduct(activeProduct, payload.today)
    setDraft(nextDraft)
    setUndoSnapshot(null)
    setPastedCells(new Set())
    setStatusNotice(null)
  }

  function undoLastPaste() {
    if (!undoSnapshot) return
    setDraft(undoSnapshot)
    setUndoSnapshot(null)
    setPastedCells(new Set())
    setStatusNotice({ tone: 'info', message: '已撤销上次粘贴内容。' })
  }

  function updateRowInventory(warehouseId: string, value: string) {
    setDraft((current) => {
      if (!current) return current
      return {
        ...current,
        rows: current.rows.map((row) => (row.warehouseId === warehouseId ? { ...row, onHandQty: value } : row)),
      }
    })
    setPastedCells((prev) => {
      if (!prev.has(`${warehouseId}::inventory`)) return prev
      const next = new Set(prev)
      next.delete(`${warehouseId}::inventory`)
      return next
    })
  }

  function updateRowTransit(warehouseId: string, weekKey: string, value: string) {
    setDraft((current) => {
      if (!current) return current
      return {
        ...current,
        rows: current.rows.map((row) => (
          row.warehouseId === warehouseId
            ? { ...row, transitByWeek: { ...row.transitByWeek, [weekKey]: value } }
            : row
        )),
      }
    })
    setPastedCells((prev) => {
      if (!prev.has(`${warehouseId}::${weekKey}`)) return prev
      const next = new Set(prev)
      next.delete(`${warehouseId}::${weekKey}`)
      return next
    })
  }

  function handleCellPaste(
    event: ClipboardEvent<HTMLInputElement>,
    rowIndex: number,
    column: PasteTargetColumn,
  ) {
    if (!draft || !canEditAny) return
    const text = event.clipboardData.getData('text/plain')
    if (!text) return
    // Let single simple value without tab/newline/comma use native input unless multi-cell
    const isMultiCell = text.includes('\t') || text.includes('\n') || text.includes('\r')
    if (!isMultiCell) return

    event.preventDefault()
    setUndoSnapshot(draft)
    const result = applyClipboardPaste({
      draft,
      clipboardText: text,
      startRowIndex: rowIndex,
      startColumn: column,
      canWriteInventory: effectiveCanWriteInventory,
      canWriteShipments: effectiveCanWriteTransit,
    })
    setDraft(result.nextDraft)
    setPastedCells(new Set(result.pastedCellKeys))

    const parts = [`已粘贴 ${result.appliedRows} 行 × ${result.appliedCols} 列`]
    if (result.expandedWeeks > 0) parts.push(`自动向后顺延 ${result.expandedWeeks} 周`)
    if (result.overflowRows > 0) parts.push(`超出当前仓库行数 ${result.overflowRows} 行未写入，请核对仓库行数与顺序`)
    if (result.invalidCells.length > 0) {
      parts.push(`发现 ${result.invalidCells.length} 处非数字内容（如「${result.invalidCells[0].rawValue}」），请检查标红单元格`)
    }
    const tone = result.invalidCells.length > 0 ? 'error' : result.overflowRows > 0 ? 'warning' : 'info'
    setStatusNotice({ tone, message: `${parts.join('；')}。` })
  }

  function focusCell(rowIndex: number, colKey: string) {
    const target = inputRefs.current.get(`${rowIndex}::${colKey}`)
    if (target) {
      target.focus()
      target.select()
    }
  }

  function handleCellKeyDown(event: KeyboardEvent<HTMLInputElement>, rowIndex: number, colKey: string) {
    if (!draft) return
    if (event.key === 'Enter' || event.key === 'ArrowDown') {
      if (rowIndex + 1 < draft.rows.length) {
        event.preventDefault()
        focusCell(rowIndex + 1, colKey)
      }
    } else if (event.key === 'ArrowUp') {
      if (rowIndex > 0) {
        event.preventDefault()
        focusCell(rowIndex - 1, colKey)
      }
    }
  }

  function moveRow(fromIndex: number, toIndex: number) {
    setDraft((current) => {
      if (!current) return current
      return { ...current, rows: reorderRows(current.rows, fromIndex, toIndex) }
    })
  }

  function removeWarehouseRow(warehouseId: string) {
    setDraft((current) => {
      if (!current || current.rows.length <= 1) return current
      return {
        ...current,
        rows: current.rows.filter((row) => row.warehouseId !== warehouseId),
      }
    })
  }

  function shiftStartWeek(direction: -1 | 1) {
    setDraft((current) => {
      if (!current || current.weeks.length === 0) return current
      const first = current.weeks[0]
      const target = direction === -1 ? prevIsoWeek(first.year, first.week) : nextIsoWeek(first.year, first.week)
      const nextWeeks = buildConsecutiveWeeks(target.year, target.week, current.weeks.length)
      return { ...current, weeks: nextWeeks }
    })
  }

  function appendWeekColumn() {
    setDraft((current) => {
      if (!current || current.weeks.length >= 53) return current
      const last = current.weeks[current.weeks.length - 1]
      const next = nextIsoWeek(last.year, last.week)
      const availableDate = isoSundayForWeek(next.year, next.week)
      if (!availableDate) return current
      return {
        ...current,
        weeks: [...current.weeks, { year: next.year, week: next.week, key: weekColumnKey(next.year, next.week), availableDate }],
      }
    })
  }

  function shrinkLastWeekColumn() {
    setDraft((current) => {
      if (!current || current.weeks.length <= 1) return current
      const lastKey = current.weeks[current.weeks.length - 1].key
      const hasData = current.rows.some((row) => normalizeCellInput(row.transitByWeek[lastKey] ?? '') !== '')
      if (hasData) {
        setStatusNotice({ tone: 'warning', message: '最后一列已有在途吨数，请先清空该列数值后再减少周数。' })
        return current
      }
      return {
        ...current,
        weeks: current.weeks.slice(0, -1),
      }
    })
  }

  async function addWarehouseCandidate(candidate: XsyWarehouseCandidate) {
    if (!draft) return
    let warehouseId = candidate.warehouseId
    let warehouseCode = candidate.code
    let warehouseName = candidate.name
    let portName = candidate.portName

    if (!warehouseId) {
      if (!candidate.folioRecordId) return
      setAdoptingId(candidate.folioRecordId)
      try {
        const adopted = await postJson<{ warehouse: XsyWarehouseCandidate }>('/api/inventory-matrix/warehouses/adopt', {
          folioRecordId: candidate.folioRecordId,
        })
        warehouseId = adopted.warehouse.warehouseId
        warehouseCode = adopted.warehouse.code
        warehouseName = adopted.warehouse.name
        portName = adopted.warehouse.portName
        setPayload((current) => {
          if (!current) return current
          return {
            ...current,
            availableWarehouses: current.availableWarehouses.map((item) =>
              item.folioRecordId === candidate.folioRecordId ? adopted.warehouse : item,
            ),
          }
        })
      } catch (error) {
        dispatchToast(requestErrorMessage(error, '接入 Folio 星双耀港口大仓失败'), 'error')
        return
      } finally {
        setAdoptingId(null)
      }
    }

    if (!warehouseId) return
    const nextRow: MatrixRowDraft = {
      warehouseId,
      warehouseCode,
      warehouseName,
      portName,
      onHandQty: '0',
      transitByWeek: {},
      delayByWeek: {},
    }
    setDraft((current) => {
      if (!current || current.rows.some((row) => row.warehouseId === warehouseId)) return current
      return { ...current, rows: [...current.rows, nextRow] }
    })
    setWarehousePickerOpen(false)
    setWarehouseQuery('')
    dispatchToast(`已添加「${warehouseName}」，可拖动左侧手柄调整顺序后保存。`, 'info')
  }

  async function handleSave() {
    if (!draft || !payload || saving) return
    if (cellErrors.size > 0) {
      const firstError = cellErrors.values().next().value
      setStatusNotice({ tone: 'error', message: `保存前请修正表格中的 ${cellErrors.size} 处问题：${firstError}` })
      return
    }
    if (effectiveCanWriteInventory && !draft.inventoryDate) {
      setStatusNotice({ tone: 'error', message: '请填写库存日期' })
      return
    }
    if (effectiveCanWriteTransit && !draft.transitDate) {
      setStatusNotice({ tone: 'error', message: '请填写船期更新日期' })
      return
    }

    setSaving(true)
    setStatusNotice(null)
    try {
      const body: Record<string, unknown> = {
        expectedSnapshotId: payload.snapshot?.id ?? null,
        warehouseIds: draft.rows.map((row) => row.warehouseId),
      }
      if (effectiveCanWriteInventory) {
        body.inventoryDate = draft.inventoryDate
        body.inventoryByWarehouse = Object.fromEntries(
          draft.rows.map((row) => [row.warehouseId, normalizeCellInput(row.onHandQty)]),
        )
      }
      if (effectiveCanWriteTransit) {
        body.transitDate = draft.transitDate
        body.weeks = draft.weeks.map((week) => ({ year: week.year, week: week.week }))
        const transitCells: Array<{ warehouseId: string; year: number; week: number; quantityTon: string }> = []
        for (const row of draft.rows) {
          for (const week of draft.weeks) {
            const cleaned = normalizeCellInput(row.transitByWeek[week.key] ?? '')
            if (!cleaned || Number(cleaned) === 0) continue
            transitCells.push({
              warehouseId: row.warehouseId,
              year: week.year,
              week: week.week,
              quantityTon: cleaned,
            })
          }
        }
        body.transitCells = transitCells
      }

      const result = await requestJson<{ calculation?: { calculationRunId?: string } }>(
        `/api/inventory-matrix/products/${encodeURIComponent(draft.productId)}`,
        { method: 'PUT', body: JSON.stringify(body) },
      )
      if (result.calculation?.calculationRunId) {
        notifyDataChanged(result.calculation.calculationRunId, 'inventory-matrix')
      }
      await Promise.all([loadMatrix(draft.productId), onSaved()])
      dispatchToast(`已保存「${activeProduct?.productName ?? ''}」库存与船期并刷新供需计算。`, 'info')
    } catch (error) {
      const message = requestErrorMessage(error, '保存库存与船期失败，请核对后重试')
      setStatusNotice({ tone: 'error', message })
      dispatchToast(message, 'error')
    } finally {
      setSaving(false)
    }
  }

  function handleRowDragStart(event: DragEvent<HTMLTableRowElement>, index: number) {
    if (!canEditAny) return
    setDragIndex(index)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(index))
  }

  function handleRowDragOver(event: DragEvent<HTMLTableRowElement>, index: number) {
    if (dragIndex === null) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (dropIndex !== index) setDropIndex(index)
  }

  function handleRowDrop(event: DragEvent<HTMLTableRowElement>, index: number) {
    event.preventDefault()
    if (dragIndex !== null && dragIndex !== index) {
      moveRow(dragIndex, index)
    }
    setDragIndex(null)
    setDropIndex(null)
  }

  function handleRowDragEnd() {
    setDragIndex(null)
    setDropIndex(null)
  }

  const addableWarehouses = useMemo(() => {
    if (!payload || !draft) return []
    const existingIds = new Set(draft.rows.map((row) => row.warehouseId))
    const keyword = warehouseQuery.trim().toLocaleLowerCase('zh-CN')
    return payload.availableWarehouses.filter((item) => {
      if (item.warehouseId && existingIds.has(item.warehouseId)) return false
      if (!keyword) return true
      return [item.name, item.code, item.portName, item.region].join(' ').toLocaleLowerCase('zh-CN').includes(keyword)
    })
  }, [draft, payload, warehouseQuery])

  if (loading && !payload) {
    return <LoadingState message="正在加载库存与船期矩阵…" />
  }
  if (loadError && !payload) {
    return (
      <ErrorState
        title="库存与船期加载失败"
        message={loadError}
        action={<Button onClick={() => void loadMatrix()}>重试</Button>}
      />
    )
  }
  if (!payload || payload.products.length === 0 || !draft || !activeProduct) {
    return <EmptyState title="暂无可维护的产品" message="请先在产品管理中维护已配置包装重量的启用产品。" />
  }

  const lastWeekHasData = draft.weeks.length > 0 && draft.rows.some(
    (row) => normalizeCellInput(row.transitByWeek[draft.weeks[draft.weeks.length - 1].key] ?? '') !== '',
  )

  return (
    <Stack>
      <div className="inventory-matrix-product-bar" role="tablist" aria-label="选择产品矩阵">
        {payload.products.map((product) => {
          const active = product.productId === selectedProductId
          return (
            <button
              key={product.productId}
              type="button"
              role="tab"
              aria-selected={active}
              className={active ? 'inventory-matrix-product-tab inventory-matrix-product-tab--active' : 'inventory-matrix-product-tab'}
              onClick={() => void selectProduct(product.productId)}
            >
              <span>{product.productName}</span>
            </button>
          )
        })}
      </div>

      <Panel
        title={`${activeProduct.productName} 库存与船期`}
        titleHint="可直接从 Excel 框选库存与各周在途吨数粘贴到任意单元格，超出当前表头的周数会自动顺延；拖动左侧手柄调整该产品的仓库顺序。"
        actions={canEditAny ? (
          <PageActions>
            <Button icon={<Plus size={15} />} disabled={saving} onClick={() => setWarehousePickerOpen(true)}>
              添加星双耀大仓
            </Button>
            {undoSnapshot ? (
              <Button icon={<Undo2 size={15} />} disabled={saving} onClick={undoLastPaste}>
                撤销粘贴
              </Button>
            ) : null}
            <Button icon={<RotateCcw size={15} />} disabled={!isDirty || saving} onClick={resetDraft}>
              还原
            </Button>
            <Button variant="primary" icon={<Save size={15} />} disabled={!isDirty || saving} loading={saving} onClick={() => void handleSave()}>
              保存矩阵
            </Button>
          </PageActions>
        ) : undefined}
      >
        <div className="inventory-matrix-meta">
          <div className="inventory-matrix-meta__dates">
            {effectiveCanReadInventory ? (
              <div className="inventory-matrix-date-input">
                <span>库存日期</span>
                <DateInput
                  ariaLabel="库存日期"
                  value={draft.inventoryDate}
                  disabled={!effectiveCanWriteInventory || saving}
                  onChange={(inventoryDate) => setDraft((current) => (current ? { ...current, inventoryDate } : current))}
                />
              </div>
            ) : null}
            {effectiveCanReadTransit ? (
              <div className="inventory-matrix-date-input">
                <span>船期更新日期</span>
                <DateInput
                  ariaLabel="船期更新日期"
                  value={draft.transitDate}
                  disabled={!effectiveCanWriteTransit || saving}
                  onChange={(transitDate) => setDraft((current) => (current ? { ...current, transitDate } : current))}
                />
              </div>
            ) : null}
            <div className="inventory-matrix-meta__status">
              {isDirty ? <Badge value="未保存" /> : <span className="muted">最近保存：{formatSavedAt(payload.snapshot?.confirmedAt)}</span>}
            </div>
          </div>

          {effectiveCanReadTransit && effectiveCanWriteTransit && draft.weeks.length > 0 ? (
            <div className="inventory-matrix-week-controls" aria-label="在途周数范围">
              <Button
                aria-label="起始周前移一周"
                icon={<ChevronLeft size={14} />}
                disabled={saving}
                onClick={() => shiftStartWeek(-1)}
              >
                <span className="sr-only">起始周前移一周</span>
              </Button>
              <span className="inventory-matrix-week-controls__label">
                {draft.weeks[0].year} 第 {draft.weeks[0].week}–{draft.weeks[draft.weeks.length - 1].week} 周
              </span>
              <Button
                aria-label="起始周后移一周"
                icon={<ChevronRight size={14} />}
                disabled={saving}
                onClick={() => shiftStartWeek(1)}
              >
                <span className="sr-only">起始周后移一周</span>
              </Button>
              <Button icon={<Plus size={14} />} disabled={saving || draft.weeks.length >= 53} onClick={appendWeekColumn}>
                加一周
              </Button>
              <Button
                icon={<Minus size={14} />}
                disabled={saving || draft.weeks.length <= 1 || lastWeekHasData}
                title={lastWeekHasData ? '清空最后一列数值后可减少周数' : '减少最后一列空周'}
                onClick={shrinkLastWeekColumn}
              >
                减少一周
              </Button>
            </div>
          ) : null}
        </div>

        {statusNotice ? (
          <div
            role={statusNotice.tone === 'error' ? 'alert' : 'status'}
            className={`inventory-matrix-notice inventory-matrix-notice--${statusNotice.tone}`}
          >
            {statusNotice.message}
          </div>
        ) : null}

        <TableSystem.MatrixTable
          ariaLabel={`${activeProduct.productName}库存与船期录入表`}
          tableClassName="inventory-matrix-table"
          wrapClassName="inventory-matrix-scroll"
        >
            <thead>
              <tr>
                <th className="inventory-matrix-th inventory-matrix-th--warehouse" rowSpan={effectiveCanReadTransit ? 2 : 1}>
                  星双耀港口大仓
                </th>
                {effectiveCanReadInventory ? (
                  <th className="inventory-matrix-th inventory-matrix-th--num" rowSpan={effectiveCanReadTransit ? 2 : 1}>
                    当前库存（吨）
                  </th>
                ) : null}
                {effectiveCanReadTransit ? (
                  <>
                    <th className="inventory-matrix-th inventory-matrix-th--transit-group" colSpan={draft.weeks.length}>
                      在途（吨 · 按年内 ISO 周）
                    </th>
                    <th className="inventory-matrix-th inventory-matrix-th--num inventory-matrix-th--summary" rowSpan={2}>
                      在途小计
                    </th>
                  </>
                ) : null}
              </tr>
              {effectiveCanReadTransit ? (
                <tr>
                  {draft.weeks.map((week, idx) => {
                    const showYear = idx === 0 || week.year !== draft.weeks[idx - 1].year
                    const pastWeek = Boolean(draft.transitDate && week.availableDate < draft.transitDate)
                    return (
                      <th
                        key={week.key}
                        className={pastWeek ? 'inventory-matrix-th inventory-matrix-th--week inventory-matrix-th--past' : 'inventory-matrix-th inventory-matrix-th--week'}
                        title={`${week.year} 年第 ${week.week} 周（默认周日 ${week.availableDate} 可入仓）`}
                      >
                        <span className="inventory-matrix-week-num">
                          {showYear ? `${week.year} W${week.week}` : `W${week.week}`}
                        </span>
                        <small className="inventory-matrix-week-date">{shortDate(week.availableDate)}</small>
                      </th>
                    )
                  })}
                </tr>
              ) : null}
            </thead>

            <tbody>
              {draft.rows.map((row, rowIndex) => {
                const invError = cellErrors.get(`${row.warehouseId}::inventory`)
                const isDragging = dragIndex === rowIndex
                const isDropTarget = dropIndex === rowIndex && dragIndex !== null && dragIndex !== rowIndex
                const rowTransitMillis = totals?.rowTransitTotalsMillis[row.warehouseId] ?? 0

                return (
                  <tr
                    key={row.warehouseId}
                    draggable={canEditAny && !saving}
                    onDragStart={(event) => handleRowDragStart(event, rowIndex)}
                    onDragOver={(event) => handleRowDragOver(event, rowIndex)}
                    onDrop={(event) => handleRowDrop(event, rowIndex)}
                    onDragEnd={handleRowDragEnd}
                    className={[
                      'inventory-matrix-row',
                      isDragging ? 'inventory-matrix-row--dragging' : '',
                      isDropTarget ? 'inventory-matrix-row--drop-target' : '',
                    ].filter(Boolean).join(' ')}
                  >
                    <th scope="row" className="inventory-matrix-td inventory-matrix-td--warehouse">
                      <div className="inventory-matrix-warehouse-cell">
                        {canEditAny ? (
                          <span className="inventory-matrix-drag-handle" aria-hidden="true" title="拖动调整仓库行顺序">
                            <GripVertical size={14} />
                          </span>
                        ) : null}
                        <span className="inventory-matrix-warehouse-name">{row.warehouseName}</span>
                        {canEditAny ? (
                          <span className="inventory-matrix-row-controls">
                            <button
                              type="button"
                              className="inventory-matrix-order-btn"
                              aria-label={`上移 ${row.warehouseName}`}
                              disabled={rowIndex === 0 || saving}
                              onClick={() => moveRow(rowIndex, rowIndex - 1)}
                            >
                              <ArrowUp size={12} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="inventory-matrix-order-btn"
                              aria-label={`下移 ${row.warehouseName}`}
                              disabled={rowIndex === draft.rows.length - 1 || saving}
                              onClick={() => moveRow(rowIndex, rowIndex + 1)}
                            >
                              <ArrowDown size={12} aria-hidden="true" />
                            </button>
                            <TextAction
                              danger
                              disabled={draft.rows.length <= 1 || saving}
                              icon={<Trash2 size={12} />}
                              onClick={() => removeWarehouseRow(row.warehouseId)}
                            >
                              移除
                            </TextAction>
                          </span>
                        ) : null}
                      </div>
                    </th>

                    {effectiveCanReadInventory ? (
                      <td
                        className={[
                          'inventory-matrix-td inventory-matrix-td--cell',
                          invError ? 'inventory-matrix-td--error' : '',
                          pastedCells.has(`${row.warehouseId}::inventory`) ? 'inventory-matrix-td--pasted' : '',
                        ].filter(Boolean).join(' ')}
                        title={invError ?? undefined}
                      >
                        {effectiveCanWriteInventory ? (
                          <input
                            ref={(el) => {
                              const key = `${rowIndex}::inventory`
                              if (el) inputRefs.current.set(key, el)
                              else inputRefs.current.delete(key)
                            }}
                            aria-label={`${row.warehouseName} 当前库存`}
                            className="inventory-matrix-input"
                            type="text"
                            inputMode="decimal"
                            value={row.onHandQty}
                            disabled={saving}
                            onChange={(event) => updateRowInventory(row.warehouseId, event.target.value)}
                            onPaste={(event) => handleCellPaste(event, rowIndex, { kind: 'inventory' })}
                            onKeyDown={(event) => handleCellKeyDown(event, rowIndex, 'inventory')}
                          />
                        ) : (
                          <span className="inventory-matrix-readonly">{row.onHandQty || '0'}</span>
                        )}
                      </td>
                    ) : null}

                    {effectiveCanReadTransit ? (
                      <>
                        {draft.weeks.map((week, weekIndex) => {
                          const cellKey = `${row.warehouseId}::${week.key}`
                          const cellError = cellErrors.get(cellKey)
                          const delay = row.delayByWeek[week.key]
                          const value = row.transitByWeek[week.key] ?? ''
                          return (
                            <td
                              key={week.key}
                              className={[
                                'inventory-matrix-td inventory-matrix-td--cell',
                                cellError ? 'inventory-matrix-td--error' : '',
                                pastedCells.has(cellKey) ? 'inventory-matrix-td--pasted' : '',
                              ].filter(Boolean).join(' ')}
                              title={cellError ?? (delay?.delayDays ? `已设延迟 +${delay.delayDays} 天，可入仓日 ${delay.availableDate}` : undefined)}
                            >
                              {effectiveCanWriteTransit ? (
                                <div className="inventory-matrix-cell-wrap">
                                  <input
                                    ref={(el) => {
                                      const key = `${rowIndex}::${week.key}`
                                      if (el) inputRefs.current.set(key, el)
                                      else inputRefs.current.delete(key)
                                    }}
                                    aria-label={`${row.warehouseName} 第 ${week.year}-W${week.week} 周在途`}
                                    className="inventory-matrix-input"
                                    type="text"
                                    inputMode="decimal"
                                    value={value}
                                    disabled={saving}
                                    onChange={(event) => updateRowTransit(row.warehouseId, week.key, event.target.value)}
                                    onPaste={(event) => handleCellPaste(event, rowIndex, { kind: 'transit', weekIndex })}
                                    onKeyDown={(event) => handleCellKeyDown(event, rowIndex, week.key)}
                                  />
                                  {delay?.delayDays ? (
                                    <span className="inventory-matrix-delay-tag">+{delay.delayDays}天</span>
                                  ) : null}
                                </div>
                              ) : (
                                <span className="inventory-matrix-readonly">{value || '—'}</span>
                              )}
                            </td>
                          )
                        })}
                        <td className="inventory-matrix-td inventory-matrix-td--summary">
                          {rowTransitMillis > 0 ? formatTotalMillis(rowTransitMillis) : '0'}
                        </td>
                      </>
                    ) : null}
                  </tr>
                )
              })}
            </tbody>

            <tfoot>
              <tr className="inventory-matrix-total-row">
                <th scope="row" className="inventory-matrix-td inventory-matrix-td--warehouse">
                  合计（{draft.rows.length} 仓）
                </th>
                {effectiveCanReadInventory ? (
                  <td className="inventory-matrix-td inventory-matrix-td--total-num" data-testid="matrix-inventory-total">
                    {formatTotalMillis(totals?.inventoryMillis ?? 0)}
                  </td>
                ) : null}
                {effectiveCanReadTransit ? (
                  <>
                    {draft.weeks.map((week) => (
                      <td key={week.key} className="inventory-matrix-td inventory-matrix-td--total-num">
                        {formatTotalMillis(totals?.weekTotalsMillis[week.key] ?? 0)}
                      </td>
                    ))}
                    <td className="inventory-matrix-td inventory-matrix-td--grand-transit" data-testid="matrix-transit-total">
                      {formatTotalMillis(totals?.grandTransitMillis ?? 0)}
                    </td>
                  </>
                ) : null}
              </tr>
            </tfoot>
        </TableSystem.MatrixTable>

        {effectiveCanReadTransit ? (
          <div className="inventory-matrix-footer-summary">
            <span>
              在途总吨数：<strong>{formatTotalMillis(totals?.grandTransitMillis ?? 0)} 吨</strong>
            </span>
            {effectiveCanReadInventory ? (
              <span>
                当前库存合计：<strong>{formatTotalMillis(totals?.inventoryMillis ?? 0)} 吨</strong>
              </span>
            ) : null}
          </div>
        ) : null}
      </Panel>

      <Modal
        open={warehousePickerOpen}
        title="添加星双耀港口大仓"
        onClose={() => { if (!adoptingId) { setWarehousePickerOpen(false); setWarehouseQuery('') } }}
      >
        <Stack compact>
          <p className="muted">仅展示 Folio 中归属星双耀的港口大仓；客户收货地点仅供制单使用，不会出现在此列表中。</p>
          <SearchField
            ariaLabel="搜索星双耀港口大仓"
            placeholder="搜索仓库名称或编号"
            value={warehouseQuery}
            onValueChange={setWarehouseQuery}
          />
          {addableWarehouses.length === 0 ? (
            <EmptyState
              title="没有可添加的星双耀港口大仓"
              message="Folio 中现有的星双耀港口大仓均已加入当前产品矩阵；如需新增港口大仓，请先在 Folio 仓库资料中新增并归属星双耀集团。"
            />
          ) : (
            <ul className="inventory-matrix-picker-list" aria-label="可选星双耀港口大仓">
              {addableWarehouses.map((candidate) => {
                const key = candidate.warehouseId ?? candidate.folioRecordId ?? candidate.name
                const busy = adoptingId !== null && adoptingId === candidate.folioRecordId
                return (
                  <li key={key} className="inventory-matrix-picker-item">
                    <div className="inventory-matrix-picker-item__info">
                      <strong>{candidate.name}</strong>
                      <small>
                        {candidate.code}
                        {candidate.region && candidate.region !== '未分区' ? ` / ${candidate.region}` : ''}
                      </small>
                    </div>
                    <div className="inventory-matrix-picker-item__actions">
                      <Badge value={candidate.adopted ? '已接入' : 'Folio 新增'} />
                      <Button
                        variant="primary"
                        disabled={adoptingId !== null}
                        loading={busy}
                        onClick={() => void addWarehouseCandidate(candidate)}
                      >
                        添加
                      </Button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
          <ModalActions align="end">
            <Button disabled={adoptingId !== null} onClick={() => { setWarehousePickerOpen(false); setWarehouseQuery('') }}>
              关闭
            </Button>
          </ModalActions>
        </Stack>
      </Modal>

      {confirmDialog}
    </Stack>
  )
}
