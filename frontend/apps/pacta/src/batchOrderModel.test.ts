import { describe, expect, it } from 'vitest'
import {
  buildBatchOrderPayloads,
  buildExcelTemplateTsv,
  createEmptyBatchOrderRow,
  isStrictValidIsoDate,
  isTonUnit,
  matchShipFromWarehouseByText,
  parseExcelDate,
  parseExcelPasteToBatchRows,
  parsePositiveIntQty,
  parseTsvMatrix,
  validateBatchOrderRows,
} from './batchOrderModel'
import type { PactaCatalog, PactaContractSummary } from './types'

const mockCatalog: PactaCatalog = {
  groups: [{ id: 'grp-zx', code: 'FG-000001', name: '正新集团' }],
  entities: [
    {
      id: 'own-hw',
      code: 'FE-000001',
      name: '恒伟实创（上海）有限公司',
      shortName: '恒伟实创',
      usage: ['我方主体'],
      roles: [],
      groupIds: [],
    },
    {
      id: 'cust-1',
      code: 'FE-000003',
      name: '上海正新食品有限公司',
      shortName: '上海正新',
      usage: ['往来主体'],
      roles: ['客户'],
      groupIds: ['grp-zx'],
    },
  ],
  serviceCompanies: [
    {
      id: 'own-hw',
      code: 'FE-000001',
      name: '恒伟实创（上海）有限公司',
      shortName: '恒伟实创',
      usage: ['我方主体'],
      roles: [],
      groupIds: [],
    },
  ],
  customers: [
    {
      id: 'cust-1',
      code: 'FE-000003',
      name: '上海正新食品有限公司',
      shortName: '上海正新',
      usage: ['往来主体'],
      roles: ['客户'],
      groupIds: ['grp-zx'],
    },
  ],
  upstreamCompanies: [],
  products: [
    {
      id: 'prod-16',
      code: 'FP-000001',
      officialName: '紫维艺起酥油',
      aliasName: '紫维艺',
      specification: '16 kg/箱',
      packageUnit: '箱',
      unitWeightKg: 16,
      requiresContract: false,
    },
    {
      id: 'prod-20',
      code: 'FP-000002',
      officialName: '红维郁起酥油',
      aliasName: '红维郁',
      specification: '20 kg/箱',
      packageUnit: '箱',
      unitWeightKg: 20,
      requiresContract: false,
    },
  ],
  locations: [
    {
      id: 'wh-sh',
      code: 'FL-000001',
      name: '星双耀上海大仓',
      region: '上海',
      address: '上海港',
      locationKind: 'xsy_port_warehouse',
      entityIds: [],
      groupIds: [],
      receiverName: '',
      receiverPhone: '',
      receiverAddress: '',
    },
    {
      id: 'wh-dc',
      code: 'FL-000002',
      name: '正新昆山DC仓',
      region: '江苏昆山',
      address: '昆山开发区100号',
      locationKind: 'external_other',
      entityIds: ['cust-1'],
      groupIds: ['grp-zx'],
      receiverName: '张收货',
      receiverPhone: '13800138000',
      receiverAddress: '昆山开发区100号',
    },
  ],
  shipFromWarehouses: [
    {
      id: 'wh-sh',
      code: 'FL-000001',
      name: '星双耀上海大仓',
      region: '上海',
      address: '上海港',
      locationKind: 'xsy_port_warehouse',
      entityIds: [],
      groupIds: [],
      receiverName: '',
      receiverPhone: '',
      receiverAddress: '',
    },
  ],
  receivingWarehouses: [
    {
      id: 'wh-dc',
      code: 'FL-000002',
      name: '正新昆山DC仓',
      region: '江苏昆山',
      address: '昆山开发区100号',
      locationKind: 'external_other',
      entityIds: ['cust-1'],
      groupIds: ['grp-zx'],
      receiverName: '张收货',
      receiverPhone: '13800138000',
      receiverAddress: '昆山开发区100号',
    },
  ],
}

