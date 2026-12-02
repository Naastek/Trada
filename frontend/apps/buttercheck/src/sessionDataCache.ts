import { createSessionSwrCache, type SessionSwrCache } from '@trada/ui/sessionDataCache'

export interface ButtercheckActorCachePayload {
  authUserId: string
  displayName: string
  isPlatformAdmin?: boolean
}

// Buttercheck business tasks, files, and results are strictly session-isolated on the server
// and must never be persisted to browser storage; only the actor identity shell is cached here.
const buttercheckActorCache: SessionSwrCache<ButtercheckActorCachePayload> = createSessionSwrCache({
  key: 'buttercheck.actor.v1',
})

export function readCachedButtercheckActor(expectedAuthUserId?: string | null): ButtercheckActorCachePayload | null {
  if (!expectedAuthUserId) return null
  return buttercheckActorCache.read(expectedAuthUserId)
}

export function writeCachedButtercheckActor(payload: ButtercheckActorCachePayload): void {
  if (!payload.authUserId) return
  buttercheckActorCache.write(payload, payload.authUserId)
}

export function clearButtercheckSessionCache(): void {
  buttercheckActorCache.clear()
}
