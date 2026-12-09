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
import { ChevronDown, Clock, GripVertical, Pencil, Plus, RotateCcw, Save, Trash2, Undo2 } from 'lucide-react'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { FloatingPopover } from '@trada/ui/floating'
import { ScrollArea } from '@trada/ui/scrollArea'
import { useUnsavedChangesGuard } from '@trada/ui/sessionGuard'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { replaceSearchParams } from '@trada/shared/navigationState'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import {
  Button,
  ChoiceSelectControl,
  DateInput,
  PageActions,
  SearchField,
} from '../../components/Primitives'
import { Badge } from '../../components/Badge'
import { TableSystem } from '../../components/TableSystem'
import { dispatchToast } from '../../components/toastEvents'
import { notifyDataChanged, postJson, requestErrorMessage, requestJson } from '../../api/client'
import { useAutoDataSync } from '../../hooks/useAutoDataSync'
import {
  readActiveStokaAuthUserId,
  readCachedStokaEndpoint,
  writeCachedStokaEndpoint,
} from '../../sessionDataCache'
import {
  applyClipboardPaste,
  buildVisibleWeeks,
  clearSelectionCells,
  computeAutoWeekCount,
  computeMatrixTotals,
  createDraftFromProduct,
  formatTotalMillis,
  getIsoWeekFromDate,
  groupWeeksByYear,
  isMultiCellRange,
  isValidNonNegativeTon,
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

const ALL_WAREHOUSE_GROUPS_SCOPE = '__all__'
const XSY_WAREHOUSE_GROUP_FALLBACK = '__xsy__'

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

  // Warehouse column header edit popover (manage product-warehouse group & remove rows)
  const [warehouseManageOpen, setWarehouseManageOpen] = useState(false)
  const warehouseManageTriggerRef = useRef<HTMLButtonElement | null>(null)
  const warehouseManagePopoverId = useId()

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
  const productTabRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const requestSeq = useRef(0)
  const tableHostRef = useRef<HTMLDivElement | null>(null)
  const [tableContainerWidth, setTableContainerWidth] = useState(0)

  useEffect(() => {
    if (!selectedProductId) return
    const tab = productTabRefs.current.get(selectedProductId)
    tab?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
  }, [selectedProductId])

  const hasDraft = Boolean(draft)
  useEffect(() => {
    const el = tableHostRef.current
    if (!el) return
    const measure = () => {
      const nextWidth = Math.round(el.clientWidth)
      setTableContainerWidth((prev) => (prev === nextWidth ? prev : nextWidth))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasDraft])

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
    setWarehouseManageOpen(false)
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
      warehouseGroups: Array.isArray(next?.warehouseGroups) ? next.warehouseGroups : [],
      xsyGroupId: next?.xsyGroupId ?? null,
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
    const authUserId = readActiveStokaAuthUserId()
    const cached = !payload ? readCachedStokaEndpoint<InventoryMatrixPayload>(authUserId, '/api/inventory-matrix') : null
    if (cached) {
      applyLoadedPayload(cached.data, preferredProductId ?? selectedProductId)
      setLoading(false)
    } else {
      setLoading((prev) => (payload ? prev : true))
    }
    setLoadError('')
    try {
      const next = await requestJson<InventoryMatrixPayload>('/api/inventory-matrix')
      if (seq !== requestSeq.current) return
      writeCachedStokaEndpoint(readActiveStokaAuthUserId(), '/api/inventory-matrix', next)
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

  useUnsavedChangesGuard(isDirty)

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

  const todayStr = payload?.today ?? new Date().toISOString().slice(0, 10)
  const currentIsoWeek = useMemo(() => getIsoWeekFromDate(todayStr), [todayStr])
  const autoWeekCount = useMemo(
    () => computeAutoWeekCount(tableContainerWidth, {
      hasInventoryCol: effectiveCanReadInventory,
      hasTransitCol: effectiveCanReadTransit,
    }),
    [tableContainerWidth, effectiveCanReadInventory, effectiveCanReadTransit],
  )
  const visibleWeeks = useMemo(
    () => (draft ? buildVisibleWeeks(draft.weeks, draft.rows, autoWeekCount, todayStr) : []),
    [draft, autoWeekCount, todayStr],
  )
  const yearGroups = useMemo(() => groupWeeksByYear(visibleWeeks), [visibleWeeks])
  const spansMultipleYears = yearGroups.length > 1
  const totals = useMemo(() => (draft ? computeMatrixTotals(draft, visibleWeeks) : null), [draft, visibleWeeks])

  const warehouseGroups = useMemo(() => payload?.warehouseGroups ?? [], [payload])
  const activeWarehouseGroupName = useMemo(() => {
    if (!draft) return '全部非客户仓库'
    if (draft.warehouseGroupId === ALL_WAREHOUSE_GROUPS_SCOPE) return '全部非客户仓库'
    const matched = warehouseGroups.find((g) => g.id === draft.warehouseGroupId)
    if (matched) return matched.name
    if (draft.warehouseGroupId === XSY_WAREHOUSE_GROUP_FALLBACK) return '星双耀集团'
    return activeProduct?.warehouseGroupName || '全部非客户仓库'
  }, [activeProduct, draft, warehouseGroups])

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
        for (const week of visibleWeeks) {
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
  }, [draft, effectiveCanWriteInventory, effectiveCanWriteTransit, visibleWeeks])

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
    replaceSearchParams({ productId })
  }

  function resetDraft() {
    if (!payload || !activeProduct) return
    const nextDraft = createDraftFromProduct(activeProduct, payload.today)
    setDraft(nextDraft)
    resetTransientState()
  }

  function undoLastPaste() {
    if (!undoSnapshot) return
    setDraft(undoSnapshot)
    setUndoSnapshot(null)
    setPastedCells(new Set())
    dispatchToast('已撤销上次批量粘贴/清空操作。', 'info')
  }

  function updateRowInventory(warehouseId: string, value: string) {
    setDraft((current) => {
      if (!current) return current
      const nextInventoryDate = !inventoryDateManualRef.current ? todayStr : current.inventoryDate
      const nextTransitDate = !transitDateManualRef.current ? nextInventoryDate : current.transitDate
      return {
        ...current,
        inventoryDate: nextInventoryDate,
        transitDate: nextTransitDate,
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
      const nextWeeks = current.weeks.length < visibleWeeks.length ? visibleWeeks : current.weeks
      return {
        ...current,
        transitDate: nextTransitDate,
        weeks: nextWeeks,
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
      draft: { ...draft, weeks: visibleWeeks },
      clipboardText: text,
      startRowIndex: rowIndex,
      startColumn: column,
      canWriteInventory: effectiveCanWriteInventory,
      canWriteShipments: effectiveCanWriteTransit,
      selectionRange: hasMultiSelection ? selectionRange : null,
    })

    const nextInventoryDate = result.touchedInventory && !inventoryDateManualRef.current
      ? todayStr
      : result.nextDraft.inventoryDate
    const nextTransitDate = (result.touchedTransit || result.touchedInventory) && !transitDateManualRef.current
      ? nextInventoryDate
      : result.nextDraft.transitDate

    setDraft({
      ...result.nextDraft,
      inventoryDate: nextInventoryDate,
      transitDate: nextTransitDate,
    })
    setPastedCells(new Set(result.pastedCellKeys))

    const parts = [`已粘贴覆盖 ${result.appliedRows} 行 × ${result.appliedCols} 列`]
    if (result.expandedWeeks > 0) parts.push(`自动向后顺延 ${result.expandedWeeks} 周`)
    if (result.overflowRows > 0) parts.push(`超出当前仓库行数 ${result.overflowRows} 行未写入`)
    if (result.invalidCells.length > 0) {
      parts.push(`发现 ${result.invalidCells.length} 处非数字内容（如「${result.invalidCells[0].rawValue}」）`)
    }
    dispatchToast(`${parts.join('；')}。`, result.invalidCells.length > 0 ? 'error' : 'info')
  }

  function totalEditableCols(): number {
    if (!draft) return 0
    return (effectiveCanWriteInventory ? 1 : 0) + (effectiveCanWriteTransit ? visibleWeeks.length : 0)
  }

  function colKeyFromColIndex(colIndex: number): string | null {
    if (!draft) return null
    if (effectiveCanWriteInventory && colIndex === 0) return 'inventory'
    if (effectiveCanWriteTransit) {
      const weekIndex = effectiveCanWriteInventory ? colIndex - 1 : colIndex
      return visibleWeeks[weekIndex]?.key ?? null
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
    const tsv = serializeSelectionToTsv({ ...draft, weeks: visibleWeeks }, selectionRange, effectiveCanWriteInventory)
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
        draft: { ...draft, weeks: visibleWeeks },
        range: selectionRange,
        canWriteInventory: effectiveCanWriteInventory,
        canWriteShipments: effectiveCanWriteTransit,
      })
      const nextInventoryDate = cleared.touchedInventory && !inventoryDateManualRef.current
        ? todayStr
        : cleared.nextDraft.inventoryDate
      const nextTransitDate = (cleared.touchedTransit || cleared.touchedInventory) && !transitDateManualRef.current
        ? nextInventoryDate
        : cleared.nextDraft.transitDate
      setDraft({
        ...cleared.nextDraft,
        inventoryDate: nextInventoryDate,
        transitDate: nextTransitDate,
      })
      dispatchToast('已清空所选区域数值，可直接粘贴或点「撤销粘贴」恢复。', 'info')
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
    const input = event.currentTarget
    const caretAtStart = (input.selectionStart ?? 0) === 0 && (input.selectionEnd ?? 0) === 0
    const caretAtEnd = (input.selectionStart ?? input.value.length) === input.value.length && (input.selectionEnd ?? input.value.length) === input.value.length
    if (event.key === 'Enter' || event.key === 'ArrowDown') {
      if (rowIndex < maxRow) { nextRow = rowIndex + 1; moved = true }
    } else if (event.key === 'ArrowUp') {
      if (rowIndex > 0) { nextRow = rowIndex - 1; moved = true }
    } else if (event.key === 'Tab') {
      if (event.shiftKey) {
        if (colIndex > 0) { nextCol = colIndex - 1; moved = true }
        else if (rowIndex > 0) { nextRow = rowIndex - 1; nextCol = maxCol; moved = true }
      } else {
        if (colIndex < maxCol) { nextCol = colIndex + 1; moved = true }
        else if (rowIndex < maxRow) { nextRow = rowIndex + 1; nextCol = 0; moved = true }
      }
    } else if (event.key === 'ArrowRight' && (event.shiftKey || caretAtEnd)) {
      if (colIndex < maxCol) { nextCol = colIndex + 1; moved = true }
    } else if (event.key === 'ArrowLeft' && (event.shiftKey || caretAtStart)) {
      if (colIndex > 0) { nextCol = colIndex - 1; moved = true }
    }

    if (moved) {
      event.preventDefault()
      if (event.shiftKey && event.key !== 'Tab') {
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
      dispatchToast(requestErrorMessage(error, '接入 Folio 仓库失败'), 'error')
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

  async function handleSave() {
    if (!draft || !payload || saving) return
    if (cellErrors.size > 0) {
      const firstError = cellErrors.values().next().value
      dispatchToast(`保存前请修正表格中的 ${cellErrors.size} 处问题：${firstError}`, 'error')
      return
    }
    if (effectiveCanWriteInventory && !draft.inventoryDate) {
      dispatchToast('请填写库存日期', 'error')
      return
    }
    if (effectiveCanWriteTransit && !draft.transitDate) {
      dispatchToast('请填写船期更新日期', 'error')
      return
    }

    setSaving(true)
    try {
      const body: Record<string, unknown> = {
        expectedSnapshotId: payload.snapshot?.id ?? null,
        warehouseGroupId: draft.warehouseGroupId,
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
        body.weeks = visibleWeeks.map((week) => ({ year: week.year, week: week.week }))
        const transitCells: Array<{ warehouseId: string; year: number; week: number; quantityTon: string }> = []
        for (const row of draft.rows) {
          for (const week of visibleWeeks) {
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

  const scopedAvailableWarehouses = useMemo(() => {
    if (!payload || !draft) return []
    const scope = draft.warehouseGroupId
    if (!scope || scope === ALL_WAREHOUSE_GROUPS_SCOPE) {
      return payload.availableWarehouses
    }
    if (scope === XSY_WAREHOUSE_GROUP_FALLBACK) {
      return payload.availableWarehouses.filter((item) => item.isXsy !== false)
    }
    return payload.availableWarehouses.filter((item) =>
      item.groupId === scope || (payload.xsyGroupId && scope === payload.xsyGroupId && item.isXsy),
    )
  }, [draft, payload])

  const allAddableWarehouses = useMemo(() => {
    if (!draft) return []
    const existingIds = new Set(draft.rows.map((row) => row.warehouseId))
    return scopedAvailableWarehouses.filter((item) => !(item.warehouseId && existingIds.has(item.warehouseId)))
  }, [draft, scopedAvailableWarehouses])

  const filteredAddableWarehouses = useMemo(() => {
    const keyword = warehouseQuery.trim().toLocaleLowerCase('zh-CN')
    if (!keyword) return allAddableWarehouses
    return allAddableWarehouses.filter((item) =>
      [item.name, item.code, item.portName, item.region, item.groupName ?? ''].join(' ').toLocaleLowerCase('zh-CN').includes(keyword),
    )
  }, [allAddableWarehouses, warehouseQuery])

  if (loading && !payload) {
    return <LoadingState message="正在加载库存与船期…" />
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

  const hasAddableWarehouses = allAddableWarehouses.length > 0
  const headerRowSpan = effectiveCanReadTransit ? (spansMultipleYears ? 3 : 2) : 1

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
    <section className="inventory-matrix-workspace" aria-label="库存与船期工作区">
      <aside className="inventory-matrix-sidebar" aria-label="计划产品">
        <div className="inventory-matrix-sidebar__title">计划产品</div>
        <ScrollArea
          className="inventory-matrix-product-scroll"
          viewportClassName="inventory-matrix-product-list"
          viewportProps={{ role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': '选择产品' }}
        >
          {payload.products.map((product) => {
            const active = product.productId === selectedProductId
            return (
              <button
                key={product.productId}
                ref={(el) => {
                  if (el) productTabRefs.current.set(product.productId, el)
                  else productTabRefs.current.delete(product.productId)
                }}
                type="button"
                role="tab"
                aria-selected={active}
                className={active ? 'inventory-matrix-product-tab inventory-matrix-product-tab--active' : 'inventory-matrix-product-tab'}
                onClick={() => void selectProduct(product.productId)}
              >
                <span className="inventory-matrix-product-tab__name">{product.productName}</span>
              </button>
            )
          })}
        </ScrollArea>
      </aside>

      <div className="inventory-matrix-main">
        <div className="inventory-matrix-toolbar">
          <div className="inventory-matrix-toolbar__left">
            <div className="inventory-matrix-dates">
              {effectiveCanReadInventory ? (
                <label className="inventory-matrix-date-input">
                  <span className="inventory-matrix-date-input__label">库存日期</span>
                  <DateInput
                    ariaLabel="库存日期"
                    value={draft.inventoryDate}
                    disabled={!effectiveCanWriteInventory || saving}
                    onChange={(inventoryDate) => {
                      inventoryDateManualRef.current = true
                      transitDateManualRef.current = true
                      setDraft((current) => (current ? { ...current, inventoryDate, transitDate: inventoryDate } : current))
                    }}
                  />
                </label>
              ) : null}
              {effectiveCanReadTransit ? (
                <label className="inventory-matrix-date-input">
                  <span className="inventory-matrix-date-input__label">船期更新日期</span>
                  <DateInput
                    ariaLabel="船期更新日期"
                    value={draft.transitDate}
                    disabled={!effectiveCanWriteTransit || saving}
                    onChange={(transitDate) => {
                      transitDateManualRef.current = true
                      setDraft((current) => (current ? { ...current, transitDate } : current))
                    }}
                  />
                </label>
              ) : null}
            </div>

            <div className="inventory-matrix-header__status">
              {isDirty ? (
                <span className="inventory-matrix-save-status inventory-matrix-save-status--dirty" role="status">
                  <span className="inventory-matrix-status-dot" aria-hidden="true" />
                  <span>未保存</span>
                </span>
              ) : (
                <span className="inventory-matrix-save-status inventory-matrix-save-status--saved">
                  <Clock size={13} aria-hidden="true" />
                  <span>最近保存</span>
                  <time className="inventory-matrix-save-status__time">{formatSavedAt(payload.snapshot?.confirmedAt)}</time>
                </span>
              )}
            </div>
          </div>

          {canEditAny ? (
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
                保存
              </Button>
            </PageActions>
          ) : null}
        </div>

        {(effectiveCanReadInventory || effectiveCanReadTransit) ? (
          <div className="inventory-matrix-kpis" aria-label="库存与在途合计">
            {effectiveCanReadInventory ? (
              <div className="inventory-matrix-kpi">
                <span className="inventory-matrix-kpi__label">当前库存合计</span>
                <strong className="inventory-matrix-kpi__value" data-testid="matrix-kpi-inventory">
                  {formatTotalMillis(totals?.inventoryMillis ?? 0)}
                  <small>吨</small>
                </strong>
              </div>
            ) : null}
            {effectiveCanReadTransit ? (
              <div className="inventory-matrix-kpi">
                <span className="inventory-matrix-kpi__label">在途总数</span>
                <strong className="inventory-matrix-kpi__value" data-testid="matrix-kpi-transit">
                  {formatTotalMillis(totals?.grandTransitMillis ?? 0)}
                  <small>吨</small>
                </strong>
              </div>
            ) : null}
          </div>
        ) : null}

        <div ref={tableHostRef} className="inventory-matrix-table-host">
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
                <th className="inventory-matrix-th inventory-matrix-th--warehouse" data-col-divider="strong" rowSpan={headerRowSpan}>
                  <div className="inventory-matrix-th-warehouse">
                    <div className="inventory-matrix-th-warehouse__top">
                      <span>仓库</span>
                      {canEditAny ? (
                        <button
                          ref={warehouseManageTriggerRef}
                          type="button"
                          className={warehouseManageOpen ? 'inventory-matrix-th-edit-btn inventory-matrix-th-edit-btn--active' : 'inventory-matrix-th-edit-btn'}
                          aria-label="编辑仓库"
                          aria-controls={warehouseManagePopoverId}
                          aria-expanded={warehouseManageOpen}
                          aria-haspopup="dialog"
                          disabled={saving}
                          title="管理当前产品关联仓库与移出仓库"
                          onClick={() => setWarehouseManageOpen((open) => !open)}
                        >
                          <Pencil size={13} aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>
                    <small className="inventory-matrix-th-warehouse__sub">
                      {activeWarehouseGroupName}
                    </small>
                  </div>
                </th>
                {effectiveCanReadInventory ? (
                  <th
                    className="inventory-matrix-th inventory-matrix-th--num"
                    data-col-divider={effectiveCanReadTransit ? 'strong' : undefined}
                    rowSpan={headerRowSpan}
                  >
                    当前库存
                  </th>
                ) : null}
                {effectiveCanReadTransit ? (
                  <>
                    <th
                      className="inventory-matrix-th inventory-matrix-th--transit-group"
                      data-col-divider="strong"
                      colSpan={visibleWeeks.length}
                    >
                      未来在途
                    </th>
                    <th className="inventory-matrix-th inventory-matrix-th--num inventory-matrix-th--summary" rowSpan={headerRowSpan}>
                      在途小计
                    </th>
                  </>
                ) : null}
              </tr>
              {effectiveCanReadTransit && spansMultipleYears ? (
                <tr className="inventory-matrix-year-row">
                  {yearGroups.map((group) => (
                    <th
                      key={group.year}
                      colSpan={group.count}
                      className="inventory-matrix-th inventory-matrix-th--year"
                      data-col-divider="strong"
                    >
                      {group.year}年
                    </th>
                  ))}
                </tr>
              ) : null}
              {effectiveCanReadTransit ? (
                <tr>
                  {visibleWeeks.map((week, idx) => {
                    const isCurrentWeek = week.year === currentIsoWeek.year && week.week === currentIsoWeek.week
                    const isYearEnd = spansMultipleYears && idx < visibleWeeks.length - 1 && week.year !== visibleWeeks[idx + 1].year
                    const isLastWeek = idx === visibleWeeks.length - 1
                    return (
                      <th
                        key={week.key}
                        className={[
                          'inventory-matrix-th inventory-matrix-th--week',
                          isCurrentWeek ? 'inventory-matrix-th--current-week' : '',
                        ].filter(Boolean).join(' ')}
                        data-col-divider={isYearEnd || isLastWeek ? 'strong' : undefined}
                        title={`${week.year} 年第 ${week.week} 周（周日 ${week.availableDate} 可入仓）`}
                      >
                        <span className="inventory-matrix-week-num">W{week.week}</span>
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
                    <th scope="row" className="inventory-matrix-td inventory-matrix-td--warehouse" data-col-divider="strong">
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
                        <span className="inventory-matrix-warehouse-name" title={row.warehouseName}>{row.warehouseName}</span>
                      </div>
                    </th>

                    {effectiveCanReadInventory ? (
                      <td
                        className={[
                          'inventory-matrix-td inventory-matrix-td--cell',
                          invError ? 'inventory-matrix-td--error' : '',
                          pastedCells.has(`${row.warehouseId}::inventory`) ? 'inventory-matrix-td--pasted trada-cell-wash' : '',
                          ...(effectiveCanWriteInventory ? cellSelectionClasses(rowIndex, 0) : []),
                        ].filter(Boolean).join(' ')}
                        data-col-divider={effectiveCanReadTransit ? 'strong' : undefined}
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
                            size={1}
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
                        {visibleWeeks.map((week, weekIndex) => {
                          const cellKey = `${row.warehouseId}::${week.key}`
                          const cellError = cellErrors.get(cellKey)
                          const delay = row.delayByWeek[week.key]
                          const value = row.transitByWeek[week.key] ?? ''
                          const colIndex = (effectiveCanWriteInventory ? 1 : 0) + weekIndex
                          const isYearEnd = spansMultipleYears && weekIndex < visibleWeeks.length - 1 && week.year !== visibleWeeks[weekIndex + 1].year
                          const isLastWeek = weekIndex === visibleWeeks.length - 1
                          return (
                            <td
                              key={week.key}
                              className={[
                                'inventory-matrix-td inventory-matrix-td--cell',
                                cellError ? 'inventory-matrix-td--error' : '',
                                pastedCells.has(cellKey) ? 'inventory-matrix-td--pasted trada-cell-wash' : '',
                                ...(effectiveCanWriteTransit ? cellSelectionClasses(rowIndex, colIndex) : []),
                              ].filter(Boolean).join(' ')}
                              data-col-divider={isYearEnd || isLastWeek ? 'strong' : undefined}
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
                                    size={1}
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
                  <th scope="row" className="inventory-matrix-td inventory-matrix-td--warehouse inventory-matrix-td--add-row" data-col-divider="strong">
                    <button
                      ref={addTriggerRef}
                      type="button"
                      className={hasAddableWarehouses ? 'inventory-matrix-add-trigger' : 'inventory-matrix-add-trigger inventory-matrix-add-trigger--exhausted'}
                      aria-label={hasAddableWarehouses ? '新增仓库' : '全部仓库已添加'}
                      aria-controls={addPopoverId}
                      aria-expanded={addDropdownOpen}
                      aria-haspopup="listbox"
                      disabled={saving || adoptingId !== null || !hasAddableWarehouses}
                      onClick={() => { if (hasAddableWarehouses) setAddDropdownOpen((open) => !open) }}
                    >
                      {hasAddableWarehouses ? <Plus size={14} aria-hidden="true" /> : null}
                      <span>{hasAddableWarehouses ? '新增仓库' : '全部仓库已添加'}</span>
                      {hasAddableWarehouses ? <ChevronDown size={13} aria-hidden="true" /> : null}
                    </button>
                  </th>
                  {effectiveCanReadInventory ? (
                    <td
                      className="inventory-matrix-td inventory-matrix-td--placeholder"
                      data-col-divider={effectiveCanReadTransit ? 'strong' : undefined}
                    >
                      —
                    </td>
                  ) : null}
                  {effectiveCanReadTransit ? (
                    <>
                      {visibleWeeks.map((week, weekIndex) => {
                        const isYearEnd = spansMultipleYears && weekIndex < visibleWeeks.length - 1 && week.year !== visibleWeeks[weekIndex + 1].year
                        const isLastWeek = weekIndex === visibleWeeks.length - 1
                        return (
                          <td
                            key={week.key}
                            className="inventory-matrix-td inventory-matrix-td--placeholder"
                            data-col-divider={isYearEnd || isLastWeek ? 'strong' : undefined}
                          >
                            —
                          </td>
                        )
                      })}
                      <td className="inventory-matrix-td inventory-matrix-td--placeholder">—</td>
                    </>
                  ) : null}
                </tr>
              ) : null}
            </tbody>

            <tfoot>
              <tr className="inventory-matrix-total-row">
                <th scope="row" className="inventory-matrix-td inventory-matrix-td--warehouse" data-col-divider="strong">
                  合计
                </th>
                {effectiveCanReadInventory ? (
                  <td
                    className="inventory-matrix-td inventory-matrix-td--total-num"
                    data-col-divider={effectiveCanReadTransit ? 'strong' : undefined}
                    data-testid="matrix-inventory-total"
                  >
                    {formatTotalMillis(totals?.inventoryMillis ?? 0)}
                  </td>
                ) : null}
                {effectiveCanReadTransit ? (
                  <>
                    {visibleWeeks.map((week, weekIndex) => {
                      const isYearEnd = spansMultipleYears && weekIndex < visibleWeeks.length - 1 && week.year !== visibleWeeks[weekIndex + 1].year
                      const isLastWeek = weekIndex === visibleWeeks.length - 1
                      return (
                        <td
                          key={week.key}
                          className="inventory-matrix-td inventory-matrix-td--total-num"
                          data-col-divider={isYearEnd || isLastWeek ? 'strong' : undefined}
                        >
                          {formatTotalMillis(totals?.weekTotalsMillis[week.key] ?? 0)}
                        </td>
                      )
                    })}
                    <td className="inventory-matrix-td inventory-matrix-td--grand-transit" data-testid="matrix-transit-total">
                      {formatTotalMillis(totals?.grandTransitMillis ?? 0)}
                    </td>
                  </>
                ) : null}
              </tr>
            </tfoot>
          </TableSystem.MatrixTable>
        </div>
      </div>

      <FloatingPopover
        anchorRef={addTriggerRef}
        className="inventory-matrix-dropdown"
        exclusiveGroup="inventory-matrix-inline"
        id={addPopoverId}
        label="新增仓库"
        mobileSheet
        open={addDropdownOpen && hasAddableWarehouses}
        placement="bottom-start"
        role="dialog"
        width="auto"
        onClose={() => { if (!adoptingId) { setAddDropdownOpen(false); setWarehouseQuery('') } }}
      >
        <div className="inventory-matrix-dropdown__content">
          <div className="inventory-matrix-dropdown__hint">
            新增仓库 · {activeWarehouseGroupName}
          </div>
          {allAddableWarehouses.length > 6 ? (
            <SearchField
              ariaLabel="筛选可选仓库"
              placeholder="输入仓库名或编号筛选"
              value={warehouseQuery}
              onValueChange={setWarehouseQuery}
            />
          ) : null}
          {filteredAddableWarehouses.length === 0 ? (
            <div className="inventory-matrix-dropdown__empty">
              没有匹配的可选仓库。
            </div>
          ) : (
            <ul className="inventory-matrix-dropdown__list" role="listbox" aria-label="可选仓库">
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
                          {draft.warehouseGroupId === ALL_WAREHOUSE_GROUPS_SCOPE && candidate.groupName ? ` · ${candidate.groupName}` : ''}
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
        anchorRef={warehouseManageTriggerRef}
        className="inventory-matrix-dropdown"
        exclusiveGroup="inventory-matrix-inline"
        id={warehouseManagePopoverId}
        label={`编辑 ${activeProduct.productName} 仓库`}
        mobileSheet
        open={warehouseManageOpen}
        placement="bottom-start"
        role="dialog"
        width="auto"
        onClose={() => { if (!adoptingId) setWarehouseManageOpen(false) }}
      >
        <div className="inventory-matrix-dropdown__content inventory-matrix-manage">
          <div className="inventory-matrix-dropdown__hint">
            编辑仓库 · {activeProduct.productName}
          </div>

          <div className="inventory-matrix-manage__scope">
            <span>关联仓库来源</span>
            <ChoiceSelectControl
              ariaLabel="关联仓库来源"
              label="关联仓库来源"
              disabled={saving}
              showEmptyOption={false}
              allowMultiSelect={false}
              sortOptions={false}
              selectedValues={[draft.warehouseGroupId]}
              options={[
                ...warehouseGroups.map((group) => ({ value: group.id, label: group.name })),
                ...(!warehouseGroups.some((g) => g.id === draft.warehouseGroupId) && draft.warehouseGroupId !== ALL_WAREHOUSE_GROUPS_SCOPE
                  ? [{ value: draft.warehouseGroupId, label: activeWarehouseGroupName }]
                  : []),
                { value: ALL_WAREHOUSE_GROUPS_SCOPE, label: '全部非客户仓库' },
              ]}
              onSelectedValuesChange={(values) => {
                const warehouseGroupId = values[0] ?? ALL_WAREHOUSE_GROUPS_SCOPE
                setDraft((current) => (current ? { ...current, warehouseGroupId } : current))
              }}
            />
          </div>

          <div className="inventory-matrix-dropdown__divider" />

          <div className="inventory-matrix-dropdown__section-title">
            当前已选仓库（{draft.rows.length}）
          </div>
          <ul className="inventory-matrix-dropdown__list" aria-label="当前已选仓库">
            {draft.rows.map((row) => (
              <li key={row.warehouseId} className="inventory-matrix-manage__row">
                <span className="inventory-matrix-manage__row-name">{row.warehouseName}</span>
                <button
                  type="button"
                  className="inventory-matrix-manage__remove-btn"
                  aria-label={`移出 ${row.warehouseName}`}
                  disabled={draft.rows.length <= 1 || saving}
                  title={draft.rows.length <= 1 ? '至少保留一个仓库' : `从${activeProduct.productName}移出${row.warehouseName}`}
                  onClick={() => removeWarehouseRow(row.warehouseId)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>移出</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </FloatingPopover>

      {confirmDialog}
    </section>
  )
}
