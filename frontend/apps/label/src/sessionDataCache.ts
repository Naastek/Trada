import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'
import type { Catalog, Template } from './model'

const LABEL_BOOTSTRAP_CACHE_KEY = 'trada.label.bootstrap.v1'
const LABEL_CATALOG_CACHE_KEY = 'trada.label.catalog.v1'
const SHELL_SESSION_STORAGE_KEY = 'trada.shell.session.v1'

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

interface CachedLabelEnvelope {
  version: 1
  authUserId: string
  savedAt: number
  bootstrapEtag?: string
  templateEtag?: string
  payload: LabelBootstrapCachePayload
}

interface CachedLabelCatalogEnvelope {
  version: 1
  authUserId: string
  savedAt: number
  etag?: string
  catalog: Catalog
}

const memoryBootstrapCache = new Map<string, CachedLabelEnvelope>()
const memoryCatalogCache = new Map<string, CachedLabelCatalogEnvelope>()
let storageListenersBound = false

function bindStorageInvalidationListeners(): void {
  if (storageListenersBound || typeof window === 'undefined') return
  storageListenersBound = true
  window.addEventListener('storage', (event) => {
    if (event.key === SESSION_REVOKED_STORAGE_KEY) {
      clearLabelSessionCache()
      return
    }
    if (event.key === SHELL_SESSION_STORAGE_KEY && !event.newValue) {
      clearLabelSessionCache()
    }
  })
}

function readRevokedAtMs(): number {
  if (typeof window === 'undefined') return 0
  try {
    const raw = window.localStorage.getItem(SESSION_REVOKED_STORAGE_KEY)
    if (!raw) return 0
    const ts = Number(raw.split(':')[0])
    return Number.isFinite(ts) ? ts : 0
  } catch {
    return 0
  }
}

function isCacheDisabled(): boolean {
  if (typeof window === 'undefined') return true
  if (isReadOnlyPreviewActive()) return true
  try {
    const params = new URLSearchParams(window.location.search)
    if (params.has('passauthDebug') || params.get('integrationEmbed') === '1') return true
  } catch {
    return true
  }
  return false
}

function isValidTimestamp(savedAt: number): boolean {
  return Number.isFinite(savedAt) && savedAt >= readRevokedAtMs()
}

