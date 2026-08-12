import { afterEach, describe, expect, it, vi } from 'vitest'

const workerState = vi.hoisted(() => {
  let releaseCleanup: (() => void) | undefined
  const cleanup = new Promise<void>((resolve) => { releaseCleanup = resolve })
  return { instances: [] as Array<{ terminateCalls: number }>, cleanup, releaseCleanup: () => releaseCleanup?.() }
})

vi.mock('node:worker_threads', () => {
  class FakeWorker {
    terminateCalls = 0
    private readonly first: boolean
    private readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>()

    constructor() {
      this.first = workerState.instances.length === 0
      workerState.instances.push(this)
      if (!this.first) queueMicrotask(() => this.emit('message', { ok: true, result: { text: 'PURCHASE CONTRACT COMMERCIAL TERMS '.repeat(4), pagesTotal: 1 } }))
    }

    once(event: string, listener: (...args: never[]) => void) {
      const wrapped = (...args: unknown[]) => { this.listeners.delete(event); listener(...args as never[]) }
      this.listeners.set(event, [wrapped])
      return this
    }

    emit(event: string, ...args: unknown[]) {
      for (const listener of this.listeners.get(event) ?? []) listener(...args)
      return true
    }

    terminate() {
      this.terminateCalls += 1
      if (!this.first) return Promise.resolve(0)
      if (this.terminateCalls === 1) this.emit('exit', 1)
      return workerState.cleanup.then(() => 1)
    }
  }
  return { Worker: FakeWorker }
})

afterEach(() => vi.useRealTimers())

describe('document extraction timeout cleanup', () => {
  it('keeps the queue occupied until the timed-out worker is terminated, then accepts the next job', async () => {
    vi.useFakeTimers()
    const { extractDocumentText } = await import('./index.js')
    const first = extractDocumentText({ data: Buffer.from('%PDF-timeout'), mimeType: 'application/pdf' })
    const rejection = expect(first).rejects.toMatchObject({ code: 'timeout' })

    await vi.advanceTimersByTimeAsync(120_000)
    let settled = false
    void first.finally(() => { settled = true }).catch(() => undefined)
    await Promise.resolve()
    expect(workerState.instances[0]?.terminateCalls).toBeGreaterThan(0)
    expect(settled).toBe(false)

    workerState.releaseCleanup()
    await rejection
    vi.useRealTimers()

    await expect(extractDocumentText({ data: Buffer.from('%PDF-next'), mimeType: 'application/pdf' }))
      .resolves.toMatchObject({ method: 'pdf_text', pagesTotal: 1 })
  })
})
