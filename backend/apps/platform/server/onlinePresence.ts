import type express from 'express'

import { hashSessionToken } from './auth/session.js'
import { isPlainObject, stringField } from './accountFieldParsers.js'
import type { AuthenticatedRequest } from './createAppTypes.js'
import type { PlatformRepository } from './db/repository.js'
import { requireAccount } from './routeSupport.js'

export const ONLINE_PRESENCE_TTL_MS = 90_000
export const ONLINE_PRESENCE_PATHS = new Set([
  '/api/auth/presence',
  '/api/auth/presence/heartbeat',
  '/api/auth/presence/leave',
])

const MAX_CLIENTS_PER_SESSION = 20
const MAX_CLIENT_ID_LENGTH = 128

export interface OnlinePresenceUser {
  id: string
  name: string
}

export interface OnlinePresenceSnapshot {
  onlineCount: number
  users: OnlinePresenceUser[]
}

interface PresenceEntry {
  accountId: string
  sessionKey: string
  clientId: string
  lastSeenAt: number
}

function normalizeClientId(value: unknown): string {
  if (typeof value !== 'string') return 'default'
  const trimmed = value.trim()
  if (!trimmed) return 'default'
  return trimmed.slice(0, MAX_CLIENT_ID_LENGTH)
}

function presenceEntryKey(accountId: string, sessionKey: string, clientId: string): string {
  return `${accountId}\0${sessionKey}\0${clientId}`
}

export interface OnlinePresenceTracker {
  heartbeat(input: { accountId: string; sessionToken: string; clientId?: string }): void
  leave(input: { accountId: string; sessionToken: string; clientId?: string }): void
  clearSession(sessionToken: string): void
  listOnlineUsers(
    resolveAccount: (accountId: string) => { id: string; username: string; displayName: string; status: string } | null,
  ): OnlinePresenceSnapshot
}

export function createOnlinePresenceTracker(options: {
  ttlMs?: number
  now?: () => number
} = {}): OnlinePresenceTracker {
  const ttlMs = options.ttlMs ?? ONLINE_PRESENCE_TTL_MS
  const now = options.now ?? (() => Date.now())
  const entries = new Map<string, PresenceEntry>()

  function pruneExpired(currentTime: number) {
    for (const [key, entry] of entries) {
      if (currentTime - entry.lastSeenAt > ttlMs) {
        entries.delete(key)
      }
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
    heartbeat({ accountId, sessionToken, clientId }) {
      if (!accountId || !sessionToken) return
      const currentTime = now()
      pruneExpired(currentTime)
      const sessionKey = hashSessionToken(sessionToken)
      const normalizedClientId = normalizeClientId(clientId)
      const key = presenceEntryKey(accountId, sessionKey, normalizedClientId)
      entries.set(key, {
        accountId,
        sessionKey,
        clientId: normalizedClientId,
        lastSeenAt: currentTime,
      })
      enforceSessionClientCap(accountId, sessionKey)
    },

    leave({ accountId, sessionToken, clientId }) {
      if (!accountId || !sessionToken) return
      const sessionKey = hashSessionToken(sessionToken)
      const normalizedClientId = normalizeClientId(clientId)
      entries.delete(presenceEntryKey(accountId, sessionKey, normalizedClientId))
    },

    clearSession(sessionToken) {
      if (!sessionToken) return
      const sessionKey = hashSessionToken(sessionToken)
      for (const [key, entry] of entries) {
        if (entry.sessionKey === sessionKey) {
          entries.delete(key)
        }
      }
    },

    listOnlineUsers(resolveAccount) {
      const currentTime = now()
      pruneExpired(currentTime)
      const uniqueAccountIds = new Set<string>()
      for (const entry of entries.values()) {
        uniqueAccountIds.add(entry.accountId)
      }

      const users: OnlinePresenceUser[] = []
      for (const accountId of uniqueAccountIds) {
        const account = resolveAccount(accountId)
        if (!account || account.status !== 'active') continue
        const name = account.displayName.trim() || account.username
        users.push({ id: account.id, name })
      }

      users.sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN') || left.id.localeCompare(right.id))
      return {
        onlineCount: users.length,
        users,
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
  app.get('/api/auth/presence', (request, response) => {
    response.set('Cache-Control', 'no-store')
    requireAccount(request as AuthenticatedRequest)
    response.json(onlinePresence.listOnlineUsers((accountId) => repository.getAccountById(accountId)))
  })

  app.post('/api/auth/presence/heartbeat', (request, response) => {
    response.set('Cache-Control', 'no-store')
    const auth = request as AuthenticatedRequest
    const account = requireAccount(auth)
    onlinePresence.heartbeat({
      accountId: account.id,
      sessionToken: auth.sessionToken ?? '',
      clientId: readClientId(request.body),
    })
    response.json(onlinePresence.listOnlineUsers((accountId) => repository.getAccountById(accountId)))
  })

  app.post('/api/auth/presence/leave', (request, response) => {
    response.set('Cache-Control', 'no-store')
    const auth = request as AuthenticatedRequest
    const account = requireAccount(auth)
    onlinePresence.leave({
      accountId: account.id,
      sessionToken: auth.sessionToken ?? '',
      clientId: readClientId(request.body),
    })
    response.json({ ok: true })
  })
}
