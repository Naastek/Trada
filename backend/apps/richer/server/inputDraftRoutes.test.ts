import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import { afterEach as afterHttpTest } from 'vitest'
import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { MemoryRicherBusinessRepository } from '../tests/fixtures/memoryRepo/businessRepository.js'
import type { ContractRecognitionResult, RecognizedField } from './contractRecognition.js'
import { createApp } from './createApp.js'
import { MemoryDocumentStorage } from './documentStorage.js'
import type { RicherActor } from './domain.js'
import { MemoryInputDraftRepository } from './inputDraftRepository.js'
import { MemoryProfileRepository } from './profileRepository.js'

const httpServers = createTestServerRegistry()
afterHttpTest(() => httpServers.closeAll())

const actor: RicherActor = { authUserId: 'draft-owner', username: 'draft-owner', displayName: '草稿负责人', role: 'admin', isPlatformAdmin: true }
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64')
const emptyRecognizedField: RecognizedField = { value: null, sourceText: null, confidence: 'low' }

function emptyRecognition(): ContractRecognitionResult {
  return {
    fields: {
      contractNumber: emptyRecognizedField, orderReference: emptyRecognizedField, ownEntityName: emptyRecognizedField,
      ownEntityTaxId: emptyRecognizedField, counterpartyName: emptyRecognizedField, counterpartyTaxId: emptyRecognizedField,
      signedDate: emptyRecognizedField, effectiveDate: emptyRecognizedField, expiryDate: emptyRecognizedField,
      currency: emptyRecognizedField, quantity: emptyRecognizedField, unitPrice: emptyRecognizedField,
      taxBasis: emptyRecognizedField, taxRate: emptyRecognizedField, priceBasis: emptyRecognizedField,
      paymentDays: emptyRecognizedField, executionStartDate: emptyRecognizedField, executionEndDate: emptyRecognizedField,
    },
    directCosts: [], warnings: [], provider: 'qwen', model: 'draft-test',
  }
}