export function readCachedLabelBootstrapEntry(expectedAuthUserId?: string | null): LabelBootstrapCacheEntry | null {
  if (isCacheDisabled() || !expectedAuthUserId) return null
  bindStorageInvalidationListeners()
  const mem = memoryBootstrapCache.get(expectedAuthUserId)
  if (mem && isValidTimestamp(mem.savedAt)) {
    return { payload: mem.payload, bootstrapEtag: mem.bootstrapEtag, templateEtag: mem.templateEtag }
  }
  if (mem) memoryBootstrapCache.delete(expectedAuthUserId)
  try {
    const raw = window.localStorage.getItem(`${LABEL_BOOTSTRAP_CACHE_KEY}:${expectedAuthUserId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedLabelEnvelope> | null
    if (!parsed || parsed.version !== 1 || parsed.authUserId !== expectedAuthUserId || !parsed.payload || typeof parsed.savedAt !== 'number') {
      return null
    }
    if (!isValidTimestamp(parsed.savedAt)) {
      window.localStorage.removeItem(`${LABEL_BOOTSTRAP_CACHE_KEY}:${expectedAuthUserId}`)
      return null
    }
    const bootstrapEtag = typeof parsed.bootstrapEtag === 'string' && parsed.bootstrapEtag ? parsed.bootstrapEtag : undefined
    const templateEtag = typeof parsed.templateEtag === 'string' && parsed.templateEtag ? parsed.templateEtag : undefined
    const envelope: CachedLabelEnvelope = {
      version: 1,
      authUserId: expectedAuthUserId,
      savedAt: parsed.savedAt,
      ...(bootstrapEtag ? { bootstrapEtag } : {}),
      ...(templateEtag ? { templateEtag } : {}),
      payload: parsed.payload,
    }
    memoryBootstrapCache.set(expectedAuthUserId, envelope)
    return { payload: parsed.payload, bootstrapEtag, templateEtag }
  } catch {
    return null
  }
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
  if (isCacheDisabled()) return
  const authUserId = payload.actor.authUserId
  if (!authUserId) return
  bindStorageInvalidationListeners()
  const existing = memoryBootstrapCache.get(authUserId)
  const bootstrapEtag = etags?.bootstrapEtag !== undefined
    ? (etags.bootstrapEtag || undefined)
    : existing?.bootstrapEtag
  const templateEtag = etags?.templateEtag !== undefined
    ? (etags.templateEtag || undefined)
    : existing?.templateEtag
  const envelope: CachedLabelEnvelope = {
    version: 1,
    authUserId,
    savedAt: Date.now(),
    ...(bootstrapEtag ? { bootstrapEtag } : {}),
    ...(templateEtag ? { templateEtag } : {}),
    payload,
  }
  memoryBootstrapCache.set(authUserId, envelope)
  try {
    window.localStorage.setItem(`${LABEL_BOOTSTRAP_CACHE_KEY}:${authUserId}`, JSON.stringify(envelope))
  } catch {
    // Graceful degradation to in-memory cache when localStorage quota is exceeded.
  }
}

export function readCachedLabelCatalogEntry(expectedAuthUserId?: string | null): LabelCatalogCacheEntry | null {
  if (isCacheDisabled() || !expectedAuthUserId) return null
  bindStorageInvalidationListeners()
  const mem = memoryCatalogCache.get(expectedAuthUserId)
  if (mem && isValidTimestamp(mem.savedAt)) {
    return { catalog: mem.catalog, etag: mem.etag }
  }
  if (mem) memoryCatalogCache.delete(expectedAuthUserId)
  try {
    const raw = window.localStorage.getItem(`${LABEL_CATALOG_CACHE_KEY}:${expectedAuthUserId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedLabelCatalogEnvelope> | null
    if (!parsed || parsed.version !== 1 || parsed.authUserId !== expectedAuthUserId || !parsed.catalog || typeof parsed.savedAt !== 'number') {
      return null
    }
    if (!isValidTimestamp(parsed.savedAt)) {
      window.localStorage.removeItem(`${LABEL_CATALOG_CACHE_KEY}:${expectedAuthUserId}`)
      return null
    }
    const etag = typeof parsed.etag === 'string' && parsed.etag ? parsed.etag : undefined
    const envelope: CachedLabelCatalogEnvelope = {
      version: 1,
      authUserId: expectedAuthUserId,
      savedAt: parsed.savedAt,
      ...(etag ? { etag } : {}),
      catalog: parsed.catalog,
    }
    memoryCatalogCache.set(expectedAuthUserId, envelope)
    return { catalog: parsed.catalog, etag }
  } catch {
    return null
  }
}

export function writeCachedLabelCatalog(authUserId: string, catalog: Catalog, etag?: string | null): void {
  if (isCacheDisabled() || !authUserId) return
  bindStorageInvalidationListeners()
  const normalizedEtag = typeof etag === 'string' && etag ? etag : undefined
  const envelope: CachedLabelCatalogEnvelope = {
    version: 1,
    authUserId,
    savedAt: Date.now(),
    ...(normalizedEtag ? { etag: normalizedEtag } : {}),
    catalog,
  }
  memoryCatalogCache.set(authUserId, envelope)
  try {
    window.localStorage.setItem(`${LABEL_CATALOG_CACHE_KEY}:${authUserId}`, JSON.stringify(envelope))
  } catch {
    // Graceful degradation to in-memory cache when localStorage quota is exceeded.
  }
}

export function clearLabelSessionCache(): void {
  memoryBootstrapCache.clear()
  memoryCatalogCache.clear()
  if (typeof window === 'undefined') return
  for (const storage of [window.localStorage, window.sessionStorage]) {
    try {
      const keysToRemove: string[] = []
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index)
        if (key && (key.startsWith(`${LABEL_BOOTSTRAP_CACHE_KEY}:`) || key.startsWith(`${LABEL_CATALOG_CACHE_KEY}:`))) {
          keysToRemove.push(key)
        }
      }
      for (const key of keysToRemove) {
        storage.removeItem(key)
      }
    } catch {
      // Ignore storage errors.
    }
  }
}
