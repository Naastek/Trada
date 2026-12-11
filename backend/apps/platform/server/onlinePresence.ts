import type express from 'express'

import { hashSessionToken } from './auth/session.js'
import { isPlainObject, stringField } from './accountFieldParsers.js'
import type { AuthenticatedRequest } from './createAppTypes.js'
import type { PlatformRepository } from './db/repository.js'
import { parseBrowserDeviceName } from './deviceInfo.js'
import { requireAccount } from './routeSupport.js'

export const ONLINE_PRESENCE_TTL_MS = 90_000
export const ONLINE_PRESENCE_LEAVE_GRACE_MS = 8_000
export const ONLINE_PRESENCE_PATHS = new Set([
  '/api/auth/presence',
  '/api/auth/presence/heartbeat',
  '/api/auth/presence/leave',
])

export const AUXILIARY_PRESENCE_CLIENT_IDS = {
  INTERNAL_API: 'internal-api',
  PASSWORD_CHANGE: 'password-change',
  WARMUP: '__warmup__',
} as const
const MAX_CLIENTS_PER_SESSION = 20
const MAX_CLIENT_ID_LENGTH = 128
const RECENT_OFFLINE_LIMIT = 3
const LAST_ONLINE_PERSIST_MIN_GAP_MS = 25_000

export interface OnlinePresenceUser {
  id: string
  name: string
}

export interface RecentOfflinePresenceUser {
  id: string
  name: string
  lastOnlineAt: string
}

export interface OnlinePresenceSnapshot {
  onlineCount: number
  users: OnlinePresenceUser[]
  recentOfflineUsers: RecentOfflinePresenceUser[]
}

export interface OnlinePresenceTouchEvent {
  accountId: string
  lastOnlineAtIso: string
  sessionTokenHash?: string
  deviceName?: string | null
  userAgent?: string
  clientIp?: string
}

interface PresenceEntry {
  accountId: string
  sessionKey: string
  clientId: string
  auxiliary: boolean
  lastSeenAt: number
  expiresAt: number
  leaving: boolean
}

function normalizeClientId(value: unknown): string {
  if (typeof value !== 'string') return 'default'
  const trimmed = value.trim()
  if (!trimmed) return 'default'
  return trimmed.slice(0, MAX_CLIENT_ID_LENGTH)
}

function presenceEntryKey(accountId: string, sessionKey: string, clientId: string, auxiliary: boolean): string {
  return `${accountId}\0${sessionKey}\0${auxiliary ? 'aux' : 'tab'}\0${clientId}`
}

export interface OnlinePresenceTracker {
  heartbeat(input: {
    accountId: string
    sessionToken: string
    clientId?: string
    auxiliary?: boolean
    userAgent?: string
    clientIp?: string
  }): void
  leave(input: {
    accountId: string
    sessionToken: string
    clientId?: string
    userAgent?: string
    clientIp?: string
  }): void
  clearSession(sessionToken: string): void
  clearSessionByTokenHash(tokenHash: string): void
  clearAccount(accountId: string): void
  warmup(entries: ReadonlyArray<{ accountId: string; sessionTokenHash: string; lastSeenAtMs: number }>): void
  listOnlineUsers(
    resolveAccount: (accountId: string) => { id: string; username: string; displayName: string; status: string } | null,
    listRecentOfflineUsers?: (excludeAccountIds: readonly string[], limit: number) => RecentOfflinePresenceUser[],
  ): OnlinePresenceSnapshot
}

