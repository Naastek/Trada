import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import { afterEach as afterHttpTest } from 'vitest'
import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { MemoryRicherBusinessRepository } from '../tests/fixtures/memoryRepo/businessRepository.js'
import { createTestDeal } from '../tests/fixtures/memoryRepo/businessTestFactory.js'
import type { ContractRecognitionResult, ContractRecognizer, RecognizedField } from './contractRecognition.js'
import type { ContractVisionPreparer } from './contractVision.js'
import { createApp } from './createApp.js'
import { MemoryDocumentStorage } from './documentStorage.js'
import type { RicherActor } from './domain.js'
import { MemoryProfileRepository } from './profileRepository.js'

const httpServers = createTestServerRegistry()
afterHttpTest(() => httpServers.closeAll())

const admin: RicherActor = { authUserId: 'admin-1', username: 'admin', displayName: '管理员', role: 'admin', isPlatformAdmin: true }
const sales: RicherActor = { authUserId: 'sales-1', username: 'sales', displayName: '业务员', role: 'sales', isPlatformAdmin: false }
const otherSales: RicherActor = { authUserId: 'sales-2', username: 'sales2', displayName: '其他业务员', role: 'sales', isPlatformAdmin: false }
const emptyField: RecognizedField = { value: null, sourceText: null, confidence: 'low' }

function recognitionResult(): ContractRecognitionResult {
  return {
    fields: {
      contractNumber: { value: 'PO-001', sourceText: '合同编号 PO-001', confidence: 'high' },
      orderReference: emptyField,
      ownEntityName: { value: '集团交易主体', sourceText: '买方 集团交易主体', confidence: 'high' },
      ownEntityTaxId: emptyField,
      counterpartyName: { value: '上游公司', sourceText: '卖方 上游公司', confidence: 'high' },
      counterpartyTaxId: emptyField,
      signedDate: emptyField,
      effectiveDate: emptyField,
      expiryDate: emptyField,
      currency: { value: 'CNY', sourceText: '人民币', confidence: 'high' },
      quantity: emptyField,
      unitPrice: emptyField,
      taxBasis: emptyField,
      taxRate: emptyField,
      priceBasis: emptyField,
      paymentDays: emptyField,
      executionStartDate: emptyField,
      executionEndDate: emptyField,
    },
    directCosts: [], warnings: [], provider: 'qwen', model: 'qwen3.7-plus',
  }
}

