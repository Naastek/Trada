import { afterEach, expect, it, vi } from 'vitest'
import request from 'supertest'
import { cleanupTestServers, closeTestServer, createListeningTestServer } from './testHttp'

afterEach(cleanupTestServers)

it('owns distinct IPv4 ports and closes one server without affecting the other', async () => {
  const [first, second] = await Promise.all([
    createListeningTestServer((_request, response) => response.end('first fixture')),
    createListeningTestServer((_request, response) => response.end('second fixture')),
  ])
  expect(first.address()).toMatchObject({ address: '127.0.0.1', family: 'IPv4' })
  expect(second.address()).toMatchObject({ address: '127.0.0.1', family: 'IPv4' })
  expect(first.address()).not.toEqual(second.address())
  await Promise.all([
    request(first).get('/').expect(200, 'first fixture'),
    request(second).get('/').expect(200, 'second fixture'),
  ])
  await closeTestServer(first)
  expect(first.listening).toBe(false)
  await request(second).get('/').expect(200, 'second fixture')
  await cleanupTestServers()
  expect(second.listening).toBe(false)
  await cleanupTestServers()
})

it('concurrent cleanup callers both wait for the active response to finish', async () => {
  let markStarted!: () => void
  let releaseResponse: (() => void) | undefined
  const started = new Promise<void>(resolve => { markStarted = resolve })
  const server = await createListeningTestServer((_request, response) => {
    releaseResponse = () => { if (!response.writableEnded) response.end('finished') }
    markStarted()
  })
  const response = request(server).get('/').then(result => result)
  try {
    await started
    const completed: number[] = []
    const closes = [0, 1].map(index => cleanupTestServers().then(() => { completed.push(index) }))
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(completed).toEqual([])
    releaseResponse!()
    await Promise.all(closes)
    expect(completed).toEqual([0, 1])
    expect((await response).text).toBe('finished')
    expect(server.listening).toBe(false)
  } finally {
    releaseResponse?.()
    await response
  }
})

it('drains every close attempt after an error and retains a listening server for retry', async () => {
  const first = await createListeningTestServer((_request, response) => response.end('first'))
  let markStarted!: () => void
  let releaseResponse: (() => void) | undefined
  const started = new Promise<void>(resolve => { markStarted = resolve })
  const second = await createListeningTestServer((_request, response) => {
    releaseResponse = () => { if (!response.writableEnded) response.end('second') }
    markStarted()
  })
  const close = vi.spyOn(first, 'close').mockImplementationOnce(callback => {
    queueMicrotask(() => callback?.(new Error('synthetic close failure')))
    return first
  })
  const response = request(second).get('/').then(result => result)
  try {
    await started
    let completed = false
    let failure: unknown
    const cleanup = cleanupTestServers().then(() => { completed = true }, error => {
      completed = true
      failure = error
    })
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(completed).toBe(false)
    releaseResponse!()
    await Promise.all([cleanup, response])
    expect(failure).toBeInstanceOf(AggregateError)
    expect(first.listening).toBe(true)
    expect(second.listening).toBe(false)
    await cleanupTestServers()
    expect(first.listening).toBe(false)
  } finally {
    close.mockRestore()
    releaseResponse?.()
    await response
  }
})