describe('Richer input draft routes', () => {
  let business: MemoryRicherBusinessRepository
  let drafts: MemoryInputDraftRepository
  let storage: MemoryDocumentStorage
  let app: ReturnType<typeof createApp>

  beforeEach(() => {
    business = new MemoryRicherBusinessRepository()
    drafts = new MemoryInputDraftRepository()
    storage = new MemoryDocumentStorage()
    app = createApp({
      profileRepository: new MemoryProfileRepository(),
      businessRepository: business,
      inputDraftRepository: drafts,
      documentStorage: storage,
      auth: { authOverride: actor },
    })
  })

  it('persists incomplete fields, rejects stale tabs, and never creates official facts before submit', async () => {
    const created = await request(await httpServers.listen(app)).post('/api/input-drafts').send({
      formKind: 'legal_contract', fields: { workflowKind: 'legalContract', contractNumber: '', quantity: '1.' }, idempotencyKey: 'draft-create-1',
    }).expect(201)
    expect(created.body.draft).toMatchObject({ version: 1, status: 'editing', fields: { contractNumber: '', quantity: '1.' } })
    expect(created.body.draft.ownerAuthUserId).toBeUndefined()
    expect(await business.listLegalContracts(actor)).toEqual([])
    await request(await httpServers.listen(app)).get(`/api/input-drafts/${created.body.draft.id}`).expect(200)
    const listed = await request(await httpServers.listen(app)).get('/api/input-drafts?formKind=legal_contract').expect(200)
    expect(listed.body.drafts).toHaveLength(1)

    const updated = await request(await httpServers.listen(app)).patch(`/api/input-drafts/${created.body.draft.id}`).send({
      expectedVersion: 1, fields: { workflowKind: 'legalContract', contractNumber: 'HT-001' }, idempotencyKey: 'draft-update-1',
    }).expect(200)
    expect(updated.body.draft.version).toBe(2)
    await request(await httpServers.listen(app)).patch(`/api/input-drafts/${created.body.draft.id}`).send({
      expectedVersion: 1, fields: { workflowKind: 'legalContract', contractNumber: '旧标签页' }, idempotencyKey: 'draft-update-stale',
    }).expect(409, { message: '草稿版本冲突，请重新加载后比较修改' })
    await request(await httpServers.listen(app)).patch(`/api/input-drafts/${created.body.draft.id}`).send({
      expectedVersion: 2, fields: { unexpected: 'x' }, idempotencyKey: 'draft-update-invalid',
    }).expect(400)
    await request(await httpServers.listen(app)).post(`/api/input-drafts/${created.body.draft.id}/archive`).send({ expectedVersion: 2, idempotencyKey: 'draft-archive-1' }).expect(200)
    await request(await httpServers.listen(app)).post(`/api/input-drafts/${created.body.draft.id}/archive`).send({ expectedVersion: 2, idempotencyKey: 'draft-archive-1' }).expect(200).expect(({ body }) => {
      expect(body).toMatchObject({ replayed: true, draft: { status: 'archived', version: 3 } })
    })
    await request(await httpServers.listen(app)).get(`/api/input-drafts/${created.body.draft.id}`).expect(404)
    await request(await httpServers.listen(app)).get('/api/input-drafts?formKind=legal_contract').expect(200, { drafts: [] })
  })

  it('stores, previews, replaces, downloads, and removes validated private attachments by generation', async () => {
    const created = await request(await httpServers.listen(app)).post('/api/input-drafts').send({ formKind: 'attachment_note', fields: {}, idempotencyKey: 'attachment-draft' }).expect(201)
    const id = created.body.draft.id as string
    await request(await httpServers.listen(app)).post(`/api/input-drafts/${id}/attachments`).send({
      expectedVersion: 1, idempotencyKey: 'attachment-invalid', fileName: '伪造.pdf', mimeType: 'application/pdf', role: 'supporting', base64: png,
    }).expect(400, { message: '文件内容与 MIME 类型不匹配' })
    expect(storage.files.size).toBe(0)
    const first = await request(await httpServers.listen(app)).post(`/api/input-drafts/${id}/attachments`).send({
      expectedVersion: 1, idempotencyKey: 'attachment-upload-1', fileName: '凭证.png', mimeType: 'image/png', role: 'supporting', base64: png,
    }).expect(201)
    expect(first.body.attachment).toMatchObject({ generation: 1, fileName: '凭证.png', isCurrent: true })
    expect(first.body.attachment.storageKey).toBeUndefined()
    await request(await httpServers.listen(app)).get(`/api/input-drafts/${id}/attachments/${first.body.attachment.id}/preview`).expect('content-type', 'image/png').expect(200)
    await request(await httpServers.listen(app)).get(`/api/input-drafts/${id}/attachments/${first.body.attachment.id}/download`).expect('content-disposition', /attachment/).expect(200)

    const replaced = await request(await httpServers.listen(app)).post(`/api/input-drafts/${id}/attachments`).send({
      expectedVersion: 2, idempotencyKey: 'attachment-upload-2', fileName: '凭证-v2.png', mimeType: 'image/png', role: 'supporting', replacesAttachmentId: first.body.attachment.id, base64: png,
    }).expect(201)
    expect(replaced.body.attachment).toMatchObject({ rootAttachmentId: first.body.attachment.rootAttachmentId, generation: 2 })
    await request(await httpServers.listen(app)).get(`/api/input-drafts/${id}/attachments/${first.body.attachment.id}/preview`).expect(404)

    const replay = await request(await httpServers.listen(app)).post(`/api/input-drafts/${id}/attachments`).send({
      expectedVersion: 2, idempotencyKey: 'attachment-upload-2', fileName: '凭证-v2.png', mimeType: 'image/png', role: 'supporting', replacesAttachmentId: first.body.attachment.id, base64: png,
    }).expect(200)
    expect(replay.body).toMatchObject({ replayed: true, draft: { version: 3 } })
    expect(storage.files.size).toBe(1)

    await request(await httpServers.listen(app)).delete(`/api/input-drafts/${id}/attachments/${replaced.body.attachment.id}`).send({ expectedVersion: 3, idempotencyKey: 'attachment-remove' }).expect(200)
    await request(await httpServers.listen(app)).get(`/api/input-drafts/${id}/attachments/${replaced.body.attachment.id}/download`).expect(404)
    expect(storage.files.size).toBe(0)
  })

  it('cleans explicitly archived attachments while preserving idempotent archive replay', async () => {
    const created = await request(await httpServers.listen(app)).post('/api/input-drafts').send({ formKind: 'attachment_note', fields: {}, idempotencyKey: 'archive-file-draft' }).expect(201)
    await request(await httpServers.listen(app)).post(`/api/input-drafts/${created.body.draft.id}/attachments`).send({
      expectedVersion: 1, idempotencyKey: 'archive-file-upload', fileName: '待删除.png', mimeType: 'image/png', role: 'supporting', base64: png,
    }).expect(201)
    expect(storage.files.size).toBe(1)
    const archived = await request(await httpServers.listen(app)).post(`/api/input-drafts/${created.body.draft.id}/archive`).send({ expectedVersion: 2, idempotencyKey: 'archive-file' }).expect(200)
    expect(archived.body.draft.attachments).toEqual([])
    expect(storage.files.size).toBe(0)
    await request(await httpServers.listen(app)).post(`/api/input-drafts/${created.body.draft.id}/archive`).send({ expectedVersion: 2, idempotencyKey: 'archive-file' }).expect(200).expect(({ body }) => {
      expect(body.replayed).toBe(true)
    })
  })

  it('transfers formal attachment ownership and preserves single-file replacement history', async () => {
    const category = await business.createCategory('资料品类', actor)
    const product = await business.createProduct({ name: '资料产品', categoryId: category.id }, actor)
    const group = await business.createCustomerGroup({ name: '资料客户集团' }, actor)
    const portfolio = await business.createBusinessPortfolio({ customerGroupId: group.id, name: '资料业务组' }, actor)
    const deal = await business.createDeal({ productId: product.id, customerGroupId: group.id, businessPortfolioId: portfolio.id, ownerAuthUserId: actor.authUserId }, actor)

    const createAndSubmit = async (suffix: string, fields: Record<string, string>) => {
      const created = await request(await httpServers.listen(app)).post('/api/input-drafts').send({ formKind: 'attachment_note', dealId: deal.id, fields, idempotencyKey: `formal-draft-${suffix}` }).expect(201)
      const uploaded = await request(await httpServers.listen(app)).post(`/api/input-drafts/${created.body.draft.id}/attachments`).send({
        expectedVersion: 1, idempotencyKey: `formal-upload-${suffix}`, fileName: `资料-${suffix}.png`, mimeType: 'image/png', role: 'supporting', base64: png,
      }).expect(201)
      const submitted = await request(await httpServers.listen(app)).post(`/api/input-drafts/${created.body.draft.id}/submit`).send({
        expectedVersion: 2, action: 'attach_documents', idempotencyKey: `formal-submit-${suffix}`,
        attachmentBindings: [{ attachmentId: uploaded.body.attachment.id, usage: 'formal_document' }],
      })
      expect(submitted.status, submitted.body.message).toBe(200)
      expect(submitted.body.draft.attachments).toEqual([])
      await request(await httpServers.listen(app)).get(`/api/input-drafts/${created.body.draft.id}/attachments/${uploaded.body.attachment.id}/preview`).expect(404)
    }

    await createAndSubmit('v1', { linkedType: 'trade_deal', linkedId: deal.id, documentKind: 'supporting' })
    const firstDocuments = await business.listDocuments(actor)
    expect(firstDocuments).toHaveLength(1)
    await createAndSubmit('v2', {
      linkedType: 'trade_deal', linkedId: deal.id, documentKind: 'supporting', replacesDocumentId: firstDocuments[0]!.id, changeReason: '业务资料更新',
    })
    const documents = await business.listDocuments(actor)
    expect(documents).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: firstDocuments[0]!.id, version: 1, isCurrent: false }),
      expect.objectContaining({ rootDocumentId: firstDocuments[0]!.rootDocumentId, version: 2, isCurrent: true, changeReason: '业务资料更新' }),
    ]))
    expect(storage.files.size).toBe(2)
  })

  it('rejects a subset submission before it can create official records or strand current attachments', async () => {
    const category = await business.createCategory('附件完整性品类', actor)
    const product = await business.createProduct({ name: '附件完整性产品', categoryId: category.id }, actor)
    const group = await business.createCustomerGroup({ name: '附件完整性客户集团' }, actor)
    const portfolio = await business.createBusinessPortfolio({ customerGroupId: group.id, name: '附件完整性业务组' }, actor)
    const deal = await business.createDeal({ productId: product.id, customerGroupId: group.id, businessPortfolioId: portfolio.id, ownerAuthUserId: actor.authUserId }, actor)
    const created = await request(await httpServers.listen(app)).post('/api/input-drafts').send({
      formKind: 'attachment_note', dealId: deal.id, fields: { workflowKind: 'document', linkedType: 'trade_deal', linkedId: deal.id, documentKind: 'supporting' }, idempotencyKey: 'subset-draft',
    }).expect(201)
    const first = await request(await httpServers.listen(app)).post(`/api/input-drafts/${created.body.draft.id}/attachments`).send({
      expectedVersion: 1, idempotencyKey: 'subset-upload-1', fileName: '附件一.png', mimeType: 'image/png', role: 'supporting', base64: png,
    }).expect(201)
    await request(await httpServers.listen(app)).post(`/api/input-drafts/${created.body.draft.id}/attachments`).send({
      expectedVersion: 2, idempotencyKey: 'subset-upload-2', fileName: '附件二.png', mimeType: 'image/png', role: 'supporting', base64: png,
    }).expect(201)

    await request(await httpServers.listen(app)).post(`/api/input-drafts/${created.body.draft.id}/submit`).send({
      expectedVersion: 3, action: 'attach_documents', idempotencyKey: 'subset-submit', attachmentBindings: [{ attachmentId: first.body.attachment.id, usage: 'formal_document' }],
    }).expect(409, { message: '提交必须关联全部当前附件，请重新加载后完成附件处理' })
    expect(await business.listDocuments(actor)).toEqual([])
    await request(await httpServers.listen(app)).get(`/api/input-drafts/${created.body.draft.id}`).expect(200).expect(({ body }) => {
      expect(body.draft).toMatchObject({ status: 'editing', version: 3 })
      expect(body.draft.attachments).toHaveLength(2)
    })
  })

  it('recognizes the already-saved current attachment without uploading it again', async () => {
    const category = await business.createCategory('识别品类', actor)
    const product = await business.createProduct({ name: '识别产品', categoryId: category.id }, actor)
    const group = await business.createCustomerGroup({ name: '识别客户集团' }, actor)
    const portfolio = await business.createBusinessPortfolio({ customerGroupId: group.id, name: '识别业务组' }, actor)
    const deal = await business.createDeal({ productId: product.id, customerGroupId: group.id, businessPortfolioId: portfolio.id, ownerAuthUserId: actor.authUserId }, actor)
    const recognize = vi.fn(async () => emptyRecognition())
    const prepare = vi.fn(async () => ({ images: [{ mimeType: 'image/png' as const, base64: 'prepared-page', pageNumber: 1 }], pagesProcessed: 1, pagesTotal: 1 }))
    const recognitionApp = createApp({
      profileRepository: new MemoryProfileRepository(), businessRepository: business, inputDraftRepository: drafts, documentStorage: storage,
      contractRecognizer: { recognize }, contractVisionPreparer: { prepare }, auth: { authOverride: actor },
    })
    const created = await request(await httpServers.listen(recognitionApp)).post('/api/input-drafts').send({
      formKind: 'legal_contract', dealId: deal.id, fields: { workflowKind: 'legalContract' }, idempotencyKey: 'recognition-draft',
    }).expect(201)
    const uploaded = await request(await httpServers.listen(recognitionApp)).post(`/api/input-drafts/${created.body.draft.id}/attachments`).send({
      expectedVersion: 1, idempotencyKey: 'recognition-upload', fileName: '采购合同.png', mimeType: 'image/png', role: 'main_contract', base64: png,
    }).expect(201)

    const response = await request(await httpServers.listen(recognitionApp)).post('/api/contract-recognitions').send({
      dealId: deal.id, direction: 'purchase', documentType: 'contract', draftId: created.body.draft.id, attachmentId: uploaded.body.attachment.id,
    }).expect(200)
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ data: Buffer.from(png, 'base64'), mimeType: 'image/png', fileName: '采购合同.png' }))
    expect(recognize).toHaveBeenCalledWith(expect.objectContaining({ documentImages: [expect.objectContaining({ base64: 'prepared-page' })] }))
    expect(response.body.recognition.input).toEqual({ method: 'qwen_vision', pagesProcessed: 1, pagesTotal: 1 })
    expect(storage.files.size).toBe(1)
  })

  it('submits the saved version once and atomically records the official result pointer', async () => {
    const category = await business.createCategory('草稿品类', actor)
    const product = await business.createProduct({ name: '草稿产品', categoryId: category.id }, actor)
    const group = await business.createCustomerGroup({ name: '草稿客户集团' }, actor)
    const portfolio = await business.createBusinessPortfolio({ customerGroupId: group.id, name: '草稿业务组' }, actor)
    const created = await request(await httpServers.listen(app)).post('/api/input-drafts').send({
      formKind: 'trade_deal', fields: { workflowKind: 'deal', productId: product.id, businessPortfolioId: portfolio.id, customerGroupId: group.id }, idempotencyKey: 'submit-draft-create',
    }).expect(201)
    expect(await business.listDeals(actor)).toHaveLength(0)

    const submitted = await request(await httpServers.listen(app)).post(`/api/input-drafts/${created.body.draft.id}/submit`).send({
      expectedVersion: 1, action: 'create_trade_deal', idempotencyKey: 'submit-draft-1', attachmentBindings: [],
    }).expect(200)
    expect(submitted.body).toMatchObject({ replayed: false, draft: { status: 'completed', version: 2 }, result: { resourceType: 'trade_deal' } })
    expect(await business.listDeals(actor)).toHaveLength(1)

    // A response can be lost after the transaction commits. A new page load must
    // recover the durable result pointer without issuing another business write.
    await request(await httpServers.listen(app)).get('/api/input-drafts?includeCompleted=true').expect(200).expect(({ body }) => {
      expect(body.drafts).toEqual([expect.objectContaining({
        id: created.body.draft.id,
        status: 'completed',
        completedResourceType: 'trade_deal',
        completedResourceId: submitted.body.result.resourceId,
      })])
    })
    await request(await httpServers.listen(app)).get(`/api/input-drafts/${created.body.draft.id}`).expect(200).expect(({ body }) => {
      expect(body.draft).toMatchObject({ status: 'completed', completedResourceId: submitted.body.result.resourceId })
    })

    const replay = await request(await httpServers.listen(app)).post(`/api/input-drafts/${created.body.draft.id}/submit`).send({
      expectedVersion: 1, action: 'create_trade_deal', idempotencyKey: 'submit-draft-1', attachmentBindings: [],
    }).expect(200)
    expect(replay.body.replayed).toBe(true)
    expect(await business.listDeals(actor)).toHaveLength(1)
    await request(await httpServers.listen(app)).patch(`/api/input-drafts/${created.body.draft.id}`).send({ expectedVersion: 2, fields: { workflowKind: 'deal' }, idempotencyKey: 'late-save' }).expect(409, { message: '草稿已完成' })
  })

  it('keeps recognized cost text in legal-contract drafts but never writes it into formal contracts', async () => {
    const category = await business.createCategory('合同品类', actor)
    const product = await business.createProduct({ name: '合同产品', categoryId: category.id }, actor)
    const group = await business.createCustomerGroup({ name: '合同客户集团' }, actor)
    const portfolio = await business.createBusinessPortfolio({ customerGroupId: group.id, name: '合同业务组' }, actor)
    const supplier = await business.createParty({ name: '合同供应商', roles: ['supplier'] }, actor)
    const ownEntity = await business.createOwnEntity({ name: '合同主体' }, actor)
    const deal = await business.createDeal({ productId: product.id, customerGroupId: group.id, businessPortfolioId: portfolio.id, ownerAuthUserId: actor.authUserId }, actor)

    const submitContract = async (suffix: string, fields: Record<string, unknown>) => {
      const created = await request(await httpServers.listen(app)).post('/api/input-drafts').send({
        formKind: 'legal_contract', dealId: deal.id, fields, idempotencyKey: `legal-cost-draft-${suffix}`,
      }).expect(201)
      expect(created.body.draft.fields.directCosts).toEqual(fields.directCosts)
      const submitted = await request(await httpServers.listen(app)).post(`/api/input-drafts/${created.body.draft.id}/submit`).send({
        expectedVersion: 1, action: 'create_legal_contract', idempotencyKey: `legal-cost-submit-${suffix}`, attachmentBindings: [],
      })
      expect(submitted.status, submitted.body.message).toBe(200)
    }

    const common = {
      workflowKind: 'legalContract', direction: 'purchase', productIds: [product.id], ownEntityId: ownEntity.id,
      contractPartyId: supplier.id, signedDate: '', effectiveDate: '', expiryDate: '', primaryAttachmentId: '',
    }
    await submitContract('complete', {
      ...common, contractStructure: 'complete', contractNumber: 'PO-DRAFT-COMPLETE', currency: 'CNY', quantity: '10', quantityUnit: '吨',
      pricingMode: 'unit_price', unitPrice: '100', totalAmount: '', taxBasis: 'tax_inclusive', taxRate: '13',
      priceBasis: 'delivered', paymentDays: '30', executionStartDate: '2026-09-01', executionEndDate: '2026-09-30',
      directCostsText: '', directCosts: [],
    })
    await submitContract('framework', {
      ...common, contractStructure: 'framework', contractNumber: 'PO-DRAFT-FRAMEWORK', currency: 'CNY', quantity: '', quantityUnit: '',
      pricingMode: 'unit_price', unitPrice: '', totalAmount: '', taxBasis: 'tax_inclusive', taxRate: '13', priceBasis: 'delivered',
      paymentDays: '', executionStartDate: '', executionEndDate: '', directCostsText: '识别仓储费=500', directCosts: [{ label: '识别仓储费', amount: '500' }],
    })

    const contracts = await business.listLegalContracts(actor, deal.id)
    expect(contracts.map(contract => ({ number: contract.contractNumber, directCosts: contract.directCosts, currency: contract.currency }))).toEqual(expect.arrayContaining([
      { number: 'PO-DRAFT-COMPLETE', directCosts: [], currency: 'CNY' },
      { number: 'PO-DRAFT-FRAMEWORK', directCosts: [], currency: null },
    ]))
  })

  it('removes draft attachments via POST /remove and query-param DELETE fallback', async () => {
    const server = await httpServers.listen(app)
    const created = await request(server).post('/api/input-drafts').send({
      formKind: 'legal_contract', fields: { workflowKind: 'legalContract' }, idempotencyKey: 'remove-att-draft',
    }).expect(201)
    const draftId = created.body.draft.id

    const up1 = await request(server).post(`/api/input-drafts/${draftId}/attachments`).send({
      expectedVersion: 1, idempotencyKey: 'remove-att-up-1', fileName: 'contract-1.pdf', mimeType: 'application/pdf', role: 'main_contract', base64: Buffer.from('%PDF-1.4\n1').toString('base64'),
    }).expect(201)
    const rem1 = await request(server).post(`/api/input-drafts/${draftId}/attachments/${up1.body.attachment.id}/remove`).send({
      expectedVersion: 2, idempotencyKey: 'remove-att-del-1',
    }).expect(200)
    expect(rem1.body.draft.attachments).toHaveLength(0)
    expect(rem1.body.draft.version).toBe(3)

    const up2 = await request(server).post(`/api/input-drafts/${draftId}/attachments`).send({
      expectedVersion: 3, idempotencyKey: 'remove-att-up-2', fileName: 'contract-2.pdf', mimeType: 'application/pdf', role: 'main_contract', base64: Buffer.from('%PDF-1.4\n2').toString('base64'),
    }).expect(201)
    const rem2 = await request(server)
      .delete(`/api/input-drafts/${draftId}/attachments/${up2.body.attachment.id}?expectedVersion=4&idempotencyKey=remove-att-del-2`)
      .expect(200)
    expect(rem2.body.draft.attachments).toHaveLength(0)
    expect(rem2.body.draft.version).toBe(5)
  })

  it('keeps drafts owner-private even when another actor knows the id', async () => {
    const created = await request(await httpServers.listen(app)).post('/api/input-drafts').send({ formKind: 'trade_deal', fields: { workflowKind: 'deal' }, idempotencyKey: 'private-draft' }).expect(201)
    const otherApp = createApp({
      profileRepository: new MemoryProfileRepository(), businessRepository: business, inputDraftRepository: drafts, documentStorage: storage,
      auth: { authOverride: { ...actor, authUserId: 'other-owner', username: 'other-owner' } },
    })
    await request(await httpServers.listen(otherApp)).get(`/api/input-drafts/${created.body.draft.id}`).expect(404)
    await request(await httpServers.listen(otherApp)).get('/api/input-drafts').expect(200, { drafts: [] })
    await request(await httpServers.listen(otherApp)).get('/api/input-drafts?includeCompleted=true').expect(200, { drafts: [] })
  })

  it('rejects freight drafts that reference an invisible or missing execution', async () => {
    await request(await httpServers.listen(app)).post('/api/input-drafts').send({
      formKind: 'freight', fields: { executionIds: ['unknown-execution'] }, idempotencyKey: 'invalid-freight-scope',
    }).expect(404, { message: '运费草稿包含不存在或无权访问的订单' })
  })

  it('supports single-layer trade_deal draft with only customerGroupId and name (no productId or businessPortfolioId)', async () => {
    const group = await business.createCustomerGroup({ name: '单层项目集团' }, actor)
    const created = await request(await httpServers.listen(app)).post('/api/input-drafts').send({
      formKind: 'trade_deal',
      fields: { workflowKind: 'deal', customerGroupId: group.id, name: '单层薯条项目' },
      idempotencyKey: 'single-layer-deal-draft',
    }).expect(201)
    const submitted = await request(await httpServers.listen(app)).post(`/api/input-drafts/${created.body.draft.id}/submit`).send({
      expectedVersion: 1, action: 'create_trade_deal', idempotencyKey: 'single-layer-deal-submit', attachmentBindings: [],
    }).expect(200)
    expect(submitted.body.result.resourceType).toBe('trade_deal')
    const deals = await business.listDeals(actor)
    expect(deals).toEqual([expect.objectContaining({ customerGroupId: group.id, name: '单层薯条项目', productId: null, businessPortfolioId: null })])
  })
})
