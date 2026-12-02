import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import {
  TableViewProvider,
  type TableViewConfig,
  type TableViewFilterOperator,
  type TableViewPersistenceAdapter,
  type TableViewSnapshot,
} from '@trada/ui/table'
import {
  TABLE_VIEW_SCHEMA_VERSION,
  TableViewPreferenceProvider,
  useTableViewPreferenceContext,
  type TableViewConfig as PrefTableViewConfig,
  type TableViewFilterOperator as PrefFilterOperator,
  type TableViewPersistenceSnapshot,
  type TableViewTableState,
} from '../../../../integrations/tableViewPreference'

function toUiOperator(op: PrefFilterOperator): TableViewFilterOperator {
  switch (op) {
    case 'not_contains':
      return 'notContains'
    case 'empty':
      return 'isEmpty'
    case 'not_empty':
      return 'isNotEmpty'
    case 'eq':
    case 'neq':
    case 'contains':
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte':
      return op
    default:
      return 'contains'
  }
}

function toPrefOperator(op: TableViewFilterOperator): PrefFilterOperator {
  switch (op) {
    case 'notContains':
      return 'not_contains'
    case 'isEmpty':
      return 'empty'
    case 'isNotEmpty':
      return 'not_empty'
    default:
      return op
  }
}

function toUiConfig(config: PrefTableViewConfig): TableViewConfig {
  return {
    search: config.search ?? '',
    filters: (config.filters ?? []).map((f, index) => ({
      id: f.id || `flt-${index}`,
      field: f.field,
      op: toUiOperator(f.operator),
      value: f.value == null ? '' : Array.isArray(f.value) ? f.value.join(',') : String(f.value),
    })),
    groupBy: config.groupBy?.[0] ?? null,
    sorts: (config.sorts ?? []).map((s) => ({ field: s.field, direction: s.direction })),
    frozenCols: [...(config.frozenColumns ?? [])],
    hiddenCols: [...(config.columnConfig?.hidden ?? [])],
    colOrder: [...(config.columnConfig?.order ?? [])],
    ...(config.columnConfig?.widths ? { columnWidths: { ...config.columnConfig.widths } } : {}),
  }
}

function toPrefConfig(config: TableViewConfig): PrefTableViewConfig {
  return {
    ...(config.search ? { search: config.search } : {}),
    filters: config.filters.map((f) => ({
      id: f.id,
      field: f.field,
      operator: toPrefOperator(f.op),
      value: f.value,
    })),
    groupBy: config.groupBy ? [config.groupBy] : [],
    sorts: config.sorts.map((s) => ({ field: s.field, direction: s.direction })),
    frozenColumns: [...config.frozenCols],
    columnConfig: {
      order: [...config.colOrder],
      hidden: [...config.hiddenCols],
      ...(config.columnWidths && Object.keys(config.columnWidths).length > 0
        ? { widths: { ...config.columnWidths } }
        : {}),
    },
  }
}

function toUiSnapshot(tableId: string, snap: TableViewPersistenceSnapshot): TableViewSnapshot | null {
  if (!snap.state.views.length) return null
  return {
    schemaVersion: snap.state.schemaVersion || TABLE_VIEW_SCHEMA_VERSION,
    tableId,
    activeViewId: snap.state.activeViewId ?? snap.state.views[0].id,
    views: snap.state.views.map((view) => ({
      id: view.id,
      name: view.name,
      isPreset: view.isDefault,
      config: toUiConfig(view.config),
    })),
    ...(snap.revision !== null ? { revision: snap.revision } : {}),
  }
}

function toPrefTableState(snapshot: TableViewSnapshot): TableViewTableState {
  return {
    schemaVersion: snapshot.schemaVersion || TABLE_VIEW_SCHEMA_VERSION,
    activeViewId: snapshot.activeViewId,
    views: snapshot.views.map((view) => ({
      id: view.id,
      name: view.name,
      ...(view.isPreset ? { isDefault: true } : {}),
      config: toPrefConfig(view.config),
    })),
  }
}

function TableViewBridge({
  userLabel,
  children,
}: {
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

  const adapter = useMemo<TableViewPersistenceAdapter>(() => {
    const ensureRetained = (tableId: string) => {
      if (!registry) return null
      const controller = registry.getController(tableId)
      if (!retainedRef.current.has(tableId)) {
        retainedRef.current.set(tableId, registry.retain(tableId, controller))
      }
      return controller
    }

    return {
      readOnly: Boolean(registry?.isPreview),
      userLabel,
      readLocal(tableId) {
        if (!registry) return null
        const controller = registry.getController(tableId)
        return toUiSnapshot(tableId, controller.getSnapshot())
      },
      writeLocal() {
        // Local cache is managed atomically by TableViewPreferenceController on save/load.
      },
      async load(tableId) {
        if (!registry || !registry.authUserId || registry.isPreview) {
          return null
        }
        const controller = ensureRetained(tableId)
        if (!controller) return null
        const current = controller.getSnapshot()
        if (current.ready) {
          return toUiSnapshot(tableId, current)
        }
        await new Promise<void>((resolve) => {
          const check = () => {
            if (controller.getSnapshot().ready) {
              unsub()
              resolve()
            }
          }
          const unsub = controller.subscribe(check)
          check()
        })
        return toUiSnapshot(tableId, controller.getSnapshot())
      },
      async save(tableId, snapshot) {
        if (!registry || !registry.authUserId || registry.isPreview) return
        const controller = ensureRetained(tableId)
        if (!controller) return
        controller.saveState(toPrefTableState(snapshot))
      },
    }
  }, [registry, userLabel])

  return <TableViewProvider adapter={adapter}>{children}</TableViewProvider>
}

export function FolioTableViewSyncProvider({
  authUserId,
  userLabel,
  toastEventName,
  children,
}: {
  authUserId: string | null
  userLabel?: string
  toastEventName?: string
  children: ReactNode
}) {
  return (
    <TableViewPreferenceProvider authUserId={authUserId} toastEventName={toastEventName}>
      <TableViewBridge userLabel={userLabel}>{children}</TableViewBridge>
    </TableViewPreferenceProvider>
  )
}
