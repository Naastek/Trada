const SHANGHAI_YMD_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const NON_BROWSER_UA_PATTERN = /^(?:node|undici|curl|wget|python-requests|go-http-client|node-superagent|axios|got)\b/i

/**
 * Extract a concise human-readable browser device label from a real browser User-Agent.
 * Returns null for empty or server-side/internal HTTP client UAs so internal Node fetch
 * calls never overwrite a member's active browser device.
 */
export function parseBrowserDeviceName(userAgent: string | undefined | null): string | null {
  const trimmed = typeof userAgent === 'string' ? userAgent.trim() : ''
  if (!trimmed || NON_BROWSER_UA_PATTERN.test(trimmed)) return null

  const platform = trimmed.match(/iPhone|iPad|Android|Windows|Macintosh|Linux/)?.[0]
  const browser = [
    [/Edg(?:A|iOS)?\//, 'Edge'],
    [/Firefox\/|FxiOS\//, 'Firefox'],
    [/Chrome\/|CriOS\//, 'Chrome'],
    [/Safari\//, 'Safari'],
  ] as const
  const browserName = browser.find(([pattern]) => pattern.test(trimmed))?.[1]
  const resolved = [platform === 'Macintosh' ? 'Mac' : platform, browserName].filter(Boolean).join(' · ')
  return resolved || null
}

/** Fallback label used only when creating a fresh login/trusted-device session. */
export function resolveLoginDeviceName(userAgent: string | undefined | null): string {
  return parseBrowserDeviceName(userAgent) ?? '浏览器或已安装的 Trada'
}

/** Return the YYYY-MM-DD calendar date in Asia/Shanghai for an ISO timestamp. */
export function shanghaiDateKey(isoString: string | undefined | null): string | null {
  if (!isoString) return null
  const timestamp = Date.parse(isoString)
  if (!Number.isFinite(timestamp)) return null
  return SHANGHAI_YMD_FORMATTER.format(new Date(timestamp))
}

/** Return exact UTC ISO bounds [startIso, endExclusiveIso) for a YYYY-MM-DD Asia/Shanghai day. */
export function shanghaiDayUtcBounds(ymd: string): { startIso: string; endExclusiveIso: string } {
  const startMs = Date.parse(`${ymd}T00:00:00.000+08:00`)
  const endExclusiveMs = startMs + 24 * 60 * 60 * 1000
  return {
    startIso: new Date(startMs).toISOString(),
    endExclusiveIso: new Date(endExclusiveMs).toISOString(),
  }
}
