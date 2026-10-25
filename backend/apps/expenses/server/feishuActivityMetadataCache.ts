interface ActivityConnection { id: string; appId: string; tenantKey?: string; revision: number }

export function cachedActivityMetadata<T>(cache: Map<string, { expiresAt: number; value?: T; inFlight?: Promise<T> }>, connection: ActivityConnection, instanceCode: string, fetch: () => Promise<T>) {
    const now = Date.now()
    for (const [key, entry] of cache) if (entry.expiresAt <= now) cache.delete(key)
    const key = `${connection.id}:${connection.appId}:${connection.tenantKey}:${connection.revision}:${instanceCode}`
    const cached = cache.get(key)
    if (cached?.value) return Promise.resolve(cached.value)
    if (cached?.inFlight) return cached.inFlight
    const inFlight = fetch()
    cache.set(key, { expiresAt: now + 30_000, inFlight })
    while (cache.size > 300) {
      const oldestKey = cache.keys().next().value
      if (typeof oldestKey !== 'string') break
      cache.delete(oldestKey)
    }
    return inFlight.then((value) => {
      cache.delete(key)
      cache.set(key, { expiresAt: Date.now() + 30_000, value })
      return value
    }).catch((error: unknown) => {
      cache.delete(key)
      throw error
    })
  }
