import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import { afterEach as afterHttpTest } from 'vitest'
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import { MemoryRicherBusinessRepository } from '../tests/fixtures/memoryRepo/businessRepository.js'
import { createApp } from './createApp.js'
import { MemoryDocumentStorage } from './documentStorage.js'
import type { RicherActor } from './domain.js'
import { MemoryProfileRepository } from './profileRepository.js'

const httpServers = createTestServerRegistry()
afterHttpTest(() => httpServers.closeAll())

const finance: RicherActor = { authUserId: 'finance-1', username: 'finance', displayName: '财务', role: 'finance', isPlatformAdmin: false }
const sales: RicherActor = { authUserId: 'sales-1', username: 'sales', displayName: '业务员', role: 'sales', isPlatformAdmin: false }

function appFor(actor: RicherActor) {
  return createApp({
    profileRepository: new MemoryProfileRepository(),
    businessRepository: new MemoryRicherBusinessRepository(),
    documentStorage: new MemoryDocumentStorage(),
    auth: { authOverride: actor },
  })
}

describe('verified profit routes', () => {
  it('serves estimated and verified contributions through one validated contract', async () => {
    const app = appFor(finance)
    const response = await request(await httpServers.listen(app)).get('/api/reporting/contributions?mode=verified&dimension=business_portfolio&month=2026-08&currency=CNY').expect(200)
    expect(response.body.report).toMatchObject({ mode: 'verified', dimension: 'business_portfolio', month: '2026-08', scope: 'global', buckets: [] })
    await request(await httpServers.listen(app)).get('/api/reporting/contributions?mode=actual&dimension=trade_deal&month=2026-08').expect(400)
    const estimated = await request(await httpServers.listen(app)).get('/api/reporting/contributions?mode=estimated&dimension=trade_deal&month=2026-08').expect(200)
    expect(estimated.body.report).toMatchObject({ mode: 'estimated', dimension: 'trade_deal', month: '2026-08', scope: 'global', buckets: [] })
  })

  it('keeps review and declaration writes behind settlement permission and strict payload validation', async () => {
    await request(await httpServers.listen(appFor(sales))).get('/api/trade-deals/deal-1/verified-profit-review?month=2026-08&currency=CNY').expect(403)
    await request(await httpServers.listen(appFor(sales))).post('/api/trade-deals/deal-1/verified-profit-declarations').send({}).expect(403)
    const response = await request(await httpServers.listen(appFor(finance))).post('/api/trade-deals/deal-1/verified-profit-declarations').send({
      month: '2026-08', currency: 'CNY', baseRevision: 0, reason: '核实', evidenceDocumentIds: [], idempotencyKey: 'verify-1',
      components: {
        freight: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '无运费', evidenceDocumentIds: [] },
        directCost: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '无直接费用', evidenceDocumentIds: [] },
        otherCost: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '无其他费用', evidenceDocumentIds: [] },
        adjustments: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '无调整', evidenceDocumentIds: [], decisions: 'not-an-array' },
        specialLoss: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '无特殊损失', evidenceDocumentIds: [] },
      },
    }).expect(400)
    expect(response.body.message).toContain('decisions 必须是数组')
  })
})
