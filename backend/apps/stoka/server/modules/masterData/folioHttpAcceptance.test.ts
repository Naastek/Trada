import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { expect, it } from 'vitest'

import { createApp } from '../../createApp.js'
import { createListeningTestServer } from '../../../tests/fixtures/testApp.js'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import { TEST_ONLY_PASSWORDS } from '../../../tests/fixtures/testCredentials.js'

it('serves Folio projection and permits local product family through the real HTTP app', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'stoka-folio-http-'))
  const pool = await createTestPool(true)
  try {
    const sourceId = 'SKU-001'
    const original = (await pool.query<{ product_name: string; product_family: string }>('select product_name, product_family from products where id=$1', [sourceId])).rows[0]!
    const path = join(directory, 'managed.json')
    writeFileSync(path, JSON.stringify({ products: { [sourceId]: { productName: 'folio-product-QA' } } }))
    const server = await createListeningTestServer(createApp({ pool, useMemorySession: true, platformAuthMode: 'off', folioServiceToken: 'synthetic-folio-service-token', folioManagedSourcesPath: path }))
    const url = `/internal/folio/projections/products/${sourceId}`
    const payload = { app: 'stoka', folioRecordId: 'folio-product-QA', expected: { productName: original.product_name }, fields: { productName: 'QA产品新名' }, fieldRecords: { productName: 'folio-product-QA' } }
    await request(server).get(url).expect(401)
    await request(server).get(url).set('x-folio-service-token', 'synthetic-folio-service-token').expect(200)
    await request(server).put(url).set('x-folio-service-token', 'synthetic-folio-service-token').send({ ...payload, fieldRecords: { productName: 'wrong' } }).expect(409)
    await request(server).put(url).set('x-folio-service-token', 'synthetic-folio-service-token').send({ ...payload, expected: { productName: 'stale' } }).expect(409)
    await request(server).put(url).set('x-folio-service-token', 'synthetic-folio-service-token').send(payload).expect(200)
    const admin = request.agent(server)
    await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await admin.patch(`/api/products/${sourceId}`).send({ productName: '绕过 Folio' }).expect(409)
    await admin.patch(`/api/products/${sourceId}`).send({ productFamily: 'QA本地产品系列' }).expect(409)
    await admin.patch(`/api/products/${sourceId}/business-settings`).send({ productFamily: 'QA本地产品系列' }).expect(200)
    await admin.patch(`/api/products/${sourceId}/business-settings`).send({ productName: '绕过 Folio' }).expect(409)
    const after = (await pool.query<{ product_name: string; product_family: string }>('select product_name, product_family from products where id=$1', [sourceId])).rows[0]!
    expect(after).toMatchObject({ product_name: 'QA产品新名', product_family: 'QA本地产品系列' })
    expect(original.product_family).not.toBe('QA本地产品系列')
  } finally {
    await pool.end()
    rmSync(directory, { recursive: true, force: true })
  }
})
