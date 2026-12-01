import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { usePreviewChrome } from '@trada/ui/shell'
import { SESSION_REVOKED_EVENT, SESSION_REVOKED_STORAGE_KEY, notifySessionRevoked } from '@trada/ui/sessionGuard'
import { createToastDispatcher } from '@trada/ui/toast'
import {
  TABLE_VIEW_CACHE_PREFIX,
  createTableViewPreferenceController,
  tableViewCacheKey,
  type TableViewPreferenceController,
} from './tableViewPreferenceController'
import {
  normalizeTableViewState,
  type TableViewPersistenceAdapter,
  type TableViewPersistenceSnapshot,
} from './types'

export * from './types'
export {
  TABLE_VIEW_CACHE_PREFIX,
  createTableViewPreferenceController,
  tableViewCacheKey,
  type TableViewPreferenceController,
  type TableViewPreferenceControllerOptions,
} from './tableViewPreferenceController'

interface TableViewPreferenceRegistry {
  authUserId: string | null
  isPreview: boolean
  toastEventName?: string
  /** Pure lookup/creation without starting side effects; safe to call during render. */
  getController: (tableId: string) => TableViewPreferenceController
  /** Paired effect subscription: increments refCount and starts the controller if inactive. */
  retain: (tableId: string, controller: TableViewPreferenceController) => () => void
  refreshTable: (tableId: string) => void
  refreshAll: () => void
  revokeAll: () => void
  disposeAll: () => void
}

const TableViewPreferenceContext = createContext<TableViewPreferenceRegistry | null>(null)

interface ManagedEntry {
  controller: TableViewPreferenceController
  refCount: number
}

/**
 * Mount inside an authenticated App root with the actual PassAuth actor ID.
 * Manages per-table local-first + cloud-sync controllers and enforces readonly preview isolation.
 */
export function TableViewPreferenceProvider({
  authUserId,
  preview = false,
  toastEventName,
  debounceMs,
  children,
}: {
  authUserId: string | null
  preview?: boolean
  toastEventName?: string
  debounceMs?: number
  children: ReactNode
}) {
  const previewChrome = usePreviewChrome()
  const isPreview = preview || Boolean(previewChrome?.banner) || isReadOnlyPreviewActive()

  const registry = useMemo<TableViewPreferenceRegistry>(() => {
    const entries = new Map<string, ManagedEntry>()
    return {
      authUserId,
      isPreview,
      toastEventName,
      getController(tableId: string) {
        const existing = entries.get(tableId)
        if (existing) return existing.controller
        const controller = createTableViewPreferenceController({
          authUserId,
          tableId,
          preview: isPreview,
          debounceMs,
        })
        entries.set(tableId, { controller, refCount: 0 })
        return controller
      },
      retain(tableId: string, controller: TableViewPreferenceController) {
        let entry = entries.get(tableId)
        if (!entry || entry.controller !== controller) {
          entry = { controller, refCount: 0 }
          entries.set(tableId, entry)
        }
        entry.refCount += 1
        if (!controller.isActive()) {
          controller.start()
        }
        let released = false
        return () => {
          if (released) return
          released = true
          const current = entries.get(tableId)
          if (!current || current.controller !== controller) return
          current.refCount = Math.max(0, current.refCount - 1)
          if (current.refCount <= 0) {
            controller.flushAndDeactivate()
            entries.delete(tableId)
          }
        }
      },
      refreshTable(tableId: string) {
        const target = entries.get(tableId)
        if (target && target.controller.isActive()) void target.controller.refresh(false, false, false, true)
      },
      refreshAll() {
        for (const entry of entries.values()) {
          if (entry.controller.isActive()) void entry.controller.refresh(false, false, false, true)
        }
      },
      revokeAll() {
        for (const entry of entries.values()) entry.controller.revoke(false)
      },
      disposeAll() {
        for (const entry of entries.values()) entry.controller.dispose()
        entries.clear()
      },
    }
  }, [authUserId, isPreview, toastEventName, debounceMs])

  useEffect(() => () => registry.disposeAll(), [registry])

  useEffect(() => {
    if (!authUserId || isPreview) return
    const accountPrefix = `${TABLE_VIEW_CACHE_PREFIX}${authUserId}:`

    const onStorage = (event: StorageEvent) => {
      if (event.key === SESSION_REVOKED_STORAGE_KEY && event.newValue !== null) {
        registry.revokeAll()
        return
      }
      if (event.key && event.key.startsWith(accountPrefix)) {
        const tableId = event.key.slice(accountPrefix.length)
        registry.refreshTable(tableId)
      }
    }
    const onRevoked = () => registry.revokeAll()
    const onFocus = () => registry.refreshAll()
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) registry.refreshAll()
    }

    window.addEventListener('storage', onStorage)
    window.addEventListener(SESSION_REVOKED_EVENT, onRevoked)
    window.addEventListener('focus', onFocus)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener(SESSION_REVOKED_EVENT, onRevoked)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [authUserId, isPreview, registry])

  return <TableViewPreferenceContext.Provider value={registry}>{children}</TableViewPreferenceContext.Provider>
}

