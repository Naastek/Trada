import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import { spawnSync } from 'node:child_process'
import { readProbeToken, verifyProbeTokens, waitForReadiness } from './folio-read-model-probe.mjs'

test('preflight rejects missing, duplicate, weak and mismatched definitions without leaking or writing secrets', t => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'folio-probe-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const left = path.join(root, 'platform.env'), right = path.join(root, 'folio.env'), token = 'a9B7c6D8'.repeat(8)
  const good = `TRADA_INTERNAL_TOKEN='${token}'\n`
  writeFileSync(left, good); writeFileSync(right, good)
  assert.deepEqual(verifyProbeTokens(left, right), { verified: true, credentialWritten: false })
  for (const bad of ['', 'TRADA_INTERNAL_TOKEN=short\n', good + good, `TRADA_INTERNAL_TOKEN=${'c'.repeat(64)}\n`]) {
    writeFileSync(right, bad)
    assert.throws(() => verifyProbeTokens(left, right))
    const run = spawnSync(process.execPath, ['trada/tooling/scripts/ops/folio-read-model-probe.mjs', 'preflight', left, right], { encoding: 'utf8' })
    assert.equal(run.status, 1); assert.ok(!`${run.stdout}${run.stderr}`.includes(token))
    assert.equal(readFileSync(right, 'utf8'), bad)
  }
  process.env.TRADA_INTERNAL_TOKEN = token
  writeFileSync(right, '# no definition\n')
  assert.throws(() => readProbeToken(right))
  delete process.env.TRADA_INTERNAL_TOKEN
})

test('authenticated HTTP gate retries busy, rejects anonymous/false, and has a real deadline even for stalled responses', async t => {
  let calls = 0, mode = 'busy'
  const server = createServer((req, res) => {
    calls++
    if (req.headers['x-trada-internal-token'] !== 'fixture-token') { res.writeHead(401); res.end('{}'); return }
    if (mode === 'hang') return
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ready: mode === 'busy' && calls > 1 }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const url = `http://127.0.0.1:${server.address().port}/internal/read-model/status`
  assert.deepEqual(await waitForReadiness('fixture-token', 3, { url }), { ready: true })
  mode = 'hang'; const start = performance.now()
  await assert.rejects(waitForReadiness('fixture-token', 1, { url }), /deadline/)
  assert.ok(performance.now() - start < 2000)
  await assert.rejects(waitForReadiness('wrong', 1, { url }), /deadline/)
  await assert.rejects(waitForReadiness('fixture-token', 0, { url }), /Invalid/)
})
