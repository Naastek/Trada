import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'
import type { BootstrapPayload } from './api/client'
import type { FeishuBatchWorkbench } from '../shared/types'

const SEAL_BOOTSTRAP_CACHE_KEY = 'trada.seal.bootstrap.v1'
const SESSION_CACHE_TTL_MS = 30 * 60 * 1000

interface CachedSealBootstrapEnvelope {
  version: 1
  authUserId: string
  savedAt: number
  payload: BootstrapPayload
}

const memoryBootstrapCache = new Map<string, CachedSealBootstrapEnvelope>()
const memoryFeishuBatchCache = new Map<string, { savedAt: number; value: FeishuBatchWorkbench }>()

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

function isFresh(savedAt: number): boolean {
  if (!Number.isFinite(savedAt)) return false
  const now = Date.now()
  return now - savedAt <= SESSION_CACHE_TTL_MS && savedAt >= readRevokedAtMs()
}

export function readCachedSealBootstrap(expectedAuthUserId?: string | null): BootstrapPayload | null {
  if (isCacheDisabled() || !expectedAuthUserId) return null
  const mem = memoryBootstrapCache.get(expectedAuthUserId)
  if (mem && isFresh(mem.savedAt)) return mem.payload
  if (mem) memoryBootstrapCache.delete(expectedAuthUserId)
  try {
    const raw = window.sessionStorage.getItem(`${SEAL_BOOTSTRAP_CACHE_KEY}:${expectedAuthUserId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedSealBootstrapEnvelope> | null
    if (!parsed || parsed.version !== 1 || parsed.authUserId !== expectedAuthUserId || !parsed.payload || typeof parsed.savedAt !== 'number') {
      return null
    }
    if (!isFresh(parsed.savedAt) || parsed.payload.restrictedContent) {
      window.sessionStorage.removeItem(`${SEAL_BOOTSTRAP_CACHE_KEY}:${expectedAuthUserId}`)
      return null
    }
    memoryBootstrapCache.set(expectedAuthUserId, {
      version: 1,
      authUserId: expectedAuthUserId,
      savedAt: parsed.savedAt,
      payload: parsed.payload,
    })
    return parsed.payload
  } catch {
    return null
  }
}

export function writeCachedSealBootstrap(payload: BootstrapPayload): void {
  if (isCacheDisabled() || payload.restrictedContent) return
  const authUserId = payload.currentUser.authUserId
  if (!authUserId) return
  const envelope: CachedSealBootstrapEnvelope = {
    version: 1,
    authUserId,
    savedAt: Date.now(),
    payload,
  }
  memoryBootstrapCache.set(authUserId, envelope)
  try {
    window.sessionStorage.setItem(`${SEAL_BOOTSTRAP_CACHE_KEY}:${authUserId}`, JSON.stringify(envelope))
  } catch {
    // Graceful degradation to in-memory cache when sessionStorage quota is exceeded.
  }
}

export function readCachedSealFeishuBatch(batchId: string): FeishuBatchWorkbench | null {
  if (isCacheDisabled() || !batchId) return null
  const entry = memoryFeishuBatchCache.get(batchId)
  if (!entry || !isFresh(entry.savedAt)) {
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
  try {
    const keysToRemove: string[] = []
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
      const key = window.sessionStorage.key(index)
      if (key && key.startsWith(`${SEAL_BOOTSTRAP_CACHE_KEY}:`)) {
        keysToRemove.push(key)
      }
    }
    for (const key of keysToRemove) {
      window.sessionStorage.removeItem(key)
    }
  } catch {
    // Ignore storage errors.
  }
}
