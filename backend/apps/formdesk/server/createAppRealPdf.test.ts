import { execFileSync } from 'node:child_process'
import { writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, expect, it } from 'vitest'
import type { Repository } from './repository'
import { closePdfRenderer } from './documentPdfRenderer'
import { createEmptyLineItem, getDraftExportMissingFields, syncDraftFromLineItems } from '../shared/draftModel'
import { attachmentFilename, buildExportDraft, initialPasswordFor, registerCreateAppTestFixture } from '../tests/fixtures/createAppTestFixture'

let repository: Repository
let tempDir: string
const { createTestApp, setFormDeskAuthUserId } = registerCreateAppTestFixture({
  onSetup: state => { repository = state.repository; tempDir = state.tempDir },
  currentRepository: () => repository,
})
afterEach(closePdfRenderer)

// 真实 Chrome 和 Poppler 属于本地验收依赖；普通测试仍运行已有的 renderer/权限用例。
it.skipIf(process.env.FORMDESK_REAL_PDF !== '1')('隔离普通用户补选双侧抬头后生成双车可读 PDF，保留权限与合同校验', async () => {
  repository.updateRecord('customers', 'customer-tastient', { name: '合成验收客户', shortName: '合成客户' })
  repository.updateRecord('serviceCompanies', 'service-giverny', { name: '合成提货主体', shortName: '合成提货' })
  const deliveryCompany = repository.createRecord('serviceCompanies', { name: '合成送货主体', shortName: '合成送货' })
  repository.updateRecord('products', 'product-sample', { officialName: '合成测试产品', aliasName: '', specification: '10kg/箱', unit: '箱', requiresContract: true })
  setFormDeskAuthUserId('jessie', 'synthetic-pdf-account')
  const app = await createTestApp(repository, { sessionCookieName: 'real_pdf_test' })
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)
  const bootstrapResponse = await agent.get('/api/bootstrap').expect(200)
  const bootstrap = bootstrapResponse.body
  expect(bootstrap.customerHeaderDefaults).toEqual({})
  for (const id of ['service-giverny', deliveryCompany.id]) {
    expect(bootstrap.masterData.serviceCompanies.some((row: { id: string }) => row.id === id)).toBe(true)
  }
  let draft = syncDraftFromLineItems(buildExportDraft({
    serviceCompanyId: '', pickupServiceCompanyId: '', deliveryServiceCompanyId: '',
    upstreamCompanyName: '合成测试上游', pickupWarehouseName: '合成提货仓',
    receiverWarehouseName: '合成收货仓', receiverName: '合成收货员', receiverPhone: '', receiverAddress: '',
    driverPhone: '', driverIdCard: '', vehicleType: '', originName: '合成起点', destinationName: '合成终点', customerReceivingTime: '', batch: '',
    upstreamContractNumber: 'SYNTHETIC-CONTRACT', downstreamContractNumber: '',
    lineItems: [1, 2].map(index => ({
      ...createEmptyLineItem(), productId: 'product-sample', vehicleKey: `test-${index}`,
      vehicleNumber: `苏A1000${index}`, driverName: `合成司机${index}`,
      pickupQuantity: '20', deliveryQuantity: '20', shipmentQuantity: '20',
      receiverWarehouseName: '合成收货仓', receiverName: '合成收货员',
    })).concat([createEmptyLineItem(), createEmptyLineItem(), createEmptyLineItem()]),
  }), bootstrap)
  expect(getDraftExportMissingFields(draft, bootstrap.masterData.products)).toEqual(['提货抬头', '送货抬头'])
  draft = { ...draft, serviceCompanyId: 'unused-legacy-header', pickupServiceCompanyId: 'service-giverny', deliveryServiceCompanyId: deliveryCompany.id }
  expect(getDraftExportMissingFields(draft, bootstrap.masterData.products)).toEqual([])
  await request(app).post('/api/document-export/pdf/pickup').send({ draft }).expect(401)
  await agent.post('/api/document-export/pdf/pickup').send({ draft: { ...draft, upstreamContractNumber: '' } }).expect(400)
  const resolved = await agent.post('/api/document/resolve').send({ draft }).expect(200)
  expect(resolved.body.deliveryDocuments).toHaveLength(2)
  for (const [side, deliveryIndex] of [['pickup', undefined], ['delivery', 0], ['delivery', 1]] as const) {
    const response = await agent.post(`/api/document-export/pdf/${side}`).send({ draft, deliveryIndex }).expect(200)
    const path = join(tempDir, `${side}-${deliveryIndex ?? 'all'}.pdf`)
    await writeFile(path, response.body)
    expect((await readFile(path)).subarray(0, 5).toString()).toBe('%PDF-')
    const info = execFileSync('pdfinfo', [path], { encoding: 'utf8' })
    expect(info).toMatch(/Pages:\s+1/)
    const text = execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' })
    expect(text).toContain('合成测试产品')
    expect(attachmentFilename(response)).toContain(side === 'pickup' ? '合成提货' : '合成送货')
    if (side === 'pickup') expect(text).toContain('合成提货')
    if (side === 'pickup') {
      expect(text).toContain('苏A10001')
      expect(text).toContain('苏A10002')
    } else {
      expect(text).toContain(`苏A1000${deliveryIndex! + 1}`)
      expect(text).not.toContain(`苏A1000${deliveryIndex === 0 ? 2 : 1}`)
    }
  }
  repository.setUserCustomerPermissionsByAuthUserId('synthetic-pdf-account', [])
  await agent.post('/api/document-export/pdf/pickup').send({ draft }).expect(403)
  repository.setUserCustomerPermissionsByAuthUserId('synthetic-pdf-account', [draft.customerId])
  repository.setUserPermissionOverridesByAuthUserId('synthetic-pdf-account', { allow: [], deny: ['formdesk.document.exportPdf'] }, { actorAuthUserId: 'synthetic-admin' })
  await agent.post('/api/document-export/pdf/pickup').send({ draft }).expect(403)

}, 60000)