const mockContracts: PactaContractSummary[] = [
  {
    contractId: 'c-sale-1',
    code: 'FC-000001',
    title: '正新销售合同 XS-2026-01',
    contractKind: 'sale',
    documentNature: 'formal',
    status: 'active',
    customerGroupId: 'grp-zx',
    customerGroupName: '正新集团',
    parentContractId: null,
    effectiveDate: '2026-05-01',
    expiryDate: '2026-08-31',
    ownEntityIds: ['own-hw'],
    ownEntityNames: ['恒伟实创'],
    counterpartyEntityIds: ['cust-1'],
    counterpartyEntityNames: ['上海正新'],
    dealId: 'deal-1',
    dealCode: '20260501-ZX-001',
    dealName: '正新项目',
    productProgress: [
      {
        quotaId: 'q-1',
        productId: 'prod-16',
        productCode: 'FP-000001',
        productName: '紫维艺起酥油',
        productSpec: '16 kg/箱',
        packageUnit: '箱',
        unitWeightKg: 16,
        agreedQuantity: 500,
        agreedUnit: '箱',
        agreedQtyTon: 8,
        isFrameworkUnlimited: false,
        quotaDeductionBasis: 'auto_direction',
        orderedPendingPickupBoxQty: 0,
        orderedPendingPickupTon: 0,
        pickedUpInTransitBoxQty: 0,
        pickedUpInTransitTon: 0,
        inTransitPendingBoxQty: 0,
        inTransitPendingTon: 0,
        actualPickedUpBoxQty: 0,
        actualPickedUpTon: 0,
        receivedBoxQty: 0,
        receivedTon: 0,
        closedVarianceBoxQty: 0,
        closedVarianceTon: 0,
        remainingAvailableQty: 500,
        remainingAvailableTon: 8,
      },
    ],
    orders: [],
    summary: { totalOrderLines: 0, pendingPickupLines: 0, pickedUpInTransitLines: 0, receivedLines: 0 },
  },
  {
    contractId: 'c-buy-1',
    code: 'FC-000002',
    title: '南侨采购合同 CG-2026-01',
    contractKind: 'purchase',
    documentNature: 'formal',
    status: 'active',
    customerGroupId: 'grp-zx',
    customerGroupName: '正新集团',
    parentContractId: null,
    effectiveDate: '2026-05-01',
    expiryDate: '2026-08-31',
    ownEntityIds: ['own-hw'],
    ownEntityNames: ['恒伟实创'],
    counterpartyEntityIds: [],
    counterpartyEntityNames: ['南侨食品'],
    dealId: 'deal-1',
    dealCode: '20260501-ZX-001',
    dealName: '正新项目',
    productProgress: [
      {
        quotaId: 'q-2',
        productId: 'prod-16',
        productCode: 'FP-000001',
        productName: '紫维艺起酥油',
        productSpec: '16 kg/箱',
        packageUnit: '箱',
        unitWeightKg: 16,
        agreedQuantity: 500,
        agreedUnit: '箱',
        agreedQtyTon: 8,
        isFrameworkUnlimited: false,
        quotaDeductionBasis: 'auto_direction',
        orderedPendingPickupBoxQty: 0,
        orderedPendingPickupTon: 0,
        pickedUpInTransitBoxQty: 0,
        pickedUpInTransitTon: 0,
        inTransitPendingBoxQty: 0,
        inTransitPendingTon: 0,
        actualPickedUpBoxQty: 0,
        actualPickedUpTon: 0,
        receivedBoxQty: 0,
        receivedTon: 0,
        closedVarianceBoxQty: 0,
        closedVarianceTon: 0,
        remainingAvailableQty: 500,
        remainingAvailableTon: 8,
      },
    ],
    orders: [],
    summary: { totalOrderLines: 0, pendingPickupLines: 0, pickedUpInTransitLines: 0, receivedLines: 0 },
  },
]