export function createOnlinePresenceTracker(options: {
  ttlMs?: number
  leaveGraceMs?: number
  now?: () => number
  onTouchLastOnline?: (event: OnlinePresenceTouchEvent) => void
} = {}): OnlinePresenceTracker {
  const ttlMs = options.ttlMs ?? ONLINE_PRESENCE_TTL_MS
  const leaveGraceMs = options.leaveGraceMs ?? ONLINE_PRESENCE_LEAVE_GRACE_MS
  const now = options.now ?? (() => Date.now())
  const onTouchLastOnline = options.onTouchLastOnline
  const entries = new Map<string, PresenceEntry>()
  const lastPersistedAt = new Map<string, number>()

  function persistLastOnline(
    accountId: string,
    currentTime: number,
    force = false,
    meta?: { sessionTokenHash?: string; userAgent?: string; clientIp?: string },
  ) {
    if (!onTouchLastOnline || !accountId) return
    const previous = lastPersistedAt.get(accountId)
    if (!force && previous !== undefined && currentTime - previous < LAST_ONLINE_PERSIST_MIN_GAP_MS) {
      return
    }
    lastPersistedAt.set(accountId, currentTime)
    const rawUserAgent = meta?.userAgent?.trim() || undefined
    const deviceName = parseBrowserDeviceName(rawUserAgent)
    onTouchLastOnline({
      accountId,
      lastOnlineAtIso: new Date(currentTime).toISOString(),
      ...(meta?.sessionTokenHash ? { sessionTokenHash: meta.sessionTokenHash } : {}),
      deviceName,
      ...(deviceName && rawUserAgent ? { userAgent: rawUserAgent } : {}),
      ...(meta?.clientIp?.trim() ? { clientIp: meta.clientIp.trim() } : {}),
    })
  }

  function pruneExpired(currentTime: number) {
    for (const [key, entry] of entries) {
      if (currentTime > entry.expiresAt) {
        entries.delete(key)
      }
    }
  }

  function clearSessionEntriesByHash(sessionKey: string) {
    if (!sessionKey) return
    const currentTime = now()
    const affectedAccountIds = new Set<string>()
    for (const [key, entry] of entries) {
      if (entry.sessionKey === sessionKey) {
        affectedAccountIds.add(entry.accountId)
        entries.delete(key)
      }
    }
    for (const accountId of affectedAccountIds) {
      persistLastOnline(accountId, currentTime, true)
    }
  }

  function enforceSessionClientCap(accountId: string, sessionKey: string) {
    const sessionEntries: Array<[string, PresenceEntry]> = []
    for (const item of entries) {
      if (item[1].accountId === accountId && item[1].sessionKey === sessionKey) {
        sessionEntries.push(item)
      }
    }
    if (sessionEntries.length <= MAX_CLIENTS_PER_SESSION) return
    sessionEntries.sort((left, right) => left[1].lastSeenAt - right[1].lastSeenAt)
    const overflow = sessionEntries.length - MAX_CLIENTS_PER_SESSION
    for (let index = 0; index < overflow; index += 1) {
      const target = sessionEntries[index]
      if (target) entries.delete(target[0])
    }
  }

  return {
    heartbeat({ accountId, sessionToken, clientId, auxiliary = false, userAgent, clientIp }) {
      if (!accountId || !sessionToken) return
      const currentTime = now()
      pruneExpired(currentTime)
      const sessionKey = hashSessionToken(sessionToken)
      const normalizedClientId = normalizeClientId(clientId)
      if (!auxiliary) {
        entries.delete(presenceEntryKey(accountId, sessionKey, AUXILIARY_PRESENCE_CLIENT_IDS.WARMUP, true))
        entries.delete(presenceEntryKey(accountId, sessionKey, AUXILIARY_PRESENCE_CLIENT_IDS.PASSWORD_CHANGE, true))
      }
      const key = presenceEntryKey(accountId, sessionKey, normalizedClientId, auxiliary)
      entries.set(key, {
        accountId,
        sessionKey,
        clientId: normalizedClientId,
        auxiliary,
        lastSeenAt: currentTime,
        expiresAt: currentTime + ttlMs,
        leaving: false,
      })
      enforceSessionClientCap(accountId, sessionKey)
      persistLastOnline(accountId, currentTime, false, {
        sessionTokenHash: sessionKey,
        userAgent,
        clientIp,
      })
    },

    leave({ accountId, sessionToken, clientId, userAgent, clientIp }) {
      if (!accountId || !sessionToken) return
      const currentTime = now()
      pruneExpired(currentTime)
      const sessionKey = hashSessionToken(sessionToken)
      const normalizedClientId = normalizeClientId(clientId)
      const key = presenceEntryKey(accountId, sessionKey, normalizedClientId, false)
      const existing = entries.get(key)
      if (existing) {
        if (leaveGraceMs <= 0) {
          entries.delete(key)
        } else {
          existing.lastSeenAt = currentTime
          existing.expiresAt = Math.min(existing.expiresAt, currentTime + leaveGraceMs)
          existing.leaving = true
        }
      }

      // If no other non-leaving real browser tab remains for this session, tighten all server-side
      // auxiliary entries (internal-api, password-change, warmup, etc.) to the same leave grace window.
      let hasOtherActiveBrowserTab = false
      for (const entry of entries.values()) {
        if (entry.accountId !== accountId || entry.sessionKey !== sessionKey) continue
        if (entry.auxiliary) continue
        if (entry.clientId === normalizedClientId) continue
        if (entry.leaving) continue
        if (currentTime <= entry.expiresAt) {
          hasOtherActiveBrowserTab = true
          break
        }
      }

      if (!hasOtherActiveBrowserTab) {
        for (const [entryKey, entry] of entries) {
          if (entry.accountId !== accountId || entry.sessionKey !== sessionKey) continue
          if (!entry.auxiliary) continue
          if (leaveGraceMs <= 0) {
            entries.delete(entryKey)
          } else {
            entry.expiresAt = Math.min(entry.expiresAt, currentTime + leaveGraceMs)
            entry.leaving = true
          }
        }
      }

      persistLastOnline(accountId, currentTime, true, {
        sessionTokenHash: sessionKey,
        userAgent,
        clientIp,
      })
    },

    clearSession(sessionToken) {
      if (!sessionToken) return
      clearSessionEntriesByHash(hashSessionToken(sessionToken))
    },

    clearSessionByTokenHash(tokenHash) {
      if (!tokenHash) return
      clearSessionEntriesByHash(tokenHash)
    },

    clearAccount(accountId) {
      if (!accountId) return
      for (const [key, entry] of entries) {
        if (entry.accountId === accountId) {
          entries.delete(key)
        }
      }
      lastPersistedAt.delete(accountId)
    },

    warmup(warmupEntries) {
      const currentTime = now()
      for (const item of warmupEntries) {
        if (!item.accountId || !item.sessionTokenHash || !Number.isFinite(item.lastSeenAtMs)) continue
        const expiresAt = item.lastSeenAtMs + ttlMs
        if (expiresAt <= currentTime) continue
        const key = presenceEntryKey(item.accountId, item.sessionTokenHash, AUXILIARY_PRESENCE_CLIENT_IDS.WARMUP, true)
        const existing = entries.get(key)
        if (!existing || existing.expiresAt < expiresAt) {
          entries.set(key, {
            accountId: item.accountId,
            sessionKey: item.sessionTokenHash,
            clientId: AUXILIARY_PRESENCE_CLIENT_IDS.WARMUP,
            auxiliary: true,
            lastSeenAt: item.lastSeenAtMs,
            expiresAt,
            leaving: false,
          })
        }
      }
    },

    listOnlineUsers(resolveAccount, listRecentOfflineUsers) {
      const currentTime = now()
      pruneExpired(currentTime)
      const uniqueAccountIds = new Set<string>()
      for (const entry of entries.values()) {
        uniqueAccountIds.add(entry.accountId)
      }

      const users: OnlinePresenceUser[] = []
      const onlineIds: string[] = []
      for (const accountId of uniqueAccountIds) {
        const account = resolveAccount(accountId)
        if (!account || account.status !== 'active') continue
        const name = account.displayName.trim() || account.username
        users.push({ id: account.id, name })
        onlineIds.push(account.id)
      }

      users.sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN') || left.id.localeCompare(right.id))
      const recentOfflineUsers = listRecentOfflineUsers
        ? listRecentOfflineUsers(onlineIds, RECENT_OFFLINE_LIMIT)
            .filter((item) => !uniqueAccountIds.has(item.id))
            .slice(0, RECENT_OFFLINE_LIMIT)
            .map((item) => ({ id: item.id, name: item.name, lastOnlineAt: item.lastOnlineAt }))
        : []

      return {
        onlineCount: users.length,
        users,
        recentOfflineUsers,
      }
    },
  }
}