describe('Richer contract recognition route', () => {
  let repository: MemoryRicherBusinessRepository
  let profiles: MemoryProfileRepository
  let storage: MemoryDocumentStorage
  let dealId: string

  beforeEach(async () => {
    repository = new MemoryRicherBusinessRepository()
    profiles = new MemoryProfileRepository()
    storage = new MemoryDocumentStorage()
    const category = await repository.createCategory('工业原料', admin)
    const product = await repository.createProduct({ name: '标准原料', categoryId: category.id }, admin)
    const customer = await repository.createParty({ name: '下游公司', roles: ['customer'] }, admin)
    await repository.createParty({ name: '上游公司', roles: ['supplier'] }, admin)
    await repository.createOwnEntity({ name: '集团交易主体' }, admin)
    dealId = (await createTestDeal(repository, { productId: product.id, customerPartyId: customer.id, ownerAuthUserId: sales.authUserId }, admin)).id
  })

  function appFor(actor: RicherActor, contractRecognizer?: ContractRecognizer, contractVisionPreparer?: ContractVisionPreparer) {
    return createApp({ profileRepository: profiles, businessRepository: repository, documentStorage: storage, contractRecognizer, contractVisionPreparer, auth: { authOverride: actor } })
  }

  it('recognizes a visible contract and resolves exact Richer master-data identities without writing a contract', async () => {
    const recognize = vi.fn(async () => recognitionResult())
    const response = await request(await httpServers.listen(appFor(sales, { recognize }))).post('/api/contract-recognitions').send({ dealId, direction: 'purchase', contractText: '合同编号 PO-001 买方 集团交易主体 卖方 上游公司 人民币' }).expect(200)

    expect(recognize).toHaveBeenCalledWith(expect.objectContaining({ direction: 'purchase', documentType: 'contract', contractText: '合同编号 PO-001 买方 集团交易主体 卖方 上游公司 人民币', ownEntityCandidates: [expect.objectContaining({ name: '集团交易主体' })] }))
    expect(response.body.recognition).toMatchObject({ dealId, direction: 'purchase', matches: { partyMatchStatus: 'matched' } })
    expect(response.body.recognition.matches.ownEntityId).toBeTruthy()
    expect(response.body.recognition.matches.partyId).toBeTruthy()
    expect(await repository.listLegalContracts(sales)).toEqual([])
  })

  it('resolves the recognized sales party outside the business group', async () => {
    const customer = await repository.createParty({ name: '其他集团客户', roles: ['customer'] }, admin)
    const recognized = recognitionResult()
    recognized.fields.counterpartyName = { value: customer.name, sourceText: customer.name, confidence: 'high' }
    const response = await request(await httpServers.listen(appFor(sales, { recognize: async () => recognized })))
      .post('/api/contract-recognitions')
      .send({ dealId, direction: 'sale', contractText: '销售合同，卖方集团交易主体，买方其他集团客户' })
      .expect(200)
    expect(response.body.recognition.matches).toMatchObject({ partyId: customer.id, partyMatchStatus: 'matched' })
  })

  it('accepts an explicit addendum type instead of inferring it from the filename', async () => {
    const recognize = vi.fn(async () => recognitionResult())
    const response = await request(await httpServers.listen(appFor(sales, { recognize }))).post('/api/contract-recognitions').send({
      dealId,
      direction: 'purchase',
      documentType: 'addendum',
      contractText: '补充协议：原合同的付款账期调整为 45 天。',
    }).expect(200)

    expect(recognize).toHaveBeenCalledWith(expect.objectContaining({ documentType: 'addendum' }))
    expect(response.body.recognition.documentType).toBe('addendum')
  })

  it('uses own-entity master data to correct counterparty-template wording for a sale document', async () => {
    const reversed = recognitionResult()
    reversed.fields.ownEntityName = { value: '下游公司', sourceText: '甲方 下游公司', confidence: 'high' }
    reversed.fields.counterpartyName = { value: '集团交易主体', sourceText: '乙方 集团交易主体', confidence: 'high' }
    const recognize = vi.fn(async () => reversed)

    const response = await request(await httpServers.listen(appFor(sales, { recognize }))).post('/api/contract-recognitions').send({
      dealId,
      direction: 'sale',
      documentType: 'quotation',
      contractText: '采购报价单 甲方 下游公司 乙方 集团交易主体 锁定数量 100 件',
    }).expect(200)

    expect(response.body.recognition).toMatchObject({
      documentType: 'quotation',
      fields: { ownEntityName: { value: '集团交易主体' }, counterpartyName: { value: '下游公司' } },
      matches: { partyMatchStatus: 'matched' },
    })
    expect(response.body.recognition.warnings).toContain('已根据自有主体资料校正签约双方')
  })

  it('sends rendered contract pages directly to Qwen vision without OCR', async () => {
    const recognize = vi.fn(async () => recognitionResult())
    const prepare = vi.fn(async () => ({ images: [{ mimeType: 'image/png' as const, base64: 'page-one', pageNumber: 1 }, { mimeType: 'image/png' as const, base64: 'page-two', pageNumber: 2 }], pagesProcessed: 2, pagesTotal: 2 }))
    const app = appFor(sales, { recognize }, { prepare })

    const bootstrap = await request(await httpServers.listen(app)).get('/api/bootstrap').expect(200)
    expect(bootstrap.body.capabilities).toMatchObject({ contractVisionInput: true, recognizeContracts: true, recognizeContractFiles: true })
    const response = await request(await httpServers.listen(app)).post('/api/contract-recognitions').send({
      dealId,
      direction: 'purchase',
      fileName: '采购合同.pdf',
      mimeType: 'application/pdf',
      base64: Buffer.from('%PDF-contract').toString('base64'),
    }).expect(200)

    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ mimeType: 'application/pdf', fileName: '采购合同.pdf' }))
    expect(recognize).toHaveBeenCalledWith(expect.objectContaining({ contractText: undefined, documentImages: [expect.objectContaining({ base64: 'page-one' }), expect.objectContaining({ base64: 'page-two' })] }))
    expect(response.body.recognition.input).toEqual({ method: 'qwen_vision', pagesProcessed: 2, pagesTotal: 2 })
  })

  it('rejects contract-recognition files larger than 10 MiB before rendering', async () => {
    const recognize = vi.fn(async () => recognitionResult())
    const prepare = vi.fn()
    const app = appFor(sales, { recognize }, { prepare })
    const oversized = Buffer.alloc(10 * 1024 * 1024 + 1)
    oversized.write('%PDF')
    await request(await httpServers.listen(app)).post('/api/contract-recognitions').send({
      dealId,
      direction: 'purchase',
      fileName: '超大合同.pdf',
      mimeType: 'application/pdf',
      base64: oversized.toString('base64'),
    }).expect(413, { message: '合同识别文件不能超过 10 MB' })
    expect(prepare).not.toHaveBeenCalled()
    expect(recognize).not.toHaveBeenCalled()
  })

  it('fails closed when Qwen is unconfigured and prevents cross-owner recognition', async () => {
    await request(await httpServers.listen(appFor(sales))).post('/api/contract-recognitions').send({ dealId, direction: 'purchase', contractText: '合同原文' }).expect(503, { message: '千问合同识别尚未配置' })
    const recognize = vi.fn(async () => recognitionResult())
    await request(await httpServers.listen(appFor(otherSales, { recognize }))).post('/api/contract-recognitions').send({ dealId, direction: 'purchase', contractText: '合同原文' }).expect(404, { message: '业务不存在' })
    expect(recognize).not.toHaveBeenCalled()
  })

  it('allows recognition without dealId and scopes suggestedDealIds by actor visibility', async () => {
    const recognize = vi.fn(async () => recognitionResult())
    const salesRes = await request(await httpServers.listen(appFor(sales, { recognize })))
      .post('/api/contract-recognitions')
      .send({ direction: 'purchase', contractText: '合同编号 PO-001 买方 集团交易主体 卖方 上游公司 人民币' })
      .expect(200)
    expect(salesRes.body.recognition.dealId).toBeNull()
    expect(salesRes.body.recognition.matches.partyMatchStatus).toBe('matched')
    expect(Array.isArray(salesRes.body.recognition.matches.suggestedDealIds)).toBe(true)

    const otherSalesRes = await request(await httpServers.listen(appFor(otherSales, { recognize })))
      .post('/api/contract-recognitions')
      .send({ direction: 'purchase', contractText: '合同编号 PO-001 买方 集团交易主体 卖方 上游公司 人民币' })
      .expect(200)
    expect(otherSalesRes.body.recognition.dealId).toBeNull()
    expect(otherSalesRes.body.recognition.matches.suggestedDealIds).toEqual([])
  })

  it('rejects ambiguous recognition sources and files when visual input is unavailable', async () => {
    const recognize = vi.fn(async () => recognitionResult())
    const app = appFor(sales, { recognize })
    await request(await httpServers.listen(app)).post('/api/contract-recognitions').send({ dealId, direction: 'purchase', contractText: '合同原文超过二十个字用于测试输入来源', base64: Buffer.from('%PDF-test').toString('base64') }).expect(400)
    await request(await httpServers.listen(app)).post('/api/contract-recognitions').send({ dealId, direction: 'purchase', fileName: '合同.pdf', mimeType: 'application/pdf', base64: Buffer.from('%PDF-test').toString('base64') }).expect(503, { message: '合同视觉输入尚未配置' })
    expect(recognize).not.toHaveBeenCalled()
  })
})
