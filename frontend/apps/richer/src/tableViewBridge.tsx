import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import {
  TableViewProvider,
  type TableViewConfig as UiTableViewConfig,
  type TableViewDefinition as UiTableViewDefinition,
  type TableViewFilterCondition as UiTableViewFilterCondition,
  type TableViewFilterOperator as UiTableViewFilterOperator,
  type TableViewPersistenceAdapter as UiTableViewPersistenceAdapter,
  type TableViewSnapshot as UiTableViewSnapshot,
} from '@trada/ui/table'
import {
  TableViewPreferenceProvider,
  useTableViewPreferenceContext,
} from '../../../integrations/tableViewPreference'
import type {
  SavedTableView,
  TableViewConfig as PrefTableViewConfig,
  TableViewFilterOperator as PrefTableViewFilterOperator,
  TableViewFilterRule,
  TableViewTableState,
} from '../../../integrations/tableViewPreference/types'

const UI_TO_PREF_OPERATOR: Record<UiTableViewFilterOperator, PrefTableViewFilterOperator> = {
  contains: 'contains',
  notContains: 'not_contains',
  eq: 'eq',
  neq: 'neq',
  gt: 'gt',
  gte: 'gte',
  lt: 'lt',
  lte: 'lte',
  isEmpty: 'empty',
  isNotEmpty: 'not_empty',
}

const PREF_TO_UI_OPERATOR: Partial<Record<PrefTableViewFilterOperator, UiTableViewFilterOperator>> = {
  contains: 'contains',
  not_contains: 'notContains',
  eq: 'eq',
  neq: 'neq',
  gt: 'gt',
  gte: 'gte',
  lt: 'lt',
  lte: 'lte',
  empty: 'isEmpty',
  not_empty: 'isNotEmpty',
}

export function uiConfigToPrefConfig(config: UiTableViewConfig): PrefTableViewConfig {
  const filters: TableViewFilterRule[] = config.filters.map((filter) => ({
    id: filter.id,
    field: filter.field,
    operator: UI_TO_PREF_OPERATOR[filter.op],
    value: filter.value,
  }))
  return {
    search: config.search,
    filters,
    sorts: config.sorts.map((sort) => ({ field: sort.field, direction: sort.direction })),
    groupBy: config.groupBy ? [config.groupBy] : [],
    frozenColumns: [...config.frozenCols],
    columnConfig: {
      order: [...config.colOrder],
      hidden: [...config.hiddenCols],
      pinned: [...config.frozenCols],
      widths: config.columnWidths ? { ...config.columnWidths } : {},
    },
  }
}

export function prefConfigToUiConfig(config: PrefTableViewConfig): UiTableViewConfig {
  const filters: UiTableViewFilterCondition[] = []
  for (const [index, rule] of (config.filters ?? []).entries()) {
    const op = PREF_TO_UI_OPERATOR[rule.operator]
    if (!op) continue
    filters.push({
      id: rule.id ?? `f-${index}`,
      field: rule.field,
      op,
      value: rule.value === null || rule.value === undefined ? '' : String(rule.value),
    })
  }
  const frozenCols = config.frozenColumns ?? config.columnConfig?.pinned ?? []
  return {
    search: config.search ?? '',
    filters,
    groupBy: config.groupBy?.[0] ?? null,
    sorts: (config.sorts ?? []).map((sort) => ({ field: sort.field, direction: sort.direction })),
    frozenCols: [...frozenCols],
    hiddenCols: [...(config.columnConfig?.hidden ?? [])],
    colOrder: [...(config.columnConfig?.order ?? [])],
    columnWidths: config.columnConfig?.widths ? { ...config.columnConfig.widths } : {},
  }
}

export function prefStateToUiSnapshot(
  tableId: string,
  state: TableViewTableState,
  revision?: number | null,
  updatedAt?: string | null,
): UiTableViewSnapshot | null {
  if (!state.views.length) return null
  const views: UiTableViewDefinition[] = state.views.map((view) => ({
    id: view.id,
    name: view.name,
    isPreset: view.isDefault,
    config: prefConfigToUiConfig(view.config),
  }))
  const activeViewId = state.activeViewId && views.some((v) => v.id === state.activeViewId)
    ? state.activeViewId
    : views[0].id
  return {
    schemaVersion: state.schemaVersion,
    tableId,
    activeViewId,
    views,
    revision: revision ?? undefined,
    updatedAt: updatedAt ?? undefined,
  }
}

export function uiSnapshotToPrefState(snapshot: UiTableViewSnapshot): TableViewTableState {
  const views: SavedTableView[] = snapshot.views.map((view) => ({
    id: view.id,
    name: view.name,
    isDefault: view.isPreset,
    config: uiConfigToPrefConfig(view.config),
  }))
  return {
    schemaVersion: snapshot.schemaVersion,
    activeViewId: snapshot.activeViewId,
    views,
  }
}

function RicherTableViewAdapterHost({
  authUserId,
  preview,
  userLabel,
  children,
}: {
  authUserId: string | null
  preview: boolean
  userLabel?: string
  children: ReactNode
}) {
  const registry = useTableViewPreferenceContext()
  const retainedRef = useRef<Map<string, () => void>>(new Map())

  useEffect(() => {
    const retained = retainedRef.current
    return () => {
      for (const release of retained.values()) {
        release()
      }
      retained.clear()
    }
  }, [registry])

  const adapter = useMemo<UiTableViewPersistenceAdapter>(() => {
    const readOnly = preview || !authUserId
    const ensureRetained = (tableId: string) => {
      if (!registry) return null
      const controller = registry.getController(tableId)
      if (!retainedRef.current.has(tableId)) {
        retainedRef.current.set(tableId, registry.retain(tableId, controller))
      }
      return controller
    }

    return {
      readOnly,
      userLabel,
      readLocal(tableId) {
        if (!registry || preview || !authUserId) return null
        const controller = registry.getController(tableId)
        const snap = controller.getSnapshot()
        return prefStateToUiSnapshot(tableId, snap.state, snap.revision)
      },
      async load(tableId) {
        if (!registry || preview || !authUserId) return null
        const controller = ensureRetained(tableId)
        if (!controller) return null
        await controller.refresh()
        const snap = controller.getSnapshot()
        if (snap.error && !snap.silentError && !snap.conflictRecovered) {
          throw new Error(snap.error)
        }
        return prefStateToUiSnapshot(tableId, snap.state, snap.revision)
      },
      async save(tableId, snapshot) {
        if (!registry || preview || !authUserId) return snapshot
        const controller = ensureRetained(tableId)
        if (!controller) return snapshot
        controller.saveState(uiSnapshotToPrefState(snapshot))
        return snapshot
      },
    }
  }, [registry, authUserId, preview, userLabel])

  return <TableViewProvider adapter={adapter}>{children}</TableViewProvider>
}

export function RicherTableViewProvider({
  authUserId,
  userLabel,
  preview,
  toastEventName = 'richer:toast',
  children,
}: {
  authUserId: string | null
  userLabel?: string
  preview?: boolean
  toastEventName?: string
  children: ReactNode
}) {
  const effectivePreview = preview ?? isReadOnlyPreviewActive()
  return (
    <TableViewPreferenceProvider
      authUserId={authUserId}
      preview={effectivePreview}
      toastEventName={toastEventName}
    >
      <RicherTableViewAdapterHost
        authUserId={authUserId}
        preview={effectivePreview}
        userLabel={userLabel}
      >
        {children}
      </RicherTableViewAdapterHost>
    </TableViewPreferenceProvider>
  )
}
