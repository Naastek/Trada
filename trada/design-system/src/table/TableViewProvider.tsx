import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { DataTableColumn, TableSortOrder } from './tableModel'
import {
  TABLE_VIEW_SCHEMA_VERSION,
  buildPresetViews,
  cloneTableViewConfig,
  createDefaultTableViewConfig,
  createLocalStorageTableViewAdapter,
  inferColumnFilterType,
  isColumnFreezable,
  isColumnGroupable,
  isColumnHideable,
  isTableViewConfigEqual,
  operatorsForFilterType,
  reconcileTableViewConfig,
  reconcileTableViewSnapshot,
  reorderColumnKey,
  resolveTableViewProtection,
  setPrimarySortInStack,
  stepColumnKey,
  toggleSortInStack,
  type ResolvedTableViewProtection,
  type TableViewConfig,
  type TableViewDefinition,
  type TableViewFilterCondition,
  type TableViewFilterOperator,
  type TableViewPersistenceAdapter,
  type TableViewPresetInput,
  type TableViewProtection,
  type TableViewSnapshot,
  type TableViewSyncState,
} from './tableViewModel'

const TableViewAdapterContext = createContext<TableViewPersistenceAdapter | null>(null)

export interface TableViewProviderProps {
  adapter: TableViewPersistenceAdapter
  children: ReactNode
}

/** Provides an account/cloud persistence adapter to all descendant DataTables. */
export function TableViewProvider({ adapter, children }: TableViewProviderProps) {
  return (
    <TableViewAdapterContext.Provider value={adapter}>
      {children}
    </TableViewAdapterContext.Provider>
  )
}

export function useTableViewAdapter(): TableViewPersistenceAdapter | null {
  return useContext(TableViewAdapterContext)
}

export interface UseTableViewControllerOptions<Row> {
  enabled: boolean
  tableId?: string
  columns: readonly DataTableColumn<Row>[]
  presetViews?: readonly TableViewPresetInput[]
  adapter?: TableViewPersistenceAdapter | null
  protection?: TableViewProtection
  onViewStateChange?: (config: TableViewConfig, activeView: TableViewDefinition) => void
}

export interface TableViewController {
  views: readonly TableViewDefinition[]
  activeViewId: string
  activeView: TableViewDefinition
  working: TableViewConfig
  isDirty: boolean
  syncState: TableViewSyncState
  syncError: string | null
  userLabel?: string
  protection: ResolvedTableViewProtection
  collapsedGroupKeys: ReadonlySet<string>
  // View CRUD
  selectView: (viewId: string) => void
  saveCurrentView: () => Promise<void>
  saveAsNewView: (name: string) => Promise<void>
  renameView: (viewId: string, name: string) => Promise<void>
  deleteView: (viewId: string) => Promise<void>
  discardChanges: () => void
  resetToSystemDefault: () => void
  clearAllConditions: () => void
  // Working state mutations
  setSearch: (search: string) => void
  addFilter: (field?: string) => void
  updateFilter: (id: string, patch: Partial<Omit<TableViewFilterCondition, 'id'>>) => void
  removeFilter: (id: string) => void
  clearFilters: () => void
  setGroupBy: (field: string | null) => void
  toggleGroupCollapse: (groupKey: string) => void
  setAllGroupsCollapsed: (groupKeys: readonly string[], collapsed: boolean) => void
  toggleSort: (field: string) => void
  setPrimarySort: (field: string, direction: TableSortOrder) => void
  addSort: (field?: string) => void
  updateSort: (index: number, patch: Partial<{ field: string; direction: TableSortOrder }>) => void
  removeSort: (index: number) => void
  moveSort: (fromIndex: number, toIndex: number) => void
  clearSorts: () => void
  toggleFreeze: (columnKey: string) => void
  freezeUpTo: (columnKey: string, visibleOrder: readonly string[]) => void
  freezeFirstN: (count: number, visibleOrder: readonly string[]) => void
  clearFreeze: () => void
  toggleColumnVisible: (columnKey: string) => void
  showAllColumns: () => void
  reorderColumn: (fromKey: string, toKey: string) => void
  stepColumn: (columnKey: string, delta: -1 | 1) => void
  setColumnWidth: (columnKey: string, pixelWidth: number) => void
  resetColumnOrder: () => void
}