function readClientId(body: unknown): string | undefined {
  if (!isPlainObject(body)) return undefined
  const value = stringField(body, 'clientId').trim()
  return value || undefined
}

export function registerOnlinePresenceRoutes(
  app: express.Express,
  repository: PlatformRepository,
  onlinePresence: OnlinePresenceTracker,
) {
  const buildSnapshot = () => onlinePresence.listOnlineUsers(
    (accountId) => repository.getAccountById(accountId),
    (excludeAccountIds, limit) => repository.listRecentOfflineUsers(excludeAccountIds, limit),
  )

  app.get('/api/auth/presence', (request, response) => {
    response.set('Cache-Control', 'no-store')
    requireAccount(request as AuthenticatedRequest)
    response.json(buildSnapshot())
  })

  app.post('/api/auth/presence/heartbeat', (request, response) => {
    response.set('Cache-Control', 'no-store')
    const auth = request as AuthenticatedRequest
    const account = requireAccount(auth)
    onlinePresence.heartbeat({
      accountId: account.id,
      sessionToken: auth.sessionToken ?? '',
      clientId: readClientId(request.body),
      userAgent: request.get('user-agent') ?? '',
      clientIp: request.ip ?? request.socket.remoteAddress ?? '',
    })
    response.json(buildSnapshot())
  })

  app.post('/api/auth/presence/leave', (request, response) => {
    response.set('Cache-Control', 'no-store')
    const auth = request as AuthenticatedRequest
    const account = requireAccount(auth)
    onlinePresence.leave({
      accountId: account.id,
      sessionToken: auth.sessionToken ?? '',
      clientId: readClientId(request.body),
      userAgent: request.get('user-agent') ?? '',
      clientIp: request.ip ?? request.socket.remoteAddress ?? '',
    })
    response.json({ ok: true })
  })
}
