import { Buffer } from 'node:buffer'
import { describe, expect, it, vi } from 'vitest'
import { resolveDocument } from '@trada/formdesk-domain/documentResolver'
import type { DocumentBootstrapLike, DraftFormValues } from '@trada/formdesk-domain/types'
import { buildDocumentHtml, createPdfRenderer, normalizeSigningLayerImageUrlForPdf } from './index.js'

const bootstrap: DocumentBootstrapLike = {
  currentUser: { id: 'u-1', username: 'op', name: '制单员', signatureImage: '' },
  documentDefaults: { operatorName: '制单员', operatorPhone: '13800000000' },
  signingPresets: [],
  masterData: {
    customers: [{ id: 'c-1', name: '上海正新食品有限公司', shortName: '正新' }],
    upstreamCompanies: [{ id: 'up-1', name: '南侨食品', shortName: '南侨' }],
    serviceCompanies: [{ id: 'sc-1', name: '恒伟实创（上海）有限公司', shortName: '恒伟实创' }],
    products: [{ id: 'p-1', officialName: '紫维艺起酥油', aliasName: '紫维艺', specification: '16kg/箱', unit: '箱', requiresContract: true }],
    contracts: [],
    warehouses: [],
  },
}

const draft: DraftFormValues = {
  serviceCompanyId: 'sc-1',
  customerId: 'c-1',
  productId: 'p-1',
  upstreamCompanyName: '南侨食品',
  pickupWarehouseName: '星双耀上海大仓',
  originName: '星双耀上海大仓',
  destinationName: '昆山',
  receiverWarehouseName: '正新昆山DC仓',
  receiverName: '张收货',
  receiverPhone: '13800138000',
  receiverAddress: '昆山某路100号',
  vehicleNumber: '沪A88888',
  vehicleType: '9.6米冷藏车',
  driverName: '李司机',
  driverPhone: '13900139000',
  driverIdCard: '310101199001011234',
  pickupDate: '2026-06-01',
  shippingDate: '2026-06-01',
  arrivalDate: '2026-06-02',
  fillDate: '2026-06-01',
  pickupTonnage: '16吨',
  deliveryTonnage: '16吨',
  pickupQuantity: '1000',
  deliveryQuantity: '1000',
  shipmentQuantity: '1000',
  batch: '20260501',
  upstreamContractNumber: 'CG-2026-01',
  downstreamContractNumber: 'XS-2026-01',
  customerReceivingTime: '09:00-17:00',
  pickupNotes: '',
  deliveryNotes: '',
  lineItems: [],
}

describe('@trada/logistics-pdf-renderer', () => {
  it('normalizes base64 SVG Type3-prone fonts for PDF compatibility', () => {
    const svg = `<svg><text font-family="PingFang SC, IBM Plex Sans">发运章</text></svg>`
    const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
    const normalized = normalizeSigningLayerImageUrlForPdf(dataUrl)
    const decoded = Buffer.from(normalized.split(',')[1]!, 'base64').toString('utf8')
    expect(decoded).toContain('MiSans')
    expect(decoded).not.toContain('PingFang SC')
  })

  it('builds pickup & delivery HTML and renders PDF through headless Chrome CLI queue', async () => {
    const resolved = resolveDocument(bootstrap, draft)
    const pickupHtml = buildDocumentHtml(resolved, 'pickup')
    const deliveryHtml = buildDocumentHtml(resolved, 'delivery')
    expect(pickupHtml).toContain('提货委托书')
    expect(pickupHtml).toContain('CG-2026-01')
    expect(pickupHtml).toContain('填写日期：')
    expect(pickupHtml).not.toContain('出单日期：')
    expect(deliveryHtml).toContain('送货单')
    expect(deliveryHtml).toContain('XS-2026-01')
    expect(deliveryHtml).not.toContain('出单日期')
    expect(deliveryHtml).not.toContain('填写日期')
    // Driver ID card must never appear on delivery sheet
    expect(deliveryHtml).not.toContain('310101199001011234')

    // Pacta mode opt-in: both pickup and delivery HTML display 出单日期 with formatted date
    const pactaPickupHtml = buildDocumentHtml(resolved, 'pickup', {
      fillDateLabel: '出单日期',
      showDeliveryIssueDate: true,
    })
    const pactaDeliveryHtml = buildDocumentHtml(resolved, 'delivery', {
      fillDateLabel: '出单日期',
      showDeliveryIssueDate: true,
    })
    expect(pactaPickupHtml).toContain('出单日期：')
    expect(pactaPickupHtml).not.toContain('填写日期：')
    expect(pactaPickupHtml).toContain('2026/06/01')
    expect(pactaDeliveryHtml).toContain('<th>出单日期</th>')
    expect(pactaDeliveryHtml).toContain('2026/06/01')
    expect(pactaDeliveryHtml).not.toContain('310101199001011234')

    const execFile = vi.fn(async () => ({}))
    const writeFile = vi.fn(async () => {})
    const removeWorkspace = vi.fn(async () => {})
    const renderer = createPdfRenderer({
      resolveChromeExecutable: async () => '/usr/bin/chromium',
      createWorkspace: async (side) => ({
        workspace: '/tmp/test-pdf',
        htmlPath: `/tmp/test-pdf/${side}.html`,
        pdfPath: `/tmp/test-pdf/${side}.pdf`,
      }),
      writeFile,
      execFile,
      readFile: async () => Buffer.from('%PDF-1.4 ok'),
      removeWorkspace,
    })

    const pdf = await renderer.render(resolved, 'delivery', {
      fillDateLabel: '出单日期',
      showDeliveryIssueDate: true,
    })
    expect(pdf.toString()).toBe('%PDF-1.4 ok')
    expect(writeFile).toHaveBeenCalledWith(
      '/tmp/test-pdf/delivery.html',
      expect.stringContaining('<th>出单日期</th>'),
      'utf8',
    )
    expect(execFile).toHaveBeenCalledTimes(1)
    expect(removeWorkspace).toHaveBeenCalledWith('/tmp/test-pdf')
    await renderer.close()
  })
})
