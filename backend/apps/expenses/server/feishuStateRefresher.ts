import type { FeishuStateRefreshSource } from './feishuTypes.js'

export function createFeishuStateRefresher(source: FeishuStateRefreshSource, onError: (error: unknown) => void) {
  let inFlight: Promise<void> | null = null
  return function refreshFeishuState() {
    if (inFlight) return inFlight
    inFlight = Promise.all([
      Promise.resolve().then(() => source.resumeQueuedEvents()),
      Promise.resolve().then(() => source.refreshSubmittedStatuses()),
    ]).then(() => undefined).catch(onError).finally(() => { inFlight = null })
    return inFlight
  }
}

