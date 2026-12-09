import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react'
import { ChevronDown, ChevronLeft, Lock, Pencil, Plus, RotateCcw, Save, Trash2, Undo2 } from 'lucide-react'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { FloatingPopover } from '@trada/ui/floating'
import { ScrollArea } from '@trada/ui/scrollArea'
import { useUnsavedChangesGuard } from '@trada/ui/sessionGuard'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { Button, PageActions, SearchField } from '../../components/Primitives'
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
import type { XsyWarehouseCandidate } from './inventoryMatrixModel'
import {
  PLAN_HISTORY_STEP_MONTHS,
  applyPlanClipboardPaste,
  buildVisiblePlanMonths,
  clearPlanSelectionCells,
  computeAutoPlanMonthCount,
  computePlanMatrixTotals,
  convertPlanDraftUnit,
  countHistoryMonthsAvailable,
  createPlanCellDraftFromInput,
  createPlanDraftFromProduct,
  extractChangedMonthsForSave,
  groupPlanMonthsByYear,
  isMultiPlanCellRange,
  normalizePlanCellRange,
  resolvePlanCellDraft,
  serializePlanDraftForCompare,
  serializePlanSelectionToTsv,
  trimTrailingZeros,
  type CustomerPlanMatrixPayload,
  type PlanCellCoord,
  type PlanMatrixRowDraft,
  type PlanProductDraft,
  type PlanQuantityUnit,
} from './customerPlanMatrixModel'
import './inventoryMatrix.css'
import './customerPlanMatrix.css'

