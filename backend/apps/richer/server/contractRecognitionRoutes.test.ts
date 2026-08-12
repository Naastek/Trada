import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { MemoryRicherBusinessRepository } from './businessRepository.js'
import type { ContractRecognitionResult, ContractRecognizer, RecognizedField } from './contractRecognition.js'
import { createApp } from './createApp.js'
import { MemoryDocumentStorage } from './documentStorage.js'
import type { RicherActor } from './domain.js'
import { MemoryProfileRepository } from './profileRepository.js'

const admin: RicherActor = { authUserId: 'admin-1', username: 'admin', displayName: '管理员', role: 'admin', isPlatformAdmin: true }
const sales: RicherActor = { authUserId: 'sales-1', username: 'sales', displayName: '业务员', role: 'sales', isPlatformAdmin: false }
const otherSales: RicherActor = { authUserId: 'sales-2', username: 'sales2', displayName: '其他业务员', role: 'sales', isPlatformAdmin: false }
const emptyField: RecognizedField = { value: null, sourceText: null, confidence: 'low' }

function recognitionResult(): ContractRecognitionResult {
  return {
    fields: {
      contractNumber: { value: 'PO-001', sourceText: '合同编号 PO-001', confidence: 'high' },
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
    directCosts: [], warnings: [], provider: 'deepseek', model: 'deepseek-v4-flash',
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
    const product = await repository.createProduct({ code: 'P-1', name: '标准原料', categoryId: category.id, unit: '吨' }, admin)
    const customer = await repository.createParty({ name: '下游公司', roles: ['customer'] }, admin)
    await repository.createParty({ name: '上游公司', roles: ['supplier'] }, admin)
    await repository.createOwnEntity({ name: '集团交易主体' }, admin)
    dealId = (await repository.createDeal({ productId: product.id, customerPartyId: customer.id, ownerAuthUserId: sales.authUserId }, admin)).id
  })

  function appFor(actor: RicherActor, contractRecognizer?: ContractRecognizer) {
    return createApp({ profileRepository: profiles, businessRepository: repository, documentStorage: storage, contractRecognizer, auth: { authOverride: actor } })
  }

  it('recognizes a visible contract and resolves exact Richer master-data identities without writing a contract', async () => {
    const recognize = vi.fn(async () => recognitionResult())
    const response = await request(appFor(sales, { recognize })).post('/api/contract-recognitions').send({ dealId, direction: 'purchase', contractText: '合同编号 PO-001 买方 集团交易主体 卖方 上游公司 人民币' }).expect(200)

    expect(recognize).toHaveBeenCalledWith({ direction: 'purchase', contractText: '合同编号 PO-001 买方 集团交易主体 卖方 上游公司 人民币' })
    expect(response.body.recognition).toMatchObject({ dealId, direction: 'purchase', matches: { partyMatchStatus: 'matched' } })
    expect(response.body.recognition.matches.ownEntityId).toBeTruthy()
    expect(response.body.recognition.matches.partyId).toBeTruthy()
    expect(await repository.listLegalContracts(sales)).toEqual([])
  })

  it('fails closed when DeepSeek is unconfigured and prevents cross-owner recognition', async () => {
    await request(appFor(sales)).post('/api/contract-recognitions').send({ dealId, direction: 'purchase', contractText: '合同原文' }).expect(503, { message: 'DeepSeek 合同识别尚未配置' })
    const recognize = vi.fn(async () => recognitionResult())
    await request(appFor(otherSales, { recognize })).post('/api/contract-recognitions').send({ dealId, direction: 'purchase', contractText: '合同原文' }).expect(404, { message: '业务不存在' })
    expect(recognize).not.toHaveBeenCalled()
  })
})