describe('batchOrderModel', () => {
  it('parses TSV matrix with quoted multiline cells and standard Excel dates/quantities', () => {
    const matrix = parseTsvMatrix('产品\t订单箱数\t备注\n紫维艺\t"1,200箱"\t"第一行\n第二行"')
    expect(matrix).toEqual([
      ['产品', '订单箱数', '备注'],
      ['紫维艺', '1,200箱', '第一行\n第二行'],
    ])

    expect(parsePositiveIntQty('1,200箱')).toBe(1200)
    expect(parsePositiveIntQty('300.0')).toBe(300)
    expect(parsePositiveIntQty('0')).toBeNull()
    expect(parsePositiveIntQty('-10')).toBeNull()

    expect(parseExcelDate('2026/5/18')).toBe('2026-05-18')
    expect(parseExcelDate('2026.5.9')).toBe('2026-05-09')
    expect(parseExcelDate('5月18日', 2026)).toBe('2026-05-18')
    expect(parseExcelDate('46160')).toBe('2026-05-18')
    expect(buildExcelTemplateTsv()).toContain('销售合同号\t产品\t订单箱数')
  })

  it('parses Excel schedule with header detection, skips already-received rows, and strictly separates ship-from vs ship-to warehouses', () => {
    const tsv = [
      '合同号\t产品\t发货仓\t收货公司\t收货仓\t预计到货日\t订单箱数\t实收箱数\t备注',
      'XS-2026-01\t紫维艺\t上海大仓\t上海正新\t昆山DC仓\t2026/5/10\t200\t200\t已签收历史行',
      'XS-2026-01\t紫维艺\t上海大仓\t上海正新\t昆山DC仓\t2026/5/18\t300\t\t未来排期1',
      '\t红维郁\t未知外仓\t上海正新\t未知收货点\t5/22\t150箱\t\t待归属排期',
      '合计\t\t\t\t\t\t650\t200\t',
    ].join('\n')

    const res = parseExcelPasteToBatchRows(tsv, {
      catalog: mockCatalog,
      contracts: mockContracts,
      skipReceivedRows: true,
      referenceYear: 2026,
    })

    expect(res.detectedHeader).toBe(true)
    expect(res.skippedReceivedCount).toBe(1)
    expect(res.skippedSummaryCount).toBe(1)
    expect(res.rows).toHaveLength(2)

    expect(res.rows[0]!.saleContractId).toBe('c-sale-1')
    expect(res.rows[0]!.productId).toBe('prod-16')
    expect(res.rows[0]!.shipFromWarehouseId).toBe('wh-sh')
    expect(res.rows[0]!.customerEntityId).toBe('cust-1')
    expect(res.rows[0]!.shipToLocationId).toBe('wh-dc')
    expect(res.rows[0]!.arrivalDate).toBe('2026-05-18')
    expect(res.rows[0]!.orderedBoxQtyInput).toBe('300')

    // Second row has no contract (pending attribution) and unmatched warehouse hints preserved
    expect(res.rows[1]!.saleContractId).toBe('')
    expect(res.rows[1]!.productId).toBe('prod-20')
    expect(res.rows[1]!.shipFromWarehouseId).toBe('')
    expect(res.rows[1]!.unmatchedHints.shipFromWarehouse).toBe('未知外仓')
    expect(res.rows[1]!.shipToLocationId).toBe('')
    expect(res.rows[1]!.unmatchedHints.shipToLocation).toBe('未知收货点')
    expect(res.rows[1]!.arrivalDate).toBe('2026-05-22')
    expect(res.rows[1]!.orderedBoxQtyInput).toBe('150')
  })

  it('validates cumulative contract over-quota across multiple rows and builds API payloads', () => {
    const row1 = createEmptyBatchOrderRow({
      purchaseContractId: 'c-buy-1',
      saleContractId: 'c-sale-1',
      productId: 'prod-16',
      shipFromWarehouseId: 'wh-sh',
      customerEntityId: 'cust-1',
    })
    row1.orderedBoxQtyInput = '350'
    row1.shipToLocationId = 'wh-dc'
    row1.arrivalDate = '2026-06-10'

    const row2 = createEmptyBatchOrderRow({
      purchaseContractId: 'c-buy-1',
      saleContractId: 'c-sale-1',
      productId: 'prod-16',
      shipFromWarehouseId: 'wh-sh',
      customerEntityId: 'cust-1',
    })
    row2.orderedBoxQtyInput = '200'
    row2.arrivalDate = '2026-06-12'

    const row3 = createEmptyBatchOrderRow({
      productId: 'prod-20',
      shipFromWarehouseId: 'wh-sh',
      customerEntityId: 'cust-1',
    })
    row3.orderedBoxQtyInput = '100'

    const summary = validateBatchOrderRows([row1, row2, row3], mockContracts, mockCatalog)
    expect(summary.validCount).toBe(2)
    expect(summary.errorRowCount).toBe(1)
    expect(summary.totalBoxQty).toBe(550)

    const v1 = summary.rowsById.get(row1.id)!
    expect(v1.remainingAfterRow).toBe(150)
    expect(v1.overQuotaBoxQty).toBe(0)

    const v2 = summary.rowsById.get(row2.id)!
    expect(v2.remainingAfterRow).toBe(-50)
    expect(v2.overQuotaBoxQty).toBe(50)

    const v3 = summary.rowsById.get(row3.id)!
    expect(v3.isValid).toBe(false)
    expect(v3.errors.some((e) => e.includes('上游采购合同'))).toBe(true)

    const payloads = buildBatchOrderPayloads({
      rows: [row1, row2, row3],
      contracts: mockContracts,
      catalog: mockCatalog,
      orderDate: '2026-06-01',
    })
    expect(payloads).toHaveLength(2)
    expect(payloads[0]).toMatchObject({
      attributionStatus: 'matched',
      customerGroupId: 'grp-zx',
      shipFromWarehouseId: 'wh-sh',
      shipFromWarehouseKind: 'xsy_port_warehouse',
      shipToLocationId: 'wh-dc',
      arrivalDate: '2026-06-10',
    })
  })

  it('does not silently fall back to default contract/customer when pasted values fail to match', () => {
    const tsv = [
      '合同号\t产品\t订单箱数\t收货公司',
      'XYZ-UNKNOWN\t紫维艺\t100\t未知客户主体',
      '\t紫维艺\t200\t',
    ].join('\n')

    const res = parseExcelPasteToBatchRows(tsv, {
      catalog: mockCatalog,
      contracts: mockContracts,
      defaults: { saleContractId: 'c-sale-1', shipFromWarehouseId: 'wh-sh' },
    })

    expect(res.rows).toHaveLength(2)
    // Row 1 had explicit unmatched contract & customer -> must NOT inherit default contract/customer
    expect(res.rows[0]!.saleContractId).toBe('')
    expect(res.rows[0]!.purchaseContractId).toBe('')
    expect(res.rows[0]!.customerEntityId).toBe('')
    expect(res.rows[0]!.unmatchedHints.saleContract).toBe('XYZ-UNKNOWN')
    expect(res.rows[0]!.unmatchedHints.customerEntity).toBe('未知客户主体')

    // Row 2 had empty contract & customer cells -> inherits defaults
    expect(res.rows[1]!.saleContractId).toBe('c-sale-1')
    expect(res.rows[1]!.customerEntityId).toBe('cust-1')
  })

  it('requires unique warehouse match (never order-dependent) and never falls back to inventory warehouses for ship-to', () => {
    const shWarehouses = [
      { ...mockCatalog.shipFromWarehouses[0]!, id: 'wh-sh-1', name: '星双耀上海一库', region: '上海' },
      { ...mockCatalog.shipFromWarehouses[0]!, id: 'wh-sh-2', name: '星双耀上海二库', region: '上海' },
    ]
    expect(matchShipFromWarehouseByText('上海', shWarehouses)).toBeNull()
    expect(matchShipFromWarehouseByText('上海', [...shWarehouses].reverse())).toBeNull()
    expect(matchShipFromWarehouseByText('上海二库', shWarehouses)?.id).toBe('wh-sh-2')

    const catalogWithoutReceiving: PactaCatalog = {
      ...mockCatalog,
      receivingWarehouses: [],
    }
    const res = parseExcelPasteToBatchRows('产品\t订单箱数\t收货仓\n紫维艺\t50\t星双耀上海大仓', {
      catalog: catalogWithoutReceiving,
      contracts: mockContracts,
    })
    expect(res.rows[0]!.shipToLocationId).toBe('')
    expect(res.rows[0]!.unmatchedHints.shipToLocation).toBe('星双耀上海大仓')
  })

  it('blocks xsy_port_warehouse orders without a resolved customerGroupId while allowing purchase-contracted orders with explicit group', () => {
    const purchaseNoGroup: PactaContractSummary = {
      ...mockContracts[1]!,
      contractId: 'c-buy-no-group',
      customerGroupId: null,
      customerGroupName: null,
    }
    const rowMissingGroup = createEmptyBatchOrderRow({
      purchaseContractId: 'c-buy-no-group',
      productId: 'prod-16',
      shipFromWarehouseId: 'wh-sh',
    })
    rowMissingGroup.orderedBoxQtyInput = '50'

    const rowWithGroup = createEmptyBatchOrderRow({
      purchaseContractId: 'c-buy-1',
      productId: 'prod-16',
      shipFromWarehouseId: 'wh-sh',
      customerGroupId: 'grp-zx',
    })
    rowWithGroup.orderedBoxQtyInput = '60'

    const summary = validateBatchOrderRows([rowMissingGroup, rowWithGroup], [...mockContracts, purchaseNoGroup], mockCatalog)
    const vMissing = summary.rowsById.get(rowMissingGroup.id)!
    expect(vMissing.isValid).toBe(false)
    expect(vMissing.needsCustomerGroupSelection).toBe(true)
    expect(vMissing.errors.some((e) => e.includes('客户集团'))).toBe(true)

    const vOk = summary.rowsById.get(rowWithGroup.id)!
    expect(vOk.isValid).toBe(true)
    expect(vOk.attributionMode).toBe('matched')
    expect(vOk.resolvedCustomerGroupId).toBe('grp-zx')
  })

  it('recognizes MT/t ton units consistently with core-db and warns instead of miscomputing when unitWeightKg is missing', () => {
    expect(isTonUnit('MT')).toBe(true)
    expect(isTonUnit('t')).toBe(true)
    expect(isTonUnit('吨')).toBe(true)
    expect(isTonUnit('箱')).toBe(false)

    const mtContract: PactaContractSummary = {
      ...mockContracts[0]!,
      contractId: 'c-mt',
      productProgress: [
        {
          ...mockContracts[0]!.productProgress[0]!,
          productId: 'prod-20',
          unitWeightKg: 20,
          agreedQuantity: 1,
          agreedUnit: 'MT',
          remainingAvailableQty: 1,
        },
      ],
    }

    const rowMt = createEmptyBatchOrderRow({
      saleContractId: 'c-mt',
      productId: 'prod-20',
      shipFromWarehouseId: 'wh-sh',
    })
    rowMt.orderedBoxQtyInput = '10'

    const summaryMt = validateBatchOrderRows([rowMt], [mtContract], mockCatalog)
    const vMt = summaryMt.rowsById.get(rowMt.id)!
    expect(vMt.overQuotaBoxQty).toBe(0)
    expect(vMt.remainingAfterRow).toBe(40)

    const catalogNoWeight: PactaCatalog = {
      ...mockCatalog,
      products: [{ ...mockCatalog.products[1]!, unitWeightKg: null }],
    }
    const mtContractNoWeight: PactaContractSummary = {
      ...mtContract,
      productProgress: [{ ...mtContract.productProgress[0]!, unitWeightKg: null }],
    }
    const summaryNoWeight = validateBatchOrderRows([rowMt], [mtContractNoWeight], catalogNoWeight)
    const vNoWeight = summaryNoWeight.rowsById.get(rowMt.id)!
    expect(vNoWeight.overQuotaBoxQty).toBe(0)
    expect(vNoWeight.remainingAfterRow).toBeNull()
    expect(vNoWeight.warnings.some((w) => w.includes('无法换算'))).toBe(true)
  })

  it('strictly rejects invalid calendar dates and malformed quantity groupings', () => {
    expect(isStrictValidIsoDate('2026-02-28')).toBe(true)
    expect(isStrictValidIsoDate('2026-02-30')).toBe(false)
    expect(parsePositiveIntQty('1,2')).toBeNull()
    expect(parsePositiveIntQty('1 2')).toBeNull()
    expect(parsePositiveIntQty('1,200')).toBe(1200)

    const row = createEmptyBatchOrderRow({
      saleContractId: 'c-sale-1',
      productId: 'prod-16',
      shipFromWarehouseId: 'wh-sh',
    })
    row.orderedBoxQtyInput = '1,2'
    row.arrivalDate = '2026-02-30'

    const summary = validateBatchOrderRows([row], mockContracts, mockCatalog)
    const v = summary.rowsById.get(row.id)!
    expect(v.isValid).toBe(false)
    expect(v.errors.some((e) => e.includes('1,2'))).toBe(true)
    expect(v.errors.some((e) => e.includes('2026-02-30'))).toBe(true)
  })
})
