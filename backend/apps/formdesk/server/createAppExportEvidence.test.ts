import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import request from 'supertest'
import { createRepository, type Repository } from './repository'
import { resolveDocument } from '../shared/documentResolver'
import type { DraftFormValues, FolioDocumentSnapshotReference } from '../shared/types'
import { describe, expect, it, vi } from 'vitest'
import { adminUsername, initialPasswordFor, attachmentFilename, buildExportDraft, registerCreateAppTestFixture } from '../tests/fixtures/createAppTestFixture'
import type { PdfRenderer } from '../tests/fixtures/createAppTestFixture'

let repository: Repository
let tempDir = ''
const { createTestApp, setFormDeskAuthUserId } = registerCreateAppTestFixture({
  onSetup: (state) => {
    repository = state.repository
    tempDir = state.tempDir
  },
  currentRepository: () => repository,
})

describe('createApp', () => {
  it('exports a temporary PDF without exposing document history routes', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
    const bootstrap = await agent.get('/api/bootstrap')
    const customerId = bootstrap.body.masterData.customers[0].id
    const linkedStamp = bootstrap.body.signingPresets.find(
      (preset: { kind: string; serviceCompanyId?: string }) => preset.kind === 'stamp' && preset.serviceCompanyId,
    )
    const serviceCompanyId = linkedStamp.serviceCompanyId
    const productId = bootstrap.body.masterData.products[0].id

    const response = await agent.post('/api/document-export/pdf/pickup').send({
      draft: {
        serviceCompanyId,
        customerId,
        productId,
        upstreamCompanyName: '星双耀食品供应链有限公司',
        pickupWarehouseName: '天津仓',
        originName: '天津',
        destinationName: '武汉',
        receiverWarehouseName: '武汉冷链仓',
        receiverName: '王丽',
        receiverPhone: '13900000000',
        receiverAddress: '武汉市东西湖区冷链物流园',
        vehicleNumber: '沪A12345',
        vehicleType: '冷藏车',
        driverName: '李强',
        driverPhone: '13700000000',
        driverIdCard: '310101199001011234',
        pickupDate: '2026-04-27',
        shippingDate: '2026-04-27',
        arrivalDate: '2026-04-28',
        fillDate: '2026-04-27',
        pickupTonnage: '30吨',
        shipmentQuantity: '1875',
        batch: '20260101 100 袋',
        upstreamContractNumber: 'UP-001',
        downstreamContractNumber: 'DOWN-001',
        customerReceivingTime: '上午收货',
        pickupNotes: '',
        deliveryNotes: '',
        lineItems: [],
      },
      signatureLayers: {
        pickup: [
          {
            id: 'layer-export-stamp',
            presetId: linkedStamp.id,
            kind: 'stamp',
            name: '导出测试章',
            imageUrl: 'data:image/svg+xml,%3Csvg%20data-forged%3D%22true%22%3E%3C/svg%3E',
            x: 360,
            y: 20,
            width: 120,
            height: 80,
            rotation: 0,
          },
        ],
        delivery: [],
      },
    })

    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toBe('application/pdf')
    const renderedStampLayers = renderPdf.mock.calls[0][0].pickupDocument.signatureLayers.pickup
      .filter((layer) => layer.kind === 'stamp')
      .map((layer) => ({ imageUrl: layer.imageUrl, name: layer.name }))
    expect(renderedStampLayers).toEqual([{ imageUrl: linkedStamp.imageData, name: linkedStamp.name }])
    expect(renderedStampLayers).not.toContainEqual(expect.objectContaining({ name: '导出测试章' }))
    expect(renderPdf.mock.calls[0][1]).toBe('pickup')

    const history = await agent.get('/api/documents')
    expect(history.status).toBe(404)
  })

  it.each([false, true])('freezes Folio revisions and rechecks current access with deduplication=%s', async evidenceDeduplicationEnabled => {
    repository.close()
    repository = createRepository({ sqlitePath: join(tempDir, 'test.sqlite'), initialPasswordProvider: initialPasswordFor, evidenceDeduplicationEnabled })
    const provision = repository.provisionFolioRecord(
      'serviceCompanies',
      'folio-service-freeze',
      { name: '当前主体', shortName: '当前' },
      { name: 'folio-service-freeze', shortName: 'folio-service-freeze' },
    )
    repository.activateFolioRecord('serviceCompanies', provision.record.id)
    const renderPdf = vi.fn<PdfRenderer>(async () => Buffer.from('%PDF-1.4 frozen'))
    const folioFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (!url.endsWith('/internal/consumers/formdesk/source-snapshots')) throw new Error(`unexpected Folio request: ${url}`)
      return new Response(JSON.stringify({
        snapshots: [{
          sourceTable: 'service_companies',
          sourceRecordId: provision.record.id,
          managed: true,
          selectable: true,
          fields: { name: '冻结主体', shortName: '冻结' },
          revisions: [{
            recordId: 'folio-service-freeze', kind: 'entities', version: 7,
            evidenceAt: '2026-09-20T00:00:00.000Z', source: 'user', metadataCompleteness: 'current',
            code: 'ENT-7', availability: 'available', fields: { 全名: '冻结主体', 简称: '冻结' },
          }],
          fieldRefs: {
            name: { recordId: 'folio-service-freeze', kind: 'entities', version: 7, fieldName: '全名' },
            shortName: { recordId: 'folio-service-freeze', kind: 'entities', version: 7, fieldName: '简称' },
          },
          selectionIssues: [], resolvedAt: '2026-09-20T00:00:00.000Z',
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const app = await createTestApp(repository, {
      renderPdf,
      sessionCookieName: 'test_session',
      folioApiBaseUrl: 'http://127.0.0.1:9999',
      folioServiceToken: 'test-token',
      folioFetch,
    })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const exportId = 'export-freeze-batch-0001'
    const draft = buildExportDraft({ serviceCompanyId: provision.record.id, pickupServiceCompanyId: provision.record.id, deliveryServiceCompanyId: provision.record.id })

    const capture = await agent.post('/api/folio-document-snapshots').send({ draft, sources: [{ sourceTable: 'service_companies', sourceRecordId: provision.record.id }] }).expect(200)
    expect(capture.body.snapshots).toEqual([expect.objectContaining({
      sourceRecordId: provision.record.id,
      fields: { name: '冻结主体', shortName: '冻结' },
      fieldRefs: expect.objectContaining({ name: expect.objectContaining({ version: 7 }) }),
    })])
    folioFetch.mockClear()

    await agent.post('/api/document-export/pdf/pickup').send({ draft, exportId, signatureLayers: { pickup: [], delivery: [] } }).expect(200)
    await agent.post('/api/document-export/pdf/delivery').send({ draft, exportId, signatureLayers: { pickup: [], delivery: [] } }).expect(200)

    expect(folioFetch).toHaveBeenCalledTimes(1)
    expect(renderPdf.mock.calls.map(call => call[0].pickupDocument.serviceCompanyName)).toEqual(['冻结主体', '冻结主体'])
    const db = new DatabaseSync(join(tempDir, 'test.sqlite'))
    const evidence = db.prepare('select actor_user_id, folio_snapshots_json, resolved_json from document_export_evidence where export_id = ?').get(exportId) as { actor_user_id: string; folio_snapshots_json: string; resolved_json: string }
    const files = db.prepare('select side from document_export_file_evidence where export_id = ? order by side').all(exportId) as Array<{ side: string }>
    db.close()
    expect(evidence.actor_user_id).toBe(repository.getUserByUsername(adminUsername)?.id)
    expect(JSON.parse(evidence.folio_snapshots_json)).toEqual([expect.objectContaining({ sourceRecordId: provision.record.id, fieldRefs: expect.objectContaining({ name: expect.objectContaining({ version: 7 }) }) })])
    expect(JSON.parse(evidence.resolved_json).pickupDocument.serviceCompanyName).toBe('冻结主体')
    expect(files).toEqual([{ side: 'delivery' }, { side: 'pickup' }])
    repository.setFolioAvailability('serviceCompanies', provision.record.id, 'archived', { name: 'folio-service-freeze', shortName: 'folio-service-freeze' })
    await agent.post('/api/document-export/pdf/pickup').send({ draft, exportId, signatureLayers: { pickup: [], delivery: [] } }).expect(403)
    expect(renderPdf).toHaveBeenCalledTimes(2)
  })

  it('exports exact image-bearing stored evidence and preserves raw PDF conflicts and actor isolation', async () => {
    repository.close()
    repository = createRepository({ sqlitePath: join(tempDir, 'test.sqlite'), initialPasswordProvider: initialPasswordFor, evidenceDeduplicationEnabled: true })
    const imageUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
    const user = repository.createUser({ username: 'evidence-image-user', name: 'Synthetic image user', role: 'admin' })
    const company = repository.createRecord('serviceCompanies', { name: 'Synthetic image company', shortName: 'Synthetic', stamp: { name: 'Synthetic stamp', imageData: imageUrl, documentSides: ['pickup', 'delivery'] } })
    const preset = repository.listSigningPresets(user).find(record => record.serviceCompanyId === company.id)!
    const layer = { id: 'synthetic-image', presetId: preset.id, kind: 'stamp', name: 'Synthetic stamp', imageUrl, x: 12, y: 13, width: 30, height: 30, rotation: 17 }
    const payload = { exportId: 'evidence-api-image-batch-01', draft: buildExportDraft({ serviceCompanyId: company.id }), signatureLayers: { pickup: [layer], delivery: [layer] } }
    const pdf = Buffer.from('%PDF-1.4 synthetic image API output')
    const renderPdf = vi.fn<PdfRenderer>(async () => pdf)
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    await request(app).post('/api/document-export/pdf/pickup').send(payload).expect(401)
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: user.username, password: initialPasswordFor(user.username) }).expect(200)
    const pickup = await agent.post('/api/document-export/pdf/pickup').send(payload).expect(200)
    await agent.post('/api/document-export/pdf/delivery').send(payload).expect(200)
    await agent.post('/api/document-export/pdf/delivery').send({ ...payload, deliveryIndex: 0 }).expect(200)
    await agent.post('/api/document-export/pdf/delivery').send({ ...payload, deliveryIndex: 99 }).expect(400)
    expect(renderPdf).toHaveBeenCalledTimes(3)
    expect(renderPdf.mock.calls[1][0]).toEqual(renderPdf.mock.calls[0][0])
    expect(JSON.stringify(renderPdf.mock.calls[1][0])).toContain(imageUrl)
    const db = new DatabaseSync(join(tempDir, 'test.sqlite'))
    try {
      expect(db.prepare('select count(*) as total from document_export_image_assets').get()?.total).toBe(1)
      expect(db.prepare('select storage_format from document_export_evidence').get()?.storage_format).toBe(1)
      expect(db.prepare("select filename, byte_length, sha256 from document_export_file_evidence where side = 'pickup'").get()).toEqual({
        filename: attachmentFilename(pickup), byte_length: pdf.length, sha256: createHash('sha256').update(pdf).digest('hex'),
      })
    } finally { db.close() }
    await agent.post('/api/document-export/pdf/pickup').send({ ...payload, draft: { ...payload.draft, pickupNotes: 'changed' } }).expect(409)
    repository.createUser({ username: 'evidence-other', name: 'Synthetic other actor', role: 'admin' })
    const other = request.agent(app)
    await other.post('/api/auth/login').send({ username: 'evidence-other', password: initialPasswordFor('evidence-other') }).expect(200)
    await other.post('/api/document-export/pdf/pickup').send(payload).expect(409)
    expect(renderPdf).toHaveBeenCalledTimes(3)
    renderPdf.mockResolvedValueOnce(Buffer.from('%PDF-1.4 different raw bytes'))
    await agent.post('/api/document-export/pdf/pickup').send(payload).expect(409)
    const corrupt = new DatabaseSync(join(tempDir, 'test.sqlite'))
    try { corrupt.exec("update document_export_evidence set draft_json = '{}'") } finally { corrupt.close() }
    await agent.post('/api/document-export/pdf/pickup').send(payload).expect(409)
    expect(renderPdf).toHaveBeenCalledTimes(4)
  })

  it('does not save deduplicated evidence after render failure', async () => {
    repository.close()
    repository = createRepository({ sqlitePath: join(tempDir, 'test.sqlite'), initialPasswordProvider: initialPasswordFor, evidenceDeduplicationEnabled: true })
    const renderPdf = vi.fn<PdfRenderer>(async () => { throw new Error('Synthetic render failure') })
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const payload = { exportId: 'evidence-api-failed-batch-01', draft: buildExportDraft(), signatureLayers: { pickup: [], delivery: [] } }
    await agent.post('/api/document-export/pdf/pickup').send(payload).expect(500)
    const db = new DatabaseSync(join(tempDir, 'test.sqlite'))
    try {
      expect(db.prepare('select count(*) as total from document_export_evidence').get()?.total).toBe(0)
      expect(db.prepare('select count(*) as total from document_export_image_assets').get()?.total).toBe(0)
    } finally { db.close() }
  })

  it.each(['customer', 'role', 'module'] as const)('rejects real %s revocation during rendering before saving evidence', async reason => {
    repository.close()
    repository = createRepository({ sqlitePath: join(tempDir, 'test.sqlite'), initialPasswordProvider: initialPasswordFor, evidenceDeduplicationEnabled: true })
    const customer = repository.provisionFolioRecord('customers', 'folio-evidence-customer', {
      name: 'Synthetic evidence customer', shortName: 'Synthetic', pickupServiceCompanyId: 'service-giverny', deliveryServiceCompanyId: 'service-giverny',
    }, { name: 'folio-evidence-customer', shortName: 'folio-evidence-customer' }).record
    repository.activateFolioRecord('customers', customer.id)
    const user = repository.createUser({ username: 'evidence-revoked', name: 'Synthetic revoked user', role: reason === 'role' ? 'admin' : 'user', customerIds: reason === 'role' ? [] : [customer.id] })
    setFormDeskAuthUserId(user.username, 'evidence-revoked-auth')
    const renderPdf = vi.fn<PdfRenderer>(async () => {
      if (reason === 'module') {
        repository.setUserPermissionOverridesByAuthUserId('evidence-revoked-auth', { allow: [], deny: ['formdesk.document.exportPdf'] }, { actorAuthUserId: 'synthetic-administrator' })
      } else {
        repository.updateUser(user.id, { ...user, role: 'user', customerIds: [] })
      }
      return Buffer.from('%PDF-1.4 synthetic revoked')
    })
    const folioFetch = vi.fn(async () => new Response(JSON.stringify({ snapshots: [{
      sourceTable: 'customers', sourceRecordId: customer.id, managed: true, selectable: true,
      fields: { name: customer.name, shortName: customer.shortName }, revisions: [], selectionIssues: [], resolvedAt: '2026-10-15T00:00:00Z',
      fieldRefs: {
        name: { recordId: 'folio-evidence-customer', kind: 'entities', version: 1, fieldName: '全名' },
        shortName: { recordId: 'folio-evidence-customer', kind: 'entities', version: 1, fieldName: '简称' },
      },
    }] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session', folioApiBaseUrl: 'http://127.0.0.1:9999', folioServiceToken: 'fixture-only', folioFetch })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: user.username, password: initialPasswordFor(user.username) }).expect(200)
    await agent.post('/api/document-export/pdf/pickup').send({ exportId: 'evidence-revoked-during-render', draft: buildExportDraft({ customerId: customer.id }), signatureLayers: { pickup: [], delivery: [] } }).expect(403)
    expect(renderPdf).toHaveBeenCalledTimes(1)
    const db = new DatabaseSync(join(tempDir, 'test.sqlite'))
    try {
      expect(db.prepare('select count(*) as total from document_export_evidence').get()?.total).toBe(0)
      expect(db.prepare('select count(*) as total from document_export_image_assets').get()?.total).toBe(0)
    } finally { db.close() }
  })

  it('reuses the authorized winning evidence when two exports finish their initial renders together', async () => {
    repository.close()
    repository = createRepository({ sqlitePath: join(tempDir, 'test.sqlite'), initialPasswordProvider: initialPasswordFor, evidenceDeduplicationEnabled: true })
    let release!: () => void
    const barrier = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Both initial renders did not enter the race')), 2000)
      release = () => { clearTimeout(timer); resolve() }
    })
    let renders = 0
    const renderPdf = vi.fn<PdfRenderer>(async () => {
      renders += 1
      if (renders === 2) release()
      if (renders <= 2) await barrier
      return Buffer.from('%PDF-1.4 stable synthetic race')
    })
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const payload = { exportId: 'evidence-api-race-batch-01', draft: buildExportDraft(), signatureLayers: { pickup: [], delivery: [] } }
    const create = vi.spyOn(repository, 'createDocumentExportEvidence')
    const responses = await Promise.all([0, 1].map(() => agent.post('/api/document-export/pdf/pickup').send(payload)))
    expect(responses.map(response => response.status)).toEqual([200, 200])
    expect(create.mock.results.map(result => result.value.created)).toEqual([true, false])
    expect(renderPdf).toHaveBeenCalledTimes(3)
    const db = new DatabaseSync(join(tempDir, 'test.sqlite'))
    try {
      expect(db.prepare('select count(*) as total from document_export_evidence').get()?.total).toBe(1)
      expect(db.prepare('select count(*) as total from document_export_file_evidence').get()?.total).toBe(1)
    } finally { db.close(); create.mockRestore() }
  })

  it('enforces product contract requirements on the PDF export API', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
    const noContractProduct = repository.createRecord('products', {
      officialName: '按次采购产品',
      aliasName: '临采产品',
      specification: '5kg/箱',
      unit: '箱',
      requiresContract: false,
    })

    await agent.post('/api/document-export/pdf/pickup').send({
      draft: buildExportDraft({ upstreamContractNumber: '' }),
    }).expect(400, { message: '该产品制单时必须填写合同编号' })

    const noContractResponse = await agent.post('/api/document-export/pdf/pickup').send({
      draft: buildExportDraft({
        productId: noContractProduct.id,
        upstreamContractNumber: '',
      }),
    }).expect(200)

    expect(noContractResponse.headers['content-type']).toBe('application/pdf')
    expect(renderPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        pickupDocument: expect.objectContaining({ contractNumber: '/', contractRequired: false }),
      }),
      'pickup',
    )

    const noContractLineItem: DraftFormValues['lineItems'][number] = {
      productId: noContractProduct.id,
      vehicleNumber: '沪A12345',
      vehicleType: '冷藏车',
      driverName: '李强',
      driverPhone: '13700000000',
      driverIdCard: '310101199001011234',
      pickupTonnage: '15吨',
      deliveryTonnage: '15吨',
      pickupQuantity: '900',
      deliveryQuantity: '900',
      shipmentQuantity: '900',
      batch: '20260101 100 袋',
      pickupNotes: '',
    }

    await agent.post('/api/document-export/pdf/pickup').send({
      draft: buildExportDraft({
        productId: noContractProduct.id,
        upstreamContractNumber: '',
        lineItems: [
          noContractLineItem,
          { ...noContractLineItem, productId: 'product-sample' },
        ],
      }),
    }).expect(400, { message: '该产品制单时必须填写合同编号' })

    expect(renderPdf).toHaveBeenCalledTimes(1)
  })
})


it('reads frozen legacy group export evidence without resolving Folio again and rejects a fresh group export', async () => {
  const user = repository.getUserByUsername(adminUsername)!
  const customer = repository.provisionFolioRecord('customers', 'legacy-frozen-group', { name: '历史冻结集团名称', shortName: '冻结集团' }, { name: 'legacy-frozen-group', shortName: 'legacy-frozen-group' }).record
  repository.activateFolioRecord('customers', customer.id)
  const draft = buildExportDraft({ customerId: customer.id })
  const folioSnapshots: FolioDocumentSnapshotReference[] = [{ sourceTable: 'customers', sourceRecordId: customer.id, fieldRefs: {
    name: { recordId: 'legacy-frozen-group', kind: 'groups', version: 1, fieldName: '集团名称' },
    shortName: { recordId: 'legacy-frozen-group', kind: 'groups', version: 1, fieldName: '简称' },
  } }]
  const signatureLayers = { pickup: [], delivery: [] }
  const payload = { exportId: 'legacy-group-frozen-0001', draft, signatureLayers, folioSnapshots }
  const bootstrap = { currentUser: user, masterData: repository.listMasterData(user), documentDefaults: { operatorName: user.name, operatorPhone: user.phone }, signingPresets: [] }
  const resolved = resolveDocument(bootstrap, draft, signatureLayers)
  repository.createDocumentExportEvidence({ exportId: payload.exportId, actorUserId: user.id, requestFingerprint: createHash('sha256').update(JSON.stringify({ draft, signatureLayers, folioSnapshots })).digest('hex'), draft, signatureLayers, resolved, folioSnapshots, serviceCompanyLabels: {}, createdAt: '2026-10-01T00:00:00Z' }, () => {})
  const renderPdf = vi.fn<PdfRenderer>(async () => Buffer.from('%PDF-1.4 preserved group evidence'))
  const folioFetch = vi.fn(async () => { throw new Error('Frozen evidence must not query Folio') })
  const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session', folioApiBaseUrl: 'http://127.0.0.1:9999', folioServiceToken: 'synthetic-service-only', folioFetch })
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
  await agent.post('/api/document-export/pdf/pickup').send(payload).expect(200)
  expect(folioFetch).not.toHaveBeenCalled()
  expect(renderPdf.mock.calls[0]?.[0]).toEqual(resolved)
  const reviewedFields = { name: '核对后的公司名称', shortName: '新公司' }
  repository.provisionExistingFolioRecord('customers', customer.id, 'reviewed-company', reviewedFields, { name: customer.name, shortName: customer.shortName }, { name: 'reviewed-company', shortName: 'reviewed-company' }, user, 'legacy-frozen-group')
  repository.activateFolioRecord('customers', customer.id, user, reviewedFields)
  await agent.post('/api/document-export/pdf/pickup').send(payload).expect(200)
  expect(renderPdf.mock.calls[1]?.[0]).toEqual(resolved)
  await agent.post('/api/document-export/pdf/pickup').send({ ...payload, exportId: 'new-group-export-000001' }).expect(409)
  expect(folioFetch).not.toHaveBeenCalled()
  expect(renderPdf).toHaveBeenCalledTimes(2)
})
