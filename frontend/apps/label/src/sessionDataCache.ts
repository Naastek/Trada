import { createSessionSwrCache, type SessionSwrCache } from '@trada/ui/sessionDataCache'
import type { Catalog, Template } from './model'

export interface LabelBootstrapCachePayload {
  actor: {
    authUserId: string
    displayName: string
    isPlatformAdmin?: boolean
  }
  template: Template | null
  version: number
  catalog?: Catalog
}

export interface LabelBootstrapCacheEntry {
  payload: LabelBootstrapCachePayload
  bootstrapEtag?: string
  templateEtag?: string
}

export interface LabelCatalogCacheEntry {
  catalog: Catalog
  etag?: string
}

const labelBootstrapCache: SessionSwrCache<LabelBootstrapCacheEntry> = createSessionSwrCache({
  key: 'label.bootstrap.v1',
})

const labelCatalogCache: SessionSwrCache<Catalog> = createSessionSwrCache({
  key: 'label.catalog.v1',
})

export function readCachedLabelBootstrapEntry(expectedAuthUserId?: string | null): LabelBootstrapCacheEntry | null {
  if (!expectedAuthUserId) return null
  return labelBootstrapCache.read(expectedAuthUserId)
}

export function readCachedLabelBootstrap(expectedAuthUserId?: string | null): LabelBootstrapCachePayload | null {
  const entry = readCachedLabelBootstrapEntry(expectedAuthUserId)
  if (!entry) return null
  const catalogEntry = readCachedLabelCatalogEntry(expectedAuthUserId)
  if (catalogEntry && !entry.payload.catalog) {
    return { ...entry.payload, catalog: catalogEntry.catalog }
  }
  return entry.payload
}

export function writeCachedLabelBootstrap(
  payload: LabelBootstrapCachePayload,
  etags?: { bootstrapEtag?: string | null; templateEtag?: string | null },
): void {
  const authUserId = payload.actor.authUserId
  if (!authUserId) return
  const existing = labelBootstrapCache.read(authUserId)
  const bootstrapEtag = etags?.bootstrapEtag !== undefined
    ? (etags.bootstrapEtag || undefined)
    : existing?.bootstrapEtag
  const templateEtag = etags?.templateEtag !== undefined
    ? (etags.templateEtag || undefined)
    : existing?.templateEtag
  labelBootstrapCache.write(
    {
      payload,
      ...(bootstrapEtag ? { bootstrapEtag } : {}),
      ...(templateEtag ? { templateEtag } : {}),
    },
    authUserId,
  )
}

export function readCachedLabelCatalogEntry(expectedAuthUserId?: string | null): LabelCatalogCacheEntry | null {
  if (!expectedAuthUserId) return null
  const record = labelCatalogCache.readWithMeta(expectedAuthUserId)
  if (!record) return null
  return {
    catalog: record.data,
    ...(record.etag ? { etag: record.etag } : {}),
  }
}

export function writeCachedLabelCatalog(authUserId: string, catalog: Catalog, etag?: string | null): void {
  if (!authUserId) return
  labelCatalogCache.write(catalog, authUserId, etag)
}

export function clearLabelSessionCache(): void {
  labelBootstrapCache.clear()
  labelCatalogCache.clear()
}
