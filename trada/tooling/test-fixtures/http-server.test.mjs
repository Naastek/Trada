import assert from 'node:assert/strict'
import { createServer, get, Server } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { createTestServerRegistry } from './http-server.mjs'

const ok = (_request, response) => response.end('owned-fixture')
const closeServer = server => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
const read = server => new Promise((resolve, reject) => {
  get({ host: '127.0.0.1', port: server.address().port }, response => {
    let body = ''
    response.on('data', chunk => { body += chunk })
    response.on('end', () => resolve(body))
    response.on('error', reject)
  }).on('error', reject)
})

test('deduplicates startup, binds IPv4, and keeps registries isolated', async t => {
  const first = createTestServerRegistry(), second = createTestServerRegistry()
  t.after(() => Promise.all([first.closeAll(), second.closeAll()]))
  const startup = first.listen(ok)
  assert.equal(first.listen(ok), startup)
  const [a, b] = await Promise.all([startup, second.listen(ok)])
  assert.equal(a.address().address, '127.0.0.1')
  assert.notEqual(a.address().port, b.address().port)
  assert.equal(await read(a), 'owned-fixture')
  await first.closeAll()
  assert.equal(a.listening, false)
  assert.equal(await read(b), 'owned-fixture')
  const replacement = await first.listen(ok)
  assert.notEqual(replacement, a)
})

test('accepts an already bound IPv4 server without taking its ownership', async t => {
  const registry = createTestServerRegistry()
  const server = createServer(ok).listen(0, '127.0.0.1')
  t.after(() => closeServer(server))
  await once(server, 'listening')
  assert.equal(await registry.listen(server), server)
  await registry.closeAll()
  assert.equal(await read(server), 'owned-fixture')
})

test('rejects unbound servers, wildcard address metadata and invalid listeners', async () => {
  const registry = createTestServerRegistry()
  await assert.rejects(registry.listen(createServer(ok)), /127\.0\.0\.1/)
  await assert.rejects(registry.listen({}), /request listener/)
  // Test rejected metadata without opening a wildcard listener.
  const wildcard = createServer(ok)
  wildcard.address = () => ({ address: '0.0.0.0', family: 'IPv4', port: 1 })
  await assert.rejects(registry.listen(wildcard), /127\.0\.0\.1/)
})

test('closeAll waits for startup and concurrent callers share cleanup', async () => {
  const registry = createTestServerRegistry()
  const startup = registry.listen(ok)
  await Promise.all([registry.closeAll(), registry.closeAll()])
  assert.equal((await startup).listening, false)
  await registry.closeAll()
})

test('closeAll drains active requests and rejects reuse while closing', async t => {
  const registry = createTestServerRegistry()
  t.after(() => registry.closeAll())
  let received
  const receivedPromise = new Promise(resolve => { received = resolve })
  const listener = (_request, response) => received(response)
  const server = await registry.listen(listener)
  const body = read(server)
  const response = await receivedPromise
  let completed = false
  const closed = registry.closeAll().then(() => { completed = true })
  await assert.rejects(registry.listen(listener), /closing/)
  assert.equal(completed, false)
  response.end('finished-before-close')
  assert.equal(await body, 'finished-before-close')
  await closed
  assert.equal(server.listening, false)
})

test('drains other listeners on close failure and retains failed ownership for retry', async t => {
  const registry = createTestServerRegistry()
  t.after(() => registry.closeAll())
  const a = await registry.listen(ok), b = await registry.listen((_req, res) => res.end())
  const original = a.close
  a.close = () => { throw new Error('synthetic-close-failure') }
  try {
    await assert.rejects(registry.closeAll(), error => {
      assert.equal(error.errors[0].message, 'synthetic-close-failure')
      return error instanceof AggregateError
    })
    assert.equal(b.listening, false)
    assert.equal(a.listening, true)
  } finally { a.close = original }
  await registry.closeAll()
  assert.equal(a.listening, false)
})

test('startup failure is reported, released, and retryable', async t => {
  const registry = createTestServerRegistry()
  t.after(() => registry.closeAll())
  for (const mode of ['throw', 'event']) {
    const original = Server.prototype.listen
    Server.prototype.listen = function () {
      const error = new Error('synthetic-listen-' + mode)
      if (mode === 'throw') throw error
      queueMicrotask(() => this.emit('error', error))
      return this
    }
    try { await assert.rejects(registry.listen(ok), new RegExp('synthetic-listen-' + mode)) }
    finally { Server.prototype.listen = original }
    await registry.closeAll()
    const server = await registry.listen(ok)
    assert.equal(await read(server), 'owned-fixture')
    await registry.closeAll()
  }
})
