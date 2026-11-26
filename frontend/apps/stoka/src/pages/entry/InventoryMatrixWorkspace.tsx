import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react'
import { ChevronDown, GripVertical, Minus, Pencil, Plus, RotateCcw, Save, Trash2, Undo2 } from 'lucide-react'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { FloatingPopover } from '@trada/ui/floating'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { replaceSearchParams } from '@trada/shared/navigationState'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import {
  Button,
  DateInput,
  PageActions,
  Panel,
  Stack,
} from '../../components/Primitives'
import { Badge } from '../../components/Badge'
import { TableSystem } from '../../components/TableSystem'
import { dispatchToast } from '../../components/toastEvents'
import { notifyDataChanged, postJson, requestErrorMessage, requestJson } from '../../api/client'
import { useAutoDataSync } from '../../hooks/useAutoDataSync'
import {
  appendFutureWeeks,
  applyClipboardPaste,
  clearSelectionCells,
  computeMatrixTotals,
  createDraftFromProduct,
  formatTotalMillis,
  getIsoWeekFromDate,
  isMultiCellRange,
  isValidNonNegativeTon,
  MAX_WEEK_COLUMNS,
  normalizeCellInput,
  normalizeCellRange,
  reorderRows,
  serializeDraftForCompare,
  serializeSelectionToTsv,
  type CellCoord,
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

  // Track whether user explicitly picked dates in the date picker during this session
  const inventoryDateManualRef = useRef(false)
  const transitDateManualRef = useRef(false)

  // Inline bottom-row Folio warehouse dropdown
  const [addDropdownOpen, setAddDropdownOpen] = useState(false)
  const [warehouseQuery, setWarehouseQuery] = useState('')
  const [adoptingId, setAdoptingId] = useState<string | null>(null)
  const addTriggerRef = useRef<HTMLButtonElement | null>(null)
  const addPopoverId = useId()

  // Inline row edit popover (replace warehouse or remove row)
  const [editingRowId, setEditingRowId] = useState<string | null>(null)
  const editButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const editAnchorRef = useRef<HTMLButtonElement | null>(null)
  const editPopoverId = useId()

  // Handle-only row drag state
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [dropIndex, setDropIndex] = useState<number | null>(null)
  const rowRefs = useRef<Map<number, HTMLTableRowElement>>(new Map())

  // Rectangular cell selection box state
  const [selectionAnchor, setSelectionAnchor] = useState<CellCoord | null>(null)
  const [selectionFocus, setSelectionFocus] = useState<CellCoord | null>(null)
  const [isSelecting, setIsSelecting] = useState(false)

  const { confirm, confirmDialog } = useConfirmDialog()
  const inputRefs = useRef<Map<string, HTMLInputElement>>(new Map())
  const requestSeq = useRef(0)

  const permissions = payload?.permissions
  const effectiveCanReadInventory = permissions ? permissions.canReadInventory && canReadInventory : canReadInventory
  const effectiveCanReadTransit = permissions ? permissions.canReadShipments && canReadTransit : canReadTransit
  const effectiveCanWriteInventory = !readonlyPreview && (permissions ? permissions.canWriteInventory && canWriteInventory : canWriteInventory)
  const effectiveCanWriteTransit = !readonlyPreview && (permissions ? permissions.canWriteShipments && canWriteTransit : canWriteTransit)
  const canEditAny = effectiveCanWriteInventory || effectiveCanWriteTransit

  const selectionRange = useMemo(
    () => (selectionAnchor && selectionFocus ? normalizeCellRange(selectionAnchor, selectionFocus) : null),
    [selectionAnchor, selectionFocus],
  )
  const hasMultiSelection = isMultiCellRange(selectionRange)

  useEffect(() => {
    if (!isSelecting) return
    const stopSelecting = () => setIsSelecting(false)
    window.addEventListener('mouseup', stopSelecting)
    return () => window.removeEventListener('mouseup', stopSelecting)
  }, [isSelecting])

  const resetTransientState = useCallback(() => {
    inventoryDateManualRef.current = false
    transitDateManualRef.current = false
    setUndoSnapshot(null)
    setPastedCells(new Set())
    setSelectionAnchor(null)
    setSelectionFocus(null)
    setIsSelecting(false)
    setAddDropdownOpen(false)
    setEditingRowId(null)
    setWarehouseQuery('')
  }, [])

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
      resetTransientState()
      replaceSearchParams({ productId: product.productId })
    } else {
      setSelectedProductId('')
      setDraft(null)
      setBaselineHash('')
      resetTransientState()
    }
  }, [resetTransientState])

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
    if (
      change?.reason === 'inventory-matrix'
      || change?.reason === 'shipment-delay'
      || change?.reason === 'feishu-sync'
      || change?.reason === 'planning-products'
    ) {
      await loadMatrix(selectedProductId)
    }
  }, { enabled: !loading })

  const activeProduct = useMemo(
    () => payload?.products.find((p) => p.productId === selectedProductId) ?? null,
    [payload, selectedProductId],
  )

  const totals = useMemo(() => (draft ? computeMatrixTotals(draft) : null), [draft])
  const todayStr = payload?.today ?? new Date().toISOString().slice(0, 10)
  const currentIsoWeek = useMemo(() => getIsoWeekFromDate(todayStr), [todayStr])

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
    resetTransientState()
    setStatusNotice(null)
    replaceSearchParams({ productId })
  }

  function resetDraft() {
    if (!payload || !activeProduct) return
    const nextDraft = createDraftFromProduct(activeProduct, payload.today)
    setDraft(nextDraft)
    resetTransientState()
    setStatusNotice(null)
  }

  function undoLastPaste() {
    if (!undoSnapshot) return
    setDraft(undoSnapshot)
    setUndoSnapshot(null)
    setPastedCells(new Set())
    setStatusNotice({ tone: 'info', message: '已撤销上次批量粘贴/清空操作。' })
  }

  function updateRowInventory(warehouseId: string, value: string) {
    setDraft((current) => {
      if (!current) return current
      const nextInventoryDate = !inventoryDateManualRef.current ? todayStr : current.inventoryDate
      return {
        ...current,
        inventoryDate: nextInventoryDate,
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
      const nextTransitDate = !transitDateManualRef.current ? todayStr : current.transitDate
      return {
        ...current,
        transitDate: nextTransitDate,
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
    const isMultiCell = text.includes('\t') || text.includes('\n') || text.includes('\r')
    if (!isMultiCell && !hasMultiSelection) return

    event.preventDefault()
    setUndoSnapshot(draft)
    const result = applyClipboardPaste({
      draft,
      clipboardText: text,
      startRowIndex: rowIndex,
      startColumn: column,
      canWriteInventory: effectiveCanWriteInventory,
      canWriteShipments: effectiveCanWriteTransit,
      selectionRange: hasMultiSelection ? selectionRange : null,
    })

    const nextDraft: ProductMatrixDraft = {
      ...result.nextDraft,
      inventoryDate: result.touchedInventory && !inventoryDateManualRef.current
        ? todayStr
        : result.nextDraft.inventoryDate,
      transitDate: result.touchedTransit && !transitDateManualRef.current
        ? todayStr
        : result.nextDraft.transitDate,
    }
    setDraft(nextDraft)
    setPastedCells(new Set(result.pastedCellKeys))

    const parts = [`已粘贴覆盖 ${result.appliedRows} 行 × ${result.appliedCols} 列`]
    if (result.expandedWeeks > 0) parts.push(`自动向后顺延 ${result.expandedWeeks} 周`)
    if (result.overflowRows > 0) parts.push(`超出当前仓库行数 ${result.overflowRows} 行未写入，请核对仓库行数与顺序`)
    if (result.invalidCells.length > 0) {
      parts.push(`发现 ${result.invalidCells.length} 处非数字内容（如「${result.invalidCells[0].rawValue}」），请检查标红单元格`)
    }
    const tone = result.invalidCells.length > 0 ? 'error' : result.overflowRows > 0 ? 'warning' : 'info'
    setStatusNotice({ tone, message: `${parts.join('；')}。` })
  }

  function totalEditableCols(): number {
    if (!draft) return 0
    return (effectiveCanWriteInventory ? 1 : 0) + (effectiveCanWriteTransit ? draft.weeks.length : 0)
  }

  function colKeyFromColIndex(colIndex: number): string | null {
    if (!draft) return null
    if (effectiveCanWriteInventory && colIndex === 0) return 'inventory'
    if (effectiveCanWriteTransit) {
      const weekIndex = effectiveCanWriteInventory ? colIndex - 1 : colIndex
      return draft.weeks[weekIndex]?.key ?? null
    }
    return null
  }

  function focusCellByCoord(rowIndex: number, colIndex: number) {
    const colKey = colKeyFromColIndex(colIndex)
    if (!colKey) return
    const target = inputRefs.current.get(`${rowIndex}::${colKey}`)
    if (target) {
      target.focus()
      target.select()
    }
  }

  function handleCellMouseDown(event: MouseEvent, rowIndex: number, colIndex: number) {
    if (!canEditAny || saving) return
    const coord: CellCoord = { row: rowIndex, col: colIndex }
    if (event.shiftKey && selectionAnchor) {
      event.preventDefault()
      setSelectionFocus(coord)
      return
    }
    setSelectionAnchor(coord)
    setSelectionFocus(coord)
    setIsSelecting(true)
  }

  function handleCellMouseEnter(rowIndex: number, colIndex: number) {
    if (!isSelecting) return
    setSelectionFocus({ row: rowIndex, col: colIndex })
  }

  function handleCellCopy(event: ClipboardEvent<HTMLInputElement>) {
    if (!draft || !selectionRange || !hasMultiSelection) return
    event.preventDefault()
    const tsv = serializeSelectionToTsv(draft, selectionRange, effectiveCanWriteInventory)
    event.clipboardData.setData('text/plain', tsv)
  }

  function handleCellKeyDown(event: KeyboardEvent<HTMLInputElement>, rowIndex: number, colIndex: number) {
    if (!draft) return
    const maxRow = draft.rows.length - 1
    const maxCol = totalEditableCols() - 1

    if ((event.key === 'Delete' || event.key === 'Backspace') && hasMultiSelection && selectionRange) {
      event.preventDefault()
      setUndoSnapshot(draft)
      const cleared = clearSelectionCells({
        draft,
        range: selectionRange,
        canWriteInventory: effectiveCanWriteInventory,
        canWriteShipments: effectiveCanWriteTransit,
      })
      setDraft({
        ...cleared.nextDraft,
        inventoryDate: cleared.touchedInventory && !inventoryDateManualRef.current
          ? todayStr
          : cleared.nextDraft.inventoryDate,
        transitDate: cleared.touchedTransit && !transitDateManualRef.current
          ? todayStr
          : cleared.nextDraft.transitDate,
      })
      setStatusNotice({ tone: 'info', message: '已清空所选区域数值，可直接粘贴新数据或点「撤销粘贴」恢复。' })
      return
    }

    if (event.key === 'Escape' && hasMultiSelection) {
      event.preventDefault()
      setSelectionAnchor({ row: rowIndex, col: colIndex })
      setSelectionFocus({ row: rowIndex, col: colIndex })
      return
    }

    let nextRow = rowIndex
    let nextCol = colIndex
    let moved = false
    if (event.key === 'Enter' || event.key === 'ArrowDown') {
      if (rowIndex < maxRow) { nextRow = rowIndex + 1; moved = true }
    } else if (event.key === 'ArrowUp') {
      if (rowIndex > 0) { nextRow = rowIndex - 1; moved = true }
    } else if (event.key === 'ArrowRight' && event.shiftKey) {
      if (colIndex < maxCol) { nextCol = colIndex + 1; moved = true }
    } else if (event.key === 'ArrowLeft' && event.shiftKey) {
      if (colIndex > 0) { nextCol = colIndex - 1; moved = true }
    }

    if (moved) {
      event.preventDefault()
      if (event.shiftKey) {
        const anchor = selectionAnchor ?? { row: rowIndex, col: colIndex }
        const curFocus = selectionFocus ?? { row: rowIndex, col: colIndex }
        const targetFocus: CellCoord = {
          row: Math.max(0, Math.min(maxRow, curFocus.row + (nextRow - rowIndex))),
          col: Math.max(0, Math.min(maxCol, curFocus.col + (nextCol - colIndex))),
        }
        setSelectionAnchor(anchor)
        setSelectionFocus(targetFocus)
      } else {
        setSelectionAnchor({ row: nextRow, col: nextCol })
        setSelectionFocus({ row: nextRow, col: nextCol })
        focusCellByCoord(nextRow, nextCol)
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
    setEditingRowId(null)
  }

  function appendWeeks(count: number) {
    setDraft((current) => {
      if (!current || current.weeks.length >= MAX_WEEK_COLUMNS) return current
      return {
        ...current,
        weeks: appendFutureWeeks(current.weeks, count, todayStr),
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

  async function resolveCandidateWarehouse(candidate: XsyWarehouseCandidate): Promise<{
    warehouseId: string
    warehouseCode: string
    warehouseName: string
    portName: string
  } | null> {
    if (candidate.warehouseId) {
      return {
        warehouseId: candidate.warehouseId,
        warehouseCode: candidate.code,
        warehouseName: candidate.name,
        portName: candidate.portName,
      }
    }
    if (!candidate.folioRecordId) return null
    setAdoptingId(candidate.folioRecordId)
    try {
      const adopted = await postJson<{ warehouse: XsyWarehouseCandidate }>('/api/inventory-matrix/warehouses/adopt', {
        folioRecordId: candidate.folioRecordId,
      })
      setPayload((current) => {
        if (!current) return current
        return {
          ...current,
          availableWarehouses: current.availableWarehouses.map((item) =>
            item.folioRecordId === candidate.folioRecordId ? adopted.warehouse : item,
          ),
        }
      })
      if (!adopted.warehouse.warehouseId) return null
      return {
        warehouseId: adopted.warehouse.warehouseId,
        warehouseCode: adopted.warehouse.code,
        warehouseName: adopted.warehouse.name,
        portName: adopted.warehouse.portName,
      }
    } catch (error) {
      dispatchToast(requestErrorMessage(error, '接入 Folio 星双耀港口大仓失败'), 'error')
      return null
    } finally {
      setAdoptingId(null)
    }
  }

  async function addWarehouseCandidate(candidate: XsyWarehouseCandidate) {
    if (!draft) return
    const resolved = await resolveCandidateWarehouse(candidate)
    if (!resolved) return
    const nextRow: MatrixRowDraft = {
      warehouseId: resolved.warehouseId,
      warehouseCode: resolved.warehouseCode,
      warehouseName: resolved.warehouseName,
      portName: resolved.portName,
      onHandQty: '0',
      transitByWeek: {},
      delayByWeek: {},
    }
    setDraft((current) => {
      if (!current || current.rows.some((row) => row.warehouseId === resolved.warehouseId)) return current
      return { ...current, rows: [...current.rows, nextRow] }
    })
    setAddDropdownOpen(false)
    setWarehouseQuery('')
    dispatchToast(`已添加「${resolved.warehouseName}」，可拖动左侧手柄调整顺序后保存。`, 'info')
  }

  async function replaceWarehouseRow(oldWarehouseId: string, candidate: XsyWarehouseCandidate) {
    if (!draft) return
    const resolved = await resolveCandidateWarehouse(candidate)
    if (!resolved) return
    setDraft((current) => {
      if (!current || current.rows.some((row) => row.warehouseId === resolved.warehouseId)) return current
      return {
        ...current,
        rows: current.rows.map((row) => (
          row.warehouseId === oldWarehouseId
            ? {
                ...row,
                warehouseId: resolved.warehouseId,
                warehouseCode: resolved.warehouseCode,
                warehouseName: resolved.warehouseName,
                portName: resolved.portName,
                delayByWeek: {},
              }
            : row
        )),
      }
    })
    setEditingRowId(null)
    dispatchToast(`已将该行更换为「${resolved.warehouseName}」。`, 'info')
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

  function handleHandleDragStart(event: DragEvent<HTMLSpanElement>, index: number) {
    if (!canEditAny || saving) return
    setDragIndex(index)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(index))
    const rowEl = rowRefs.current.get(index)
    if (rowEl && typeof event.dataTransfer.setDragImage === 'function') {
      event.dataTransfer.setDragImage(rowEl, 24, 16)
    }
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

  const allAddableWarehouses = useMemo(() => {
    if (!payload || !draft) return []
    const existingIds = new Set(draft.rows.map((row) => row.warehouseId))
    return payload.availableWarehouses.filter((item) => !(item.warehouseId && existingIds.has(item.warehouseId)))
  }, [draft, payload])

  const filteredAddableWarehouses = useMemo(() => {
    const keyword = warehouseQuery.trim().toLocaleLowerCase('zh-CN')
    if (!keyword) return allAddableWarehouses
    return allAddableWarehouses.filter((item) =>
      [item.name, item.code, item.portName, item.region].join(' ').toLocaleLowerCase('zh-CN').includes(keyword),
    )
  }, [allAddableWarehouses, warehouseQuery])

  const editingRow = useMemo(
    () => (editingRowId && draft ? draft.rows.find((r) => r.warehouseId === editingRowId) ?? null : null),
    [draft, editingRowId],
  )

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
    return (
      <EmptyState
        title="暂无参与计划的产品"
        message="请点击右上角「计划产品」设置勾选需要参与计划的产品，或在产品管理中配置包装重量。"
      />
    )
  }

  const lastWeekHasData = draft.weeks.length > 0 && draft.rows.some(
    (row) => normalizeCellInput(row.transitByWeek[draft.weeks[draft.weeks.length - 1].key] ?? '') !== '',
  )
  const firstWeek = draft.weeks[0]
  const lastWeek = draft.weeks[draft.weeks.length - 1]
  const weekRangeLabel = firstWeek && lastWeek
    ? `本周起共 ${draft.weeks.length} 周（${firstWeek.year} W${firstWeek.week}–${lastWeek.year === firstWeek.year ? `W${lastWeek.week}` : `${lastWeek.year} W${lastWeek.week}`}）`
    : ''

  function cellSelectionClasses(rowIndex: number, colIndex: number): string[] {
    if (!selectionRange) return []
    const { minRow, maxRow, minCol, maxCol } = selectionRange
    if (rowIndex < minRow || rowIndex > maxRow || colIndex < minCol || colIndex > maxCol) return []
    const classes = ['inventory-matrix-td--selected']
    if (rowIndex === minRow) classes.push('inventory-matrix-td--sel-top')
    if (rowIndex === maxRow) classes.push('inventory-matrix-td--sel-bottom')
    if (colIndex === minCol) classes.push('inventory-matrix-td--sel-left')
    if (colIndex === maxCol) classes.push('inventory-matrix-td--sel-right')
    return classes
  }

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
        titleHint="可在表格内框选单元格区域后直接粘贴覆盖（从 Excel 粘贴超宽时会自动顺延未来周）；仅拖动左侧手柄调整仓库行顺序；底部空行可直接从 Folio 下拉添加星双耀大仓。"
        actions={canEditAny ? (
          <PageActions>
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
                  onChange={(inventoryDate) => {
                    inventoryDateManualRef.current = true
                    setDraft((current) => (current ? { ...current, inventoryDate } : current))
                  }}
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
                  onChange={(transitDate) => {
                    transitDateManualRef.current = true
                    setDraft((current) => (current ? { ...current, transitDate } : current))
                  }}
                />
              </div>
            ) : null}
            <div className="inventory-matrix-meta__status">
              {isDirty ? <Badge value="未保存" /> : <span className="muted">最近保存：{formatSavedAt(payload.snapshot?.confirmedAt)}</span>}
            </div>
          </div>

          {effectiveCanReadTransit && effectiveCanWriteTransit && draft.weeks.length > 0 ? (
            <div className="inventory-matrix-week-controls" aria-label="未来在途周数">
              <span className="inventory-matrix-week-controls__label">{weekRangeLabel}</span>
              <Button
                icon={<Minus size={14} />}
                disabled={saving || draft.weeks.length <= 1 || lastWeekHasData}
                title={lastWeekHasData ? '清空最后一列数值后可减少周数' : '减少最后一列空周'}
                onClick={shrinkLastWeekColumn}
              >
                减 1 周
              </Button>
              <Button
                icon={<Plus size={14} />}
                disabled={saving || draft.weeks.length >= MAX_WEEK_COLUMNS}
                onClick={() => appendWeeks(1)}
              >
                加 1 周
              </Button>
              <Button
                icon={<Plus size={14} />}
                disabled={saving || draft.weeks.length >= MAX_WEEK_COLUMNS}
                onClick={() => appendWeeks(4)}
              >
                加 4 周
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
          tableClassName={[
            'inventory-matrix-table',
            isSelecting && hasMultiSelection ? 'inventory-matrix-table--selecting' : '',
          ].filter(Boolean).join(' ')}
          wrapClassName="inventory-matrix-scroll"
        >
          <thead>
            <tr>
              <th className="inventory-matrix-th inventory-matrix-th--warehouse" rowSpan={effectiveCanReadTransit ? 2 : 1}>
                星双耀港口大仓
              </th>
              {effectiveCanReadInventory ? (
                <th className="inventory-matrix-th inventory-matrix-th--num" rowSpan={effectiveCanReadTransit ? 2 : 1}>
                  当前库存
                </th>
              ) : null}
              {effectiveCanReadTransit ? (
                <>
                  <th className="inventory-matrix-th inventory-matrix-th--transit-group" colSpan={draft.weeks.length}>
                    未来在途（吨 · 从本周起顺延）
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
                  const isCurrentWeek = week.year === currentIsoWeek.year && week.week === currentIsoWeek.week
                  return (
                    <th
                      key={week.key}
                      className={isCurrentWeek ? 'inventory-matrix-th inventory-matrix-th--week inventory-matrix-th--current-week' : 'inventory-matrix-th inventory-matrix-th--week'}
                      title={`${week.year} 年第 ${week.week} 周（默认周日 ${week.availableDate} 可入仓）`}
                    >
                      <span className="inventory-matrix-week-num">
                        {showYear ? `${week.year} W${week.week}` : `W${week.week}`}
                      </span>
                      <small className="inventory-matrix-week-date">
                        {isCurrentWeek ? `本周·${shortDate(week.availableDate)}` : shortDate(week.availableDate)}
                      </small>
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
              const isRowEditing = editingRowId === row.warehouseId

              return (
                <tr
                  key={row.warehouseId}
                  ref={(el) => {
                    if (el) rowRefs.current.set(rowIndex, el)
                    else rowRefs.current.delete(rowIndex)
                  }}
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
                        <span
                          className="inventory-matrix-drag-handle"
                          draggable={!saving}
                          onDragStart={(event) => handleHandleDragStart(event, rowIndex)}
                          onDragEnd={handleRowDragEnd}
                          aria-label={`拖动调整 ${row.warehouseName} 顺序`}
                          title="拖动左侧手柄调整仓库行顺序"
                        >
                          <GripVertical size={14} aria-hidden="true" />
                        </span>
                      ) : null}
                      <span className="inventory-matrix-warehouse-name">{row.warehouseName}</span>
                      {canEditAny ? (
                        <button
                          ref={(el) => {
                            if (el) editButtonRefs.current.set(row.warehouseId, el)
                            else editButtonRefs.current.delete(row.warehouseId)
                          }}
                          type="button"
                          className={isRowEditing ? 'inventory-matrix-edit-btn inventory-matrix-edit-btn--active' : 'inventory-matrix-edit-btn'}
                          aria-label={`编辑 ${row.warehouseName}`}
                          aria-expanded={isRowEditing}
                          aria-haspopup="dialog"
                          disabled={saving}
                          title="更换仓库或移出当前矩阵"
                          onClick={(event) => {
                            editAnchorRef.current = event.currentTarget
                            setEditingRowId((current) => (current === row.warehouseId ? null : row.warehouseId))
                          }}
                        >
                          <Pencil size={12} aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                  </th>

                  {effectiveCanReadInventory ? (
                    <td
                      className={[
                        'inventory-matrix-td inventory-matrix-td--cell',
                        invError ? 'inventory-matrix-td--error' : '',
                        pastedCells.has(`${row.warehouseId}::inventory`) ? 'inventory-matrix-td--pasted' : '',
                        ...(effectiveCanWriteInventory ? cellSelectionClasses(rowIndex, 0) : []),
                      ].filter(Boolean).join(' ')}
                      title={invError ?? undefined}
                      onMouseDown={effectiveCanWriteInventory ? (event) => handleCellMouseDown(event, rowIndex, 0) : undefined}
                      onMouseEnter={effectiveCanWriteInventory ? () => handleCellMouseEnter(rowIndex, 0) : undefined}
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
                          onCopy={handleCellCopy}
                          onPaste={(event) => handleCellPaste(event, rowIndex, { kind: 'inventory' })}
                          onKeyDown={(event) => handleCellKeyDown(event, rowIndex, 0)}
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
                        const colIndex = (effectiveCanWriteInventory ? 1 : 0) + weekIndex
                        return (
                          <td
                            key={week.key}
                            className={[
                              'inventory-matrix-td inventory-matrix-td--cell',
                              cellError ? 'inventory-matrix-td--error' : '',
                              pastedCells.has(cellKey) ? 'inventory-matrix-td--pasted' : '',
                              ...(effectiveCanWriteTransit ? cellSelectionClasses(rowIndex, colIndex) : []),
                            ].filter(Boolean).join(' ')}
                            title={cellError ?? (delay?.delayDays ? `已设延迟 +${delay.delayDays} 天，可入仓日 ${delay.availableDate}` : undefined)}
                            onMouseDown={effectiveCanWriteTransit ? (event) => handleCellMouseDown(event, rowIndex, colIndex) : undefined}
                            onMouseEnter={effectiveCanWriteTransit ? () => handleCellMouseEnter(rowIndex, colIndex) : undefined}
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
                                  onCopy={handleCellCopy}
                                  onPaste={(event) => handleCellPaste(event, rowIndex, { kind: 'transit', weekIndex })}
                                  onKeyDown={(event) => handleCellKeyDown(event, rowIndex, colIndex)}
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

            {canEditAny ? (
              <tr className="inventory-matrix-add-row">
                <th scope="row" className="inventory-matrix-td inventory-matrix-td--warehouse inventory-matrix-td--add-row">
                  <button
                    ref={addTriggerRef}
                    type="button"
                    className="inventory-matrix-add-trigger"
                    aria-label="选择星双耀大仓添加新行"
                    aria-controls={addPopoverId}
                    aria-expanded={addDropdownOpen}
                    aria-haspopup="listbox"
                    disabled={saving || adoptingId !== null}
                    onClick={() => setAddDropdownOpen((open) => !open)}
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span>{allAddableWarehouses.length > 0 ? '选择星双耀大仓…' : '全部星双耀大仓已添加'}</span>
                    {allAddableWarehouses.length > 0 ? <ChevronDown size={13} aria-hidden="true" /> : null}
                  </button>
                </th>
                {effectiveCanReadInventory ? (
                  <td className="inventory-matrix-td inventory-matrix-td--placeholder">—</td>
                ) : null}
                {effectiveCanReadTransit ? (
                  <>
                    {draft.weeks.map((week) => (
                      <td key={week.key} className="inventory-matrix-td inventory-matrix-td--placeholder">—</td>
                    ))}
                    <td className="inventory-matrix-td inventory-matrix-td--placeholder">—</td>
                  </>
                ) : null}
              </tr>
            ) : null}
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

      <FloatingPopover
        anchorRef={addTriggerRef}
        className="inventory-matrix-dropdown"
        exclusiveGroup="inventory-matrix-inline"
        id={addPopoverId}
        label="选择星双耀港口大仓"
        open={addDropdownOpen}
        placement="bottom-start"
        role="dialog"
        width="auto"
        onClose={() => { if (!adoptingId) { setAddDropdownOpen(false); setWarehouseQuery('') } }}
      >
        <div className="inventory-matrix-dropdown__content">
          <div className="inventory-matrix-dropdown__hint">
            从 Folio 实时拉取星双耀港口大仓
          </div>
          {allAddableWarehouses.length > 6 ? (
            <input
              type="search"
              className="inventory-matrix-dropdown__search"
              aria-label="筛选星双耀港口大仓"
              placeholder="输入仓库名或编号筛选"
              value={warehouseQuery}
              onChange={(event) => setWarehouseQuery(event.target.value)}
            />
          ) : null}
          {filteredAddableWarehouses.length === 0 ? (
            <div className="inventory-matrix-dropdown__empty">
              {allAddableWarehouses.length === 0
                ? 'Folio 中全部星双耀港口大仓均已加入当前产品矩阵。'
                : '没有匹配的星双耀港口大仓。'}
            </div>
          ) : (
            <ul className="inventory-matrix-dropdown__list" role="listbox" aria-label="可选星双耀港口大仓">
              {filteredAddableWarehouses.map((candidate) => {
                const key = candidate.warehouseId ?? candidate.folioRecordId ?? candidate.name
                const busy = adoptingId !== null && adoptingId === candidate.folioRecordId
                return (
                  <li key={key}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={false}
                      className="inventory-matrix-dropdown__option"
                      disabled={adoptingId !== null}
                      onClick={() => void addWarehouseCandidate(candidate)}
                    >
                      <span className="inventory-matrix-dropdown__option-main">
                        <strong>{candidate.name}</strong>
                        <small>
                          {candidate.code}
                          {candidate.region && candidate.region !== '未分区' ? ` · ${candidate.region}` : ''}
                        </small>
                      </span>
                      {!candidate.adopted ? (
                        <Badge value={busy ? '接入中…' : 'Folio 新增'} />
                      ) : null}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </FloatingPopover>

      <FloatingPopover
        anchorRef={editAnchorRef}
        className="inventory-matrix-dropdown"
        exclusiveGroup="inventory-matrix-inline"
        id={editPopoverId}
        label={editingRow ? `编辑 ${editingRow.warehouseName}` : '编辑仓库行'}
        open={Boolean(editingRow)}
        placement="bottom-start"
        role="dialog"
        width="auto"
        onClose={() => { if (!adoptingId) setEditingRowId(null) }}
      >
        {editingRow ? (
          <div className="inventory-matrix-dropdown__content">
            <div className="inventory-matrix-dropdown__hint">
              编辑行：{editingRow.warehouseName}
            </div>
            {allAddableWarehouses.length > 0 ? (
              <>
                <div className="inventory-matrix-dropdown__section-title">更换为其他星双耀港口大仓</div>
                <ul className="inventory-matrix-dropdown__list" aria-label="可更换的星双耀港口大仓">
                  {allAddableWarehouses.map((candidate) => {
                    const key = candidate.warehouseId ?? candidate.folioRecordId ?? candidate.name
                    return (
                      <li key={key}>
                        <button
                          type="button"
                          className="inventory-matrix-dropdown__option"
                          disabled={adoptingId !== null}
                          onClick={() => void replaceWarehouseRow(editingRow.warehouseId, candidate)}
                        >
                          <span className="inventory-matrix-dropdown__option-main">
                            <strong>{candidate.name}</strong>
                            <small>{candidate.code}</small>
                          </span>
                          {!candidate.adopted ? <Badge value="Folio 新增" /> : null}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </>
            ) : null}
            <div className="inventory-matrix-dropdown__divider" />
            <button
              type="button"
              className="inventory-matrix-dropdown__danger-action"
              disabled={draft.rows.length <= 1 || saving || adoptingId !== null}
              onClick={() => removeWarehouseRow(editingRow.warehouseId)}
            >
              <Trash2 size={13} aria-hidden="true" />
              <span>{draft.rows.length <= 1 ? '至少保留一个仓库' : '移出当前矩阵'}</span>
            </button>
          </div>
        ) : null}
      </FloatingPopover>

      {confirmDialog}
    </Stack>
  )
}
