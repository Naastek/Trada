import { afterEach, describe, expect, it } from 'vitest'

import { resolveDocument } from '../shared/documentResolver'
import type { BootstrapPayload, DraftFormValues } from '../shared/types'
import { buildDocumentHtml, closePdfRenderer, createPdfRenderer } from './documentPdfRenderer'

const bootstrap: BootstrapPayload = {
  currentUser: {
    id: 'user-1',
    username: 'chen',
    role: 'user',
    name: '陈经理',
    phone: '13800000000',
    createdAt: '2026-04-27T00:00:00.000Z',
    updatedAt: '2026-04-27T00:00:00.000Z',
  },
  masterData: {
    customers: [{ id: 'customer-tastient', name: '塔斯汀餐饮管理有限公司', shortName: '塔斯汀' }],
    upstreamCompanies: [
      { id: 'upstream-xingshuangyao', name: '星双耀食品供应链有限公司', shortName: '星双耀' },
    ],
    serviceCompanies: [{ id: 'service-giverny', name: '吉维尼（上海）实业发展有限公司', shortName: '吉维尼' }],
    products: [
      {
        id: 'product-butter',
        officialName: '维艺起酥油',
        aliasName: '维益起酥油-16kg',
        specification: '16kg/箱',
        unit: '箱',
        requiresContract: true,
      },
    ],
    contracts: [],
    warehouses: [],
  },
  documentDefaults: {
    operatorName: '陈经理',
    operatorPhone: '13800000000',
  },
  signingPresets: [
    {
      id: 'preset-stamp',
      kind: 'stamp',
      name: '默认图章',
      imageData: 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E',
      isDefault: true,
    },
  ],
}

const draft: DraftFormValues = {
  serviceCompanyId: 'service-giverny',
  customerId: 'customer-tastient',
  productId: 'product-butter',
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
  deliveryTonnage: '30吨',
  pickupQuantity: '1875',
  deliveryQuantity: '1875',
  shipmentQuantity: '1875',
  batch: '20260101 100 袋',
  upstreamContractNumber: 'UP-2026-001',
  downstreamContractNumber: 'DOWN-2026-001',
  customerReceivingTime: '上午收货',
  pickupNotes: '注意温控',
  deliveryNotes: '到仓联系接收人',
  lineItems: [
    {
      productId: 'product-butter',
      vehicleNumber: '沪A12345',
      vehicleType: '冷藏车',
      driverName: '李强',
      driverPhone: '13700000000',
      driverIdCard: '310101199001011234',
      pickupTonnage: '30吨',
      deliveryTonnage: '30吨',
      pickupQuantity: '1875',
      deliveryQuantity: '1875',
      shipmentQuantity: '1875',
      batch: '20260101 100 袋',
      pickupNotes: '注意温控',
    },
  ],
}

function cssRule(html: string, selector: string): string {
  const escapedSelector = selector.replaceAll('.', '\\.')

  return html.match(new RegExp(`(?:^|\\n)\\s*${escapedSelector}\\s*\\{(?<body>[\\s\\S]*?)\\}`))?.groups?.body ?? ''
}

function deferred() {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((promiseResolve, promiseReject) => {
    resolve = promiseResolve
    reject = promiseReject
  })

  return { promise, reject, resolve }
}

function createTestRenderer(overrides: Partial<Parameters<typeof createPdfRenderer>[0]> = {}) {
  let workspaceIndex = 0

  return createPdfRenderer({
    createWorkspace: async (side) => {
      workspaceIndex += 1

      return {
        workspace: `/tmp/formdesk-test-${workspaceIndex}`,
        htmlPath: `/tmp/formdesk-test-${workspaceIndex}/${side}.html`,
        pdfPath: `/tmp/formdesk-test-${workspaceIndex}/${side}.pdf`,
      }
    },
    execFile: async () => undefined,
    readFile: async () => Buffer.from('%PDF-1.4 test'),
    removeWorkspace: async () => undefined,
    resolveChromeExecutable: async () => '/Applications/Test Chrome',
    writeFile: async () => undefined,
    ...overrides,
  })
}

afterEach(async () => {
  await closePdfRenderer()
})