export function useTableViewPreferenceContext() {
  return useContext(TableViewPreferenceContext)
}

export interface UseTableViewPreferenceOptions {
  /** Optional current valid column keys; stale or unpermitted columns are stripped from returned state. */
  validColumnKeys?: readonly string[]
  /** Optional fallback authUserId when used outside TableViewPreferenceProvider. */
  authUserId?: string | null
  /** Optional fallback preview flag when used outside TableViewPreferenceProvider. */
  preview?: boolean
  /** Optional toast event name override. */
  toastEventName?: string
}

export interface UseTableViewPreferenceResult {
  snapshot: TableViewPersistenceSnapshot
  adapter: TableViewPersistenceAdapter
}

/**
 * Subscribe a table (`tableId`) to the local-first + PassAuth cloud-sync persistence layer.
 * Returns a reactive `snapshot` and a stable `adapter` ready to plug into `@trada/ui` `<DataTable>`.
 */
export function useTableViewPreference(
  tableId: string,
  options?: UseTableViewPreferenceOptions,
): UseTableViewPreferenceResult {
  const registry = useContext(TableViewPreferenceContext)
  const fallbackPreviewChrome = usePreviewChrome()

  const controller = useMemo(() => {
    if (registry) {
      return registry.getController(tableId)
    }
    const isPreview = Boolean(options?.preview || fallbackPreviewChrome?.banner || isReadOnlyPreviewActive())
    return createTableViewPreferenceController({
      authUserId: options?.authUserId ?? null,
      tableId,
      preview: isPreview,
    })
  }, [registry, tableId, options?.authUserId, options?.preview, fallbackPreviewChrome?.banner])

  useEffect(() => {
    if (registry) {
      return registry.retain(tableId, controller)
    }
    controller.start()
    return () => controller.flushAndDeactivate()
  }, [registry, tableId, controller])

  const rawSnapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  )

  const toastEventName = options?.toastEventName ?? registry?.toastEventName
  const toast = useMemo(() => (toastEventName ? createToastDispatcher(toastEventName) : null), [toastEventName])

  useEffect(() => {
    if (!rawSnapshot.notifyRevocation) return
    if (rawSnapshot.localOnlyRevocation) window.dispatchEvent(new Event(SESSION_REVOKED_EVENT))
    else notifySessionRevoked()
  }, [rawSnapshot.notifyRevocation, rawSnapshot.localOnlyRevocation])

  useEffect(() => {
    if (rawSnapshot.error && !rawSnapshot.silentError && !rawSnapshot.previewMode && !rawSnapshot.revoked) {
      toast?.(rawSnapshot.error, 'error')
    }
  }, [rawSnapshot.error, rawSnapshot.previewMode, rawSnapshot.revoked, rawSnapshot.silentError, toast])

  const validColumnKeySignature = options?.validColumnKeys ? options.validColumnKeys.join('\u001f') : null
  const snapshot = useMemo<TableViewPersistenceSnapshot>(() => {
    if (!options?.validColumnKeys) return rawSnapshot
    return {
      ...rawSnapshot,
      state: normalizeTableViewState(rawSnapshot.state, { validColumnKeys: options.validColumnKeys }),
    }
  }, [rawSnapshot, validColumnKeySignature])

  return {
    snapshot,
    adapter: controller,
  }
}
