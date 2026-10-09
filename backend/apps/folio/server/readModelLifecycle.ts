/** Owns only read-model refresh and consumer projection; no legacy writers. */
export function createReadModelLifecycle(options: {
  paused: boolean
  intervalMs: number
  refresh(): Promise<unknown>
  project(): Promise<unknown>
  drain(): Promise<void>
  close(): void
}) {
  if (!Number.isInteger(options.intervalMs) || options.intervalMs < 15_000 || options.intervalMs > 3_600_000) throw new Error('Invalid read-model interval')
  const timers: Array<ReturnType<typeof setInterval>> = []
  const running = new Set<Promise<unknown>>()
  let started = false
  let paused = options.paused
  let stopping: Promise<void> | undefined
  function attempt(work: () => Promise<unknown>) {
    const task = Promise.resolve().then(work).catch(() => { console.error('folio.read_model_background_failed') })
    running.add(task)
    void task.finally(() => running.delete(task))
  }
  function schedule(work: () => Promise<unknown>, interval: number) {
    const timer = setInterval(() => attempt(work), interval)
    timer.unref(); timers.push(timer)
  }
  function pauseScheduling() {
    paused = true
    for (const timer of timers) clearInterval(timer)
  }
  return {
    startBackground() {
      if (started || paused || stopping) return
      started = true
      attempt(options.refresh)
      schedule(options.refresh, options.intervalMs)
      schedule(options.project, 60_000)
    },
    pauseScheduling,
    stop() {
      if (!stopping) {
        pauseScheduling()
        stopping = (async () => {
          // HTTP has drained before this method is called. Scheduled operations
          // may still publish/project; retain both SQLite handles until done.
          await Promise.all([...running])
          await options.drain()
          options.close()
        })()
      }
      return stopping
    },
  }
}