describe('buildDocumentHtml', () => {
  it('keeps the original pickup document structure and full A4 canvas', () => {
    const html = buildDocumentHtml(resolveDocument(bootstrap, draft), 'pickup')

    expect(html).toContain('@page')
    expect(html).toContain('size: A4 landscape')
    expect(cssRule(html, '.paper-sheet')).toContain('width: 100%')
    expect(html).toContain('paper-sheet pickup-sheet')
    expect(html).toContain('提货仓库')
    expect(html).toContain('<th>批次</th>')
    expect(html).toContain('关联上游采购合同编号（必填）')
    expect(html).toContain('pickup-sheet__instructions')
    expect(html).toContain('公司公章及合同章有效，个人客户须签字并按手印。')
    expect(html).not.toContain('血印鉴')
    expect(html).toContain('请填写您的联系方式')
    expect(html).toContain('委托方盖章')
    expect(html).toContain('负责人联系电话')
  })

  it('labels the pickup contract as optional for no-contract products', () => {
    const noContractBootstrap: BootstrapPayload = {
      ...bootstrap,
      masterData: {
        ...bootstrap.masterData,
        products: bootstrap.masterData.products.map((product) => ({
          ...product,
          requiresContract: false,
        })),
      },
    }
    const html = buildDocumentHtml(
      resolveDocument(noContractBootstrap, { ...draft, upstreamContractNumber: '' }),
      'pickup',
    )

    expect(html).toContain('关联上游采购合同编号（选填）')
    expect(html).not.toContain('关联上游采购合同编号（必填）')
  })

  it('prints the formal sheet at full A4 landscape size without an outer sheet border', () => {
    const html = buildDocumentHtml(resolveDocument(bootstrap, draft), 'pickup')

    expect(html).toMatch(/html,\s*body\s*\{[\s\S]*width:\s*297mm;[\s\S]*height:\s*210mm;/)
    expect(cssRule(html, 'body')).toContain('display: block')
    expect(cssRule(html, '.paper-sheet')).toContain('width: 100%')
    expect(cssRule(html, '.paper-sheet')).toContain('height: 100%')
    expect(cssRule(html, '.paper-sheet')).toContain('border: 0')
    expect(cssRule(html, '.paper-sheet')).toContain('border-radius: 0.42rem')
    expect(cssRule(html, '.paper-table-shell')).toContain('border-radius: 0.56rem')
    expect(cssRule(html, '.signature-canvas')).toContain('border-radius: 0.68rem')
  })

  it('uses Chrome PDF editable font stacks instead of Type 3 prone preview fonts', () => {
    const html = buildDocumentHtml(resolveDocument(bootstrap, draft), 'pickup')

    expect(cssRule(html, 'html, body')).toContain(
      'font-family: "MiSans", "STHeiti", "Songti SC", "WenQuanYi Micro Hei", "Microsoft YaHei", "SimHei", sans-serif;',
    )
    expect(html).toContain(
      'font-family: "MiSans", "STHeiti", "Songti SC", "WenQuanYi Micro Hei", "Microsoft YaHei", "SimHei", serif;',
    )
    expect(html).not.toContain('PingFang SC')
    expect(html).not.toContain('IBM Plex')
  })

  it('keeps the original delivery document structure and signature grid', () => {
    const html = buildDocumentHtml(resolveDocument(bootstrap, draft), 'delivery')

    expect(html).toContain('@page')
    expect(html).toContain('size: A4 landscape')
    expect(cssRule(html, '.paper-sheet')).toContain('width: 100%')
    expect(html).toContain('paper-sheet delivery-sheet')
    expect(html).toContain('客户收货时间')
    expect(html).toContain('<th>收货人</th>')
    expect(html).not.toContain('<th>接收人</th>')
    expect(html).toContain('发运信息')
    expect(html).not.toContain('delivery-sheet__meta--transport')
    expect(html).toContain('delivery-sheet__detail')
    expect(html).toContain('发货方盖章')
  })

  it('renders transport details above the delivery rows without duplicating them in the detail table', () => {
    const html = buildDocumentHtml(resolveDocument(bootstrap, draft), 'delivery')
    const deliverySheetHtml = html.match(/<article class="paper-sheet delivery-sheet">([\s\S]*?)<\/article>/)?.[1] ?? ''
    const dispatchHtml = deliverySheetHtml.match(/delivery-sheet__meta--dispatch">([\s\S]*?)<\/table>/)?.[1] ?? ''
    const detailHtml = html.slice(html.lastIndexOf('<section class="delivery-sheet__detail-wrap">'))
    const headerHtml = detailHtml.match(/<thead>\s*<tr>([\s\S]*?)<\/tr>\s*<\/thead>/)?.[1] ?? ''
    const firstDetailRow = detailHtml.match(/<tr>\s*<td>1<\/td>([\s\S]*?)<\/tr>/)?.[1] ?? ''
    const detailRows = Array.from(detailHtml.matchAll(/<tr>\s*<td>[1-5]<\/td>[\s\S]*?<\/tr>/g))

    expect(headerHtml).toContain('<th>序号</th>')
    expect(headerHtml).toContain('<th>品名</th>')
    expect(headerHtml).toContain('<th>规格</th>')
    expect(headerHtml).toContain('<th>单位</th>')
    expect(headerHtml).toContain('<th>送货吨数</th>')
    expect(headerHtml).toContain('<th>送货件数</th>')
    expect(headerHtml).toContain('<th>批次</th>')
    expect(headerHtml).not.toContain('<th>司机</th>')
    expect(headerHtml).not.toContain('<th>车型</th>')
    expect(headerHtml).not.toContain('<th>车号</th>')
    expect(headerHtml).not.toContain('<th>司机电话</th>')
    expect(headerHtml).toContain('<th>备注</th>')
    expect(headerHtml).not.toContain('<th>身份证</th>')
    expect(detailRows).toHaveLength(5)
    expect(detailHtml).not.toMatch(/<tr>\s*<td>6<\/td>/)
    expect(firstDetailRow).toContain('20260101 100 袋')
    expect(dispatchHtml).toContain('李强')
    expect(dispatchHtml).toContain('冷藏车')
    expect(dispatchHtml).toContain('沪A12345')
    expect(dispatchHtml).toContain('13700000000')
    expect(detailHtml).not.toContain('李强')
    expect(detailHtml).not.toContain('冷藏车')
    expect(detailHtml).not.toContain('沪A12345')
    expect(detailHtml).not.toContain('13700000000')
    expect(deliverySheetHtml).not.toContain('注意温控')
    expect(deliverySheetHtml).toContain('到仓联系接收人')
    expect(firstDetailRow).not.toContain('310101199001011234')
  })

  it('prints pickup and delivery detail quantities from their separate document values', () => {
    const resolved = resolveDocument(bootstrap, {
      ...draft,
      pickupTonnage: '30吨',
      deliveryTonnage: '28.8吨',
      pickupQuantity: '1875',
      deliveryQuantity: '1800',
      shipmentQuantity: '1875',
      lineItems: [
        {
          ...draft.lineItems[0],
          pickupTonnage: '30吨',
          deliveryTonnage: '28.8吨',
          pickupQuantity: '1875',
          deliveryQuantity: '1800',
          shipmentQuantity: '1875',
          isDeliveryQuantityManual: true,
          isDeliveryTonnageManual: true,
        },
      ],
    })
    const pickupHtml = buildDocumentHtml(resolved, 'pickup')
    const deliveryHtml = buildDocumentHtml(resolved, 'delivery')
    const pickupDetail = pickupHtml.slice(pickupHtml.lastIndexOf('<tbody>'))
    const deliveryDetail = deliveryHtml.slice(deliveryHtml.lastIndexOf('<section class="delivery-sheet__detail-wrap">'))

    expect(pickupDetail).toContain('30吨')
    expect(pickupDetail).toContain('1875 箱')
    expect(pickupDetail).not.toContain('28.8吨')
    expect(deliveryDetail).toContain('28.8吨')
    expect(deliveryDetail).toContain('1800')
    expect(deliveryDetail).not.toContain('30吨')
    expect(deliveryDetail).not.toContain('1875')
  })

  it('renders each split delivery PDF with its own vehicle details and batch', () => {
    const resolved = resolveDocument(bootstrap, {
      ...draft,
      batch: '全局批次',
      deliveryNotes: '全局备注',
      lineItems: [
        {
          ...draft.lineItems[0],
          batch: '20260101 100 袋\n20260102 94 袋',
          pickupNotes: '第一车备注',
          deliveryNotes: '第一车送货备注',
        },
        {
          ...draft.lineItems[0],
          vehicleNumber: '沪A54321',
          vehicleType: '厢式车',
          driverName: '王强',
          driverPhone: '13700000001',
          pickupQuantity: '1000',
          deliveryQuantity: '1000',
          shipmentQuantity: '1000',
          batch: '20260103 80 袋；20260104 76 袋',
          pickupNotes: '第二车备注',
          deliveryNotes: '第二车送货备注',
        },
      ],
    })
    const firstDeliveryHtml = buildDocumentHtml(
      { ...resolved, deliveryDocument: resolved.deliveryDocuments[0] },
      'delivery',
    )
    const secondDeliveryHtml = buildDocumentHtml(
      { ...resolved, deliveryDocument: resolved.deliveryDocuments[1] },
      'delivery',
    )
    const firstDetailHtml = firstDeliveryHtml.slice(firstDeliveryHtml.lastIndexOf('<section class="delivery-sheet__detail-wrap">'))
    const secondDetailHtml = secondDeliveryHtml.slice(secondDeliveryHtml.lastIndexOf('<section class="delivery-sheet__detail-wrap">'))
    const firstDetailRow = firstDetailHtml.match(/<tr>\s*<td>1<\/td>([\s\S]*?)<\/tr>/)?.[1] ?? ''
    const firstSheetSecondDetailRow = firstDetailHtml.match(/<tr>\s*<td>2<\/td>([\s\S]*?)<\/tr>/)?.[1] ?? ''
    const firstSheetFourthDetailRow = firstDetailHtml.match(/<tr>\s*<td>4<\/td>([\s\S]*?)<\/tr>/)?.[1] ?? ''
    const secondDetailRow = secondDetailHtml.match(/<tr>\s*<td>1<\/td>([\s\S]*?)<\/tr>/)?.[1] ?? ''

    expect(firstDetailRow).toContain('20260101 100 袋<br />20260102 94 袋')
    expect(firstDetailRow).toContain('第一车送货备注')
    expect(firstDetailRow).not.toContain('全局批次')
    expect(firstDeliveryHtml).not.toContain('第一车备注')
    expect(firstDetailRow).not.toContain('全局备注')
    expect(firstDeliveryHtml).toContain('沪A12345')
    expect(firstDeliveryHtml).toContain('冷藏车')
    expect(firstDeliveryHtml).toContain('李强')
    expect(firstDeliveryHtml).toContain('13700000000')
    expect(firstDeliveryHtml).not.toContain('沪A54321')
    expect(firstDeliveryHtml).not.toContain('王强')
    expect(firstSheetSecondDetailRow).not.toContain('20260103 80 袋')
    expect(secondDetailRow).toContain('20260103 80 袋<br />20260104 76 袋')
    expect(secondDetailRow).toContain('第二车送货备注')
    expect(firstSheetFourthDetailRow).not.toContain('20260103 80 袋')
    expect(secondDeliveryHtml).not.toContain('第二车备注')
    expect(secondDeliveryHtml).toContain('沪A54321')
    expect(secondDeliveryHtml).toContain('厢式车')
    expect(secondDeliveryHtml).toContain('王强')
    expect(secondDeliveryHtml).toContain('13700000001')
    expect(secondDeliveryHtml).not.toContain('沪A12345')
    expect(secondDeliveryHtml).not.toContain('李强')
  })

  it('prints normalized multi-line batches in both pickup and delivery detail cells', () => {
    const resolved = resolveDocument(bootstrap, {
      ...draft,
      lineItems: [{
        ...draft.lineItems[0],
        batch: '20260101 100 袋；20260102 94 袋\n20260103 80 袋',
      }],
    })
    const pickupHtml = buildDocumentHtml(resolved, 'pickup')
    const deliveryHtml = buildDocumentHtml(resolved, 'delivery')

    for (const html of [pickupHtml, deliveryHtml]) {
      expect(html).toContain('20260101 100 袋<br />20260102 94 袋<br />20260103 80 袋')
    }
  })

  it('prints driver ID card numbers in pickup PDF HTML only', () => {
    const resolved = resolveDocument(bootstrap, draft)
    const pickupHtml = buildDocumentHtml(resolved, 'pickup')
    const deliveryHtml = buildDocumentHtml(resolved, 'delivery')

    expect(pickupHtml).toContain('司机身份证号码')
    expect(pickupHtml).toContain('310101199001011234')
    expect(deliveryHtml).not.toContain('司机身份证')
    expect(deliveryHtml).not.toContain('310101199001011234')
  })

  it('preserves original static PDF slash placeholders for empty quantity cells', () => {
    const html = buildDocumentHtml(
      resolveDocument(bootstrap, {
        ...draft,
        productId: '',
        pickupTonnage: '',
        deliveryTonnage: '',
        pickupQuantity: '',
        deliveryQuantity: '',
        shipmentQuantity: '',
        lineItems: [
          {
            productId: '',
            vehicleNumber: '',
            vehicleType: '',
            driverName: '',
            driverPhone: '',
            driverIdCard: '',
            pickupTonnage: '',
            deliveryTonnage: '',
            pickupQuantity: '',
            deliveryQuantity: '',
            shipmentQuantity: '',
            batch: '',
            pickupNotes: '',
          },
        ],
      }),
      'delivery',
    )

    const detailHtml = html.slice(html.lastIndexOf('<section class="delivery-sheet__detail-wrap">'))
    const firstDetailRow = detailHtml.match(/<tr>\s*<td>1<\/td>([\s\S]*?)<\/tr>/)?.[1] ?? ''
    const cells = Array.from(firstDetailRow.matchAll(/<td>([\s\S]*?)<\/td>/g), (match) => match[1])

    expect(cells[3]).toContain('>/</span>')
  })

  it('renders temporary signature and stamp layers into the formal PDF HTML', () => {
    const html = buildDocumentHtml(
      resolveDocument(bootstrap, draft, {
        pickup: [
          {
            id: 'layer-pickup-stamp',
            kind: 'stamp',
            name: '委托方图章',
            imageUrl: 'data:image/svg+xml,%3Csvg%20data-kind%3D%22stamp%22%3E%3C/svg%3E',
            x: 360,
            y: 18,
            width: 132,
            height: 82,
            rotation: 0,
          },
        ],
        delivery: [],
      }),
      'pickup',
    )

    expect(html).toContain('signature-layer-static')
    expect(html).toContain('委托方图章')
    expect(html).toContain('data:image/svg+xml,%3Csvg%20data-kind%3D%22stamp%22%3E%3C/svg%3E')
  })

  it('rewrites SVG signing layer fonts so embedded stamps do not reintroduce Type 3 families', () => {
    const stampSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="220" viewBox="0 0 220 220"><text x="110" y="104" text-anchor="middle" font-family="PingFang SC, Microsoft YaHei, sans-serif">默认图章</text></svg>`
    const html = buildDocumentHtml(
      resolveDocument(bootstrap, draft, {
        pickup: [
          {
            id: 'layer-pickup-stamp',
            kind: 'stamp',
            name: '委托方图章',
            imageUrl: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(stampSvg)}`,
            x: 360,
            y: 18,
            width: 132,
            height: 82,
            rotation: 0,
          },
        ],
        delivery: [],
      }),
      'pickup',
    )

    const imageSource = html.match(/<img[^>]+src="(?<source>[^"]+)"/)?.groups?.source ?? ''
    const decodedSource = decodeURIComponent(imageSource)

    expect(decodedSource).toContain(
      'font-family="MiSans, STHeiti, Songti SC, WenQuanYi Micro Hei, Microsoft YaHei, SimHei, sans-serif"',
    )
    expect(decodedSource).not.toContain('PingFang SC')
  })

  it('keeps exported signing layers above the signature grid', () => {
    const html = buildDocumentHtml(resolveDocument(bootstrap, draft), 'pickup')
    const signatureLayerRule = html.match(/\.signature-layer-static\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body ?? ''
    const signatureCanvasRule = html.match(/\.signature-canvas\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body ?? ''
    const pickupGridRule = html.match(/\.pickup-sheet__signature-grid\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body ?? ''
    const deliveryGridRule = html.match(/\.delivery-sheet__signature-grid\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body ?? ''

    expect(signatureLayerRule).toContain('z-index: 20')
    expect(signatureCanvasRule).toContain('overflow: visible')
    expect(pickupGridRule).toContain('z-index: 1')
    expect(deliveryGridRule).toContain('z-index: 1')
  })

  it('renders exported stamp layers above signature layers regardless of insertion order', () => {
    const html = buildDocumentHtml(
      resolveDocument(bootstrap, draft, {
        pickup: [
          {
            id: 'layer-pickup-stamp',
            kind: 'stamp',
            name: '委托方图章',
            imageUrl: 'data:image/svg+xml,%3Csvg%20data-kind%3D%22stamp%22%3E%3C/svg%3E',
            x: 360,
            y: 18,
            width: 132,
            height: 82,
            rotation: 0,
          },
          {
            id: 'layer-pickup-signature',
            kind: 'signature',
            name: '负责人签名',
            imageUrl: 'data:image/svg+xml,%3Csvg%20data-kind%3D%22signature%22%3E%3C/svg%3E',
            x: 360,
            y: 18,
            width: 132,
            height: 82,
            rotation: 0,
          },
        ],
        delivery: [],
      }),
      'pickup',
    )

    expect(html).toContain('z-index:30')
    expect(html).toContain('z-index:20')
    expect(html.indexOf('alt="负责人签名"')).toBeLessThan(html.indexOf('alt="委托方图章"'))
  })
})

describe('createPdfRenderer', () => {
  const resolved = resolveDocument(bootstrap, draft)

  it('resolves the Chrome executable only once across repeated exports', async () => {
    let resolveCount = 0
    const renderer = createTestRenderer({
      resolveChromeExecutable: async () => {
        resolveCount += 1
        return '/Applications/Test Chrome'
      },
    })

    await renderer.render(resolved, 'pickup')
    await renderer.render(resolved, 'delivery')

    expect(resolveCount).toBe(1)
  })

  it('retries Chrome executable resolution after a failed attempt', async () => {
    let resolveCount = 0
    const renderer = createTestRenderer({
      resolveChromeExecutable: async () => {
        resolveCount += 1

        if (resolveCount === 1) {
          throw new Error('Chrome temporarily unavailable')
        }

        return '/Applications/Test Chrome'
      },
    })

    await expect(renderer.render(resolved, 'pickup')).rejects.toThrow(
      '正式 PDF 生成失败：Chrome temporarily unavailable',
    )
    await expect(renderer.render(resolved, 'delivery')).resolves.toEqual(Buffer.from('%PDF-1.4 test'))

    expect(resolveCount).toBe(2)
  })

  it('queues concurrent exports so only one Chrome process runs at a time', async () => {
    const firstStarted = deferred()
    const releaseFirst = deferred()
    const startedSides: string[] = []
    let activeProcesses = 0
    let maxActiveProcesses = 0
    const renderer = createTestRenderer({
      execFile: async (_chrome, args) => {
        activeProcesses += 1
        maxActiveProcesses = Math.max(maxActiveProcesses, activeProcesses)
        startedSides.push(args.at(-1) ?? '')

        if (startedSides.length === 1) {
          firstStarted.resolve()
          await releaseFirst.promise
        }

        activeProcesses -= 1
      },
    })

    const firstExport = renderer.render(resolved, 'pickup')
    await firstStarted.promise
    const secondExport = renderer.render(resolved, 'delivery')

    await Promise.resolve()

    expect(startedSides).toHaveLength(1)
    expect(maxActiveProcesses).toBe(1)

    releaseFirst.resolve()
    await Promise.all([firstExport, secondExport])

    expect(startedSides).toHaveLength(2)
    expect(maxActiveProcesses).toBe(1)
  })

  it('waits for active exports before closing and resets cached Chrome resolution', async () => {
    const firstStarted = deferred()
    const releaseFirst = deferred()
    let resolveCount = 0
    let closeSettled = false
    const renderer = createTestRenderer({
      execFile: async () => {
        firstStarted.resolve()
        await releaseFirst.promise
      },
      resolveChromeExecutable: async () => {
        resolveCount += 1
        return '/Applications/Test Chrome'
      },
    })

    const exportPromise = renderer.render(resolved, 'pickup')
    await firstStarted.promise
    const closePromise = renderer.close().then(() => {
      closeSettled = true
    })

    await Promise.resolve()

    expect(closeSettled).toBe(false)

    releaseFirst.resolve()
    await Promise.all([exportPromise, closePromise])
    await renderer.render(resolved, 'delivery')

    expect(resolveCount).toBe(2)
  })

  it('can close safely when no export has started', async () => {
    const renderer = createTestRenderer()

    await expect(renderer.close()).resolves.toBeUndefined()
  })
})
