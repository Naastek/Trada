import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import { clearAllPactaCaches } from './dataCache'
import { OrdersPage } from './components/OrdersPage'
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
      address: '昆山100号',
      locationKind: 'external_other',
      entityIds: ['cust-1'],
      groupIds: ['grp-zx'],
      receiverName: '张收货',
      receiverPhone: '13800138000',
      receiverAddress: '昆山100号',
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
      address: '昆山100号',
      locationKind: 'external_other',
      entityIds: ['cust-1'],
      groupIds: ['grp-zx'],
      receiverName: '张收货',
      receiverPhone: '13800138000',
      receiverAddress: '昆山100号',
    },
  ],
}

const mockContracts: PactaContractSummary[] = [
  {
    contractId: 'c-sale-1',
    code: 'FC-000001',
    title: '正新销售合同',
    originalContractNumber: 'XS-2026-01',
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
    dealId: null,
    dealCode: null,
    dealName: null,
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
]

describe('OrdersPage batch order entry & Excel paste', () => {
  beforeEach(() => {
    clearAllPactaCaches()
    vi.restoreAllMocks()
  })

  it('opens in-page batch entry tab, pastes Excel schedule rows, filters received rows, and submits batch', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: mockContracts })
    const createBatchSpy = vi.spyOn(api, 'createOrdersBatch').mockResolvedValue({
      createdCount: 2,
      pendingAttributionCount: 1,
      items: [
        {
          dispatchBatchId: 'b-1',
          batchCode: 'PB-000001',
          lineIds: ['l-1'],
          allocationIds: ['a-1'],
          attributionStatus: 'matched',
        },
        {
          dispatchBatchId: 'b-2',
          batchCode: 'PB-000002',
          lineIds: ['l-2'],
          allocationIds: [],
          attributionStatus: 'pending_attribution',
        },
      ],
    })
    const onDataChanged = vi.fn()

    render(
      <OrdersPage
        catalog={mockCatalog}
        onLaunchOrderEntry={vi.fn()}
        onOpenDispatchBatch={vi.fn()}
        onDataChanged={onDataChanged}
      />,
    )

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /批量录单/ }).length).toBeGreaterThan(0)
    })

    // Click primary action to open in-page batch tab
    await user.click(screen.getAllByRole('button', { name: /批量录单/ })[0]!)
    expect(screen.getByRole('table', { name: '批量录入待排车订单表' })).toBeInTheDocument()

    // Open Excel paste modal and paste schedule text containing 1 received row + 2 pending rows
    await user.click(screen.getByRole('button', { name: /粘贴 Excel/ }))
    const textarea = screen.getByRole('textbox', { name: '粘贴 Excel 表格区域' })
    const excelSample = [
      '合同号\t产品\t发货仓\t收货公司\t收货仓\t预计到货日\t订单箱数\t实收箱数\t备注',
      'XS-2026-01\t紫维艺\t上海大仓\t上海正新\t昆山DC仓\t2026/6/01\t100\t100\t已实收历史',
      'XS-2026-01\t紫维艺\t上海大仓\t上海正新\t昆山DC仓\t2026/6/18\t200\t\t正常排期',
      '\t紫维艺\t上海大仓\t上海正新\t昆山DC仓\t2026/6/22\t150\t\t待归属排期',
    ].join('\n')

    await user.click(textarea)
    await user.paste(excelSample)

    expect(screen.getByText('2 笔')).toBeInTheDocument()
    expect(screen.getByText('1 行')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /追加到工作表 \(2\)/ }))

    // Sticky delivery dock shows summary and enables batch save
    const saveBtn = screen.getByRole('button', { name: /批量保存待排车订单 \(2\)/ })
    expect(saveBtn).toBeEnabled()

    await user.click(saveBtn)

    await waitFor(() => {
      expect(createBatchSpy).toHaveBeenCalledTimes(1)
    })
    const sentOrders = createBatchSpy.mock.calls[0]![0]!
    expect(sentOrders).toHaveLength(2)
    expect(sentOrders[0]).toMatchObject({
      attributionStatus: 'matched',
      shipFromWarehouseId: 'wh-sh',
      shipToLocationId: 'wh-dc',
      arrivalDate: '2026-06-18',
    })
    expect(sentOrders[1]).toMatchObject({
      attributionStatus: 'pending_attribution',
      shipFromWarehouseId: 'wh-sh',
      arrivalDate: '2026-06-22',
    })
    expect(onDataChanged).toHaveBeenCalled()
  })
})
