import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'

import { calculateProfit } from './calculation.js'
import { createApp } from './createApp.js'
import { createRepository } from './repository.js'

const httpServers = createTestServerRegistry()

const actor = { authUserId: 'user-1', username: 'junyu', displayName: 'Junyu', isPlatformAdmin: false }
const input = {
  currency: 'CNY' as const, unit: 'ton' as const, quantity: '100', purchasePrice: '5000', purchaseTerms: { prepaymentDays: 30, annualRate: '6' },
  salePrice: '5500', saleTerms: { days: 60, annualRate: '6' }, costs: [
    { id: 'freight', type: 'freight', name: '运费', method: 'per_vehicle' as const, amount: '1200', vehicleLoad: '30', vehicleLoadUnit: 'ton' as const },
    { id: 'warehouse', type: 'warehouse', name: '仓储费', method: 'per_unit' as const, amount: '10' },
  ],
}

describe('Calculator service', () => {
  const repositories: ReturnType<typeof createRepository>[] = []
  afterEach(async () => {
    try { await httpServers.closeAll() } finally { while (repositories.length) repositories.pop()?.close() }
  })

  it('reports the manifest runtime state from health', async () => {
    const repository = createRepository(':memory:'); repositories.push(repository)
    const response = await request(await httpServers.listen(createApp(repository, { authOverride: actor }))).get('/api/health').expect(200)
    expect(response.body).toEqual({ status: 'ok', app: 'calculator', runtimeEnabled: true })
  })

  it('calculates purchase prepayment, sales receivable, freight and contract profit', () => {
    const result = calculateProfit(input)
    expect(result.purchasePrepaymentFinancingCost).toBe('2465.753425')
    expect(result.saleFinancingCost).toBe('5424.657534')
    expect(result.financingCostAmount).toBe('7890.410959')
    expect(result.additionalCostAmount).toBe('5000')
    expect(result.contractProfit).toBe('37109.589041')
  })

  it('does not create purchase financing cost when there is no prepayment', () => {
    const result = calculateProfit({ ...input, purchaseTerms: { prepaymentDays: 0, annualRate: '99' } })
    expect(result.purchasePrepaymentFinancingCost).toBe('0')
    expect(result.financingCostAmount).toBe(result.saleFinancingCost)
    expect(result.contractProfit).toBe('39575.342466')
  })

  it('isolates saved calculations by auth user, including administrators', async () => {
    const repository = createRepository(':memory:'); repositories.push(repository)
    await request(await httpServers.listen(createApp(repository, { authOverride: actor }))).post('/api/calculations').send({ name: '华东订单', input }).expect(201)
    const other = await request(await httpServers.listen(createApp(repository, { authOverride: { ...actor, authUserId: 'admin-1', isPlatformAdmin: true } }))).get('/api/bootstrap').expect(200)
    expect(other.body.calculations).toEqual([])
  })

  it('rejects stale saves and retains the newer prices', async () => {
    const repository = createRepository(':memory:'); repositories.push(repository)
    const api = request(await httpServers.listen(createApp(repository, { authOverride: actor })))
    const { body } = await api.post('/api/calculations').send({ name: '订单', input }).expect(201)
    const { id, version } = body.calculation
    const url = `/api/calculations/${id}`
    const updated = await api.put(url).send({ name: '订单', version, input: { ...input, salePrice: '5600' } }).expect(200)
    expect(updated.body.calculation.version).toBe(version + 1)
    await api.put(url).send({ name: '订单', version, input: { ...input, purchasePrice: '4900' } }).expect(409)
    const saved = await api.get('/api/bootstrap').expect(200)
    expect(saved.body.calculations[0].input).toMatchObject({ salePrice: '5600', purchasePrice: '5000' })
  })

  it('prevents cross-user deletion at the database boundary', async () => {
    const repository = createRepository(':memory:'); repositories.push(repository)
    const created = await request(await httpServers.listen(createApp(repository, { authOverride: actor }))).post('/api/calculations').send({ name: '订单', input }).expect(201)
    await request(await httpServers.listen(createApp(repository, { authOverride: { ...actor, authUserId: 'user-2' } }))).delete(`/api/calculations/${created.body.calculation.id}`).expect(404)
    expect(repository.list(actor.authUserId)).toHaveLength(1)
  })

  it('rejects malformed calculation payloads without persisting them', async () => {
    const repository = createRepository(':memory:'); repositories.push(repository)
    const app = createApp(repository, { authOverride: actor })
    await request(await httpServers.listen(app)).post('/api/calculations').send({ name: '非法币种', input: { ...input, currency: 'INVALID' } }).expect(400, { message: '币种无效' })
    await request(await httpServers.listen(app)).post('/api/calculations').send({ name: '缺少条款', input: { ...input, purchaseTerms: null } }).expect(400, { message: '采购付款条件无效' })
    await request(await httpServers.listen(app)).post('/api/calculations').send({ name: '缺少输入' }).expect(400, { message: '计算输入无效' })
    expect(repository.list(actor.authUserId)).toEqual([])
  })

  it('returns ETag and 304 Not Modified for /api/bootstrap when If-None-Match matches', async () => {
    const repository = createRepository(':memory:')
    const app = createApp(repository, { authOverride: actor })
    const server = await httpServers.listen(app)
    const first = await request(server).get('/api/bootstrap').expect(200)
    const etag = first.headers.etag
    expect(typeof etag).toBe('string')
    expect(first.headers['cache-control']).toBe('private, no-cache')

    await request(server).get('/api/bootstrap').set('If-None-Match', etag).expect(304)
  })
})
