import {
  createSessionSwrCache,
  isSwrCacheDisabled,
  readRevokedAtMs,
  type SessionSwrCache,
} from '@trada/ui/sessionDataCache'
import type { BootstrapPayload } from './api/client'
import type { FeishuBatchWorkbench } from '../shared/types'

const sealBootstrapCache: SessionSwrCache<BootstrapPayload> = createSessionSwrCache({
  key: 'seal.bootstrap.v1',
})

const memoryFeishuBatchCache = new Map<string, { savedAt: number; value: FeishuBatchWorkbench }>()

export function readCachedSealBootstrapEntry(
  expectedAuthUserId?: string | null,
): { payload: BootstrapPayload; etag?: string } | null {
  if (!expectedAuthUserId) return null
  const record = sealBootstrapCache.readWithMeta(expectedAuthUserId)
  if (!record) return null
  if (record.data.restrictedContent) {
    sealBootstrapCache.clear()
    return null
  }
  return {
    payload: record.data,
    ...(record.etag ? { etag: record.etag } : {}),
  }
}

export function readCachedSealBootstrap(expectedAuthUserId?: string | null): BootstrapPayload | null {
  return readCachedSealBootstrapEntry(expectedAuthUserId)?.payload ?? null
}

export function writeCachedSealBootstrap(payload: BootstrapPayload, etag?: string | null): void {
  if (payload.restrictedContent) return
  const authUserId = payload.currentUser.authUserId
  if (!authUserId) return
  sealBootstrapCache.write(payload, authUserId, etag)
}

export function readCachedSealFeishuBatch(batchId: string): FeishuBatchWorkbench | null {
  if (isSwrCacheDisabled() || !batchId) return null
  const entry = memoryFeishuBatchCache.get(batchId)
  if (!entry || !Number.isFinite(entry.savedAt) || entry.savedAt < readRevokedAtMs()) {
    memoryFeishuBatchCache.delete(batchId)
    return null
  }
  return entry.value
}

export function writeCachedSealFeishuBatch(batchId: string, value: FeishuBatchWorkbench): void {
  if (isSwrCacheDisabled() || !batchId) return
  if (memoryFeishuBatchCache.size > 20) {
    const oldest = memoryFeishuBatchCache.keys().next().value
    if (oldest !== undefined) memoryFeishuBatchCache.delete(oldest)
  }
  memoryFeishuBatchCache.set(batchId, { savedAt: Date.now(), value })
}

export function clearSealSessionCache(): void {
  sealBootstrapCache.clear()
  memoryFeishuBatchCache.clear()
}
