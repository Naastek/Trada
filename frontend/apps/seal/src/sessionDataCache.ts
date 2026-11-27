import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'
import type { BootstrapPayload } from './api/client'
import type { FeishuBatchWorkbench } from '../shared/types'

const SEAL_BOOTSTRAP_CACHE_KEY = 'trada.seal.bootstrap.v1'
const SHELL_SESSION_STORAGE_KEY = 'trada.shell.session.v1'

interface CachedSealBootstrapEnvelope {
  version: 1
  authUserId: string
  savedAt: number
  etag?: string
  payload: BootstrapPayload
}

const memoryBootstrapCache = new Map<string, CachedSealBootstrapEnvelope>()
const memoryFeishuBatchCache = new Map<string, { savedAt: number; value: FeishuBatchWorkbench }>()
let storageListenersBound = false

function bindStorageInvalidationListeners(): void {
  if (storageListenersBound || typeof window === 'undefined') return
  storageListenersBound = true
  window.addEventListener('storage', (event) => {
    if (event.key === SESSION_REVOKED_STORAGE_KEY) {
      clearSealSessionCache()
      return
    }
    if (event.key === SHELL_SESSION_STORAGE_KEY && !event.newValue) {
      clearSealSessionCache()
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

export function readCachedSealBootstrapEntry(
  expectedAuthUserId?: string | null,
): { payload: BootstrapPayload; etag?: string } | null {
  if (isCacheDisabled() || !expectedAuthUserId) return null
  bindStorageInvalidationListeners()
  const mem = memoryBootstrapCache.get(expectedAuthUserId)
  if (mem && isValidTimestamp(mem.savedAt)) return { payload: mem.payload, etag: mem.etag }
  if (mem) memoryBootstrapCache.delete(expectedAuthUserId)
  try {
    const raw = window.localStorage.getItem(`${SEAL_BOOTSTRAP_CACHE_KEY}:${expectedAuthUserId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedSealBootstrapEnvelope> | null
    if (!parsed || parsed.version !== 1 || parsed.authUserId !== expectedAuthUserId || !parsed.payload || typeof parsed.savedAt !== 'number') {
      return null
    }
    if (!isValidTimestamp(parsed.savedAt) || parsed.payload.restrictedContent) {
      window.localStorage.removeItem(`${SEAL_BOOTSTRAP_CACHE_KEY}:${expectedAuthUserId}`)
      return null
    }
    const etag = typeof parsed.etag === 'string' && parsed.etag ? parsed.etag : undefined
    memoryBootstrapCache.set(expectedAuthUserId, {
      version: 1,
      authUserId: expectedAuthUserId,
      savedAt: parsed.savedAt,
      ...(etag ? { etag } : {}),
      payload: parsed.payload,
    })
    return { payload: parsed.payload, etag }
  } catch {
    return null
  }
}

export function readCachedSealBootstrap(expectedAuthUserId?: string | null): BootstrapPayload | null {
  return readCachedSealBootstrapEntry(expectedAuthUserId)?.payload ?? null
}

export function writeCachedSealBootstrap(payload: BootstrapPayload, etag?: string | null): void {
  if (isCacheDisabled() || payload.restrictedContent) return
  const authUserId = payload.currentUser.authUserId
  if (!authUserId) return
  bindStorageInvalidationListeners()
  const existing = memoryBootstrapCache.get(authUserId)
  const resolvedEtag = etag !== undefined ? (etag || undefined) : existing?.etag
  const envelope: CachedSealBootstrapEnvelope = {
    version: 1,
    authUserId,
    savedAt: Date.now(),
    ...(resolvedEtag ? { etag: resolvedEtag } : {}),
    payload,
  }
  memoryBootstrapCache.set(authUserId, envelope)
  try {
    window.localStorage.setItem(`${SEAL_BOOTSTRAP_CACHE_KEY}:${authUserId}`, JSON.stringify(envelope))
  } catch {
    // Graceful degradation to in-memory cache when localStorage quota is exceeded.
  }
}

export function readCachedSealFeishuBatch(batchId: string): FeishuBatchWorkbench | null {
  if (isCacheDisabled() || !batchId) return null
  const entry = memoryFeishuBatchCache.get(batchId)
  if (!entry || !isValidTimestamp(entry.savedAt)) {
    memoryFeishuBatchCache.delete(batchId)
    return null
  }
  return entry.value
}

export function writeCachedSealFeishuBatch(batchId: string, value: FeishuBatchWorkbench): void {
  if (isCacheDisabled() || !batchId) return
  if (memoryFeishuBatchCache.size > 20) {
    const oldest = memoryFeishuBatchCache.keys().next().value
    if (oldest !== undefined) memoryFeishuBatchCache.delete(oldest)
  }
  memoryFeishuBatchCache.set(batchId, { savedAt: Date.now(), value })
}

export function clearSealSessionCache(): void {
  memoryBootstrapCache.clear()
  memoryFeishuBatchCache.clear()
  if (typeof window === 'undefined') return
  for (const storage of [window.localStorage, window.sessionStorage]) {
    try {
      const keysToRemove: string[] = []
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index)
        if (key && key.startsWith(`${SEAL_BOOTSTRAP_CACHE_KEY}:`)) {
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
