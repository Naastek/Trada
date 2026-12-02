import { useMemo, type ReactNode } from 'react'
import {
  TABLE_VIEW_SCHEMA_VERSION,
  TableViewProvider,
  type TableViewConfig as UiTableViewConfig,
  type TableViewDefinition as UiTableViewDefinition,
  type TableViewFilterCondition as UiTableViewFilterCondition,
  type TableViewFilterOperator as UiTableViewFilterOperator,
  type TableViewPersistenceAdapter as UiTableViewPersistenceAdapter,
  type TableViewSnapshot as UiTableViewSnapshot,
} from '@trada/ui/table'
import {
  TABLE_VIEW_SCHEMA_VERSION as INTEGRATION_SCHEMA_VERSION,
  useTableViewPreferenceContext,
  type SavedTableView,
  type TableViewConfig as IntegrationTableViewConfig,
  type TableViewFilterOperator as IntegrationFilterOperator,
  type TableViewFilterRule,
  type TableViewTableState,
} from '../../../integrations/tableViewPreference'

const UI_TO_INTEGRATION_OP: Record<UiTableViewFilterOperator, IntegrationFilterOperator> = {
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

const INTEGRATION_TO_UI_OP: Record<string, UiTableViewFilterOperator> = {
  contains: 'contains',
  not_contains: 'notContains',
  notContains: 'notContains',
  eq: 'eq',
  neq: 'neq',
  gt: 'gt',
  gte: 'gte',
  lt: 'lt',
  lte: 'lte',
  empty: 'isEmpty',
  isEmpty: 'isEmpty',
  not_empty: 'isNotEmpty',
  isNotEmpty: 'isNotEmpty',
}

export function integrationConfigToUiConfig(config?: IntegrationTableViewConfig): UiTableViewConfig {
  const filters: UiTableViewFilterCondition[] = (config?.filters ?? []).map((rule, index) => ({
    id: rule.id || `filter-${index}-${rule.field}`,
    field: rule.field,
    op: INTEGRATION_TO_UI_OP[rule.operator] ?? 'contains',
    value: Array.isArray(rule.value)
      ? rule.value.map((v) => String(v ?? '')).join(',')
      : String(rule.value ?? ''),
  }))

  return {
    search: config?.search ?? '',
    filters,
    groupBy: config?.groupBy?.[0] ?? null,
    sorts: (config?.sorts ?? []).map((sort) => ({
      field: sort.field,
      direction: sort.direction === 'desc' ? 'desc' : 'asc',
    })),
    frozenCols: [...(config?.frozenColumns ?? config?.columnConfig?.pinned ?? [])],
    hiddenCols: [...(config?.columnConfig?.hidden ?? [])],
    colOrder: [...(config?.columnConfig?.order ?? [])],
    ...(config?.columnConfig?.widths ? { columnWidths: { ...config.columnConfig.widths } } : {}),
  }
}

export function uiConfigToIntegrationConfig(config: UiTableViewConfig): IntegrationTableViewConfig {
  const filters: TableViewFilterRule[] = config.filters.map((filter) => ({
    id: filter.id,
    field: filter.field,
    operator: UI_TO_INTEGRATION_OP[filter.op] ?? 'contains',
    value: filter.value,
  }))

  return {
    search: config.search,
    filters,
    groupBy: config.groupBy ? [config.groupBy] : [],
    sorts: config.sorts.map((sort) => ({
      field: sort.field,
      direction: sort.direction,
    })),
    frozenColumns: [...config.frozenCols],
    columnConfig: {
      order: [...config.colOrder],
      hidden: [...config.hiddenCols],
      pinned: [...config.frozenCols],
      ...(config.columnWidths ? { widths: { ...config.columnWidths } } : {}),
    },
  }
}

export function integrationStateToUiSnapshot(
  tableId: string,
  state: TableViewTableState,
  revision?: number | null,
): UiTableViewSnapshot | null {
  if (!state.views || state.views.length === 0) return null
  const views: UiTableViewDefinition[] = state.views.map((view) => ({
    id: view.id,
    name: view.name,
    config: integrationConfigToUiConfig(view.config),
  }))
  const activeViewId =
    state.activeViewId && views.some((v) => v.id === state.activeViewId)
      ? state.activeViewId
      : views[0].id

  return {
    schemaVersion: TABLE_VIEW_SCHEMA_VERSION,
    tableId,
    activeViewId,
    views,
    ...(typeof revision === 'number' ? { revision } : {}),
  }
}

export function uiSnapshotToIntegrationState(snapshot: UiTableViewSnapshot): TableViewTableState {
  const views: SavedTableView[] = snapshot.views.map((view) => ({
    id: view.id,
    name: view.name,
    config: uiConfigToIntegrationConfig(view.config),
  }))
  const activeView = snapshot.views.find((v) => v.id === snapshot.activeViewId) ?? snapshot.views[0]
  return {
    schemaVersion: INTEGRATION_SCHEMA_VERSION,
    activeViewId: activeView?.id ?? null,
    views,
    ...(activeView ? { workingConfig: uiConfigToIntegrationConfig(activeView.config) } : {}),
  }
}

export function StokaTableViewProvider({
  userLabel,
  children,
}: {
  userLabel?: string
  children: ReactNode
}) {
  const registry = useTableViewPreferenceContext()

  const adapter = useMemo<UiTableViewPersistenceAdapter>(() => {
    if (!registry) {
      return {
        readOnly: false,
        userLabel,
        readLocal: () => null,
        load: async () => null,
        save: async () => undefined,
      }
    }

    return {
      readOnly: registry.isPreview,
      userLabel,
      readLocal(tableId: string) {
        const controller = registry.getController(tableId)
        const snap = controller.getSnapshot()
        return integrationStateToUiSnapshot(tableId, snap.state, snap.revision)
      },
      async load(tableId: string) {
        const controller = registry.getController(tableId)
        if (!controller.isActive()) {
          controller.start()
        }
        await controller.refresh(false, false, false, true)
        const snap = controller.getSnapshot()
        return integrationStateToUiSnapshot(tableId, snap.state, snap.revision)
      },
      async save(tableId: string, snapshot: UiTableViewSnapshot) {
        if (registry.isPreview) return snapshot
        const controller = registry.getController(tableId)
        if (!controller.isActive()) {
          controller.start()
        }
        controller.saveState(uiSnapshotToIntegrationState(snapshot))
        return snapshot
      },
    }
  }, [registry, userLabel])

  return <TableViewProvider adapter={adapter}>{children}</TableViewProvider>
}
