// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBrowserPreviewController, isReadOnlyPreviewActive, previewReadUrl, type BrowserPreviewController } from '../src/browserPreview.ts'

const context = {
  id: 'preview-fixture', readOnly: true, expiresAt: new Date(Date.now() + 900_000).toISOString(),
  actor: { accountId: 'admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true },
  target: { accountId: 'target', username: 'target', displayName: '示例用户' },
}
let controller: BrowserPreviewController | undefined
let browser: EventTarget & { fetch: typeof fetch; location: { href: string; origin: string; pathname: string; replace: ReturnType<typeof vi.fn> } }
let currentStatus: unknown
let nativeFetch: ReturnType<typeof vi.fn>
beforeEach(() => {
  currentStatus = { actor: context.actor, canStart: true, context, accounts: [], modules: ['seal'], invalid: false }
  nativeFetch = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/passauth/readonly-preview')
    ? new Response(JSON.stringify(currentStatus)) : new Response(JSON.stringify({ ok: true })))
  browser = Object.assign(new EventTarget(), { fetch: nativeFetch as typeof fetch,
    location: { href: 'https://fixture.invalid/trada/seal/?old=1', origin: 'https://fixture.invalid', pathname: '/trada/seal/', replace: vi.fn() } })
  vi.stubGlobal('window', browser); vi.stubGlobal('location', browser.location); vi.stubGlobal('BroadcastChannel', undefined)
})
afterEach(() => { controller?.dispose(); controller = undefined; vi.useRealTimers(); vi.unstubAllGlobals() })
async function ready() {
  controller = createBrowserPreviewController()
  await controller.refresh()
  expect(controller.snapshot().pending).toBe(false)
}
describe('browser preview request and identity isolation', () => {
  it('bounds stalled status and transition requests while keeping identity locked', async () => {
    vi.useFakeTimers()
    nativeFetch.mockImplementation(() => new Promise(() => {}))
    controller = createBrowserPreviewController()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(controller.snapshot()).toMatchObject({ pending: false, invalid: true })
    const transition = controller.exit().catch(error => error)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await transition).toBeInstanceOf(Error)
    expect(controller.snapshot()).toMatchObject({ pending: false, invalid: true })
    await expect(browser.fetch('/api/bootstrap')).rejects.toThrow()
  })
  it('binds same-origin business requests, overrides forged IDs, disables caches and leaves other origins alone', async () => {
    await ready()
    await browser.fetch('/trada/seal/api/bootstrap', { headers: { 'x-trada-preview-id': 'forged' } })
    const init = nativeFetch.mock.calls.at(-1)![1] as RequestInit
    expect(new Headers(init.headers).get('x-trada-preview-id')).toBe(context.id)
    expect(init.cache).toBe('no-store')
    await browser.fetch('https://outside.invalid/api/test')
    expect(nativeFetch.mock.calls.at(-1)![1]).toBeUndefined()
    expect(previewReadUrl('/trada/seal/api/assets/stamp/image')).toContain('readonlyPreview=preview-fixture')
    expect(previewReadUrl('https://outside.invalid/image')).toBe('https://outside.invalid/image')
  })
  it('does not mount a normal identity when status is malformed or verification fails', async () => {
    currentStatus = { actor: context.actor, canStart: true, context: { ...context, readOnly: false } }
    await ready()
    expect(controller!.snapshot().invalid).toBe(true)
    await expect(browser.fetch('/api/bootstrap')).rejects.toThrow('模拟身份正在校验')
  })
  it('expiry hides the preview and rejects subsequent data reads before network activity', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-15T10:00:00Z'))
    currentStatus = { actor: context.actor, canStart: true, invalid: false, accounts: [], context: { ...context, expiresAt: '2026-10-15T10:15:00Z' }, modules: [] }
    await ready()
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000)
    expect(controller!.snapshot().invalid).toBe(true)
    const calls = nativeFetch.mock.calls.length
    await expect(browser.fetch('/api/bootstrap')).rejects.toThrow()
    expect(nativeFetch.mock.calls).toHaveLength(calls)
  })
  it('exit invalidates requests, invokes app cache cleanup and replaces the old URL context', async () => {
    const cleanup = vi.fn()
    controller = createBrowserPreviewController({ onIdentityChange: cleanup }); await controller.refresh()
    await controller.exit()
    expect(cleanup).toHaveBeenCalledOnce()
    expect(browser.location.replace).toHaveBeenCalledWith('/trada/seal/')
    expect(controller.snapshot().pending).toBe(true)
    await expect(browser.fetch('/api/bootstrap')).rejects.toThrow()
  })
  it('a failed exit restores the current identity only after authoritative confirmation', async () => {
    await ready()
    nativeFetch.mockResolvedValueOnce(new Response('{}', { status: 500 }))
    await expect(controller!.exit()).rejects.toThrow('退出模拟未完成')
    expect(controller!.snapshot()).toMatchObject({ context: { id: context.id }, pending: false })
    expect(browser.location.replace).not.toHaveBeenCalled()
  })
  it('loss of the real login cannot expose the old target view as an ordinary session', async () => {
    await ready()
    nativeFetch.mockResolvedValueOnce(new Response('{}', { status: 401 }))
    await controller!.refresh()
    expect(controller!.snapshot()).toMatchObject({ invalid: true, context: { id: context.id } })
    expect(isReadOnlyPreviewActive()).toBe(true)
  })
  it('a restored history page blocks content until the preview identity is reverified', async () => {
    await ready()
    let resolve!: (value: Response) => void
    nativeFetch.mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done }))
    browser.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    expect(controller!.snapshot().pending).toBe(true)
    await expect(browser.fetch('/api/bootstrap')).rejects.toThrow()
    resolve(new Response(JSON.stringify(currentStatus)))
    await vi.waitFor(() => expect(controller!.snapshot().pending).toBe(false))
  })
  it.each(['json', 'text', 'blob', 'arrayBuffer'] as const)('rejects late %s bodies after an identity transition', async (method) => {
    await ready()
    let body!: ReadableStreamDefaultController<Uint8Array>
    const signalBefore = nativeFetch.mock.calls.length
    nativeFetch.mockResolvedValueOnce(new Response(new ReadableStream({ start(stream) { body = stream } })))
    const response = await browser.fetch('/api/bootstrap')
    const read = response[method]()
    const rejected = expect(read).rejects.toMatchObject({ name: 'AbortError' })
    await controller!.exit()
    body.enqueue(new TextEncoder().encode('{"owner":"old"}')); body.close()
    await rejected
    const init = nativeFetch.mock.calls[signalBefore]![1] as RequestInit
    expect(init.signal?.aborted).toBe(true)
  })
  it('clones cannot consume an old body after the original was already consumed', async () => {
    await ready()
    const response = await browser.fetch('/api/bootstrap')
    const clone = response.clone()
    await response.json()
    await controller!.exit()
    await expect(clone.json()).rejects.toMatchObject({ name: 'AbortError' })
  })
  it('direct stream reads reject chunks arriving after identity changes', async () => {
    await ready()
    let source!: ReadableStreamDefaultController<Uint8Array>
    nativeFetch.mockResolvedValueOnce(new Response(new ReadableStream({ start(stream) { source = stream } })))
    const response = await browser.fetch('/api/download')
    const reader = response.body!.getReader()
    const read = reader.read()
    const rejected = expect(read).rejects.toMatchObject({ name: 'AbortError' })
    await controller!.exit()
    if (source.desiredSize !== null) source.enqueue(new TextEncoder().encode('old bytes'))
    await rejected
  })
  it('uncertain transition plus unavailable status keeps the workspace locked', async () => {
    await ready()
    nativeFetch.mockRejectedValueOnce(new Error('lost response')).mockRejectedValueOnce(new Error('status unavailable'))
    await expect(controller!.exit()).rejects.toThrow('无法确认切换结果')
    expect(controller!.snapshot()).toMatchObject({ pending: false, invalid: true })
    await expect(browser.fetch('/api/bootstrap')).rejects.toThrow()
  })
  it('uncertain transition to a different identity clears caches and reloads after confirmation', async () => {
    const cleanup = vi.fn()
    controller = createBrowserPreviewController({ onIdentityChange: cleanup }); await controller.refresh()
    nativeFetch.mockRejectedValueOnce(new Error('lost response'))
    currentStatus = { actor: context.actor, canStart: true, invalid: false, context: null, accounts: [], modules: [] }
    await expect(controller.exit()).rejects.toThrow()
    expect(cleanup).toHaveBeenCalledOnce()
    expect(browser.location.replace).toHaveBeenCalledOnce()
    expect(controller.snapshot().pending).toBe(true)
  })
  it('focus cannot unlock the workspace during an unfinished transition', async () => {
    await ready()
    let resolve!: (value: Response) => void
    nativeFetch.mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done }))
    const transition = controller!.exit()
    const calls = nativeFetch.mock.calls.length
    browser.dispatchEvent(new Event('focus'))
    await Promise.resolve()
    expect(nativeFetch.mock.calls).toHaveLength(calls)
    expect(controller!.snapshot().pending).toBe(true)
    resolve(new Response('{}'))
    await transition
  })
  it('history recovery with another target runs full identity cleanup before mounting', async () => {
    const cleanup = vi.fn()
    controller = createBrowserPreviewController({ onIdentityChange: cleanup }); await controller.refresh()
    currentStatus = { actor: context.actor, canStart: true, invalid: false, context: { ...context, id: 'next-preview' }, accounts: [], modules: [] }
    browser.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await vi.waitFor(() => expect(cleanup).toHaveBeenCalledOnce())
    expect(controller.snapshot().pending).toBe(true)
  })
  it('an initial 401 exposes recovery while an explicit anonymous envelope permits login', async () => {
    nativeFetch.mockResolvedValue(new Response('{}', { status: 401 }))
    await ready()
    expect(controller!.snapshot().invalid).toBe(true)
    controller!.dispose()
    currentStatus = { actor: null, canStart: false, invalid: false, context: null, accounts: [], modules: [] }
    nativeFetch.mockImplementation(async () => new Response(JSON.stringify(currentStatus)))
    await ready()
    expect(controller!.snapshot().invalid).toBe(false)
  })
  it.each([{}, { actor: null, canStart: false, invalid: false, context: null }, { actor: null, canStart: false, invalid: false, context: false, accounts: [], modules: [] }])('rejects incomplete or malformed status envelopes', async (status) => {
    currentStatus = status
    await ready()
    expect(controller!.snapshot().invalid).toBe(true)
  })
  it('checks expiration before requests even when background timers have not run', async () => {
    vi.useFakeTimers(); vi.setSystemTime(Date.now())
    await ready()
    vi.setSystemTime(Date.parse(context.expiresAt) + 1)
    await expect(browser.fetch('/api/bootstrap')).rejects.toThrow()
    expect(controller!.snapshot().invalid).toBe(true)
  })
  it('failed status verification cancels an in-flight body before it can populate a cache', async () => {
    await ready()
    let source!: ReadableStreamDefaultController<Uint8Array>
    nativeFetch.mockResolvedValueOnce(new Response(new ReadableStream({ start(stream) { source = stream } })))
    const response = await browser.fetch('/api/bootstrap')
    const body = response.json()
    const rejected = expect(body).rejects.toMatchObject({ name: 'AbortError' })
    nativeFetch.mockRejectedValueOnce(new Error('offline'))
    await controller!.refresh()
    source.enqueue(new TextEncoder().encode('{}')); source.close()
    await rejected
    expect(controller!.snapshot().invalid).toBe(true)
  })
  it('normal account changes and logout clear old UI even when neither identity is a preview', async () => {
    currentStatus = { actor: context.actor, canStart: true, invalid: false, context: null, accounts: [], modules: [] }
    const cleanup = vi.fn()
    controller = createBrowserPreviewController({ onIdentityChange: cleanup }); await controller.refresh()
    currentStatus = { actor: null, canStart: false, invalid: false, context: null, accounts: [], modules: [] }
    await controller.refresh()
    expect(cleanup).toHaveBeenCalledOnce()
    expect(controller.snapshot().pending).toBe(true)
  })
  it('rejects an actor different from the verified preview actor', async () => {
    currentStatus = { actor: { ...context.actor, accountId: 'wrong' }, canStart: true, invalid: false, context, accounts: [], modules: [] }
    await ready()
    expect(controller!.snapshot().invalid).toBe(true)
  })
  it('reading the body property alone preserves native json and clone behavior', async () => {
    await ready()
    const response = await browser.fetch('/api/bootstrap')
    expect(response.body).not.toBeNull()
    const clone = response.clone()
    await expect(response.json()).resolves.toEqual({ ok: true })
    await expect(clone.json()).resolves.toEqual({ ok: true })
  })
  it('a vanished transition tab is recovered by authoritative status after a bounded wait', async () => {
    vi.useFakeTimers()
    let channel!: EventTarget
    vi.stubGlobal('BroadcastChannel', class extends EventTarget { constructor() { super(); channel = this } postMessage() {} close() {} })
    await ready()
    channel.dispatchEvent(new MessageEvent('message', { data: 'changing' }))
    expect(controller!.snapshot().pending).toBe(true)
    browser.dispatchEvent(new Event('focus'))
    expect(controller!.snapshot().pending).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(controller!.snapshot()).toMatchObject({ pending: false, invalid: false, context: { id: context.id } })
  })
})