export function CustomerPlanMatrixWorkspace({
  customerId,
  canEdit = false,
  onSaved,
}: {
  customerId: string
  canEdit?: boolean
  onSaved: () => Promise<void>
}) {
  const readonlyPreview = isReadOnlyPreviewActive()
  const [payload, setPayload] = useState<CustomerPlanMatrixPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [selectedProductId, setSelectedProductId] = useState('')
  const [unit, setUnit] = useState<PlanQuantityUnit>('ton')
  const [draft, setDraft] = useState<PlanProductDraft | null>(null)
  const [baselineHash, setBaselineHash] = useState('')
  const [undoSnapshot, setUndoSnapshot] = useState<PlanProductDraft | null>(null)
  const [pastedCells, setPastedCells] = useState<Set<string>>(() => new Set())
  const [saving, setSaving] = useState(false)
  const [historyMonthsCount, setHistoryMonthsCount] = useState(0)

  // Add warehouse dropdown
  const [addDropdownOpen, setAddDropdownOpen] = useState(false)
  const [warehouseQuery, setWarehouseQuery] = useState('')
  const [adoptingId, setAdoptingId] = useState<string | null>(null)
  const addTriggerRef = useRef<HTMLButtonElement | null>(null)
  const addPopoverId = useId()

  // Warehouse manage popover
  const [warehouseManageOpen, setWarehouseManageOpen] = useState(false)
  const warehouseManageTriggerRef = useRef<HTMLButtonElement | null>(null)
  const warehouseManagePopoverId = useId()

  // Rectangular cell selection
  const [selectionAnchor, setSelectionAnchor] = useState<PlanCellCoord | null>(null)
  const [selectionFocus, setSelectionFocus] = useState<PlanCellCoord | null>(null)
  const [isSelecting, setIsSelecting] = useState(false)

  const { confirm, confirmDialog } = useConfirmDialog()
  const inputRefs = useRef<Map<string, HTMLInputElement>>(new Map())
  const requestSeq = useRef(0)
  const tableHostRef = useRef<HTMLDivElement | null>(null)
  const [tableContainerWidth, setTableContainerWidth] = useState(0)
  const unitRef = useRef<PlanQuantityUnit>(unit)
  useEffect(() => {
    unitRef.current = unit
  }, [unit])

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

  const effectiveCanWrite = !readonlyPreview && canEdit && (payload?.permissions?.canWritePlans ?? true)

  const selectionRange = useMemo(
    () => (selectionAnchor && selectionFocus ? normalizePlanCellRange(selectionAnchor, selectionFocus) : null),
    [selectionAnchor, selectionFocus],
  )
  const hasMultiSelection = isMultiPlanCellRange(selectionRange)

  useEffect(() => {
    if (!isSelecting) return
    const stopSelecting = () => setIsSelecting(false)
    window.addEventListener('mouseup', stopSelecting)
    return () => window.removeEventListener('mouseup', stopSelecting)
  }, [isSelecting])

  const resetTransientState = useCallback(() => {
    setUndoSnapshot(null)
    setPastedCells(new Set())
    setSelectionAnchor(null)
    setSelectionFocus(null)
    setIsSelecting(false)
    setAddDropdownOpen(false)
    setWarehouseManageOpen(false)
    setWarehouseQuery('')
  }, [])

  const applyLoadedPayload = useCallback(
    (next: CustomerPlanMatrixPayload, preferredProductId?: string) => {
      setPayload(next)
      const products = Array.isArray(next.products) ? next.products : []
      const target = products.find((item) => item.productId === preferredProductId) ?? products[0] ?? null
      if (target) {
        const nextDraft = createPlanDraftFromProduct(target, unitRef.current)
        setSelectedProductId(target.productId)
        setDraft(nextDraft)
        setBaselineHash(serializePlanDraftForCompare(nextDraft, unitRef.current, next.currentMonth))
        resetTransientState()
      } else {
        setSelectedProductId('')
        setDraft(null)
        setBaselineHash('')
        resetTransientState()
      }
    },
    [resetTransientState],
  )

  const loadMatrix = useCallback(
    async (preferredProductId?: string) => {
      if (!customerId) return
      const seq = ++requestSeq.current
      const endpointKey = `/api/customer-plan-matrix?customerId=${encodeURIComponent(customerId)}`
      const cached = payload?.customer?.id === customerId
        ? null
        : readCachedStokaEndpoint<CustomerPlanMatrixPayload>(readActiveStokaAuthUserId(), endpointKey)
      if (cached) {
        applyLoadedPayload(cached.data, preferredProductId)
        setLoading(false)
      } else {
        setLoading((prev) => (payload?.customer?.id === customerId ? prev : true))
      }
      setLoadError('')
      try {
        const next = await requestJson<CustomerPlanMatrixPayload>(endpointKey)
        if (seq !== requestSeq.current) return
        writeCachedStokaEndpoint(readActiveStokaAuthUserId(), endpointKey, next)
        applyLoadedPayload(next, preferredProductId)
      } catch (error) {
        if (seq !== requestSeq.current) return
        setLoadError(requestErrorMessage(error, '加载客户计划矩阵失败，请重试'))
      } finally {
        if (seq === requestSeq.current) setLoading(false)
      }
    },
    [applyLoadedPayload, customerId, payload?.customer?.id],
  )

  useEffect(() => {
    setHistoryMonthsCount(0)
    void loadMatrix()
    // Reload whenever customerId changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId])

  const currentMonth = payload?.currentMonth ?? new Date().toISOString().slice(0, 7)

  const isDirty = useMemo(() => {
    if (!draft) return false
    return serializePlanDraftForCompare(draft, unit, currentMonth) !== baselineHash
  }, [baselineHash, currentMonth, draft, unit])

  useUnsavedChangesGuard(isDirty)

  useAutoDataSync(
    async (change) => {
      if (isDirty || saving) return
      if (
        change?.reason === 'customer-plan-matrix'
        || change?.reason === 'plan-amplification'
        || change?.reason === 'planning-products'
      ) {
        await loadMatrix(selectedProductId)
      }
    },
    { enabled: !loading && Boolean(customerId) },
  )

  const activeProduct = useMemo(
    () => payload?.products?.find((p) => p.productId === selectedProductId) ?? null,
    [payload, selectedProductId],
  )

  const autoMonthCount = useMemo(
    () => computeAutoPlanMonthCount(tableContainerWidth),
    [tableContainerWidth],
  )
  const availableHistoryMonths = useMemo(
    () => countHistoryMonthsAvailable(currentMonth, draft?.earliestHistoryMonth),
    [currentMonth, draft?.earliestHistoryMonth],
  )
  const clampedHistoryMonthsCount = Math.min(historyMonthsCount, availableHistoryMonths)
  const hasEarlierHistory = clampedHistoryMonthsCount < availableHistoryMonths
  const visibleMonths = useMemo(
    () => (
      draft
        ? buildVisiblePlanMonths(draft.months, draft.rows, autoMonthCount, currentMonth, clampedHistoryMonthsCount)
        : []
    ),
    [draft, autoMonthCount, currentMonth, clampedHistoryMonthsCount],
  )
  const yearGroups = useMemo(() => groupPlanMonthsByYear(visibleMonths), [visibleMonths])
  const spansMultipleYears = yearGroups.length > 1

  const totals = useMemo(
    () => (draft ? computePlanMatrixTotals(draft, visibleMonths, unit) : null),
    [draft, visibleMonths, unit],
  )

  const cellErrors = useMemo(() => {
    const errors = new Map<string, string>()
    if (!draft) return errors
    for (const row of draft.rows) {
      for (const month of visibleMonths) {
        if (month.key < currentMonth || draft.lockedMonths[month.key]) continue
        const resolved = resolvePlanCellDraft(row.cellsByMonth[month.key], unit, draft.boxWeightKg, draft.packageUnit)
        if (!resolved.ok) {
          errors.set(`${row.warehouseId}::${month.key}`, resolved.error)
        }
      }
    }
    return errors
  }, [currentMonth, draft, visibleMonths, unit])

  const scrollMatrixToLeft = useCallback(() => {
    const scrollEl = tableHostRef.current?.querySelector('.inventory-matrix-scroll') as HTMLElement | null
    if (!scrollEl) return
    if (typeof scrollEl.scrollTo === 'function') {
      scrollEl.scrollTo({ left: 0, behavior: 'smooth' })
    } else {
      scrollEl.scrollLeft = 0
    }
  }, [])

  function expandHistoryMonths() {
    if (!hasEarlierHistory) return
    const nextCount = Math.min(availableHistoryMonths, clampedHistoryMonthsCount + PLAN_HISTORY_STEP_MONTHS)
    setHistoryMonthsCount(nextCount)
    requestAnimationFrame(() => {
      scrollMatrixToLeft()
    })
  }

  function collapseHistoryMonths() {
    if (clampedHistoryMonthsCount === 0) return
    setHistoryMonthsCount(0)
    requestAnimationFrame(() => {
      scrollMatrixToLeft()
    })
  }

  function switchUnit(nextUnit: PlanQuantityUnit) {
    if (nextUnit === unit) return
    if (draft) {
      const converted = convertPlanDraftUnit(draft, unit, nextUnit)
      setDraft(converted)
      if (undoSnapshot) {
        setUndoSnapshot(convertPlanDraftUnit(undoSnapshot, unit, nextUnit))
      }
    }
    setUnit(nextUnit)
  }

  async function selectProduct(productId: string) {
    if (!payload || productId === selectedProductId) return
    if (isDirty) {
      const ok = await confirm({
        title: '切换产品确认',
        message: '当前产品存在未保存的客户计划修改，切换后将放弃这些修改。',
        confirmLabel: '放弃修改并切换',
        confirmVariant: 'danger',
      })
      if (!ok) return
    }
    const target = payload.products.find((p) => p.productId === productId)
    if (!target) return
    const nextDraft = createPlanDraftFromProduct(target, unit)
    setSelectedProductId(productId)
    setDraft(nextDraft)
    setBaselineHash(serializePlanDraftForCompare(nextDraft, unit, currentMonth))
    setHistoryMonthsCount(0)
    resetTransientState()
  }

  function resetDraft() {
    if (!activeProduct) return
    const nextDraft = createPlanDraftFromProduct(activeProduct, unit)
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

  function updateCellValue(warehouseId: string, monthKey: string, value: string) {
    setDraft((current) => {
      if (!current || monthKey < currentMonth || current.lockedMonths[monthKey]) return current
      const futureVisibleMonths = visibleMonths.filter((m) => m.key >= currentMonth)
      const nextMonths = current.months.length < futureVisibleMonths.length ? futureVisibleMonths : current.months
      const nextCell = createPlanCellDraftFromInput(value, unit, current.boxWeightKg, current.packageUnit)
      return {
        ...current,
        months: nextMonths,
        rows: current.rows.map((row) =>
          row.warehouseId === warehouseId
            ? { ...row, cellsByMonth: { ...row.cellsByMonth, [monthKey]: nextCell } }
            : row,
        ),
      }
    })
    setPastedCells((prev) => {
      const key = `${warehouseId}::${monthKey}`
      if (!prev.has(key)) return prev
      const next = new Set(prev)
      next.delete(key)
      return next
    })
  }

  function handleCellPaste(
    event: ClipboardEvent<HTMLInputElement>,
    rowIndex: number,
    monthIndex: number,
  ) {
    if (!draft || !effectiveCanWrite) return
    const text = event.clipboardData.getData('text/plain')
    if (!text) return
    const isMultiCell = text.includes('\t') || text.includes('\n') || text.includes('\r')
    if (!isMultiCell && !hasMultiSelection) return

    event.preventDefault()
    setUndoSnapshot(draft)
    const result = applyPlanClipboardPaste({
      draft: { ...draft, months: visibleMonths },
      clipboardText: text,
      startRowIndex: rowIndex,
      startMonthIndex: monthIndex,
      unit,
      selectionRange: hasMultiSelection ? selectionRange : null,
      currentMonth,
    })
    setDraft({
      ...result.nextDraft,
      months: result.nextDraft.months.filter((m) => m.key >= currentMonth),
    })
    setPastedCells(new Set(result.pastedCellKeys))

    const parts = [`已粘贴覆盖 ${result.appliedRows} 行 × ${result.appliedCols} 列`]
    if (result.expandedMonths > 0) parts.push(`自动向后顺延 ${result.expandedMonths} 个月`)
    if (result.skippedLockedCells > 0) parts.push(`跳过 ${result.skippedLockedCells} 处只读锁定月份单元格`)
    if (result.overflowRows > 0) parts.push(`超出当前仓库行数 ${result.overflowRows} 行未写入`)
    if (result.invalidCells.length > 0) {
      parts.push(`发现 ${result.invalidCells.length} 处数值不符合${unit === 'ton' ? '整箱折算' : '整数箱'}校验（如「${result.invalidCells[0].rawValue}」）`)
    }
    dispatchToast(`${parts.join('；')}。`, result.invalidCells.length > 0 ? 'error' : 'info')
  }

  function focusCellByCoord(rowIndex: number, colIndex: number) {
    const month = visibleMonths[colIndex]
    if (!month) return
    const target = inputRefs.current.get(`${rowIndex}::${month.key}`)
    if (target) {
      target.focus()
      target.select()
    }
  }

  function handleCellMouseDown(event: MouseEvent, rowIndex: number, colIndex: number) {
    if (!effectiveCanWrite || saving) return
    const coord: PlanCellCoord = { row: rowIndex, col: colIndex }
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
    const tsv = serializePlanSelectionToTsv({ ...draft, months: visibleMonths }, selectionRange)
    event.clipboardData.setData('text/plain', tsv)
  }

  function handleCellKeyDown(event: KeyboardEvent<HTMLInputElement>, rowIndex: number, colIndex: number) {
    if (!draft) return
    const maxRow = draft.rows.length - 1
    const maxCol = visibleMonths.length - 1

    if ((event.key === 'Delete' || event.key === 'Backspace') && hasMultiSelection && selectionRange) {
      event.preventDefault()
      setUndoSnapshot(draft)
      const cleared = clearPlanSelectionCells({ ...draft, months: visibleMonths }, selectionRange, currentMonth)
      setDraft({
        ...cleared,
        months: draft.months,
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
    const caretAtEnd =
      (input.selectionStart ?? input.value.length) === input.value.length
      && (input.selectionEnd ?? input.value.length) === input.value.length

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
        const targetFocus: PlanCellCoord = {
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
      const adopted = await postJson<{ warehouse: XsyWarehouseCandidate }>(
        '/api/customer-plan-matrix/warehouses/adopt',
        { folioRecordId: candidate.folioRecordId },
      )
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
    const nextRow: PlanMatrixRowDraft = {
      warehouseId: resolved.warehouseId,
      warehouseCode: resolved.warehouseCode,
      warehouseName: resolved.warehouseName,
      portName: resolved.portName,
      cellsByMonth: {},
    }
    setDraft((current) => {
      if (!current || current.rows.some((row) => row.warehouseId === resolved.warehouseId)) return current
      return { ...current, rows: [...current.rows, nextRow] }
    })
    setAddDropdownOpen(false)
    setWarehouseQuery('')
    dispatchToast(`已添加「${resolved.warehouseName}」。`, 'info')
  }

  async function handleSave() {
    if (!draft || !payload || !activeProduct || saving) return
    if (cellErrors.size > 0) {
      const firstError = cellErrors.values().next().value
      dispatchToast(`保存前请修正表格中的 ${cellErrors.size} 处问题：${firstError}`, 'error')
      return
    }
    const changedMonths = extractChangedMonthsForSave(draft, activeProduct, visibleMonths, unit, currentMonth)
    if (changedMonths.length === 0) {
      dispatchToast('当前没有需要保存的自然月计划改动。', 'info')
      return
    }
    const changedMonthSet = new Set(changedMonths)

    setSaving(true)
    try {
      const cells: Array<{ warehouseId: string; month: string; boxQty: number }> = []
      for (const row of draft.rows) {
        for (const month of visibleMonths) {
          if (!changedMonthSet.has(month.key)) continue
          const resolved = resolvePlanCellDraft(row.cellsByMonth[month.key], unit, draft.boxWeightKg, draft.packageUnit)
          if (!resolved.ok) {
            dispatchToast(`${row.warehouseName} ${month.key}：${resolved.error}`, 'error')
            setSaving(false)
            return
          }
          if (resolved.boxQty > 0) {
            cells.push({
              warehouseId: row.warehouseId,
              month: month.key,
              boxQty: resolved.boxQty,
            })
          }
        }
      }

      const result = await requestJson<{
        calculation?: { calculationRunId?: string }
      }>(
        `/api/customer-plan-matrix/customers/${encodeURIComponent(payload.customer.id)}/products/${encodeURIComponent(draft.productId)}`,
        {
          method: 'PUT',
          body: JSON.stringify({
            expectedVersion: draft.matrixVersion,
            months: changedMonths,
            cells,
          }),
        },
      )
      if (result.calculation?.calculationRunId) {
        notifyDataChanged(result.calculation.calculationRunId, 'customer-plan-matrix')
      }
      await Promise.all([loadMatrix(draft.productId), onSaved()])
      dispatchToast(`已保存「${payload.customer.customerName} · ${draft.productName}」自然月计划并刷新供需预测。`, 'info')
    } catch (error) {
      // Keep the user's draft intact on 409 conflict or any validation error
      dispatchToast(requestErrorMessage(error, '保存客户计划失败，请核对后重试'), 'error')
    } finally {
      setSaving(false)
    }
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
      [item.name, item.code, item.portName, item.region, item.groupName ?? '']
        .join(' ')
        .toLocaleLowerCase('zh-CN')
        .includes(keyword),
    )
  }, [allAddableWarehouses, warehouseQuery])

  if (loading && !payload) {
    return <LoadingState message="正在加载客户计划矩阵…" />
  }
  if (loadError && !payload) {
    return (
      <ErrorState
        title="客户计划矩阵加载失败"
        message={loadError}
        action={<Button onClick={() => void loadMatrix()}>重试</Button>}
      />
    )
  }
  if (!payload || !Array.isArray(payload.products) || payload.products.length === 0 || !draft || !activeProduct) {
    return (
      <EmptyState
        title="该客户暂无可录入的绑定产品"
        message="请先在往来集团 / 客户管理中为该客户绑定参与计划的产品，并确认产品已配置单箱重量。"
      />
    )
  }

  const hasAddableWarehouses = allAddableWarehouses.length > 0
  const headerRowSpan = spansMultipleYears ? 2 : 1
  const unitLabel = unit === 'ton' ? '吨' : draft.packageUnit
  const lockedMonthEntries = Object.entries(draft.lockedMonths)

  const historyExpandTitle = availableHistoryMonths === 0
    ? '暂无更早历史计划'
    : hasEarlierHistory
      ? `向左展开前 ${Math.min(PLAN_HISTORY_STEP_MONTHS, availableHistoryMonths - clampedHistoryMonthsCount)} 个历史月（只读）`
      : `已展示全部历史月份（最早 ${draft.earliestHistoryMonth}）`

  function renderWarehouseHeader() {
    return (
      <div className="inventory-matrix-th-warehouse">
        <div className="inventory-matrix-th-warehouse__top">
          <span>港口大仓</span>
          {effectiveCanWrite ? (
            <button
              ref={warehouseManageTriggerRef}
              type="button"
              className={warehouseManageOpen ? 'inventory-matrix-th-edit-btn inventory-matrix-th-edit-btn--active' : 'inventory-matrix-th-edit-btn'}
              aria-label="编辑计划仓库"
              aria-controls={warehouseManagePopoverId}
              aria-expanded={warehouseManageOpen}
              aria-haspopup="dialog"
              disabled={saving}
              title="管理当前矩阵仓库行"
              onClick={() => setWarehouseManageOpen((open) => !open)}
            >
              <Pencil size={13} aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <small className="inventory-matrix-th-warehouse__sub">
          单位：{unitLabel}
        </small>
        <div className="plan-matrix-history-controls">
          <button
            type="button"
            className="plan-matrix-history-btn"
            disabled={!hasEarlierHistory || saving}
            title={historyExpandTitle}
            aria-label="向左展开历史月"
            onClick={expandHistoryMonths}
          >
            <ChevronLeft size={12} aria-hidden="true" />
            <span>历史月</span>
          </button>
          {clampedHistoryMonthsCount > 0 ? (
            <button
              type="button"
              className="plan-matrix-history-btn plan-matrix-history-btn--reset"
              disabled={saving}
              title="收起历史月份，回到本月"
              onClick={collapseHistoryMonths}
            >
              回到本月
            </button>
          ) : null}
        </div>
      </div>
    )
  }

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
    <section className="inventory-matrix-workspace" aria-label="客户计划自然月录入工作区">
      <aside className="inventory-matrix-sidebar" aria-label="客户绑定产品">
        <div className="inventory-matrix-sidebar__title">客户产品</div>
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
                type="button"
                role="tab"
                aria-selected={active}
                className={active ? 'inventory-matrix-product-tab inventory-matrix-product-tab--active' : 'inventory-matrix-product-tab'}
                onClick={() => void selectProduct(product.productId)}
              >
                <span className="plan-matrix-product-tab__inner">
                  <span className="inventory-matrix-product-tab__name">{product.productName}</span>
                  <span className="plan-matrix-product-tab__spec">
                    {trimTrailingZeros(product.boxWeightKg)} kg/{product.packageUnit || '箱'}
                  </span>
                </span>
              </button>
            )
          })}
        </ScrollArea>
      </aside>

      <div className="inventory-matrix-main">
        <div className="inventory-matrix-toolbar">
          <div className="inventory-matrix-toolbar__left">
            <div className="plan-matrix-toolbar-meta">
              <span className="plan-matrix-spec-chip">
                规格：{trimTrailingZeros(draft.boxWeightKg)} kg/{draft.packageUnit}
              </span>
              <span className="plan-matrix-lock-note">
                <Lock size={12} aria-hidden="true" />
                <span>按自然月录入，历史过期月份已锁定</span>
              </span>
            </div>

            {isDirty ? (
              <span className="inventory-matrix-save-status inventory-matrix-save-status--dirty" role="status">
                <span className="inventory-matrix-status-dot" aria-hidden="true" />
                <span>未保存</span>
              </span>
            ) : null}
          </div>

          <PageActions>
            <div className="plan-matrix-unit-switch" role="radiogroup" aria-label="计划录入单位切换">
              <button
                type="button"
                role="radio"
                aria-checked={unit === 'ton'}
                className={unit === 'ton' ? 'plan-matrix-unit-switch__btn plan-matrix-unit-switch__btn--active' : 'plan-matrix-unit-switch__btn'}
                disabled={saving}
                onClick={() => switchUnit('ton')}
              >
                吨
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={unit === 'box'}
                className={unit === 'box' ? 'plan-matrix-unit-switch__btn plan-matrix-unit-switch__btn--active' : 'plan-matrix-unit-switch__btn'}
                disabled={saving}
                onClick={() => switchUnit('box')}
              >
                {draft.packageUnit}
              </button>
            </div>

            {effectiveCanWrite ? (
              <>
                {undoSnapshot ? (
                  <Button icon={<Undo2 size={15} />} disabled={saving} onClick={undoLastPaste}>
                    撤销粘贴
                  </Button>
                ) : null}
                <Button icon={<RotateCcw size={15} />} disabled={!isDirty || saving} onClick={resetDraft}>
                  还原
                </Button>
                <Button variant="primary" icon={<Save size={15} />} disabled={!isDirty || saving} loading={saving} onClick={() => void handleSave()}>
                  保存计划
                </Button>
              </>
            ) : null}
          </PageActions>
        </div>

        <div className="inventory-matrix-kpis" aria-label="客户计划矩阵合计">
          <div className="inventory-matrix-kpi">
            <span className="inventory-matrix-kpi__label">矩阵计划合计（吨）</span>
            <strong className="inventory-matrix-kpi__value" data-testid="plan-matrix-kpi-ton">
              {totals?.grandTonTotal ?? '0'}
              <small>吨</small>
            </strong>
          </div>
          <div className="inventory-matrix-kpi">
            <span className="inventory-matrix-kpi__label">矩阵计划合计（{draft.packageUnit}）</span>
            <strong className="inventory-matrix-kpi__value" data-testid="plan-matrix-kpi-box">
              {(totals?.grandBoxTotal ?? 0).toLocaleString('zh-CN')}
              <small>{draft.packageUnit}</small>
            </strong>
          </div>
        </div>

        {activeProduct.nonMonthlyPlanCount > 0 ? (
          <div className="plan-matrix-non-monthly-notice" role="status">
            当前产品另有 {activeProduct.nonMonthlyPlanCount} 条非整自然月历史计划（矩阵保存不会覆盖它们，可在「计划分析」中查看）。
          </div>
        ) : null}

        {lockedMonthEntries.length > 0 ? (
          <div className="plan-matrix-non-monthly-notice" role="status">
            {lockedMonthEntries.map(([monthKey, info]) => `${monthKey}（${info.reason === 'multiple_plans' ? '含多条独立计划' : '含停用/非库存仓分摊'}）`).join('、')} 已锁定为只读，以保护原有共享放大比例与完整仓库分摊。
          </div>
        ) : null}

        <div ref={tableHostRef} className="inventory-matrix-table-host">
          <TableSystem.MatrixTable
            ariaLabel={`${payload.customer.customerName} ${draft.productName} 自然月计划矩阵`}
            tableClassName={[
              'inventory-matrix-table',
              isSelecting && hasMultiSelection ? 'inventory-matrix-table--selecting' : '',
            ].filter(Boolean).join(' ')}
            wrapClassName="inventory-matrix-scroll"
          >
            <thead>
              {spansMultipleYears ? (
                <tr className="inventory-matrix-year-row">
                  <th className="inventory-matrix-th inventory-matrix-th--warehouse" data-col-divider="strong" rowSpan={headerRowSpan}>
                    {renderWarehouseHeader()}
                  </th>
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
                  <th className="inventory-matrix-th inventory-matrix-th--num inventory-matrix-th--summary" rowSpan={headerRowSpan}>
                    小计（{unitLabel}）
                  </th>
                </tr>
              ) : null}
              <tr>
                {!spansMultipleYears ? (
                  <th className="inventory-matrix-th inventory-matrix-th--warehouse" data-col-divider="strong">
                    {renderWarehouseHeader()}
                  </th>
                ) : null}

                {visibleMonths.map((month, idx) => {
                  const isCurrent = month.key === currentMonth
                  const isHistorical = month.key < currentMonth
                  const lockInfo = draft.lockedMonths[month.key]
                  const isYearEnd = spansMultipleYears && idx < visibleMonths.length - 1 && month.year !== visibleMonths[idx + 1].year
                  const isLastMonth = idx === visibleMonths.length - 1
                  return (
                    <th
                      key={month.key}
                      data-month-key={month.key}
                      data-historical={isHistorical ? 'true' : 'false'}
                      data-col-divider={isYearEnd || isLastMonth ? 'strong' : undefined}
                      className={[
                        'inventory-matrix-th inventory-matrix-th--week plan-matrix-th-month',
                        isCurrent ? 'inventory-matrix-th--current-week' : '',
                        isHistorical ? 'plan-matrix-th-month--historical' : '',
                      ].filter(Boolean).join(' ')}
                      title={
                        isHistorical
                          ? `${month.startDate} 至 ${month.endDate}（历史月份只读）`
                          : lockInfo
                            ? lockInfo.message
                            : `${month.startDate} 至 ${month.endDate}`
                      }
                    >
                      <span className="plan-matrix-month-label">
                        {month.month}月{lockInfo ? ' · 只读' : ''}
                      </span>
                      <small className="plan-matrix-month-sub">
                        {isCurrent ? '本月' : isHistorical ? `${month.year} 历史` : `${month.year}`}
                      </small>
                    </th>
                  )
                })}

                {!spansMultipleYears ? (
                  <th className="inventory-matrix-th inventory-matrix-th--num inventory-matrix-th--summary">
                    小计（{unitLabel}）
                  </th>
                ) : null}
              </tr>
            </thead>

            <tbody>
              {draft.rows.map((row, rowIndex) => {
                const rowSummary = unit === 'ton'
                  ? (totals?.rowTonTotals[row.warehouseId] ?? '0')
                  : (totals?.rowBoxTotals[row.warehouseId] ?? 0).toLocaleString('zh-CN')
                return (
                  <tr key={row.warehouseId} className="inventory-matrix-row">
                    <th scope="row" className="inventory-matrix-td inventory-matrix-td--warehouse" data-col-divider="strong">
                      <div className="inventory-matrix-warehouse-cell">
                        <span className="inventory-matrix-warehouse-name" title={row.warehouseName}>
                          {row.warehouseName}
                        </span>
                      </div>
                    </th>

                    {visibleMonths.map((month, monthIndex) => {
                      const cellKey = `${row.warehouseId}::${month.key}`
                      const isHistorical = month.key < currentMonth
                      const lockInfo = draft.lockedMonths[month.key]
                      const cellError = cellErrors.get(cellKey)
                      const value = row.cellsByMonth[month.key]?.rawText ?? ''
                      const cellEditable = effectiveCanWrite && !isHistorical && !lockInfo
                      const isYearEnd = spansMultipleYears && monthIndex < visibleMonths.length - 1 && month.year !== visibleMonths[monthIndex + 1].year
                      const isLastMonth = monthIndex === visibleMonths.length - 1
                      return (
                        <td
                          key={month.key}
                          data-month-key={month.key}
                          data-historical={isHistorical ? 'true' : 'false'}
                          data-col-divider={isYearEnd || isLastMonth ? 'strong' : undefined}
                          className={[
                            'inventory-matrix-td inventory-matrix-td--cell',
                            isHistorical ? 'plan-matrix-td--historical' : '',
                            cellError ? 'inventory-matrix-td--error' : '',
                            pastedCells.has(cellKey) ? 'inventory-matrix-td--pasted trada-cell-wash' : '',
                            ...(cellEditable ? cellSelectionClasses(rowIndex, monthIndex) : []),
                          ].filter(Boolean).join(' ')}
                          title={
                            cellError
                              ?? (isHistorical ? `${row.warehouseName} · ${month.key}（历史月份只读，${unitLabel}）` : lockInfo?.message)
                              ?? `${row.warehouseName} · ${month.key}（${unitLabel}）`
                          }
                          onMouseDown={cellEditable ? (event) => handleCellMouseDown(event, rowIndex, monthIndex) : undefined}
                          onMouseEnter={cellEditable ? () => handleCellMouseEnter(rowIndex, monthIndex) : undefined}
                        >
                          {cellEditable ? (
                            <input
                              ref={(el) => {
                                const key = `${rowIndex}::${month.key}`
                                if (el) inputRefs.current.set(key, el)
                                else inputRefs.current.delete(key)
                              }}
                              aria-label={`${row.warehouseName} ${month.key} 计划（${unitLabel}）`}
                              className="inventory-matrix-input"
                              type="text"
                              size={1}
                              inputMode={unit === 'box' ? 'numeric' : 'decimal'}
                              value={value}
                              disabled={saving}
                              onChange={(event) => updateCellValue(row.warehouseId, month.key, event.target.value)}
                              onCopy={handleCellCopy}
                              onPaste={(event) => handleCellPaste(event, rowIndex, monthIndex)}
                              onKeyDown={(event) => handleCellKeyDown(event, rowIndex, monthIndex)}
                            />
                          ) : (
                            <span className="inventory-matrix-readonly">{value || '—'}</span>
                          )}
                        </td>
                      )
                    })}

                    <td className="inventory-matrix-td inventory-matrix-td--summary">
                      {rowSummary}
                    </td>
                  </tr>
                )
              })}

              {effectiveCanWrite ? (
                <tr className="inventory-matrix-add-row">
                  <th scope="row" className="inventory-matrix-td inventory-matrix-td--warehouse inventory-matrix-td--add-row" data-col-divider="strong">
                    <button
                      ref={addTriggerRef}
                      type="button"
                      className={hasAddableWarehouses ? 'inventory-matrix-add-trigger' : 'inventory-matrix-add-trigger inventory-matrix-add-trigger--exhausted'}
                      aria-label={hasAddableWarehouses ? '新增港口大仓' : '全部仓库已添加'}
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
                  {visibleMonths.map((month, idx) => {
                    const isHistorical = month.key < currentMonth
                    const isYearEnd = spansMultipleYears && idx < visibleMonths.length - 1 && month.year !== visibleMonths[idx + 1].year
                    const isLastMonth = idx === visibleMonths.length - 1
                    return (
                      <td
                        key={month.key}
                        data-col-divider={isYearEnd || isLastMonth ? 'strong' : undefined}
                        className={[
                          'inventory-matrix-td inventory-matrix-td--placeholder',
                          isHistorical ? 'plan-matrix-td--historical' : '',
                        ].filter(Boolean).join(' ')}
                      >
                        —
                      </td>
                    )
                  })}
                  <td className="inventory-matrix-td inventory-matrix-td--placeholder">—</td>
                </tr>
              ) : null}
            </tbody>

            <tfoot>
              <tr className="inventory-matrix-total-row">
                <th scope="row" className="inventory-matrix-td inventory-matrix-td--warehouse" data-col-divider="strong">
                  合计（{unitLabel}）
                </th>
                {visibleMonths.map((month, idx) => {
                  const isHistorical = month.key < currentMonth
                  const isYearEnd = spansMultipleYears && idx < visibleMonths.length - 1 && month.year !== visibleMonths[idx + 1].year
                  const isLastMonth = idx === visibleMonths.length - 1
                  const colTotal = unit === 'ton'
                    ? (totals?.monthTonTotals[month.key] ?? '0')
                    : (totals?.monthBoxTotals[month.key] ?? 0).toLocaleString('zh-CN')
                  return (
                    <td
                      key={month.key}
                      data-col-divider={isYearEnd || isLastMonth ? 'strong' : undefined}
                      className={[
                        'inventory-matrix-td inventory-matrix-td--total-num',
                        isHistorical ? 'plan-matrix-td--historical' : '',
                      ].filter(Boolean).join(' ')}
                    >
                      {colTotal}
                    </td>
                  )
                })}
                <td className="inventory-matrix-td inventory-matrix-td--grand-transit" data-testid="plan-matrix-grand-total">
                  {unit === 'ton'
                    ? (totals?.grandTonTotal ?? '0')
                    : (totals?.grandBoxTotal ?? 0).toLocaleString('zh-CN')}
                </td>
              </tr>
            </tfoot>
          </TableSystem.MatrixTable>
        </div>
      </div>

      <FloatingPopover
        anchorRef={addTriggerRef}
        className="inventory-matrix-dropdown"
        exclusiveGroup="customer-plan-matrix-inline"
        id={addPopoverId}
        label="新增港口大仓"
        mobileSheet
        open={addDropdownOpen && hasAddableWarehouses}
        placement="bottom-start"
        role="dialog"
        width="auto"
        onClose={() => { if (!adoptingId) { setAddDropdownOpen(false); setWarehouseQuery('') } }}
      >
        <div className="inventory-matrix-dropdown__content">
          <div className="inventory-matrix-dropdown__hint">
            新增计划港口大仓（仅库存仓）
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
                          {candidate.groupName ? ` · ${candidate.groupName}` : ''}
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
        exclusiveGroup="customer-plan-matrix-inline"
        id={warehouseManagePopoverId}
        label={`管理 ${draft.productName} 计划仓库`}
        mobileSheet
        open={warehouseManageOpen}
        placement="bottom-start"
        role="dialog"
        width="auto"
        onClose={() => setWarehouseManageOpen(false)}
      >
        <div className="inventory-matrix-dropdown__content inventory-matrix-manage">
          <div className="inventory-matrix-dropdown__hint">
            当前已选仓库（{draft.rows.length}）
          </div>
          <ul className="inventory-matrix-dropdown__list" aria-label="当前已选计划仓库">
            {draft.rows.map((row) => (
              <li key={row.warehouseId} className="inventory-matrix-manage__row">
                <span className="inventory-matrix-manage__row-name">{row.warehouseName}</span>
                <button
                  type="button"
                  className="inventory-matrix-manage__remove-btn"
                  aria-label={`移出 ${row.warehouseName}`}
                  disabled={draft.rows.length <= 1 || saving}
                  title={draft.rows.length <= 1 ? '至少保留一个仓库' : `移出 ${row.warehouseName}`}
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
