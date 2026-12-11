import { TRADA_API_BASE_PATHS } from './runtimeTopology.js'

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
  recentOfflineUsers?: RecentOfflinePresenceUser[]
}

export type OnlinePresenceHeartbeatResult =
  | { status: 'ok'; snapshot: OnlinePresenceSnapshot }
  | { status: 'unauthorized' }
  | { status: 'error' }

export const DEFAULT_ONLINE_PRESENCE_ENDPOINT_BASE = `${TRADA_API_BASE_PATHS.passauth}/auth/presence`

export function parseOnlinePresenceSnapshot(payload: unknown): OnlinePresenceSnapshot | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const record = payload as { onlineCount?: unknown; users?: unknown; recentOfflineUsers?: unknown }
  if (typeof record.onlineCount !== 'number' || !Number.isFinite(record.onlineCount) || !Array.isArray(record.users)) {
    return null
  }
  const users: OnlinePresenceUser[] = []
  const onlineIds = new Set<string>()
  for (const item of record.users) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const candidate = item as { id?: unknown; name?: unknown }
    if (typeof candidate.id !== 'string' || !candidate.id.trim()) continue
    if (typeof candidate.name !== 'string' || !candidate.name.trim()) continue
    users.push({ id: candidate.id, name: candidate.name.trim() })
    onlineIds.add(candidate.id)
  }
  const recentOfflineUsers: RecentOfflinePresenceUser[] = []
  if (Array.isArray(record.recentOfflineUsers)) {
    const seenOfflineIds = new Set<string>()
    for (const item of record.recentOfflineUsers) {
      if (recentOfflineUsers.length >= 3) break
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const candidate = item as { id?: unknown; name?: unknown; lastOnlineAt?: unknown }
      if (typeof candidate.id !== 'string' || !candidate.id.trim()) continue
      if (onlineIds.has(candidate.id) || seenOfflineIds.has(candidate.id)) continue
      if (typeof candidate.name !== 'string' || !candidate.name.trim()) continue
      if (typeof candidate.lastOnlineAt !== 'string' || !candidate.lastOnlineAt.trim()) continue
      seenOfflineIds.add(candidate.id)
      recentOfflineUsers.push({
        id: candidate.id,
        name: candidate.name.trim(),
        lastOnlineAt: candidate.lastOnlineAt.trim(),
      })
    }
  }
  return {
    onlineCount: Math.max(0, Math.floor(record.onlineCount)),
    users,
    recentOfflineUsers,
  }
}

const SHANGHAI_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

function extractShanghaiParts(timestamp: number): {
  year: string
  month: string
  day: string
  hour: string
  minute: string
} | null {
  const parts = SHANGHAI_DATE_TIME_FORMATTER.formatToParts(new Date(timestamp))
  const map: Record<string, string> = {}
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = part.value
  }
  if (!map.year || !map.month || !map.day || !map.hour || !map.minute) return null
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour === '24' ? '00' : map.hour,
    minute: map.minute,
  }
}

export function formatExactLastOnlineTime(isoString: string): string {
  const timestamp = Date.parse(isoString)
  if (!Number.isFinite(timestamp)) return ''
  const parts = extractShanghaiParts(timestamp)
  if (!parts) return ''
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
}

export function formatLastOnlineTime(isoString: string, nowMs = Date.now()): string {
  const timestamp = Date.parse(isoString)
  if (!Number.isFinite(timestamp)) return ''
  const diffMs = Math.max(0, nowMs - timestamp)
  if (diffMs < 60_000) return '刚刚'
  if (diffMs < 3_600_000) return `${Math.floor(diffMs / 60_000)}分钟前`
  if (diffMs < 86_400_000) return `${Math.floor(diffMs / 3_600_000)}小时前`
  if (diffMs < 7 * 86_400_000) return `${Math.floor(diffMs / 86_400_000)}天前`
  const parts = extractShanghaiParts(timestamp)
  const nowParts = extractShanghaiParts(nowMs)
  if (!parts || !nowParts) return ''
  const monthDay = `${parts.month}-${parts.day}`
  const timePart = `${parts.hour}:${parts.minute}`
  return parts.year === nowParts.year
    ? `${monthDay} ${timePart}`
    : `${parts.year}-${monthDay}`
}

export async function sendOnlinePresenceHeartbeat({
  clientId,
  endpointBase = DEFAULT_ONLINE_PRESENCE_ENDPOINT_BASE,
  fetchImpl,
}: {
  clientId: string
  endpointBase?: string
  fetchImpl?: typeof fetch
}): Promise<OnlinePresenceHeartbeatResult> {
  const fetcher = fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null)
  if (!fetcher) return { status: 'error' }
  try {
    const response = await fetcher(`${endpointBase}/heartbeat`, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ clientId }),
    })
    if (response.status === 401) return { status: 'unauthorized' }
    if (!response.ok) return { status: 'error' }
    const payload: unknown = await response.json()
    const snapshot = parseOnlinePresenceSnapshot(payload)
    return snapshot ? { status: 'ok', snapshot } : { status: 'error' }
  } catch {
    return { status: 'error' }
  }
}

export function sendOnlinePresenceLeave({
  clientId,
  endpointBase = DEFAULT_ONLINE_PRESENCE_ENDPOINT_BASE,
  fetchImpl,
  sendBeaconImpl,
}: {
  clientId: string
  endpointBase?: string
  fetchImpl?: typeof fetch
  sendBeaconImpl?: (url: string, data?: BodyInit | null) => boolean
}): void {
  const url = `${endpointBase}/leave`
  const payload = JSON.stringify({ clientId })
  const beacon = sendBeaconImpl ?? (
    typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function'
      ? navigator.sendBeacon.bind(navigator)
      : null
  )
  if (beacon) {
    try {
      const blob = new Blob([payload], { type: 'application/json' })
      if (beacon(url, blob)) return
    } catch {
      // Fall through to keepalive request.
    }
  }
  const fetcher = fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null)
  if (!fetcher) return
  try {
    void Promise.resolve(
      fetcher(url, {
        method: 'POST',
        credentials: 'include',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: payload,
      }),
    ).catch(() => undefined)
  } catch {
    // Best-effort leave signal on page unload.
  }
}
