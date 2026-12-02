import { useMemo, type ReactNode } from 'react'
import {
  TableViewProvider,
  type TableViewConfig,
  type TableViewDefinition,
  type TableViewFilterCondition,
  type TableViewFilterOperator,
  type TableViewPersistenceAdapter,
  type TableViewSnapshot,
} from '@trada/ui/table'
import {
  TableViewPreferenceProvider,
  useTableViewPreferenceContext,
  type SavedTableView,
  type TableViewConfig as PrefTableViewConfig,
  type TableViewFilterRule,
  type TableViewTableState,
} from '../../../../integrations/tableViewPreference'

function toUiOperator(operator: TableViewFilterRule['operator']): TableViewFilterOperator {
  if (operator === 'not_contains') return 'notContains'
  if (operator === 'empty') return 'isEmpty'
  if (operator === 'not_empty') return 'isNotEmpty'
  if (
    operator === 'contains' ||
    operator === 'eq' ||
    operator === 'neq' ||
    operator === 'gt' ||
    operator === 'gte' ||
    operator === 'lt' ||
    operator === 'lte'
  ) {
    return operator
  }
  return 'contains'
}

function toPrefOperator(operator: TableViewFilterOperator): TableViewFilterRule['operator'] {
  if (operator === 'notContains') return 'not_contains'
  if (operator === 'isEmpty') return 'empty'
  if (operator === 'isNotEmpty') return 'not_empty'
  return operator
}

function toUiConfig(pref?: PrefTableViewConfig): TableViewConfig {
  const filters: TableViewFilterCondition[] = (pref?.filters ?? []).map((rule, index) => ({
    id: rule.id && rule.id.length > 0 ? rule.id : `f-${index}-${rule.field}`,
    field: rule.field,
    op: toUiOperator(rule.operator),
    value: Array.isArray(rule.value)
      ? rule.value.map(String).join(',')
      : rule.value == null
        ? ''
        : String(rule.value),
  }))

  return {
    search: pref?.search ?? '',
    filters,
    groupBy: pref?.groupBy?.[0] ?? null,
    sorts: (pref?.sorts ?? []).map((sort) => ({ field: sort.field, direction: sort.direction })),
    frozenCols: [...(pref?.frozenColumns ?? [])],
    hiddenCols: [...(pref?.columnConfig?.hidden ?? [])],
    colOrder: [...(pref?.columnConfig?.order ?? [])],
    ...(pref?.columnConfig?.widths ? { columnWidths: { ...pref.columnConfig.widths } } : {}),
  }
}

function toPrefConfig(ui: TableViewConfig): PrefTableViewConfig {
  const filters: TableViewFilterRule[] = ui.filters.map((filter) => ({
    id: filter.id,
    field: filter.field,
    operator: toPrefOperator(filter.op),
    value: filter.value,
  }))
  const columnConfig: NonNullable<PrefTableViewConfig['columnConfig']> = {}
  if (ui.colOrder.length > 0) columnConfig.order = [...ui.colOrder]
  if (ui.hiddenCols.length > 0) columnConfig.hidden = [...ui.hiddenCols]
  if (ui.columnWidths && Object.keys(ui.columnWidths).length > 0) {
    columnConfig.widths = { ...ui.columnWidths }
  }

  return {
    ...(ui.search ? { search: ui.search } : {}),
    ...(filters.length > 0 ? { filters } : {}),
    ...(ui.groupBy ? { groupBy: [ui.groupBy] } : {}),
    ...(ui.sorts.length > 0 ? { sorts: ui.sorts.map((sort) => ({ field: sort.field, direction: sort.direction })) } : {}),
    ...(ui.frozenCols.length > 0 ? { frozenColumns: [...ui.frozenCols] } : {}),
    ...(Object.keys(columnConfig).length > 0 ? { columnConfig } : {}),
  }
}

function toUiSnapshot(
  tableId: string,
  state: TableViewTableState,
  revision?: number | null,
): TableViewSnapshot | null {
  if (state.views.length === 0 && !state.activeViewId) return null
  return {
    schemaVersion: state.schemaVersion,
    tableId,
    activeViewId: state.activeViewId ?? state.views[0]?.id ?? 'default',
    views: state.views.map((view): TableViewDefinition => ({
      id: view.id,
      name: view.name,
      config: toUiConfig(view.config),
    })),
    ...(typeof revision === 'number' ? { revision } : {}),
  }
}

function toPrefState(snapshot: TableViewSnapshot): TableViewTableState {
  const views: SavedTableView[] = snapshot.views.map((view) => ({
    id: view.id,
    name: view.name,
    config: toPrefConfig(view.config),
  }))
  return {
    schemaVersion: snapshot.schemaVersion,
    activeViewId: snapshot.activeViewId,
    views,
  }
}

function TableViewProviderBridge({ userLabel, children }: { userLabel?: string; children: ReactNode }) {
  const registry = useTableViewPreferenceContext()

  const adapter = useMemo<TableViewPersistenceAdapter>(
    () => ({
      readOnly: Boolean(registry?.isPreview || !registry?.authUserId),
      userLabel,
      readLocal(tableId) {
        if (!registry) return null
        const controller = registry.getController(tableId)
        const snap = controller.getSnapshot()
        return toUiSnapshot(tableId, snap.state, snap.revision)
      },
      async load(tableId) {
        if (!registry) return null
        const controller = registry.getController(tableId)
        if (!controller.isActive()) controller.start()
        await controller.refresh(true, false, false, true)
        const snap = controller.getSnapshot()
        if (snap.error && !snap.silentError && !snap.previewMode && !snap.revoked) {
          throw new Error(snap.error)
        }
        return toUiSnapshot(tableId, snap.state, snap.revision)
      },
      async save(tableId, snapshot) {
        if (!registry) return snapshot
        const controller = registry.getController(tableId)
        if (!controller.isActive()) controller.start()
        controller.saveState(toPrefState(snapshot))
        return snapshot
      },
    }),
    [registry, userLabel],
  )

  return <TableViewProvider adapter={adapter}>{children}</TableViewProvider>
}

export function TableViewSyncProvider({
  authUserId,
  preview = false,
  toastEventName,
  userLabel,
  children,
}: {
  authUserId: string | null
  preview?: boolean
  toastEventName?: string
  userLabel?: string
  children: ReactNode
}) {
  return (
    <TableViewPreferenceProvider
      authUserId={authUserId}
      preview={preview}
      toastEventName={toastEventName}
    >
      <TableViewProviderBridge userLabel={userLabel}>{children}</TableViewProviderBridge>
    </TableViewPreferenceProvider>
  )
}
