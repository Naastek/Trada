export function parseBackgroundMode(value: string | undefined): 'active' | 'paused' {
  const mode = value?.trim() || 'active'
  if (mode !== 'active' && mode !== 'paused') throw new Error('FOLIO_BACKGROUND_MODE must be active or paused')
  return mode
}

/** Pause is an operational fence, never permission to enable the read model. */
export function startBackgroundWork(options: {
  mode: 'active' | 'paused'
  intervalMs: number
  sync: { start(intervalMs: number): () => Promise<void> | void }
  subscription: { check(): Promise<unknown> }
  inboxes: Array<{ process(): Promise<void>; close(): Promise<void> } | null>
  projection: { run(): Promise<unknown> }
}) {
  const timers: Array<ReturnType<typeof setInterval>> = []
  let stopSync: (() => Promise<void> | void) | undefined
  const running = new Set<Promise<unknown>>()
  const attempt = (work: () => Promise<unknown>, message: string) => {
    const pending = work().catch(() => console.error(message))
    running.add(pending)
    void pending.finally(() => running.delete(pending))
  }
  const schedule = (work: () => Promise<unknown>, interval: number, message: string) => {
    const timer = setInterval(() => attempt(work, message), interval)
    timer.unref(); timers.push(timer)
  }
  if (options.mode === 'active') {
    attempt(() => options.subscription.check(), 'folio.subscription_check_failed')
    schedule(() => options.subscription.check(), 300_000, 'folio.subscription_check_failed')
    stopSync = options.sync.start(options.intervalMs)
    const processEvents = () => Promise.all(options.inboxes.map(inbox => inbox?.process()))
    attempt(processEvents, 'folio.event_processing_failed')
    schedule(processEvents, 15_000, 'folio.event_processing_failed')
    schedule(() => options.projection.run(), 60_000, 'folio.projection_failed')
  }
  let syncStopped: Promise<void> | undefined
  let schedulingPaused = false
  function pauseScheduling() {
    if (schedulingPaused) return
    schedulingPaused = true
    for (const timer of timers) clearInterval(timer)
    syncStopped = Promise.resolve(stopSync?.())
    // Preserve the failure for stop(), without an unhandled rejection while
    // an existing HTTP request is still draining.
    void syncStopped.catch(() => {})
  }
  let stopping: Promise<void> | undefined
  return {
    pauseScheduling,
    stop() {
      if (!stopping) {
        pauseScheduling()
        stopping = Promise.all([...running, ...options.inboxes.map(inbox => inbox?.close())])
          .then(() => syncStopped)
          .then(async () => { if (options.mode === 'active') await options.projection.run() })
      }
      return stopping
    },
  }
}
