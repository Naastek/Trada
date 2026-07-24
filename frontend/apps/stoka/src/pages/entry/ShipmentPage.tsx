import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { BellRing, Download, Edit3, PackageCheck, Plus, RotateCcw, Save, Settings2, Trash2, Upload } from 'lucide-react'
import { ShipmentRow, AppData } from '../../types'
import { deleteJson, downloadXlsx, patchJson, postJson, requestJson } from '../../api/client'
import { dateOnly, displayDate, todayLocalDate, numberInputText, ton, parameterInputText, parameterLabel, valueText, compactDateTime, productName, formatWarehouseName, warehouseName, warehousePortName, activeProducts, activeWarehouses, includeSelectedById, n } from '../../utils/format'
import {
  Button,
  CollapsiblePanel,
  DataTable,
  DateInput,
  Field,
  FormActions,
  FormGrid,
  Message,
  Modal,
  Page,
  PageActions,
  Panel,
  SelectField,
  SearchField,
  Stack,
  TableControlSummary,
  TableFilterChip,
  TableFilterSelect,
  TextAction,
  type DataTableColumn,
  type DataTableRowClickMeta,
} from '../../components/Primitives'
import { ShipmentImportWorkspace, type ShipmentImportPreview } from './ShipmentImportWorkspace'
import { ShipmentImportMappingSettings } from './ShipmentImportMappingSettings'
import { filterAndSortShipmentRows, ShipmentSortField, ShipmentTableFilters, ShipmentTableSort } from '../../shipmentTable'
import { createTableSortChips, moveTableSort, nextTableSort, removeTableSort, sameTableSortStack, tableSortLabelFromColumns } from '../../tableControls'
import { pruneSelection, toggleAllSelection, toggleSelection } from '../../demandBulkSelection'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { InlineBanner } from '../../components/InlineBanner'
import { MilestoneBar, MilestoneHeader } from '../../components/ShipmentMilestones'
import { ShipmentSummaryStrip, type ShipmentSummaryStripItem } from '../../components/ShipmentSummaryStrip'
import { TableLegend } from '../../components/TableLegend'
import { useFloatingLayerPosition } from '../../components/floatingLayer'
import { parseNumeric12Scale3Text, parseSupplyCycleDayText } from '../../businessInputValidation'

function ShipmentDayField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        aria-label={label}
        inputMode="numeric"
        max={365}
        min={0}
        step={1}
        type="number"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <small className="field__description">0–365 的整数</small>
    </label>
  )
}

function ShipmentQuantityField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        aria-label={label}
        inputMode="decimal"
        max={999999999.999}
        min={0.001}
        required
        step={0.001}
        type="number"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <small className="field__description">最多 9 位整数、3 位小数</small>
    </label>
  )
}

const SHIPMENT_TIMING_PARAMETER_KEYS = [
  'arrival_delay_days',
  'customs_inspection_days',
  'customs_days',
  'ciq_days',
  'port_to_warehouse_days',
] as const

function ShipmentTimingDefaultsModal({
  canManageParameters,
  data,
  onClose,
  open,
  reload,
}: {
  canManageParameters: boolean
  data: AppData
  onClose: () => void
  open: boolean
  reload: () => Promise<void>
}) {
  const parameters = useMemo(
    () => SHIPMENT_TIMING_PARAMETER_KEYS
      .map((key) => data.parameters.find((row) => row.key === key))
      .filter((row): row is NonNullable<typeof row> => Boolean(row)),
    [data.parameters],
  )
  const [values, setValues] = useState<Record<string, string>>({})
  const [message, setMessage] = useState('')
  const [savingKey, setSavingKey] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setValues(Object.fromEntries(parameters.map((row) => [row.key, valueText(row.value_json)])))
    setMessage('')
  }, [open, parameters])

  async function saveParameter(key: string) {
    const row = parameters.find((parameter) => parameter.key === key)
    if (!row) return
    const parsed = parseSupplyCycleDayText(values[key] ?? '')
    if (!parsed.ok) {
      setValues((current) => ({ ...current, [key]: valueText(row.value_json) }))
      setMessage(`「${parameterLabel(row)}」${parsed.message}，已保留原值`)
      return
    }
    setMessage('')
    setSavingKey(key)
    try {
      await patchJson(`/api/parameters/${key}`, { value: parsed.value })
      await reload()
      setMessage(`「${parameterLabel(row)}」已更新`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '船期默认天数保存失败')
    } finally {
      setSavingKey(null)
    }
  }

  return (
    <Modal title="船期默认天数" open={open} onClose={onClose}>
      <Stack compact>
        <p className="muted">
          新增船期会自动带入这些天数，单条船期仍可单独调整。
          {!canManageParameters ? ' 仅管理员可以修改；当前为只读。' : null}
        </p>
        <Message value={message} />
        <DataTable
          rows={parameters as unknown as Record<string, unknown>[]}
          empty="暂无船期默认天数"
          columns={[
            { key: 'label', title: '节点', width: 'identity', render: (row) => parameterLabel(row) },
            {
              key: 'value',
              title: '默认天数',
              width: 'content',
              render: (row) => canManageParameters ? (
                <input
                  aria-label={`${parameterLabel(row)} 当前值`}
                  className="table-input settings-parameter-input"
                  disabled={savingKey !== null}
                  inputMode="numeric"
                  max={365}
                  min={0}
                  step={1}
                  type="number"
                  value={values[String(row.key)] ?? ''}
                  onChange={(event) => setValues((current) => ({
                    ...current,
                    [String(row.key)]: event.target.value,
                  }))}
                />
              ) : (
                <span>{valueText(row.value_json)} 天</span>
              ),
            },
            ...(canManageParameters ? [{
              key: 'action',
              title: '操作',
              width: 'actions' as const,
              render: (row: Record<string, unknown>) => (
                <TextAction
                  aria-label={`保存${parameterLabel(row)}`}
                  disabled={savingKey !== null}
                  icon={<Save size={13} />}
                  onClick={() => void saveParameter(String(row.key))}
                >
                  保存
                </TextAction>
              ),
            }] : []),
          ]}
        />
      </Stack>
    </Modal>
  )
}

function shipmentInboundDate(row: Pick<ShipmentRow, 'expected_warehouse_date' | 'expected_available_date'>): string {
  return dateOnly(row.expected_warehouse_date ?? row.expected_available_date)
}

function shipmentInboundDateLabel(row: Pick<ShipmentRow, 'expected_warehouse_date' | 'expected_available_date'>): string {
  return displayDate(shipmentInboundDate(row))
}

function isInboundReady(row: Pick<ShipmentRow, 'expected_warehouse_date' | 'expected_available_date'>, today: string): boolean {
  const inboundDate = shipmentInboundDate(row)
  return Boolean(inboundDate && inboundDate <= today)
}

