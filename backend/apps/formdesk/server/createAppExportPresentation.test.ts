import request from 'supertest'
import type { DraftFormValues } from '../shared/types'
import type { Repository } from './repository'
import { describe, expect, it, vi } from 'vitest'
import { adminUsername, initialPasswordFor, attachmentFilename, buildExportDraft, registerCreateAppTestFixture } from '../tests/fixtures/createAppTestFixture'

let repository: Repository
const { createTestApp, setFormDeskAuthUserId } = registerCreateAppTestFixture({
  onSetup: (state) => {
    repository = state.repository
  },
  currentRepository: () => repository,
})

describe('createApp', () => {
  it('共同目录可见不扩大未绑定本地客户的导出业务范围', async () => {
    setFormDeskAuthUserId('jessie', 'synthetic-export-user')
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)
    const draft = buildExportDraft({ serviceCompanyId: 'unused-legacy-header', pickupServiceCompanyId: 'service-giverny', deliveryServiceCompanyId: 'service-giverny' })
    await agent.post('/api/document-export/pdf/pickup').send({ draft }).expect(200)
    repository.setUserCustomerPermissionsByAuthUserId('synthetic-export-user', [])
    const catalog = await agent.get('/api/bootstrap').expect(200)
    expect(catalog.body.masterData.customers.some((row: { id: string }) => row.id === draft.customerId)).toBe(true)
    await agent.post('/api/document-export/pdf/pickup').send({ draft }).expect(403)
    expect(renderPdf).toHaveBeenCalledTimes(1)
  })

  it('names pickup PDF exports with document type, service company short name, origin, and pickup date', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    const response = await agent.post('/api/document-export/pdf/pickup').send({
      draft: buildExportDraft({
        pickupServiceCompanyId: 'service-nanjing-hengwei',
        deliveryServiceCompanyId: 'service-hengwei-shichuang',
      }),
    })

    expect(response.status).toBe(200)
    expect(attachmentFilename(response)).toBe('提货单-南京恒伟-天津-2026-04-27.pdf')
  })

  it('names delivery PDF exports with document type, service company short name, destination, and arrival date', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    const response = await agent.post('/api/document-export/pdf/delivery').send({
      draft: buildExportDraft({
        pickupServiceCompanyId: 'service-nanjing-hengwei',
        deliveryServiceCompanyId: 'service-hengwei-shichuang',
      }),
    })

    expect(response.status).toBe(200)
    expect(attachmentFilename(response)).toBe('送货单-恒伟实创-武汉-2026-04-28.pdf')
  })

  it('exports same-destination delivery PDFs with distinct indexed vehicle filenames', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    const payload = {
      draft: buildExportDraft({
        pickupServiceCompanyId: 'service-nanjing-hengwei',
        deliveryServiceCompanyId: 'service-hengwei-shichuang',
        lineItems: [
          {
            productId: 'product-sample',
            vehicleNumber: '沪A12345',
            vehicleType: '冷藏车',
            driverName: '李强',
            driverPhone: '13700000000',
            driverIdCard: '310101199001011234',
            pickupTonnage: '16吨',
            deliveryTonnage: '16吨',
            pickupQuantity: '1000',
            deliveryQuantity: '1000',
            shipmentQuantity: '1000',
            batch: '第一车批次',
            pickupNotes: '',
            destinationName: '苏州',
            receiverWarehouseName: '苏州冷链仓',
            receiverName: '苏州收货人',
            receiverPhone: '13900000001',
            receiverAddress: '苏州市冷链园',
            customerReceivingTime: '上午收货',
          } as DraftFormValues['lineItems'][number],
          {
            productId: 'product-sample',
            vehicleNumber: '苏B54321',
            vehicleType: '厢式车',
            driverName: '王强',
            driverPhone: '13700000001',
            driverIdCard: '310101199001011235',
            pickupTonnage: '14吨',
            deliveryTonnage: '14吨',
            pickupQuantity: '875',
            deliveryQuantity: '875',
            shipmentQuantity: '875',
            batch: '第二车批次',
            pickupNotes: '',
            destinationName: '苏州',
            receiverWarehouseName: '苏州冷链仓',
            receiverName: '苏州收货人',
            receiverPhone: '13900000002',
            receiverAddress: '苏州市冷链园',
            customerReceivingTime: '下午收货',
          } as DraftFormValues['lineItems'][number],
        ],
      }),
    }
    const firstResponse = await agent.post('/api/document-export/pdf/delivery').send({ ...payload, deliveryIndex: 0 })
    const secondResponse = await agent.post('/api/document-export/pdf/delivery').send({ ...payload, deliveryIndex: 1 })

    expect(firstResponse.status).toBe(200)
    expect(secondResponse.status).toBe(200)
    expect(firstResponse.headers['x-formdesk-delivery-index']).toBe('0')
    expect(secondResponse.headers['x-formdesk-delivery-index']).toBe('1')
    expect(attachmentFilename(firstResponse)).toBe('送货单-恒伟实创-苏州-车1-沪A12345-2026-04-28.pdf')
    expect(attachmentFilename(secondResponse)).toBe('送货单-恒伟实创-苏州-车2-苏B54321-2026-04-28.pdf')
    expect(attachmentFilename(firstResponse)).not.toBe(attachmentFilename(secondResponse))
    expect(renderPdf).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        deliveryDocument: expect.objectContaining({
          vehicleNumber: '沪A12345',
          vehicleType: '冷藏车',
          driverName: '李强',
          deliveryQuantity: '1000',
          totalShipmentQuantity: '1000',
        }),
      }),
      'delivery',
    )
    expect(renderPdf).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        deliveryDocument: expect.objectContaining({
          vehicleNumber: '苏B54321',
          vehicleType: '厢式车',
          driverName: '王强',
          deliveryQuantity: '875',
          destinationName: '苏州',
          receiverWarehouseName: '苏州冷链仓',
          totalShipmentQuantity: '875',
        }),
      }),
      'delivery',
    )
  })

  it('exports all explicitly grouped goods for one vehicle in one indexed delivery PDF', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    const sharedVehicle = {
      vehicleKey: 'vehicle-hu-a-12345',
      vehicleNumber: '沪A12345',
      vehicleType: '冷藏车',
      driverName: '李强',
      driverPhone: '13700000000',
      driverIdCard: '310101199001011234',
      pickupTonnage: '16吨',
      deliveryTonnage: '16吨',
      pickupNotes: '随货 COA',
      destinationName: '苏州',
      receiverWarehouseName: '苏州冷链仓',
      receiverName: '苏州收货人',
      receiverPhone: '13900000001',
      receiverAddress: '苏州市冷链园',
      customerReceivingTime: '上午收货',
    }
    const response = await agent.post('/api/document-export/pdf/delivery').send({
      deliveryIndex: 0,
      draft: buildExportDraft({
        lineItems: [
          {
            ...sharedVehicle,
            productId: 'product-sample',
            pickupQuantity: '1000',
            deliveryQuantity: '1000',
            shipmentQuantity: '1000',
            batch: 'A-1；A-2',
          },
          {
            ...sharedVehicle,
            productId: 'product-sample',
            pickupQuantity: '500',
            deliveryQuantity: '500',
            shipmentQuantity: '500',
            batch: 'A-3\nA-4',
          },
        ],
      }),
    })

    expect(response.status).toBe(200)
    expect(renderPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        deliveryDocuments: [
          expect.objectContaining({
            totalShipmentQuantity: '1500',
            vehicleNumber: '沪A12345',
            lineItems: expect.arrayContaining([
              expect.objectContaining({ batch: 'A-1；A-2' }),
              expect.objectContaining({ batch: 'A-3\nA-4' }),
            ]),
          }),
        ],
      }),
      'delivery',
    )
  })

  it('rejects an export when grouped goods disagree on shared vehicle fields', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
    const sharedVehicle = {
      vehicleKey: 'vehicle-a',
      vehicleNumber: '沪A12345',
      vehicleType: '冷藏车',
      driverName: '李强',
      driverPhone: '13700000000',
      driverIdCard: '310101199001011234',
      pickupTonnage: '16吨',
      deliveryTonnage: '16吨',
      pickupNotes: '',
    }

    await agent.post('/api/document-export/pdf/delivery').send({
      deliveryIndex: 0,
      draft: buildExportDraft({
        lineItems: [
          {
            ...sharedVehicle,
            productId: 'product-sample',
            pickupQuantity: '1000',
            deliveryQuantity: '1000',
            shipmentQuantity: '1000',
            batch: 'A-1',
            pickupNotes: '',
          },
          {
            ...sharedVehicle,
            productId: 'product-sample',
            vehicleNumber: '沪A54321',
            pickupQuantity: '500',
            deliveryQuantity: '500',
            shipmentQuantity: '500',
            batch: 'A-2',
            pickupNotes: '',
          },
        ],
      }),
    }).expect(400, { message: '同一车辆的共同字段不一致：车号' })

    expect(renderPdf).not.toHaveBeenCalled()
  })

  it('does not expose the retired ZIP bundle export route', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    await agent.post('/api/document-export/pdf-bundle').send({
      draft: buildExportDraft(),
      expectedDeliveryCount: 1,
      signatureLayers: { pickup: [], delivery: [] },
    }).expect(404, { message: '接口不存在' })
    expect(renderPdf).not.toHaveBeenCalled()
  })

  it('bounds and sanitizes an indexed delivery vehicle segment in the export filename', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    const response = await agent.post('/api/document-export/pdf/delivery').send({
      deliveryIndex: 0,
      draft: buildExportDraft({
        pickupServiceCompanyId: 'service-nanjing-hengwei',
        deliveryServiceCompanyId: 'service-hengwei-shichuang',
        lineItems: [
          {
            productId: 'product-sample',
            vehicleNumber: '沪A/?:*?"<>|'.repeat(10),
            vehicleType: '冷藏车',
            driverName: '李强',
            driverPhone: '13700000000',
            driverIdCard: '310101199001011234',
            pickupTonnage: '30吨',
            deliveryTonnage: '30吨',
            pickupQuantity: '1000',
            deliveryQuantity: '1000',
            shipmentQuantity: '1000',
            batch: '第一车批次',
            pickupNotes: '',
            destinationName: '苏州',
            receiverWarehouseName: '苏州冷链仓',
            receiverName: '苏州收货人',
            receiverPhone: '13900000001',
            receiverAddress: '苏州市冷链园',
            customerReceivingTime: '上午收货',
          },
        ],
      }),
    })

    const filename = attachmentFilename(response)
    const vehicleSegment = filename.split('-')[4]

    expect(response.status).toBe(200)
    expect(vehicleSegment).toBe('沪A_沪A_沪A_沪A_沪A_沪A_沪A_沪A_')
    expect(Array.from(vehicleSegment)).toHaveLength(24)
    expect(filename).not.toMatch(/[\\/:*?"<>|]/)
    expect(response.headers['content-disposition'].length).toBeLessThan(400)
  })

  it('rejects a nonexistent header before rendering an export', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    const response = await agent.post('/api/document-export/pdf/pickup').send({
      draft: buildExportDraft({
        serviceCompanyId: 'unknown-service-company',
        pickupServiceCompanyId: '',
        originName: '天/津:港',
        destinationName: '',
        pickupDate: '',
      }),
    })

    expect(response.status).toBe(403)
    expect(renderPdf).not.toHaveBeenCalled()
  })

  it('applies service-company linked stamp presets during temporary PDF export', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
    const bootstrap = await agent.get('/api/bootstrap')
    const giverny = bootstrap.body.masterData.serviceCompanies.find(
      (company: { shortName: string }) => company.shortName === '吉维尼',
    )
    const customerId = bootstrap.body.masterData.customers[0].id
    const productId = bootstrap.body.masterData.products[0].id

    const draft = {
      serviceCompanyId: giverny.id,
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
    }
    const response = await agent.post('/api/document-export/pdf/delivery').send({
      draft,
      signatureLayers: { pickup: [], delivery: [] },
    })

    expect(response.status).toBe(200)
    expect(renderPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        deliveryDocument: expect.objectContaining({
          signatureLayers: expect.objectContaining({
            delivery: [expect.objectContaining({ name: '吉维尼业务章' })],
          }),
        }),
      }),
      'delivery',
    )

    renderPdf.mockClear()
    const disabledResponse = await agent.post('/api/document-export/pdf/delivery').send({
      draft: { ...draft, deliveryStampEnabled: false },
      signatureLayers: { pickup: [], delivery: [] },
    })

    expect(disabledResponse.status).toBe(200)
    expect(renderPdf.mock.calls[0][0].deliveryDocument.signatureLayers.delivery)
      .not.toContainEqual(expect.objectContaining({ kind: 'stamp' }))
  })

  it('applies the logged-in account signature during temporary PDF export', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'lizizhao', password: initialPasswordFor('lizizhao') })
    const scoped = repository.listMasterData(repository.getUserByUsername('lizizhao')!)
    const customerId = scoped.customers[0].id
    const serviceCompanyId = scoped.serviceCompanies[0].id
    const productId = scoped.products[0].id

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
      signatureLayers: { pickup: [], delivery: [] },
    })

    expect(response.status).toBe(200)
    expect(renderPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        pickupDocument: expect.objectContaining({
          signatureLayers: expect.objectContaining({
            pickup: expect.arrayContaining([
              expect.objectContaining({
                kind: 'signature',
                name: '李子钊签名',
                imageUrl: expect.stringMatching(/^data:image\/png;base64,/),
              }),
            ]),
          }),
        }),
      }),
      'pickup',
    )
  })
})