const DEFAULT_FALLBACK_ADAPTER = createLocalStorageTableViewAdapter()

export function useTableViewController<Row>({
  enabled,
  tableId,
  columns,
  presetViews: presetViewsProp,
  adapter: adapterProp,
  protection: protectionProp,
  onViewStateChange,
}: UseTableViewControllerOptions<Row>): TableViewController {
  const contextAdapter = useTableViewAdapter()
  const isDefaultLocalOnly = !adapterProp && !contextAdapter
  const resolvedAdapter = adapterProp ?? contextAdapter ?? DEFAULT_FALLBACK_ADAPTER
  const resolvedProtection = useMemo(
    () => resolveTableViewProtection(protectionProp, resolvedAdapter.readOnly),
    [protectionProp, resolvedAdapter.readOnly],
  )

  const effectiveTableId = tableId ?? '__ephemeral__'
  const canPersist = Boolean(enabled && tableId && !resolvedProtection.readOnlyPersistence)

  const presets = useMemo(
    () => buildPresetViews(columns, presetViewsProp),
    [columns, presetViewsProp],
  )

  const initialSnapshot = useMemo<TableViewSnapshot>(() => {
    const localSaved = enabled && tableId ? resolvedAdapter.readLocal?.(tableId) ?? null : null
    return reconcileTableViewSnapshot(effectiveTableId, columns, presets, localSaved)
    // Only compute initial snapshot per tableId/adapter identity; column changes reconcile in effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, effectiveTableId, resolvedAdapter])

  const [snapshot, setSnapshot] = useState<TableViewSnapshot>(initialSnapshot)
  const [working, setWorking] = useState<TableViewConfig>(() => {
    const active = initialSnapshot.views.find((v) => v.id === initialSnapshot.activeViewId) ?? initialSnapshot.views[0]
    return cloneTableViewConfig(active?.config ?? createDefaultTableViewConfig(columns))
  })
  const [collapsedGroupKeys, setCollapsedGroupKeys] = useState<Set<string>>(() => new Set())
  const [syncState, setSyncState] = useState<TableViewSyncState>(() => {
    if (!enabled) return 'idle'
    if (resolvedProtection.readOnlyPersistence) return 'readonly'
    if (!tableId || isDefaultLocalOnly) return 'local-only'
    return 'synced'
  })
  const [syncError, setSyncError] = useState<string | null>(null)

  const activeView = useMemo<TableViewDefinition>(
    () => snapshot.views.find((v) => v.id === snapshot.activeViewId) ?? snapshot.views[0] ?? presets[0],
    [snapshot, presets],
  )

  const isDirty = useMemo(
    () => !isTableViewConfigEqual(working, activeView.config),
    [working, activeView.config],
  )

  const isDirtyRef = useRef(isDirty)
  isDirtyRef.current = isDirty

  const snapshotRef = useRef(snapshot)
  snapshotRef.current = snapshot

  // Re-initialize when tableId or adapter changes
  const prevKeyRef = useRef<string>(`${effectiveTableId}`)
  const prevAdapterRef = useRef(resolvedAdapter)
  useEffect(() => {
    if (!enabled) return
    if (prevKeyRef.current === effectiveTableId && prevAdapterRef.current === resolvedAdapter) return
    prevKeyRef.current = effectiveTableId
    prevAdapterRef.current = resolvedAdapter
    const localSaved = tableId ? resolvedAdapter.readLocal?.(tableId) ?? null : null
    const nextSnap = reconcileTableViewSnapshot(effectiveTableId, columns, presets, localSaved)
    setSnapshot(nextSnap)
    const nextActive = nextSnap.views.find((v) => v.id === nextSnap.activeViewId) ?? nextSnap.views[0]
    setWorking(cloneTableViewConfig(nextActive.config))
    setCollapsedGroupKeys(new Set())
    setSyncState(
      resolvedProtection.readOnlyPersistence
        ? 'readonly'
        : (!tableId || isDefaultLocalOnly ? 'local-only' : 'synced'),
    )
    setSyncError(null)
  }, [enabled, effectiveTableId, tableId, resolvedAdapter, columns, presets, resolvedProtection.readOnlyPersistence, isDefaultLocalOnly])

  // Reconcile column schema changes without losing user state
  const columnKeySignature = useMemo(() => columns.map((col) => col.key).join('\u001f'), [columns])
  const prevColumnSigRef = useRef(columnKeySignature)
  useEffect(() => {
    if (!enabled) return
    if (prevColumnSigRef.current === columnKeySignature) return
    prevColumnSigRef.current = columnKeySignature
    setSnapshot((current) => reconcileTableViewSnapshot(effectiveTableId, columns, presets, current))
    setWorking((current) => reconcileTableViewConfig(columns, current))
  }, [enabled, columnKeySignature, effectiveTableId, columns, presets])

  // Async load from remote persistence adapter (cloud sync)
  useEffect(() => {
    if (!enabled || !tableId || isDefaultLocalOnly) return
    let cancelled = false
    setSyncState('loading')
    resolvedAdapter
      .load(tableId)
      .then((remote) => {
        if (cancelled) return
        if (remote) {
          const reconciled = reconcileTableViewSnapshot(tableId, columns, presets, remote)
          resolvedAdapter.writeLocal?.(tableId, reconciled)
          setSnapshot(reconciled)
          if (!isDirtyRef.current) {
            const remoteActive = reconciled.views.find((v) => v.id === reconciled.activeViewId) ?? reconciled.views[0]
            if (remoteActive) setWorking(cloneTableViewConfig(remoteActive.config))
          }
        }
        setSyncState(resolvedProtection.readOnlyPersistence ? 'readonly' : 'synced')
        setSyncError(null)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setSyncState('error')
        setSyncError(err instanceof Error ? err.message : '视图同步失败')
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, tableId, resolvedAdapter, isDefaultLocalOnly, resolvedProtection.readOnlyPersistence])

  // Notify caller when working view state changes
  const onViewStateChangeRef = useRef(onViewStateChange)
  onViewStateChangeRef.current = onViewStateChange
  useEffect(() => {
    if (!enabled) return
    onViewStateChangeRef.current?.(working, activeView)
  }, [enabled, working, activeView])

  const persistSnapshot = useCallback(async (nextSnapshot: TableViewSnapshot) => {
    const stamped: TableViewSnapshot = {
      ...nextSnapshot,
      schemaVersion: TABLE_VIEW_SCHEMA_VERSION,
      tableId: effectiveTableId,
      updatedAt: new Date().toISOString(),
    }
    setSnapshot(stamped)
    if (!canPersist || !tableId) {
      if (resolvedProtection.readOnlyPersistence) setSyncState('readonly')
      return
    }
    resolvedAdapter.writeLocal?.(tableId, stamped)
    if (isDefaultLocalOnly) {
      setSyncState('local-only')
      return
    }
    setSyncState('saving')
    setSyncError(null)
    try {
      const saved = await resolvedAdapter.save(tableId, stamped)
      if (saved) {
        const reconciled = reconcileTableViewSnapshot(tableId, columns, presets, saved)
        resolvedAdapter.writeLocal?.(tableId, reconciled)
        setSnapshot(reconciled)
      }
      setSyncState('synced')
    } catch (err: unknown) {
      setSyncState('error')
      setSyncError(err instanceof Error ? err.message : '保存视图失败')
    }
  }, [canPersist, tableId, effectiveTableId, resolvedProtection.readOnlyPersistence, resolvedAdapter, isDefaultLocalOnly, columns, presets])

  const selectView = useCallback((viewId: string) => {
    if (resolvedProtection.lockViews) return
    const current = snapshotRef.current
    const found = current.views.find((v) => v.id === viewId)
    if (!found) return
    setWorking(cloneTableViewConfig(found.config))
    setCollapsedGroupKeys(new Set())
    void persistSnapshot({ ...current, activeViewId: found.id })
  }, [resolvedProtection.lockViews, persistSnapshot])

  const saveCurrentView = useCallback(async () => {
    if (resolvedProtection.lockViews) return
    const current = snapshotRef.current
    const nextViews = current.views.map((view) => (
      view.id === current.activeViewId
        ? { ...view, config: cloneTableViewConfig(working) }
        : view
    ))
    await persistSnapshot({ ...current, views: nextViews })
  }, [resolvedProtection.lockViews, working, persistSnapshot])

  const saveAsNewView = useCallback(async (rawName: string) => {
    if (resolvedProtection.lockViews) return
    const name = rawName.trim()
    if (!name) return
    const current = snapshotRef.current
    const newView: TableViewDefinition = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      isPreset: false,
      config: cloneTableViewConfig(working),
    }
    await persistSnapshot({
      ...current,
      activeViewId: newView.id,
      views: [...current.views, newView],
    })
  }, [resolvedProtection.lockViews, working, persistSnapshot])

  const renameView = useCallback(async (viewId: string, rawName: string) => {
    if (resolvedProtection.lockViews) return
    const name = rawName.trim()
    if (!name) return
    const current = snapshotRef.current
    const nextViews = current.views.map((view) => (
      view.id === viewId ? { ...view, name } : view
    ))
    await persistSnapshot({ ...current, views: nextViews })
  }, [resolvedProtection.lockViews, persistSnapshot])

  const deleteView = useCallback(async (viewId: string) => {
    if (resolvedProtection.lockViews) return
    const current = snapshotRef.current
    if (current.views.length <= 1) return
    const target = current.views.find((v) => v.id === viewId)
    if (!target || target.isPreset) return
    const nextViews = current.views.filter((v) => v.id !== viewId)
    const nextActiveId = current.activeViewId === viewId ? nextViews[0].id : current.activeViewId
    if (current.activeViewId === viewId) {
      setWorking(cloneTableViewConfig(nextViews[0].config))
      setCollapsedGroupKeys(new Set())
    }
    await persistSnapshot({
      ...current,
      activeViewId: nextActiveId,
      views: nextViews,
    })
  }, [resolvedProtection.lockViews, persistSnapshot])

  const discardChanges = useCallback(() => {
    setWorking(cloneTableViewConfig(activeView.config))
  }, [activeView.config])

  const resetToSystemDefault = useCallback(() => {
    const sysDefault = presets[0]?.config ?? createDefaultTableViewConfig(columns)
    setWorking(cloneTableViewConfig(sysDefault))
    setCollapsedGroupKeys(new Set())
  }, [presets, columns])

  const clearAllConditions = useCallback(() => {
    setWorking((current) => ({
      ...current,
      search: '',
      filters: [],
      groupBy: resolvedProtection.lockGrouping ? current.groupBy : null,
      sorts: resolvedProtection.lockSorting ? current.sorts : [],
      frozenCols: resolvedProtection.lockFreeze ? current.frozenCols : [],
      hiddenCols: resolvedProtection.lockColumnVisibility ? current.hiddenCols : [],
    }))
    setCollapsedGroupKeys(new Set())
  }, [resolvedProtection.lockGrouping, resolvedProtection.lockSorting, resolvedProtection.lockFreeze, resolvedProtection.lockColumnVisibility])

  const setSearch = useCallback((search: string) => {
    setWorking((current) => (current.search === search ? current : { ...current, search }))
  }, [])

  const addFilter = useCallback((field?: string) => {
    const firstFilterable = columns.find((col) => col.key === field) ?? columns.find((col) => col.filterable !== false && !col.pinnedEnd) ?? columns[0]
    if (!firstFilterable) return
    const filterType = inferColumnFilterType(firstFilterable)
    const defaultOp = operatorsForFilterType(filterType)[0] ?? 'contains'
    const id = `flt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    setWorking((current) => ({
      ...current,
      filters: [...current.filters, { id, field: firstFilterable.key, op: defaultOp, value: '' }],
    }))
  }, [columns])

  const updateFilter = useCallback((id: string, patch: Partial<Omit<TableViewFilterCondition, 'id'>>) => {
    setWorking((current) => ({
      ...current,
      filters: current.filters.map((item) => {
        if (item.id !== id) return item
        const nextField = patch.field ?? item.field
        let nextOp: TableViewFilterOperator = patch.op ?? item.op
        if (patch.field && patch.field !== item.field && !patch.op) {
          const col = columns.find((c) => c.key === nextField)
          if (col) {
            const ops = operatorsForFilterType(inferColumnFilterType(col))
            if (!ops.includes(nextOp)) nextOp = ops[0]
          }
        }
        return {
          ...item,
          ...patch,
          field: nextField,
          op: nextOp,
        }
      }),
    }))
  }, [columns])

  const removeFilter = useCallback((id: string) => {
    setWorking((current) => ({
      ...current,
      filters: current.filters.filter((item) => item.id !== id),
    }))
  }, [])

  const clearFilters = useCallback(() => {
    setWorking((current) => (current.filters.length === 0 ? current : { ...current, filters: [] }))
  }, [])

  const setGroupBy = useCallback((field: string | null) => {
    if (resolvedProtection.lockGrouping) return
    if (field !== null) {
      const col = columns.find((c) => c.key === field)
      if (!col || !isColumnGroupable(col)) return
    }
    setCollapsedGroupKeys(new Set())
    setWorking((current) => (current.groupBy === field ? current : { ...current, groupBy: field }))
  }, [resolvedProtection.lockGrouping, columns])

  const toggleGroupCollapse = useCallback((groupKey: string) => {
    setCollapsedGroupKeys((current) => {
      const next = new Set(current)
      if (next.has(groupKey)) next.delete(groupKey)
      else next.add(groupKey)
      return next
    })
  }, [])

  const setAllGroupsCollapsed = useCallback((groupKeys: readonly string[], collapsed: boolean) => {
    setCollapsedGroupKeys(collapsed ? new Set(groupKeys) : new Set())
  }, [])

  const toggleSort = useCallback((field: string) => {
    if (resolvedProtection.lockSorting) return
    setWorking((current) => ({
      ...current,
      sorts: toggleSortInStack(current.sorts, field),
    }))
  }, [resolvedProtection.lockSorting])

  const setPrimarySort = useCallback((field: string, direction: TableSortOrder) => {
    if (resolvedProtection.lockSorting) return
    setWorking((current) => ({
      ...current,
      sorts: setPrimarySortInStack(current.sorts, field, direction),
    }))
  }, [resolvedProtection.lockSorting])

  const addSort = useCallback((field?: string) => {
    if (resolvedProtection.lockSorting) return
    setWorking((current) => {
      const used = new Set(current.sorts.map((s) => s.field))
      const candidate = (field ? columns.find((c) => c.key === field) : undefined)
        ?? columns.find((c) => !used.has(c.key) && c.sortable !== false && !c.pinnedEnd)
        ?? columns[0]
      if (!candidate || used.has(candidate.key)) return current
      return {
        ...current,
        sorts: [...current.sorts, { field: candidate.key, direction: 'asc' }],
      }
    })
  }, [resolvedProtection.lockSorting, columns])

  const updateSort = useCallback((index: number, patch: Partial<{ field: string; direction: TableSortOrder }>) => {
    if (resolvedProtection.lockSorting) return
    setWorking((current) => {
      if (index < 0 || index >= current.sorts.length) return current
      const next = current.sorts.map((item, idx) => (idx === index ? { ...item, ...patch } : item))
      return { ...current, sorts: next }
    })
  }, [resolvedProtection.lockSorting])

  const removeSort = useCallback((index: number) => {
    if (resolvedProtection.lockSorting) return
    setWorking((current) => ({
      ...current,
      sorts: current.sorts.filter((_, idx) => idx !== index),
    }))
  }, [resolvedProtection.lockSorting])

  const moveSort = useCallback((fromIndex: number, toIndex: number) => {
    if (resolvedProtection.lockSorting) return
    setWorking((current) => {
      if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= current.sorts.length || toIndex >= current.sorts.length) {
        return current
      }
      const next = [...current.sorts]
      const [moved] = next.splice(fromIndex, 1)
      next.splice(toIndex, 0, moved)
      return { ...current, sorts: next }
    })
  }, [resolvedProtection.lockSorting])

  const clearSorts = useCallback(() => {
    if (resolvedProtection.lockSorting) return
    setWorking((current) => (current.sorts.length === 0 ? current : { ...current, sorts: [] }))
  }, [resolvedProtection.lockSorting])

  const toggleFreeze = useCallback((columnKey: string) => {
    if (resolvedProtection.lockFreeze) return
    const col = columns.find((c) => c.key === columnKey)
    if (!col || !isColumnFreezable(col)) return
    setWorking((current) => {
      const exists = current.frozenCols.includes(columnKey)
      return {
        ...current,
        frozenCols: exists
          ? current.frozenCols.filter((k) => k !== columnKey)
          : [...current.frozenCols, columnKey],
      }
    })
  }, [resolvedProtection.lockFreeze, columns])

  const freezeUpTo = useCallback((columnKey: string, visibleOrder: readonly string[]) => {
    if (resolvedProtection.lockFreeze) return
    const index = visibleOrder.indexOf(columnKey)
    if (index < 0) return
    const nextFrozen = visibleOrder.slice(0, index + 1).filter((key) => {
      const col = columns.find((c) => c.key === key)
      return Boolean(col && isColumnFreezable(col))
    })
    setWorking((current) => ({ ...current, frozenCols: nextFrozen }))
  }, [resolvedProtection.lockFreeze, columns])

  const freezeFirstN = useCallback((count: number, visibleOrder: readonly string[]) => {
    if (resolvedProtection.lockFreeze) return
    const clamped = Math.max(0, Math.min(count, visibleOrder.length))
    const nextFrozen = visibleOrder.slice(0, clamped).filter((key) => {
      const col = columns.find((c) => c.key === key)
      return Boolean(col && isColumnFreezable(col))
    })
    setWorking((current) => ({ ...current, frozenCols: nextFrozen }))
  }, [resolvedProtection.lockFreeze, columns])

  const clearFreeze = useCallback(() => {
    if (resolvedProtection.lockFreeze) return
    setWorking((current) => (current.frozenCols.length === 0 ? current : { ...current, frozenCols: [] }))
  }, [resolvedProtection.lockFreeze])

  const toggleColumnVisible = useCallback((columnKey: string) => {
    if (resolvedProtection.lockColumnVisibility) return
    const col = columns.find((c) => c.key === columnKey)
    if (!col || !isColumnHideable(col)) return
    setWorking((current) => {
      const hidden = current.hiddenCols.includes(columnKey)
      if (hidden) {
        return {
          ...current,
          hiddenCols: current.hiddenCols.filter((k) => k !== columnKey),
        }
      }
      return {
        ...current,
        hiddenCols: [...current.hiddenCols, columnKey],
        frozenCols: current.frozenCols.filter((k) => k !== columnKey),
      }
    })
  }, [resolvedProtection.lockColumnVisibility, columns])

  const showAllColumns = useCallback(() => {
    if (resolvedProtection.lockColumnVisibility) return
    setWorking((current) => (current.hiddenCols.length === 0 ? current : { ...current, hiddenCols: [] }))
  }, [resolvedProtection.lockColumnVisibility])

  const reorderColumn = useCallback((fromKey: string, toKey: string) => {
    if (resolvedProtection.lockColumnOrder) return
    if (fromKey === toKey) return
    setWorking((current) => ({
      ...current,
      colOrder: reorderColumnKey(current.colOrder, fromKey, toKey),
    }))
  }, [resolvedProtection.lockColumnOrder])

  const stepColumn = useCallback((columnKey: string, delta: -1 | 1) => {
    if (resolvedProtection.lockColumnOrder) return
    setWorking((current) => ({
      ...current,
      colOrder: stepColumnKey(current.colOrder, columnKey, delta),
    }))
  }, [resolvedProtection.lockColumnOrder])

  const setColumnWidth = useCallback((columnKey: string, pixelWidth: number) => {
    setWorking((current) => ({
      ...current,
      columnWidths: {
        ...(current.columnWidths ?? {}),
        [columnKey]: Math.round(pixelWidth),
      },
    }))
  }, [])

  const resetColumnOrder = useCallback(() => {
    if (resolvedProtection.lockColumnOrder) return
    setWorking((current) => ({
      ...current,
      colOrder: columns.map((col) => col.key),
    }))
  }, [resolvedProtection.lockColumnOrder, columns])

  return {
    views: snapshot.views,
    activeViewId: activeView.id,
    activeView,
    working,
    isDirty,
    syncState,
    syncError,
    userLabel: resolvedAdapter.userLabel,
    protection: resolvedProtection,
    collapsedGroupKeys,
    selectView,
    saveCurrentView,
    saveAsNewView,
    renameView,
    deleteView,
    discardChanges,
    resetToSystemDefault,
    clearAllConditions,
    setSearch,
    addFilter,
    updateFilter,
    removeFilter,
    clearFilters,
    setGroupBy,
    toggleGroupCollapse,
    setAllGroupsCollapsed,
    toggleSort,
    setPrimarySort,
    addSort,
    updateSort,
    removeSort,
    moveSort,
    clearSorts,
    toggleFreeze,
    freezeUpTo,
    freezeFirstN,
    clearFreeze,
    toggleColumnVisible,
    showAllColumns,
    reorderColumn,
    stepColumn,
    setColumnWidth,
    resetColumnOrder,
  }
}