function hasInventoryEntry(row: { inventory_entered_at?: unknown; inventory_entry_snapshot_id?: unknown }): boolean {
  return Boolean(row.inventory_entered_at || row.inventory_entry_snapshot_id)
}

function isHistoricalShipment(
  row: Pick<ShipmentRow, 'expected_warehouse_date' | 'expected_available_date' | 'inventory_reminder_notified_at'> & {
    inventory_entered_at?: unknown
    inventory_entry_snapshot_id?: unknown
  },
  today: string,
): boolean {
  return Boolean(row.inventory_reminder_notified_at && (isInboundReady(row, today) || hasInventoryEntry(row)))
}

function shipmentQuantityTon(value: unknown): string {
  return n(value).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

type ShipmentRowWithInventoryEntry = ShipmentRow & {
  inventory_entered_at?: string | null
  inventory_entered_by?: string | null
  inventory_entry_snapshot_id?: string | null
}

type ShipmentActionMenuScope = 'current' | 'history'

type ShipmentActionMenuState = {
  rowId: string
  scope: ShipmentActionMenuScope
  trigger: 'keyboard' | 'pointer'
  anchorElement: HTMLTableRowElement
}

type ShipmentActionItem = {
  key: string
  label: string
  icon: ReactNode
  disabled?: boolean
  danger?: boolean
  onClick: () => void
}

type CloseShipmentActionMenuOptions = {
  restoreFocus?: boolean
}

function pointRect(clientX: number, clientY: number): DOMRect {
  return {
    x: clientX,
    y: clientY,
    width: 1,
    height: 1,
    top: clientY,
    left: clientX,
    right: clientX + 1,
    bottom: clientY + 1,
    toJSON: () => ({}),
  } as DOMRect
}

async function postRemoveShipmentFromHistory(id: string): Promise<void> {
  await postJson(`/api/shipments/${id}/remove-from-history`, {})
}

function useActionMenuAnchorFocusRestore() {
  const actionMenuAnchorFocusTimerRef = useRef<number | null>(null)

  const clearPendingActionMenuAnchorFocus = useCallback(() => {
    if (actionMenuAnchorFocusTimerRef.current === null) return
    if (typeof window !== 'undefined') {
      window.clearTimeout(actionMenuAnchorFocusTimerRef.current)
    }
    actionMenuAnchorFocusTimerRef.current = null
  }, [])

  const restoreActionMenuAnchorFocus = useCallback((anchor: HTMLTableRowElement | null) => {
    clearPendingActionMenuAnchorFocus()
    if (!anchor) return
    const focusAnchor = () => {
      actionMenuAnchorFocusTimerRef.current = null
      if (anchor.isConnected) anchor.focus({ preventScroll: true })
    }
    if (typeof window === 'undefined') {
      focusAnchor()
      return
    }
    actionMenuAnchorFocusTimerRef.current = window.setTimeout(focusAnchor, 0)
  }, [clearPendingActionMenuAnchorFocus])

  useEffect(() => {
    return () => {
      clearPendingActionMenuAnchorFocus()
    }
  }, [clearPendingActionMenuAnchorFocus])

  return { clearPendingActionMenuAnchorFocus, restoreActionMenuAnchorFocus }
}

const defaultShipmentSorts: ShipmentTableSort[] = [{ field: 'eta', direction: 'asc' }]

export function ShipmentPage({
  data,
  reload,
  initialContext,
  canEdit = true,
  canEnterInventory = canEdit,
  canManageParameters = false,
}: {
  data: AppData
  reload: () => Promise<void>
  initialContext?: { productId?: string | null; warehouseId?: string | null }
  canEdit?: boolean
  canEnterInventory?: boolean
  canManageParameters?: boolean
}) {
  type ShipmentForm = {
    destinationPort: string
    targetWarehouseId: string
    eta: string
    arrivalDelayDays: string
    customsInspectionDays: string
    customsDays: string
    ciqDays: string
    portToWarehouseDays: string
    remark: string
  }
  type ShipmentLine = {
    productId: string
    quantityTon: string
  }
  const warehouseOptions = useMemo(() => activeWarehouses(data), [data])
  const productOptions = activeProducts(data)
  const defaultWarehouse = warehouseOptions[0]
  const blankForm: ShipmentForm = {
    destinationPort: defaultWarehouse?.port_name ?? '',
    targetWarehouseId: defaultWarehouse?.id ?? '',
    eta: '',
    arrivalDelayDays: parameterInputText(data, 'arrival_delay_days', 0),
    customsInspectionDays: parameterInputText(data, 'customs_inspection_days', 0),
    customsDays: parameterInputText(data, 'customs_days', 7),
    ciqDays: parameterInputText(data, 'ciq_days', 0),
    portToWarehouseDays: parameterInputText(data, 'port_to_warehouse_days', 3),
    remark: '',
  }
  const blankLine = (): ShipmentLine => ({ productId: productOptions[0]?.id ?? '', quantityTon: '' })
  const [form, setForm] = useState(blankForm)
  const [shipmentLines, setShipmentLines] = useState<ShipmentLine[]>([blankLine()])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [showModal, setShowModal] = useState(false)
  const [showImportModal, setShowImportModal] = useState(false)
  const [showMappingSettingsModal, setShowMappingSettingsModal] = useState(false)
  const [showTimingDefaultsModal, setShowTimingDefaultsModal] = useState(false)
  const [message, setMessage] = useState('')
  const [dismissedReminderIds, setDismissedReminderIds] = useState<Set<string>>(() => new Set())
  const { confirm, confirmDialog } = useConfirmDialog()
  const [filters, setFilters] = useState<ShipmentTableFilters>({
    supplyCode: '',
    productId: initialContext?.productId ?? '',
    destinationPort: '',
    warehouseId: initialContext?.warehouseId ?? '',
    inboundAvailableDate: '',
  })
  const [searchQuery, setSearchQuery] = useState('')
  const [sort, setSort] = useState<ShipmentTableSort[]>(defaultShipmentSorts)
  const [selectedShipmentIds, setSelectedShipmentIds] = useState<string[]>([])
  const [bulkDeleting, setBulkDeleting] = useState(false)
  const [inventoryEntryBusyIds, setInventoryEntryBusyIds] = useState<Set<string>>(() => new Set())
  const [actionMenu, setActionMenu] = useState<ShipmentActionMenuState | null>(null)
  const actionMenuId = useId()
  const actionMenuAnchorRef = useRef<HTMLTableRowElement | null>(null)
  const actionMenuPositionAnchorRef = useRef<HTMLElement | null>(null)
  const actionMenuPointAnchorRef = useRef<HTMLElement | null>(null)
  const actionMenuRef = useRef<HTMLDivElement | null>(null)
  const { clearPendingActionMenuAnchorFocus, restoreActionMenuAnchorFocus } = useActionMenuAnchorFocusRestore()
  const destinationPortOptions = useMemo(
    () => Array.from(new Set(warehouseOptions.map((row) => row.port_name).filter(Boolean))),
    [warehouseOptions],
  )
  const destinationPortFormOptions =
    form.destinationPort && !destinationPortOptions.includes(form.destinationPort)
      ? [...destinationPortOptions, form.destinationPort]
      : destinationPortOptions
  const today = todayLocalDate()
  const shipmentRows = useMemo(
    () =>
      data.shipments.map((row) => ({
        ...row,
        destination_port: warehousePortName(data, row.target_warehouse_id) || row.destination_port,
        warehouse_name: warehouseName(data, row.target_warehouse_id),
      })),
    [data],
  )
  const currentShipmentRows = useMemo(
    () => shipmentRows.filter((row) => !isHistoricalShipment(row, today)),
    [shipmentRows, today],
  )
  const supplyOptions = useMemo(
    () => Array.from(new Set(currentShipmentRows.map((row) => row.shipment_code).filter(Boolean))),
    [currentShipmentRows],
  )
  const historyShipmentRows = useMemo(
    () => filterAndSortShipmentRows(
      shipmentRows.filter((row) => isHistoricalShipment(row, today)),
      {
        filters: {
          supplyCode: '',
          productId: '',
          destinationPort: '',
          warehouseId: '',
          inboundAvailableDate: '',
        },
        sort: { field: 'available', direction: 'desc' },
      },
    ),
    [shipmentRows, today],
  )
  const sortedShipmentRows = useMemo(
    () => filterAndSortShipmentRows(currentShipmentRows, { filters, sort }),
    [currentShipmentRows, filters, sort],
  )
  const visibleShipmentRows = useMemo(() => {
    const normalizedSearch = searchQuery.trim().toLocaleLowerCase('zh-Hans-CN')
    const searchedRows = normalizedSearch
      ? sortedShipmentRows.filter((row) => [
          row.shipment_code,
          row.booking_no,
          row.vessel_name,
          row.product_name,
          row.destination_port,
          row.warehouse_name,
        ].some((value) => String(value ?? '').toLocaleLowerCase('zh-Hans-CN').includes(normalizedSearch)))
      : sortedShipmentRows
    const readyRows: typeof searchedRows = []
    const otherRows: typeof searchedRows = []
    searchedRows.forEach((row) => {
      if (isInboundReady(row, today)) {
        readyRows.push(row)
      } else {
        otherRows.push(row)
      }
    })
    return [...readyRows, ...otherRows]
  }, [searchQuery, sortedShipmentRows, today])
  const activeActionShipment = useMemo(() => {
    if (!actionMenu) return null
    const rows = actionMenu.scope === 'history' ? historyShipmentRows : visibleShipmentRows
    return (rows.find((row) => row.id === actionMenu.rowId) as ShipmentRowWithInventoryEntry | undefined) ?? null
  }, [actionMenu, historyShipmentRows, visibleShipmentRows])
  const actionMenuOpen = Boolean(actionMenu && activeActionShipment)
  const actionMenuFloating = useFloatingLayerPosition(actionMenuOpen, actionMenuPositionAnchorRef, actionMenuRef, {
    fallbackHeight: 156,
    fallbackWidth: 248,
    gap: 7,
    hideWhenAnchorOutOfView: true,
    margin: 12,
    placement: actionMenu?.trigger === 'pointer' ? 'bottom-start' : 'bottom-end',
  })
  const visibleShipmentIds = useMemo(() => visibleShipmentRows.map((row) => row.id), [visibleShipmentRows])
  const visibleShipmentIdSet = useMemo(() => new Set(visibleShipmentIds), [visibleShipmentIds])
  const selectedShipmentIdSet = useMemo(() => new Set(selectedShipmentIds), [selectedShipmentIds])
  const selectedVisibleShipmentIds = selectedShipmentIds.filter((id) => visibleShipmentIdSet.has(id))
  const allVisibleSelected = visibleShipmentIds.length > 0 && selectedVisibleShipmentIds.length === visibleShipmentIds.length
  const allShipmentTotals = useMemo(
    () => currentShipmentRows.reduce((sum, row) => sum + n(row.quantity_ton), 0),
    [currentShipmentRows],
  )
  const visibleShipmentTotals = useMemo(
    () => visibleShipmentRows.reduce((sum, row) => sum + n(row.quantity_ton), 0),
    [visibleShipmentRows],
  )
  const activeReminder = useMemo(
    () =>
      shipmentRows.find((row) =>
        isInboundReady(row, today) &&
        !row.inventory_reminder_notified_at &&
        !dismissedReminderIds.has(row.id),
      ),
    [dismissedReminderIds, shipmentRows, today],
  )
  const shipmentSummaryItems = useMemo<ShipmentSummaryStripItem[]>(() => {
    const soonInboundRows = currentShipmentRows.filter((row) => {
      const inboundDate = shipmentInboundDate(row)
      if (!inboundDate) return false
      const diffDays = Math.floor((Date.parse(inboundDate) - Date.parse(today)) / 86400000)
      return diffDays >= 0 && diffDays <= 7
    })
    const delayedRows = currentShipmentRows.filter((row) => n(row.arrival_delay_days) > 0)
    const inTransitRows = currentShipmentRows.filter((row) => {
      const inboundDate = shipmentInboundDate(row)
      return Boolean(inboundDate && inboundDate > today)
    })

    return [
      {
        key: 'soon',
        label: '即将入仓',
        value: `${soonInboundRows.length} 船 · ${ton(soonInboundRows.reduce((sum, row) => sum + n(row.quantity_ton), 0))} 吨`,
        note: '7 天内到仓可发货',
        tone: 'ok',
        formula: '即将入仓 = 入仓日期距离今天 0-7 天的船期数量与吨数求和。',
      },
      {
        key: 'reminder',
        label: '待通知',
        value: `${currentShipmentRows.filter((row) => isInboundReady(row, today) && !row.inventory_reminder_notified_at).length} 船`,
        note: '已到仓但未确认通知',
        tone: 'danger',
        formula: '待通知 = 已到仓可发货但尚未记录库存通知的船期数量。',
      },
      {
        key: 'delayed',
        label: '延误中',
        value: `${delayedRows.length} 船`,
        note: delayedRows.length ? `最长 +${Math.max(...delayedRows.map((row) => n(row.arrival_delay_days)))} 天` : '暂无延误船期',
        tone: 'warning',
        formula: '延误中 = 可能延迟到港天数大于 0 的船期数量。',
      },
      {
        key: 'transit',
        label: '在途',
        value: `${inTransitRows.length} 船 · ${ton(inTransitRows.reduce((sum, row) => sum + n(row.quantity_ton), 0))} 吨`,
        note: '未到入仓节点',
        tone: 'neutral',
        formula: '在途 = 入仓可发货日期晚于今天的船期数量与吨数求和。',
      },
    ]
  }, [currentShipmentRows, today])
  const activeShipmentFilters = [
    filters.supplyCode
      ? {
          key: 'supply',
          label: `船期编号：${filters.supplyCode}`,
          onClear: () => setFilters((prev) => ({ ...prev, supplyCode: '' })),
        }
      : null,
    filters.productId
      ? {
          key: 'product',
          label: `产品：${productName(data, filters.productId)}`,
          onClear: () => setFilters((prev) => ({ ...prev, productId: '' })),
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
    filters.inboundAvailableDate
      ? {
          key: 'inboundAvailableDate',
          label: `入仓可发货：${displayDate(filters.inboundAvailableDate)}`,
          onClear: () => setFilters((prev) => ({ ...prev, inboundAvailableDate: '' })),
        }
      : null,
    searchQuery.trim()
      ? {
          key: 'search',
          label: `搜索：${searchQuery.trim()}`,
          onClear: () => setSearchQuery(''),
        }
      : null,
    ].filter((filter): filter is TableFilterChip => Boolean(filter))
  const hasShipmentFilters = Boolean(
    filters.supplyCode ||
      filters.productId ||
      filters.destinationPort ||
      filters.warehouseId ||
      filters.inboundAvailableDate ||
      searchQuery.trim(),
  )
  const tableShipmentTotals = hasShipmentFilters ? visibleShipmentTotals : allShipmentTotals
  const hasShipmentControls = Boolean(
    filters.supplyCode ||
      filters.productId ||
      filters.destinationPort ||
      filters.warehouseId ||
      filters.inboundAvailableDate ||
      searchQuery.trim() ||
      !sameTableSortStack(sort, defaultShipmentSorts),
  )

  useEffect(() => {
    setSelectedShipmentIds((current) => {
      const next = pruneSelection(current, visibleShipmentIds)
      return next.length === current.length ? current : next
    })
  }, [visibleShipmentIds])

  useEffect(() => {
    if (!actionMenu || activeActionShipment) return
    const anchor = actionMenu.anchorElement
    setActionMenu(null)
    restoreActionMenuAnchorFocus(anchor)
  }, [actionMenu, activeActionShipment, restoreActionMenuAnchorFocus])

  useEffect(() => {
    if (actionMenu) return
    actionMenuAnchorRef.current = null
    actionMenuPositionAnchorRef.current = null
  }, [actionMenu])

  useEffect(() => {
    return () => {
      actionMenuPointAnchorRef.current?.remove()
      actionMenuPointAnchorRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!actionMenuOpen || actionMenu?.trigger !== 'keyboard') return undefined
    const focusTimer = window.setTimeout(() => {
      const firstEnabledAction = actionMenuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')
      firstEnabledAction?.focus({ preventScroll: true })
    }, 0)
    return () => window.clearTimeout(focusTimer)
  }, [actionMenuOpen, actionMenu?.rowId, actionMenu?.scope, actionMenu?.trigger])

  useEffect(() => {
    if (!actionMenuOpen) return undefined
    const closeMenu = () => {
      const anchor = actionMenuAnchorRef.current
      setActionMenu(null)
      restoreActionMenuAnchorFocus(anchor)
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (target && actionMenuRef.current?.contains(target)) return
      if (target && actionMenuAnchorRef.current?.contains(target)) return
      closeMenu()
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu()
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [actionMenuOpen, restoreActionMenuAnchorFocus])

  function openCreate() {
    setEditingId(null)
    setForm({
      ...blankForm,
      destinationPort: defaultWarehouse?.port_name ?? '',
      targetWarehouseId: defaultWarehouse?.id ?? '',
      eta: todayLocalDate(),
    })
    setShipmentLines([blankLine()])
    setShowModal(true)
  }

  function openEdit(row: ShipmentRow) {
    const targetWarehouse = data.warehouses.find((warehouse) => warehouse.id === row.target_warehouse_id)
    setEditingId(row.id)
    setForm({
      destinationPort: targetWarehouse?.port_name ?? row.destination_port,
      targetWarehouseId: row.target_warehouse_id,
      eta: dateOnly(row.eta),
      arrivalDelayDays: String(row.arrival_delay_days ?? 0),
      customsInspectionDays: String(row.customs_inspection_days ?? 0),
      customsDays: String(row.customs_days),
      ciqDays: String(row.ciq_days ?? 0),
      portToWarehouseDays: String(row.port_to_warehouse_days),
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
      const validLines = shipmentLines.filter((line) => line.productId || line.quantityTon !== '').map((line, index) => {
        if (!line.productId) throw new Error(`产品 ${index + 1}：请选择产品`)
        const quantity = parseNumeric12Scale3Text(line.quantityTon, '数量吨', false)
        if (!quantity.ok) throw new Error(`产品 ${index + 1}：${quantity.message}`)
        return { ...line, quantityTon: quantity.value }
      })
      if (validLines.length === 0) {
        throw new Error('请至少填写一个产品和数量')
      }
      const timingPayload = Object.fromEntries(([
        ['arrivalDelayDays', '可能延迟到港天数'],
        ['customsInspectionDays', '海关抽检查验天数'],
        ['customsDays', '清关时间天数'],
        ['ciqDays', 'CIQ 发证过程天数'],
        ['portToWarehouseDays', '港口运输入仓天数'],
      ] as const).map(([key, label]) => {
        const parsed = parseSupplyCycleDayText(form[key])
        if (!parsed.ok) throw new Error(`「${label}」${parsed.message}`)
        return [key, parsed.value]
      }))
      const shipmentPayload = { ...form, ...timingPayload }
      if (editingId) {
        await patchJson(`/api/shipments/${editingId}`, { ...shipmentPayload, ...validLines[0] })
      } else {
        await postJson('/api/shipments/bulk', { ...shipmentPayload, lines: validLines })
      }
      await reload()
      setShowModal(false)
      setMessage(editingId ? '船期安排已更新' : '船期安排已新增')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function deleteRow(id: string) {
    setMessage('')
    const confirmed = await confirm({
      title: '确认删除船期安排',
      message: '确认删除这条船期安排记录？',
      confirmLabel: '删除记录',
    })
    if (!confirmed) return
    try {
      await deleteJson(`/api/shipments/${id}`)
      await reload()
      setSelectedShipmentIds((current) => current.filter((selectedId) => selectedId !== id))
      setMessage('船期安排记录已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
  }

  async function bulkDeleteRows() {
    if (!selectedVisibleShipmentIds.length) return
    const confirmed = await confirm({
      title: '确认批量删除船期安排',
      message: `确认删除 ${selectedVisibleShipmentIds.length} 条船期安排记录？`,
      impact: ['删除后这些船期安排将不再参与库存覆盖和补货计算。'],
      confirmLabel: '删除所选',
    })
    if (!confirmed) return
    setMessage('')
    setBulkDeleting(true)
    try {
      const result = await requestJson<{ deletedCount: number }>('/api/shipments/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ ids: selectedVisibleShipmentIds }),
      })
      await reload()
      setSelectedShipmentIds([])
      setMessage(`已删除 ${result.deletedCount} 条船期安排记录`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '批量删除失败')
    } finally {
      setBulkDeleting(false)
    }
  }

  function toggleShipmentSelection(id: string) {
    setSelectedShipmentIds((current) => toggleSelection(current, id))
  }

  function toggleAllShipments() {
    setSelectedShipmentIds((current) => toggleAllSelection(current, visibleShipmentIds))
  }

  function closeShipmentActionMenu({ restoreFocus = true }: CloseShipmentActionMenuOptions = {}) {
    const anchor = actionMenu?.anchorElement ?? null
    setActionMenu(null)
    if (restoreFocus) {
      restoreActionMenuAnchorFocus(anchor)
    } else {
      clearPendingActionMenuAnchorFocus()
    }
  }

  function setShipmentActionMenuPointAnchor(clientX: number, clientY: number) {
    const anchor = document.createElement('span')
    anchor.setAttribute('aria-hidden', 'true')
    anchor.style.position = 'fixed'
    anchor.style.pointerEvents = 'none'
    anchor.style.width = '1px'
    anchor.style.height = '1px'
    anchor.style.left = `${clientX}px`
    anchor.style.top = `${clientY}px`
    anchor.getBoundingClientRect = () => pointRect(clientX, clientY)
    actionMenuPointAnchorRef.current?.remove()
    document.body.appendChild(anchor)
    actionMenuPointAnchorRef.current = anchor
    actionMenuPositionAnchorRef.current = anchor
  }

  function toggleShipmentActionMenu(
    row: ShipmentRow,
    scope: ShipmentActionMenuScope,
    meta?: DataTableRowClickMeta,
  ) {
    if (!canEdit && !canEnterInventory) return
    const rowElement = meta?.rowElement
    if (!rowElement) return
    if (actionMenu?.rowId === row.id && actionMenu.scope === scope) {
      closeShipmentActionMenu()
      return
    }
    const trigger = meta?.trigger ?? 'pointer'
    actionMenuAnchorRef.current = rowElement
    if (trigger === 'pointer' && typeof meta?.clientX === 'number' && typeof meta.clientY === 'number') {
      setShipmentActionMenuPointAnchor(meta.clientX, meta.clientY)
    } else {
      actionMenuPositionAnchorRef.current = rowElement
    }
    setActionMenu({ rowId: row.id, scope, trigger, anchorElement: rowElement })
  }

  function shipmentRowPopupState(row: Record<string, unknown>, scope: ShipmentActionMenuScope) {
    const expanded = actionMenuOpen && actionMenu?.scope === scope && actionMenu.rowId === String(row.id)
    return {
      hasPopup: 'dialog' as const,
      expanded,
      controls: expanded ? actionMenuId : undefined,
    }
  }

  function dismissReminder(id: string) {
    setDismissedReminderIds((prev) => new Set([...prev, id]))
  }

  async function confirmInventoryReminder(row: ShipmentRow) {
    setMessage('')
    try {
      await postJson(`/api/shipments/${row.id}/inventory-reminder/notify`, {})
      dismissReminder(row.id)
      await reload()
      setMessage('已记录库存通知')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '库存通知确认失败')
    }
  }

  async function enterShipmentInventory(row: ShipmentRow) {
    const id = row.id
    if (inventoryEntryBusyIds.has(id)) return
    const confirmed = await confirm({
      title: '确认直接录入库存',
      message: `将把 ${shipmentQuantityTon(row.quantity_ton)} 吨 ${productName(data, row.product_id)} 录入 ${warehouseName(data, row.target_warehouse_id)} 库存，并把该船期归档到历史船期。`,
      confirmLabel: '确认录入',
    })
    if (!confirmed) return
    setMessage('')
    setInventoryEntryBusyIds((current) => new Set(current).add(id))
    try {
      await postJson(`/api/shipments/${id}/enter-inventory`, {})
      await reload()
      setMessage('已录入库存并归档到历史船期')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '船期库存录入失败')
    } finally {
      setInventoryEntryBusyIds((current) => {
        const next = new Set(current)
        next.delete(id)
        return next
      })
    }
  }

  async function undoShipmentInventoryEntry(id: string) {
    if (inventoryEntryBusyIds.has(id)) return
    setMessage('')
    setInventoryEntryBusyIds((current) => new Set(current).add(id))
    try {
      await postJson(`/api/shipments/${id}/undo-inventory-entry`, {})
      await reload()
      setMessage('已撤销船期库存录入')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '撤销船期库存录入失败')
    } finally {
      setInventoryEntryBusyIds((current) => {
        const next = new Set(current)
        next.delete(id)
        return next
      })
    }
  }

  async function moveShipmentOutOfHistory(row: ShipmentRowWithInventoryEntry) {
    const id = row.id
    if (inventoryEntryBusyIds.has(id)) return
    const confirmed = await confirm({
      title: '确认移出历史船期',
      message: `将把该船期移回当前列表；若已录入库存，同时从 ${warehouseName(data, row.target_warehouse_id)} 回减 ${shipmentQuantityTon(row.quantity_ton)} 吨库存。`,
      confirmLabel: '移出历史',
    })
    if (!confirmed) return
    setMessage('')
    setInventoryEntryBusyIds((current) => new Set(current).add(id))
    try {
      await postRemoveShipmentFromHistory(id)
      await reload()
      setMessage('已将船期移回当前列表')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '移出历史失败')
    } finally {
      setInventoryEntryBusyIds((current) => {
        const next = new Set(current)
        next.delete(id)
        return next
      })
    }
  }

  function shipmentActionItems(
    shipment: ShipmentRowWithInventoryEntry,
    scope: ShipmentActionMenuScope,
  ): { inventoryEntered: boolean; items: ShipmentActionItem[] } {
    const inventoryEntered = hasInventoryEntry(shipment)
    const inventoryBusy = inventoryEntryBusyIds.has(shipment.id)
    const items: ShipmentActionItem[] = []
    if (scope === 'history') {
      if (canEnterInventory) {
        items.push({
          key: 'remove-from-history',
          label: '移出历史',
          icon: <RotateCcw size={14} />,
          disabled: inventoryBusy,
          onClick: () => {
            closeShipmentActionMenu({ restoreFocus: false })
            void moveShipmentOutOfHistory(shipment)
          },
        })
      }
    } else if (canEnterInventory) {
      items.push(inventoryEntered
        ? {
            key: 'undo-inventory-entry',
            label: '撤销录入',
            icon: <RotateCcw size={14} />,
            disabled: inventoryBusy,
            onClick: () => {
              closeShipmentActionMenu()
              void undoShipmentInventoryEntry(shipment.id)
            },
          }
        : {
            key: 'enter-inventory',
          label: '直接录入库存',
          icon: <PackageCheck size={14} />,
          disabled: inventoryBusy,
          onClick: () => {
            closeShipmentActionMenu({ restoreFocus: false })
            void enterShipmentInventory(shipment)
          },
        })
    }
    if (canEdit) {
      items.push({
        key: 'edit',
        label: '编辑',
        icon: <Edit3 size={14} />,
        onClick: () => {
          closeShipmentActionMenu({ restoreFocus: false })
          openEdit(shipment)
        },
      })
      if (scope !== 'history') {
        items.push({
          key: 'delete',
          label: '删除',
          icon: <Trash2 size={14} />,
          danger: true,
          onClick: () => {
            closeShipmentActionMenu({ restoreFocus: false })
            void deleteRow(shipment.id)
          },
        })
      }
    }
    return { inventoryEntered, items }
  }

  function renderShipmentActionMenu() {
    if (!actionMenuOpen || !activeActionShipment) return null
    const { inventoryEntered, items } = shipmentActionItems(activeActionShipment, actionMenu?.scope ?? 'current')
    if (!items.length) return null
    return createPortal(
      <div
        aria-label={`船期 ${activeActionShipment.shipment_code || activeActionShipment.id} 操作`}
        className="shipment-row-action-menu"
        data-placement={actionMenuFloating.placement}
        id={actionMenuId}
        ref={actionMenuRef}
        role="dialog"
        style={actionMenuFloating.style}
        tabIndex={-1}
      >
        <div className="shipment-row-action-menu__header">
          <div>
            <strong>船期操作</strong>
            <span>{activeActionShipment.shipment_code || activeActionShipment.id}</span>
          </div>
          {inventoryEntered ? <span className="shipment-row-action-menu__status">已录入</span> : null}
        </div>
        <div className="shipment-row-action-menu__actions">
          {items.map((item) => (
            <Button
              key={item.key}
              className={item.danger ? 'shipment-row-action-menu__danger' : undefined}
              disabled={item.disabled}
              icon={item.icon}
              variant={item.danger ? 'danger' : 'secondary'}
              onClick={item.onClick}
            >
              {item.label}
            </Button>
          ))}
        </div>
      </div>,
      document.body,
    )
  }

  async function downloadTemplate() {
    setMessage('')
    try {
      await downloadXlsx('/api/shipments/template', 'stoka-shipment-template.xlsx')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '下载船期安排模板失败')
    }
  }

  async function confirmImport({
    file,
    preview,
    scope,
    mappingRevision,
  }: {
    file: File
    preview: ShipmentImportPreview
    scope: 'today_and_future' | 'all'
    mappingRevision?: string | number
  }): Promise<{ ok: boolean; message?: string }> {
    if (preview.summary.errorRows > 0 || preview.summary.importRows === 0) return { ok: false, message: '预检仍有阻断问题，请处理后再同步。' }
    const confirmed = await confirm({
      title: '确认同步船期安排',
      message: `确认同步 ${preview.summary.importRows} 条船期安排记录？`,
      impact: ['确认后会写入船期安排，并立即刷新库存覆盖和补货计算。'],
      confirmLabel: '确认同步',
    })
    if (!confirmed) return { ok: false }
    setMessage('')
    try {
      const body = new FormData()
      body.append('file', file)
      body.append('scope', scope)
      if (mappingRevision !== undefined) body.append('mappingRevision', String(mappingRevision))
      const result = await requestJson<{ summary: { createRows: number; updateRows: number } }>('/api/shipments/import/confirm', { method: 'POST', body })
      await reload()
      setShowImportModal(false)
      setMessage(`船期安排数据已同步：新增 ${result.summary.createRows} 条，更新 ${result.summary.updateRows} 条`)
      return { ok: true }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : '船期安排数据同步失败' }
    }
  }

  const shipmentTableColumns = [
    ...(canEdit
      ? [{
          key: 'select',
          title: '选择',
          width: 'compact-control' as const,
          render: (row: Record<string, unknown>) => {
            const shipment = row as unknown as ShipmentRow
            return (
              <input
                className="row-checkbox"
                type="checkbox"
                aria-label={`选择船期安排 ${shipment.shipment_code || shipment.id}`}
                checked={selectedShipmentIdSet.has(shipment.id)}
                disabled={bulkDeleting}
                onChange={() => toggleShipmentSelection(shipment.id)}
              />
            )
          },
        }]
      : []),
    {
      key: 'supply',
      title: '船期编号',
      width: 'identity' as const,
      sortField: 'supply',
      filterActive: Boolean(filters.supplyCode),
      filterControl: (
        <TableFilterSelect
          label="筛选船期编号"
          value={filters.supplyCode}
          onChange={(supplyCode) => setFilters((prev) => ({ ...prev, supplyCode }))}
          options={supplyOptions.map((supplyCode) => ({ value: supplyCode, label: supplyCode }))}
          allLabel="全部船期编号"
        />
      ),
      render: (row) => {
        const shipment = row as unknown as ShipmentRowWithInventoryEntry
        const inventoryEntered = hasInventoryEntry(shipment)
        const showArrivalPrompt = isInboundReady(shipment, today) && !isHistoricalShipment(shipment, today) && !inventoryEntered
        return (
          <span className="shipment-code-cell">
            <span>{String(row.shipment_code || '-')}</span>
            {shipment.booking_no ? <small className="shipment-booking-number">订舱 {shipment.booking_no}</small> : null}
            <small>{n(row.arrival_delay_days) > 0 ? `延误 +${n(row.arrival_delay_days)} 天` : '按计划推进'}</small>
            {showArrivalPrompt ? <small className="shipment-arrival-prompt">已到仓 · 是否手动入库?</small> : null}
            {inventoryEntered ? <small className="shipment-inventory-entered">已录入</small> : null}
          </span>
        )
      },
    },
    {
      key: 'product',
      title: '产品',
      width: 'identity' as const,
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
    {
      key: 'voyage',
      title: '船名',
      width: 'wide-content' as const,
      render: (row) => <span>{String(row.vessel_name || '-')}</span>,
    },
    {
      key: 'etd',
      title: 'ETD POL',
      width: 'date' as const,
      render: (row) => <span>{row.etd ? displayDate(String(row.etd)) : '-'}</span>,
    },
    {
      key: 'eta',
      title: 'ETA POD',
      width: 'date' as const,
      render: (row) => <span>{row.eta ? displayDate(String(row.eta)) : '-'}</span>,
    },
    {
      key: 'quantity',
      title: '数量吨',
      width: 'quantity' as const,
      sortField: 'quantity',
      render: (row) => <span className="numeric-cell">{shipmentQuantityTon(row.quantity_ton)}</span>,
    },
    {
      key: 'route',
      title: '到港 / 目标仓',
      width: 'wide-content' as const,
      sortField: 'destination',
      filterActive: Boolean(filters.destinationPort || filters.warehouseId),
      filterControl: (
        <div className="shipment-route-filter">
          <TableFilterSelect
            label="筛选到港港口"
            value={filters.destinationPort}
            onChange={(destinationPort) => setFilters((prev) => ({ ...prev, destinationPort }))}
            options={destinationPortOptions.map((portName) => ({ value: portName, label: portName }))}
            allLabel="全部港口"
          />
          <TableFilterSelect
            label="筛选目标仓库"
            value={filters.warehouseId}
            onChange={(warehouseId) => setFilters((prev) => ({ ...prev, warehouseId }))}
            options={data.warehouses.map((row) => ({ value: row.id, label: formatWarehouseName(row) }))}
            allLabel="全部仓库"
          />
        </div>
      ),
      render: (row) => (
        <span className="shipment-route-cell">
          <span>{String(row.destination_port || '-')}</span>
          <small>→ {warehouseName(data, String(row.target_warehouse_id))}</small>
        </span>
      ),
    },
    {
      key: 'milestones',
      title: '到港 → 入仓',
      width: 'wide-content' as const,
      titleContent: (
        <span className="milestone-heading">
          <span className="milestone-heading__title">到港 → 入仓</span>
          <MilestoneHeader />
        </span>
      ),
      sortField: 'eta',
      filterActive: Boolean(filters.inboundAvailableDate),
      filterControl: (
        <DateInput
          ariaLabel="筛选入仓可发货"
          value={filters.inboundAvailableDate}
          onChange={(inboundAvailableDate) => setFilters((prev) => ({ ...prev, inboundAvailableDate }))}
        />
      ),
      render: (row) => <MilestoneBar row={row as unknown as ShipmentRow} />,
    },
    { key: 'updated', title: '更新', width: 'date' as const, sortField: 'updated', render: (row) => compactDateTime(String(row.updated_at ?? '')) },
  ] satisfies Array<DataTableColumn<Record<string, unknown>>>
  const shipmentHistoryTableColumns = shipmentTableColumns.filter((column) => column.key !== 'select')

  return (
    <Page
      title="船期安排"
      action={(
        <PageActions>
          <Button
            aria-label="船期默认天数设置"
            icon={<Settings2 size={15} />}
            onClick={() => setShowTimingDefaultsModal(true)}
          >
            船期默认天数
          </Button>
          {canEdit ? (
            <>
              <Button
                aria-label="XSY 映射设置"
                icon={<Settings2 size={15} />}
                onClick={() => setShowMappingSettingsModal(true)}
              >
                XSY 映射设置
              </Button>
              <Button icon={<Download size={15} />} onClick={() => void downloadTemplate()}>
                下载船期模板
              </Button>
              <Button
                icon={<Upload size={15} />}
                onClick={() => {
                  setShowImportModal(true)
                }}
              >
                上传船期数据
              </Button>
              <Button icon={<Plus size={15} />} variant="primary" onClick={openCreate}>新增船期安排</Button>
            </>
          ) : null}
        </PageActions>
      )}
    >
      <Stack>
        <Message value={message} />
        <ShipmentSummaryStrip items={shipmentSummaryItems} />
        {canEdit && activeReminder ? (
          <InlineBanner
            label="入仓可发货提醒"
            tone="ok"
            icon={<BellRing aria-hidden="true" size={17} />}
            actions={(
              <>
                <Button className="shipment-reminder-confirm" variant="primary" onClick={() => void confirmInventoryReminder(activeReminder)}>
                  确认到货
                </Button>
                <Button onClick={() => dismissReminder(activeReminder.id)}>
                  知道了，暂不处理
                </Button>
              </>
            )}
          >
            <p className="shipment-reminder-copy">
              供应 <strong>{activeReminder.shipment_code}</strong> 的货物已到达{activeReminder.warehouse_name}，请立即通知库存管理员更新库存
            </p>
            <div className="shipment-reminder-meta">
              <span>{String(activeReminder.product_name ?? '-')}</span>
              <span>{shipmentQuantityTon(activeReminder.quantity_ton)} 吨</span>
              <span>入仓可发货：{shipmentInboundDateLabel(activeReminder)}</span>
            </div>
          </InlineBanner>
        ) : null}
        <Modal title={editingId ? '编辑船期安排' : '新增船期安排'} open={showModal} onClose={() => setShowModal(false)}>
          <FormGrid onSubmit={(event) => void submit(event)}>
            <Message value={message} />
            <section className="shipment-modal-section">
              <h3>到港与入仓</h3>
              <div className="shipment-modal-grid">
                <SelectField label="到港港口" required value={form.destinationPort} onChange={selectDestinationPort} options={destinationPortFormOptions.map((portName) => ({ value: portName, label: portName }))} />
                <SelectField label="目标仓库" required value={form.targetWarehouseId} onChange={selectTargetWarehouse} options={includeSelectedById(warehouseOptions, data.warehouses, form.targetWarehouseId).map((row) => ({ value: row.id, label: formatWarehouseName(row) }))} />
                <Field label="预计到港日期" required type="date" value={form.eta} onChange={(eta) => setForm({ ...form, eta })} />
              </div>
            </section>
            <section className="shipment-modal-section">
              <h3>产品与数量</h3>
              <div className="line-items">
                <div className="line-items__header">
                  <span>产品</span>
                  {!editingId ? <TextAction icon={<Plus size={13} />} onClick={addShipmentLine}>添加产品</TextAction> : null}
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
                    <ShipmentQuantityField
                      label="数量吨"
                      value={line.quantityTon}
                      onChange={(quantityTon) => updateShipmentLine(index, { quantityTon })}
                    />
                    {!editingId && shipmentLines.length > 1 ? (
                      <TextAction className="line-remove" danger icon={<Trash2 size={13} />} onClick={() => removeShipmentLine(index)}>
                        移除
                      </TextAction>
                    ) : null}
                  </div>
                ))}
              </div>
            </section>
            <section className="shipment-modal-section">
              <h3>节点耗时</h3>
              <div className="shipment-modal-grid shipment-modal-grid--timing">
                <ShipmentDayField label="可能延迟到港天数" value={form.arrivalDelayDays} onChange={(arrivalDelayDays) => setForm({ ...form, arrivalDelayDays })} />
                <ShipmentDayField label="海关抽检查验天数" value={form.customsInspectionDays} onChange={(customsInspectionDays) => setForm({ ...form, customsInspectionDays })} />
                <ShipmentDayField label="清关时间天数" value={form.customsDays} onChange={(customsDays) => setForm({ ...form, customsDays })} />
                <ShipmentDayField label="CIQ 发证过程天数" value={form.ciqDays} onChange={(ciqDays) => setForm({ ...form, ciqDays })} />
                <ShipmentDayField label="港口运输入仓天数" value={form.portToWarehouseDays} onChange={(portToWarehouseDays) => setForm({ ...form, portToWarehouseDays })} />
              </div>
            </section>
            <section className="shipment-modal-section">
              <h3>备注</h3>
              <Field label="备注" value={form.remark} onChange={(remark) => setForm({ ...form, remark })} />
            </section>
            <FormActions>
              <Button type="submit" variant="primary">保存船期安排</Button>
              <Button onClick={() => setShowModal(false)}>取消</Button>
            </FormActions>
          </FormGrid>
        </Modal>
        <ShipmentTimingDefaultsModal
          canManageParameters={canManageParameters}
          data={data}
          open={showTimingDefaultsModal}
          reload={reload}
          onClose={() => setShowTimingDefaultsModal(false)}
        />
        <ShipmentImportMappingSettings
          open={showMappingSettingsModal}
          products={productOptions}
          warehouses={warehouseOptions}
          onClose={() => setShowMappingSettingsModal(false)}
        />
        <Modal className="shipment-import-modal" title="上传船期安排数据" open={showImportModal} onClose={() => setShowImportModal(false)}>
          <ShipmentImportWorkspace
            products={productOptions}
            warehouses={warehouseOptions}
            onClose={() => setShowImportModal(false)}
            onConfirm={confirmImport}
            onDownloadTemplate={() => void downloadTemplate()}
          />
        </Modal>
        {confirmDialog}
        {renderShipmentActionMenu()}
        <Panel
          title="船期安排列表"
          hint={`显示 ${visibleShipmentRows.length} / ${currentShipmentRows.length} 条 · 历史 ${historyShipmentRows.length} 条 · 总船期量 ${ton(tableShipmentTotals)} 吨`}
          actions={(
            <PageActions>
              <SearchField
                ariaLabel="搜索船期编号、订舱号、船名或产品"
                className="shipment-search"
                placeholder="搜索船期编号 / 订舱号 / 船名 / 产品"
                size="compact"
                value={searchQuery}
                onValueChange={setSearchQuery}
              />
              <Button
                disabled={!hasShipmentControls}
                onClick={() => {
                  setFilters({
                    supplyCode: '',
                    productId: '',
                    destinationPort: '',
                    warehouseId: '',
                    inboundAvailableDate: '',
                  })
                  setSearchQuery('')
                  setSort(defaultShipmentSorts)
                }}
              >
                清除筛选
              </Button>
            </PageActions>
          )}
        >
          <DataTable
            rows={visibleShipmentRows as unknown as Record<string, unknown>[]}
            controlMode
            sort={sort}
            onSort={(field) => setSort((prev) => nextTableSort(prev, field as ShipmentSortField))}
            bulkSelection={canEdit
              ? {
                  selectAllLabel: '选择全部船期安排',
                  selectedCount: selectedVisibleShipmentIds.length,
                  totalCount: visibleShipmentIds.length,
                  allSelected: allVisibleSelected,
                  disabled: !visibleShipmentIds.length || bulkDeleting,
                  onToggleAll: toggleAllShipments,
                  actions: [{
                    key: 'delete-shipments',
                    label: '删除所选船期安排',
                    icon: <Trash2 size={15} />,
                    variant: 'danger',
                    disabled: !selectedVisibleShipmentIds.length || bulkDeleting,
                    onClick: () => void bulkDeleteRows(),
                  }],
                }
              : undefined}
            rowClassName={(row) =>
              isInboundReady(row as unknown as ShipmentRow, today)
                ? 'table-row--arrival-alert'
                : undefined
            }
            onRowClick={(canEdit || canEnterInventory)
              ? (row, meta) => toggleShipmentActionMenu(row as unknown as ShipmentRow, 'current', meta)
              : undefined}
            rowPopupState={(canEdit || canEnterInventory)
              ? (row) => shipmentRowPopupState(row, 'current')
              : undefined}
            controlSummary={(
              <TableControlSummary
                sortLabel={tableSortLabelFromColumns(sort, shipmentTableColumns)}
                sortChips={createTableSortChips(sort, shipmentTableColumns, (field) => setSort((prev) => removeTableSort(prev, field)))}
                onSortReorder={(fromIndex, toIndex) => setSort((prev) => moveTableSort(prev, fromIndex, toIndex))}
                filters={activeShipmentFilters}
              />
            )}
            columns={shipmentTableColumns}
          />
          <TableLegend
            label="船期里程碑图例"
            note="双击单元格行内编辑 · 点击行打开操作菜单"
            items={[
              { tone: 'done', label: '浅绿：已完成' },
              { tone: 'current', label: '深色：进行中' },
              { tone: 'todo', label: '灰色：待办' },
              { tone: 'delay', label: '浅橙：延期' },
            ]}
          />
        </Panel>
        {historyShipmentRows.length > 0 ? (
          <CollapsiblePanel title={`历史船期（${historyShipmentRows.length}）`} titleHint="已到仓并确认通知库存的船期默认折叠">
            <DataTable
              rows={historyShipmentRows as unknown as Record<string, unknown>[]}
              rowClassName={() => 'data-row--muted'}
              onRowClick={(canEdit || canEnterInventory)
                ? (row, meta) => toggleShipmentActionMenu(row as unknown as ShipmentRow, 'history', meta)
                : undefined}
              rowPopupState={(canEdit || canEnterInventory)
                ? (row) => shipmentRowPopupState(row, 'history')
                : undefined}
              columns={shipmentHistoryTableColumns}
            />
          </CollapsiblePanel>
        ) : null}
      </Stack>
    </Page>
  )
}
