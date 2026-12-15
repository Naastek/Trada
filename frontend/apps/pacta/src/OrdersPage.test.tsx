import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as browserTransport from '@trada/shared/browserTransport'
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
    dealId: null,
    dealCode: null,
    dealName: null,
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

describe('OrdersPage batch order entry & Excel paste', () => {
  beforeEach(() => {
    window.localStorage?.clear?.()
    clearAllPactaCaches()
    vi.restoreAllMocks()
  })

  afterEach(() => {
    window.localStorage?.clear?.()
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

    // Select default upstream purchase contract so pasted rows bind to it
    await user.click(screen.getByText('默认采购合同 *'))
    await user.click(await screen.findByRole('option', { name: /南侨采购合同 CG-2026-01/ }))

    // Open Excel paste modal and paste schedule text containing 1 received row + 2 pending rows
    await user.click(screen.getByRole('button', { name: /粘贴 Excel/ }))
    const textarea = screen.getByRole('textbox', { name: '粘贴 Excel 表格区域' })
    const excelSample = [
      '合同号\t产品\t发货仓\t收货公司\t收货仓\t预计到货日\t订单箱数\t实收箱数\t备注',
      'XS-2026-01\t紫维艺\t上海大仓\t上海正新\t昆山DC仓\t2026/6/01\t100\t100\t已实收历史',
      'XS-2026-01\t紫维艺\t上海大仓\t上海正新\t昆山DC仓\t2026/6/18\t200\t\t正常排期',
      '\t紫维艺\t上海大仓\t上海正新\t昆山DC仓\t2026/6/22\t150\t\t仅采购合同排期',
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
      attributionStatus: 'matched',
      shipFromWarehouseId: 'wh-sh',
      arrivalDate: '2026-06-22',
    })
    expect(onDataChanged).toHaveBeenCalled()
  })

  it('confirms receipt and uploads receipt attachment directly from OrdersPage', async () => {
    const user = userEvent.setup()
    const contractsWithOrder: PactaContractSummary[] = [
      {
        ...mockContracts[0]!,
        orders: [
          {
            allocationId: 'alloc-1',
            fulfillmentLineId: 'line-1',
            dispatchBatchId: 'batch-1',
            batchCode: 'PD-000010',
            sourceKind: 'pacta_native',
            businessType: 'normal_trade',
            fulfillmentStatus: 'dispatched',
            attributionStatus: 'matched',
            pickupStatus: 'picked_up',
            receiptStatus: 'pending_receipt',
            contractDirection: 'sale',
            allocationMode: 'single',
            splitSequence: 0,
            allocationStatus: 'confirmed',
            productId: 'prod-16',
            productCode: 'FP-000001',
            productName: '紫维艺起酥油',
            productSpec: '16 kg/箱',
            packageUnit: '箱',
            unitWeightKg: 16,
            customerGroupName: '正新集团',
            counterpartyName: '上海正新',
            receivingCompanyName: '上海正新食品有限公司',
            shipFromWarehouseName: '星双耀上海大仓',
            shipFromWarehouseKind: 'xsy_port_warehouse',
            shipToLocationName: '正新昆山DC仓',
            destinationCity: '昆山',
            vehicleGroupCode: 'PV-000010',
            vehicleNumber: '沪A88888',
            orderDate: '2026-06-10',
            pickupDate: '2026-06-11',
            shippingDate: '2026-06-11',
            arrivalDate: '2026-06-12',
            actualReceivedDate: null,
            lineOrderedBoxQty: 120,
            linePickupBoxQty: 120,
            lineReceivedBoxQty: null,
            allocatedOrderedBoxQty: 120,
            allocatedOrderedQtyTon: 1.92,
            allocatedPickupBoxQty: 120,
            allocatedPickupQtyTon: 1.92,
            allocatedReceivedBoxQty: null,
            allocatedReceivedQtyTon: null,
            varianceBoxQty: null,
            varianceReason: null,
            varianceDisposition: 'keep_open',
            documentCount: 1,
            receiptFileCount: 0,
            receiptFiles: [],
            notes: null,
          },
        ],
      },
    ]

    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: contractsWithOrder })
    const uploadSpy = vi.spyOn(api, 'uploadReceiptFile').mockResolvedValue({
      receiptFile: {
        id: 'rf-1',
        fulfillmentLineId: 'line-1',
        dispatchBatchId: 'batch-1',
        fileId: 'file-1',
        fileName: '签收单.png',
        mimeType: 'image/png',
        byteSize: 2048,
        uploadedByAuthUserId: 'admin-1',
        createdAt: '2026-06-12T10:00:00.000Z',
      },
      batch: {
        id: 'batch-1',
        code: 'PD-000010',
        sourceKind: 'pacta_native',
        sourceExportKey: null,
        exportRevision: 1,
        businessType: 'normal_trade',
        attributionStatus: 'matched',
        attributionReason: null,
        fulfillmentStatus: 'dispatched',
        revisionAlert: null,
        customerGroupId: 'grp-zx',
        customerGroupName: '正新集团',
        customerEntityId: 'cust-1',
        customerEntityName: '上海正新',
        receivingCompanyName: '上海正新食品有限公司',
        upstreamEntityId: null,
        upstreamEntityName: null,
        pickupServiceEntityId: null,
        deliveryServiceEntityId: null,
        shipFromWarehouseId: 'wh-sh',
        shipFromWarehouseName: '星双耀上海大仓',
        shipFromWarehouseKind: 'xsy_port_warehouse',
        shipFromWarehouseRaw: null,
        shipToLocationId: 'wh-dc',
        shipToLocationName: '正新昆山DC仓',
        shipToWarehouseRaw: null,
        destinationCity: '昆山',
        receiverName: null,
        receiverPhone: null,
        receiverAddress: null,
        customerReceivingTime: null,
        orderDate: '2026-06-10',
        fillDate: null,
        pickupDate: '2026-06-11',
        shippingDate: '2026-06-11',
        arrivalDate: '2026-06-12',
        actualReceivedDate: null,
        rawUpstreamContractNumber: null,
        rawDownstreamContractNumber: null,
        notes: null,
        createdAt: '2026-06-10T00:00:00.000Z',
        updatedAt: '2026-06-10T00:00:00.000Z',
        vehicles: [],
        documents: [],
        lines: [
          {
            id: 'line-1',
            lineNo: 1,
            vehicleGroupId: null,
            vehicleCode: 'PV-000010',
            vehicleNumber: '沪A88888',
            productId: 'prod-16',
            productCode: 'FP-000001',
            productName: '紫维艺起酥油',
            productSpec: '16 kg/箱',
            packageUnit: '箱',
            unitWeightKg: 16,
            orderedBoxQty: 120,
            orderedQtyTon: 1.92,
            pickupBoxQty: 120,
            pickupQtyTon: 1.92,
            pickupStatus: 'picked_up',
            receivedBoxQty: null,
            receivedQtyTon: null,
            varianceBoxQty: null,
            varianceReason: null,
            receiptStatus: 'pending_receipt',
            batchText: null,
            pickupNotes: null,
            deliveryNotes: null,
            allocations: [],
            receiptFiles: [
              {
                id: 'rf-1',
                fulfillmentLineId: 'line-1',
                dispatchBatchId: 'batch-1',
                fileId: 'file-1',
                fileName: '签收单.png',
                mimeType: 'image/png',
                byteSize: 2048,
                uploadedByAuthUserId: 'admin-1',
                createdAt: '2026-06-12T10:00:00.000Z',
              },
            ],
          },
        ],
      },
    })
    const recordSpy = vi.spyOn(api, 'recordReceipt').mockResolvedValue({
      result: { receiptStatus: 'partial_return', varianceBoxQty: 2, batchFulfillmentStatus: 'received' },
      batch: {} as never,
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

    const orderRow = (await screen.findByText('PD-000010')).closest('tr') as HTMLElement
    fireEvent.contextMenu(orderRow, { clientX: 200, clientY: 160 })
    const rowMenu = await screen.findByRole('menu')
    // Slimmed context menu: no 实收/签收单, no 进制单台; has 足额实收 / 部分退货 / 整单拒收
    expect(within(rowMenu).queryByRole('menuitem', { name: '实收/签收单' })).not.toBeInTheDocument()
    expect(within(rowMenu).queryByRole('menuitem', { name: '进制单台' })).not.toBeInTheDocument()
    expect(within(rowMenu).getByRole('menuitem', { name: '足额实收' })).toBeInTheDocument()
    expect(within(rowMenu).getByRole('menuitem', { name: '整单拒收' })).toBeInTheDocument()
    await user.click(within(rowMenu).getByRole('menuitem', { name: '部分退货' }))

    expect(await screen.findByText('部分退货确认 · PD-000010')).toBeInTheDocument()

    // Upload a signed receipt image
    const fileInput = screen.getByLabelText('选择收货单据附件')
    const sampleFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], '签收单.png', { type: 'image/png' })
    await user.upload(fileInput, sampleFile)

    await waitFor(() => {
      expect(uploadSpy).toHaveBeenCalledWith('line-1', sampleFile)
    })
    expect(await screen.findByText('签收单.png')).toBeInTheDocument()

    // Enter return quantity (2) -> received auto-calculates to 118, pick quick reason chip, submit
    const returnInput = screen.getByLabelText(/退货数量/)
    await user.clear(returnInput)
    await user.type(returnInput, '2')
    expect(screen.getByLabelText(/客户实收数量/)).toHaveValue('118')
    await user.click(screen.getByRole('button', { name: '外箱破损' }))
    await user.click(screen.getByRole('button', { name: '确认部分退货' }))

    await waitFor(() => {
      expect(recordSpy).toHaveBeenCalledWith(
        'line-1',
        expect.objectContaining({
          receivedBoxQty: 118,
          varianceReason: '外箱破损',
          varianceDisposition: 'keep_open',
          returnDisposition: 'reusable',
        }),
      )
    })
    expect(onDataChanged).toHaveBeenCalled()
  })

  it('displays 发起人 and 添加时间 in Asia/Shanghai minute precision with — fallback', async () => {
    const contractsWithCreatorAndTime: PactaContractSummary[] = [
      {
        ...mockContracts[0]!,
        orders: [
          {
            allocationId: 'alloc-creator-1',
            fulfillmentLineId: 'line-creator-1',
            dispatchBatchId: 'batch-creator-1',
            batchCode: 'PD-000021',
            sourceKind: 'pacta_native',
            businessType: 'normal_trade',
            fulfillmentStatus: 'ordered',
            attributionStatus: 'matched',
            pickupStatus: 'pending_pickup',
            receiptStatus: 'pending_receipt',
            contractDirection: 'sale',
            allocationMode: 'single',
            splitSequence: 0,
            allocationStatus: 'confirmed',
            productId: 'prod-16',
            productCode: 'FP-000001',
            productName: '紫维艺起酥油',
            productSpec: '16 kg/箱',
            packageUnit: '箱',
            unitWeightKg: 16,
            customerGroupName: '正新集团',
            counterpartyName: '上海正新',
            receivingCompanyName: '上海正新食品有限公司',
            shipFromWarehouseName: '星双耀上海大仓',
            shipFromWarehouseKind: 'xsy_port_warehouse',
            shipToLocationName: '正新昆山DC仓',
            destinationCity: '昆山',
            vehicleGroupCode: null,
            vehicleNumber: null,
            orderDate: '2026-11-29',
            pickupDate: null,
            shippingDate: null,
            arrivalDate: null,
            actualReceivedDate: null,
            allocatedOrderedBoxQty: 50,
            allocatedOrderedQtyTon: 0.8,
            allocatedPickupBoxQty: null,
            allocatedPickupQtyTon: null,
            allocatedReceivedBoxQty: null,
            allocatedReceivedQtyTon: null,
            varianceBoxQty: null,
            varianceReason: null,
            varianceDisposition: 'keep_open',
            documentCount: 0,
            notes: null,
            createdByAuthUserId: 'user-zhang',
            createdByDisplayName: '张三',
            createdAt: '2026-11-28T23:30:45.000Z', // 2026-11-29 07:30 Asia/Shanghai
          },
          {
            allocationId: 'alloc-creator-2',
            fulfillmentLineId: 'line-creator-2',
            dispatchBatchId: 'batch-creator-2',
            batchCode: 'PD-000022',
            sourceKind: 'historical_import',
            businessType: 'normal_trade',
            fulfillmentStatus: 'ordered',
            attributionStatus: 'matched',
            pickupStatus: 'pending_pickup',
            receiptStatus: 'pending_receipt',
            contractDirection: 'sale',
            allocationMode: 'single',
            splitSequence: 0,
            allocationStatus: 'confirmed',
            productId: 'prod-16',
            productCode: 'FP-000001',
            productName: '紫维艺起酥油',
            productSpec: '16 kg/箱',
            packageUnit: '箱',
            unitWeightKg: 16,
            customerGroupName: '正新集团',
            counterpartyName: '上海正新',
            receivingCompanyName: '上海正新食品有限公司',
            shipFromWarehouseName: '星双耀上海大仓',
            shipFromWarehouseKind: 'xsy_port_warehouse',
            shipToLocationName: '正新昆山DC仓',
            destinationCity: '昆山',
            vehicleGroupCode: null,
            vehicleNumber: null,
            orderDate: '2026-11-29',
            pickupDate: null,
            shippingDate: null,
            arrivalDate: null,
            actualReceivedDate: null,
            allocatedOrderedBoxQty: 30,
            allocatedOrderedQtyTon: 0.48,
            allocatedPickupBoxQty: null,
            allocatedPickupQtyTon: null,
            allocatedReceivedBoxQty: null,
            allocatedReceivedQtyTon: null,
            varianceBoxQty: null,
            varianceReason: null,
            varianceDisposition: 'keep_open',
            documentCount: 0,
            notes: null,
            createdByAuthUserId: 'user-missing',
            createdByDisplayName: null,
            createdAt: '',
          },
        ],
      },
    ]

    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: contractsWithCreatorAndTime })

    render(
      <OrdersPage
        catalog={mockCatalog}
        onLaunchOrderEntry={vi.fn()}
        onOpenDispatchBatch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    expect(await screen.findByText('发起人')).toBeInTheDocument()
    expect(screen.getByText('添加时间')).toBeInTheDocument()

    const rowWithCreator = (await screen.findByText('PD-000021')).closest('tr') as HTMLElement
    expect(within(rowWithCreator).getByText('张三')).toBeInTheDocument()
    expect(within(rowWithCreator).getByText('2026-11-29 07:30')).toBeInTheDocument()

    const rowWithoutCreator = (await screen.findByText('PD-000022')).closest('tr') as HTMLElement
    expect(within(rowWithoutCreator).queryByText('user-missing')).not.toBeInTheDocument()
    expect(within(rowWithoutCreator).getAllByText('—').length).toBeGreaterThanOrEqual(2)
  })

  it('2A: displays zero-amount 开票状态 and 收付状态 MicroStatus columns and supports multi-order 提交关联发票 shortcut', async () => {
    const user = userEvent.setup()
    const contractsWithTwoOrders: PactaContractSummary[] = [
      {
        ...mockContracts[0]!,
        orders: [
          {
            allocationId: 'alloc-fin-1',
            fulfillmentLineId: 'line-fin-1',
            dispatchBatchId: 'batch-fin-1',
            batchCode: 'PD-000101',
            sourceKind: 'pacta_native',
            businessType: 'normal_trade',
            fulfillmentStatus: 'received',
            attributionStatus: 'matched',
            pickupStatus: 'picked_up',
            receiptStatus: 'received',
            contractDirection: 'sale',
            allocationMode: 'single',
            splitSequence: 0,
            allocationStatus: 'confirmed',
            productId: 'prod-16',
            productCode: 'FP-000001',
            productName: '紫维艺起酥油',
            productSpec: '16 kg/箱',
            packageUnit: '箱',
            unitWeightKg: 16,
            customerGroupName: '正新集团',
            counterpartyName: '上海正新',
            receivingCompanyName: '上海正新食品有限公司',
            shipFromWarehouseName: '星双耀上海大仓',
            shipFromWarehouseKind: 'xsy_port_warehouse',
            shipToLocationName: '正新昆山DC仓',
            destinationCity: '昆山',
            vehicleGroupCode: null,
            vehicleNumber: '沪A11111',
            orderDate: '2026-10-01',
            pickupDate: '2026-10-01',
            shippingDate: '2026-10-01',
            arrivalDate: '2026-10-02',
            actualReceivedDate: '2026-10-02',
            allocatedOrderedBoxQty: 100,
            allocatedOrderedQtyTon: 1.6,
            allocatedPickupBoxQty: 100,
            allocatedPickupQtyTon: 1.6,
            allocatedReceivedBoxQty: 100,
            allocatedReceivedQtyTon: 1.6,
            varianceBoxQty: 0,
            varianceReason: null,
            varianceDisposition: 'keep_open',
            documentCount: 1,
            notes: null,
          },
          {
            allocationId: 'alloc-fin-2',
            fulfillmentLineId: 'line-fin-2',
            dispatchBatchId: 'batch-fin-2',
            batchCode: 'PD-000102',
            sourceKind: 'pacta_native',
            businessType: 'normal_trade',
            fulfillmentStatus: 'received',
            attributionStatus: 'matched',
            pickupStatus: 'picked_up',
            receiptStatus: 'received',
            contractDirection: 'sale',
            allocationMode: 'single',
            splitSequence: 0,
            allocationStatus: 'confirmed',
            productId: 'prod-16',
            productCode: 'FP-000001',
            productName: '紫维艺起酥油',
            productSpec: '16 kg/箱',
            packageUnit: '箱',
            unitWeightKg: 16,
            customerGroupName: '正新集团',
            counterpartyName: '上海正新',
            receivingCompanyName: '上海正新食品有限公司',
            shipFromWarehouseName: '星双耀上海大仓',
            shipFromWarehouseKind: 'xsy_port_warehouse',
            shipToLocationName: '正新昆山DC仓',
            destinationCity: '昆山',
            vehicleGroupCode: null,
            vehicleNumber: '沪A22222',
            orderDate: '2026-10-03',
            pickupDate: '2026-10-03',
            shippingDate: '2026-10-03',
            arrivalDate: '2026-10-04',
            actualReceivedDate: '2026-10-04',
            allocatedOrderedBoxQty: 80,
            allocatedOrderedQtyTon: 1.28,
            allocatedPickupBoxQty: 80,
            allocatedPickupQtyTon: 1.28,
            allocatedReceivedBoxQty: 80,
            allocatedReceivedQtyTon: 1.28,
            varianceBoxQty: 0,
            varianceReason: null,
            varianceDisposition: 'keep_open',
            documentCount: 1,
            notes: null,
          },
        ],
      },
    ]

    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: contractsWithTwoOrders })
    vi.spyOn(api, 'listDispatches').mockResolvedValue({
      batches: [
        {
          id: 'batch-fin-1',
          code: 'PD-000101',
          sourceKind: 'pacta_native',
          sourceExportKey: null,
          exportRevision: 1,
          businessType: 'normal_trade',
          attributionStatus: 'matched',
          attributionReason: null,
          fulfillmentStatus: 'received',
          revisionAlert: null,
          customerGroupId: 'grp-zx',
          customerGroupName: '正新集团',
          customerEntityId: 'cust-1',
          customerEntityName: '上海正新',
          receivingCompanyName: '上海正新食品有限公司',
          upstreamEntityId: null,
          upstreamEntityName: null,
          pickupServiceEntityId: null,
          deliveryServiceEntityId: null,
          shipFromWarehouseId: 'wh-sh',
          shipFromWarehouseName: '星双耀上海大仓',
          shipFromWarehouseKind: 'xsy_port_warehouse',
          shipFromWarehouseRaw: null,
          shipToLocationId: 'wh-dc',
          shipToLocationName: '正新昆山DC仓',
          shipToWarehouseRaw: null,
          destinationCity: '昆山',
          receiverName: null,
          receiverPhone: null,
          receiverAddress: null,
          customerReceivingTime: null,
          orderDate: '2026-10-01',
          fillDate: null,
          pickupDate: '2026-10-01',
          shippingDate: '2026-10-01',
          arrivalDate: '2026-10-02',
          actualReceivedDate: '2026-10-02',
          rawUpstreamContractNumber: null,
          rawDownstreamContractNumber: null,
          notes: null,
          createdAt: '2026-10-01T00:00:00Z',
          updatedAt: '2026-10-02T00:00:00Z',
          vehicles: [],
          documents: [],
          lines: [
            {
              id: 'line-fin-1',
              lineNo: 1,
              vehicleGroupId: null,
              vehicleCode: null,
              vehicleNumber: '沪A11111',
              productId: 'prod-16',
              productCode: 'FP-000001',
              productName: '紫维艺起酥油',
              productSpec: '16 kg/箱',
              packageUnit: '箱',
              unitWeightKg: 16,
              orderedBoxQty: 100,
              orderedQtyTon: 1.6,
              pickupBoxQty: 100,
              pickupQtyTon: 1.6,
              pickupStatus: 'picked_up',
              receivedBoxQty: 100,
              receivedQtyTon: 1.6,
              varianceBoxQty: 0,
              varianceReason: null,
              receiptStatus: 'received',
              batchText: null,
              pickupNotes: null,
              deliveryNotes: null,
              allocations: [],
              financeStatus: {
                receivable: {
                  reconciliationStatus: 'reconciled',
                  invoiceStatus: 'partially_invoiced',
                  settlementStatus: 'partially_settled',
                  isLocked: true,
                  updatedAt: '2026-10-05T00:00:00Z',
                },
                payable: null,
              },
            },
          ],
        },
        {
          id: 'batch-fin-2',
          code: 'PD-000102',
          sourceKind: 'pacta_native',
          sourceExportKey: null,
          exportRevision: 1,
          businessType: 'normal_trade',
          attributionStatus: 'matched',
          attributionReason: null,
          fulfillmentStatus: 'received',
          revisionAlert: null,
          customerGroupId: 'grp-zx',
          customerGroupName: '正新集团',
          customerEntityId: 'cust-1',
          customerEntityName: '上海正新',
          receivingCompanyName: '上海正新食品有限公司',
          upstreamEntityId: null,
          upstreamEntityName: null,
          pickupServiceEntityId: null,
          deliveryServiceEntityId: null,
          shipFromWarehouseId: 'wh-sh',
          shipFromWarehouseName: '星双耀上海大仓',
          shipFromWarehouseKind: 'xsy_port_warehouse',
          shipFromWarehouseRaw: null,
          shipToLocationId: 'wh-dc',
          shipToLocationName: '正新昆山DC仓',
          shipToWarehouseRaw: null,
          destinationCity: '昆山',
          receiverName: null,
          receiverPhone: null,
          receiverAddress: null,
          customerReceivingTime: null,
          orderDate: '2026-10-03',
          fillDate: null,
          pickupDate: '2026-10-03',
          shippingDate: '2026-10-03',
          arrivalDate: '2026-10-04',
          actualReceivedDate: '2026-10-04',
          rawUpstreamContractNumber: null,
          rawDownstreamContractNumber: null,
          notes: null,
          createdAt: '2026-10-03T00:00:00Z',
          updatedAt: '2026-10-04T00:00:00Z',
          vehicles: [],
          documents: [],
          lines: [
            {
              id: 'line-fin-2',
              lineNo: 1,
              vehicleGroupId: null,
              vehicleCode: null,
              vehicleNumber: '沪A22222',
              productId: 'prod-16',
              productCode: 'FP-000001',
              productName: '紫维艺起酥油',
              productSpec: '16 kg/箱',
              packageUnit: '箱',
              unitWeightKg: 16,
              orderedBoxQty: 80,
              orderedQtyTon: 1.28,
              pickupBoxQty: 80,
              pickupQtyTon: 1.28,
              pickupStatus: 'picked_up',
              receivedBoxQty: 80,
              receivedQtyTon: 1.28,
              varianceBoxQty: 0,
              varianceReason: null,
              receiptStatus: 'received',
              batchText: null,
              pickupNotes: null,
              deliveryNotes: null,
              allocations: [],
              financeStatus: {
                receivable: {
                  reconciliationStatus: 'reconciled',
                  invoiceStatus: 'invoiced',
                  settlementStatus: 'settled',
                  isLocked: true,
                  updatedAt: '2026-10-05T00:00:00Z',
                },
                payable: null,
              },
            },
          ],
        },
      ],
    })

    render(
      <OrdersPage
        catalog={mockCatalog}
        onLaunchOrderEntry={vi.fn()}
        onOpenDispatchBatch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    expect(await screen.findByText('开票状态')).toBeInTheDocument()
    expect(screen.getByText('收付状态')).toBeInTheDocument()

    const row1 = (await screen.findByText('PD-000101')).closest('tr') as HTMLElement
    expect(within(row1).getByText('部分开票')).toBeInTheDocument()
    expect(within(row1).getByText('部分收付')).toBeInTheDocument()
    expect(row1.textContent).not.toMatch(/[¥￥$%]|\d+\.\d{2}/)

    const row2 = (await screen.findByText('PD-000102')).closest('tr') as HTMLElement
    expect(within(row2).getByText('已开票')).toBeInTheDocument()
    expect(within(row2).getByText('已结清')).toBeInTheDocument()

    // Select both orders -> toolbar displays 提交关联发票 (2)
    await user.click(within(row1).getByRole('checkbox', { name: /选择订单 PD-000101/ }))
    await user.click(within(row2).getByRole('checkbox', { name: /选择订单 PD-000102/ }))

    const submitInvoiceBtn = await screen.findByRole('button', { name: '提交关联发票 (2)' })
    await user.click(submitInvoiceBtn)

    const modal = await screen.findByRole('dialog', { name: '提交关联发票（已选 2 笔订单）' })
    expect(within(modal).getAllByText(/PD-000101/).length).toBeGreaterThan(0)
    expect(within(modal).getAllByText(/PD-000102/).length).toBeGreaterThan(0)
  })

  it('provides 登记货损赔付 shortcuts on exception orders, received orders context menu/toolbar, and receipt modal with order & contract context', async () => {
    const user = userEvent.setup()
    const onOpenVariances = vi.fn()
    const contractsWithOrders: PactaContractSummary[] = [
      {
        ...mockContracts[0]!,
        orders: [
          {
            allocationId: 'alloc-var-1',
            fulfillmentLineId: 'line-var-1',
            dispatchBatchId: 'batch-var-1',
            batchCode: 'PD-000201',
            sourceKind: 'pacta_native',
            businessType: 'normal_trade',
            fulfillmentStatus: 'partially_received',
            attributionStatus: 'matched',
            pickupStatus: 'picked_up',
            receiptStatus: 'partial_return',
            contractDirection: 'sale',
            allocationMode: 'single',
            splitSequence: 0,
            allocationStatus: 'confirmed',
            productId: 'prod-16',
            productCode: 'FP-000001',
            productName: '紫维艺起酥油',
            productSpec: '16 kg/箱',
            packageUnit: '箱',
            unitWeightKg: 16,
            customerGroupName: '正新集团',
            counterpartyName: '上海正新',
            receivingCompanyName: '上海正新食品有限公司',
            shipFromWarehouseName: '星双耀上海大仓',
            shipFromWarehouseKind: 'xsy_port_warehouse',
            shipToLocationName: '正新昆山DC仓',
            destinationCity: '昆山',
            vehicleGroupCode: 'PV-000201',
            vehicleNumber: '沪A90001',
            orderDate: '2026-10-10',
            pickupDate: '2026-10-10',
            shippingDate: '2026-10-10',
            arrivalDate: '2026-10-11',
            actualReceivedDate: '2026-10-11',
            allocatedOrderedBoxQty: 100,
            allocatedOrderedQtyTon: 1.6,
            allocatedPickupBoxQty: 100,
            allocatedPickupQtyTon: 1.6,
            allocatedReceivedBoxQty: 92,
            allocatedReceivedQtyTon: 1.472,
            varianceBoxQty: 8,
            varianceReason: '外箱破损',
            varianceDisposition: 'keep_open',
            documentCount: 1,
            receiptFileCount: 1,
            receiptFiles: [],
            notes: null,
          },
          {
            allocationId: 'alloc-rec-2',
            fulfillmentLineId: 'line-rec-2',
            dispatchBatchId: 'batch-rec-2',
            batchCode: 'PD-000202',
            sourceKind: 'pacta_native',
            businessType: 'normal_trade',
            fulfillmentStatus: 'received',
            attributionStatus: 'matched',
            pickupStatus: 'picked_up',
            receiptStatus: 'received',
            contractDirection: 'sale',
            allocationMode: 'single',
            splitSequence: 0,
            allocationStatus: 'confirmed',
            productId: 'prod-16',
            productCode: 'FP-000001',
            productName: '紫维艺起酥油',
            productSpec: '16 kg/箱',
            packageUnit: '箱',
            unitWeightKg: 16,
            customerGroupName: '正新集团',
            counterpartyName: '上海正新',
            receivingCompanyName: '上海正新食品有限公司',
            shipFromWarehouseName: '星双耀上海大仓',
            shipFromWarehouseKind: 'xsy_port_warehouse',
            shipToLocationName: '正新昆山DC仓',
            destinationCity: '昆山',
            vehicleGroupCode: 'PV-000202',
            vehicleNumber: '沪A90002',
            orderDate: '2026-10-12',
            pickupDate: '2026-10-12',
            shippingDate: '2026-10-12',
            arrivalDate: '2026-10-13',
            actualReceivedDate: '2026-10-13',
            allocatedOrderedBoxQty: 50,
            allocatedOrderedQtyTon: 0.8,
            allocatedPickupBoxQty: 50,
            allocatedPickupQtyTon: 0.8,
            allocatedReceivedBoxQty: 50,
            allocatedReceivedQtyTon: 0.8,
            varianceBoxQty: 0,
            varianceReason: null,
            varianceDisposition: 'keep_open',
            documentCount: 1,
            receiptFileCount: 1,
            receiptFiles: [],
            notes: null,
          },
        ],
      },
    ]

    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: contractsWithOrders })
    vi.spyOn(api, 'listDispatches').mockResolvedValue({
      batches: [
        {
          id: 'batch-var-1',
          code: 'PD-000201',
          sourceKind: 'pacta_native',
          sourceExportKey: null,
          exportRevision: 1,
          businessType: 'normal_trade',
          attributionStatus: 'matched',
          attributionReason: null,
          fulfillmentStatus: 'partially_received',
          revisionAlert: null,
          customerGroupId: 'grp-zx',
          customerGroupName: '正新集团',
          customerEntityId: 'cust-1',
          customerEntityName: '上海正新',
          receivingCompanyName: '上海正新食品有限公司',
          upstreamEntityId: null,
          upstreamEntityName: null,
          pickupServiceEntityId: null,
          deliveryServiceEntityId: null,
          shipFromWarehouseId: 'wh-sh',
          shipFromWarehouseName: '星双耀上海大仓',
          shipFromWarehouseKind: 'xsy_port_warehouse',
          shipFromWarehouseRaw: null,
          shipToLocationId: 'wh-dc',
          shipToLocationName: '正新昆山DC仓',
          shipToWarehouseRaw: null,
          destinationCity: '昆山',
          receiverName: null,
          receiverPhone: null,
          receiverAddress: null,
          customerReceivingTime: null,
          orderDate: '2026-10-10',
          fillDate: null,
          pickupDate: '2026-10-10',
          shippingDate: '2026-10-10',
          arrivalDate: '2026-10-11',
          actualReceivedDate: '2026-10-11',
          rawUpstreamContractNumber: null,
          rawDownstreamContractNumber: null,
          notes: null,
          createdAt: '2026-10-10T00:00:00Z',
          updatedAt: '2026-10-11T00:00:00Z',
          vehicles: [],
          documents: [],
          lines: [
            {
              id: 'line-var-1',
              lineNo: 1,
              vehicleGroupId: 'vg-var-1',
              vehicleCode: 'PV-000201',
              vehicleNumber: '沪A90001',
              productId: 'prod-16',
              productCode: 'FP-000001',
              productName: '紫维艺起酥油',
              productSpec: '16 kg/箱',
              packageUnit: '箱',
              unitWeightKg: 16,
              orderedBoxQty: 100,
              orderedQtyTon: 1.6,
              pickupBoxQty: 100,
              pickupQtyTon: 1.6,
              pickupStatus: 'picked_up',
              receivedBoxQty: 92,
              receivedQtyTon: 1.472,
              varianceBoxQty: 8,
              varianceReason: '外箱破损',
              receiptStatus: 'partial_return',
              batchText: null,
              pickupNotes: null,
              deliveryNotes: null,
              allocations: [
                {
                  allocationId: 'alloc-p-1',
                  contractDirection: 'purchase',
                  folioContractId: 'c-buy-1',
                  contractCode: 'FC-000003',
                  contractTitle: '南侨采购',
                  allocationMode: 'single',
                  splitSequence: 0,
                  allocationStatus: 'confirmed',
                  allocatedOrderedBoxQty: 100,
                  allocatedOrderedQtyTon: 1.6,
                  allocatedPickupBoxQty: 100,
                  allocatedPickupQtyTon: 1.6,
                  allocatedReceivedBoxQty: 92,
                  allocatedReceivedQtyTon: 1.472,
                  varianceDisposition: 'keep_open',
                },
                {
                  allocationId: 'alloc-var-1',
                  contractDirection: 'sale',
                  folioContractId: 'c-sale-1',
                  contractCode: 'FC-000001',
                  contractTitle: '正新销售合同 XS-2026-01',
                  allocationMode: 'single',
                  splitSequence: 0,
                  allocationStatus: 'confirmed',
                  allocatedOrderedBoxQty: 100,
                  allocatedOrderedQtyTon: 1.6,
                  allocatedPickupBoxQty: 100,
                  allocatedPickupQtyTon: 1.6,
                  allocatedReceivedBoxQty: 92,
                  allocatedReceivedQtyTon: 1.472,
                  varianceDisposition: 'keep_open',
                },
              ],
            },
          ],
        },
      ],
    })

    render(
      <OrdersPage
        catalog={mockCatalog}
        onLaunchOrderEntry={vi.fn()}
        onOpenDispatchBatch={vi.fn()}
        onOpenVariances={onOpenVariances}
        onDataChanged={vi.fn()}
      />,
    )

    // 1. Inline shortcut on partial_return row
    const exceptionRow = (await screen.findByText('PD-000201')).closest('tr') as HTMLElement
    await user.click(within(exceptionRow).getByRole('button', { name: '登记货损赔付' }))
    expect(onOpenVariances).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fulfillmentLineId: 'line-var-1',
        dispatchBatchId: 'batch-var-1',
        batchCode: 'PD-000201',
        contractId: 'c-sale-1',
        purchaseContractId: 'c-buy-1',
        saleContractId: 'c-sale-1',
        varianceBoxQty: 8,
        varianceReason: '外箱破损',
      }),
    )

    // 2. Context menu shortcut on normal received order
    const normalRow = (await screen.findByText('PD-000202')).closest('tr') as HTMLElement
    fireEvent.contextMenu(normalRow, { clientX: 200, clientY: 160 })
    const rowMenu = await screen.findByRole('menu')
    await user.click(within(rowMenu).getByRole('menuitem', { name: '登记货损赔付' }))
    expect(onOpenVariances).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fulfillmentLineId: 'line-rec-2',
        dispatchBatchId: 'batch-rec-2',
        batchCode: 'PD-000202',
        contractId: 'c-sale-1',
      }),
    )

    // 3. Single-row selection toolbar shortcut & ReceiptConfirmModal shortcut
    await user.click(within(normalRow).getByRole('checkbox', { name: /选择订单 PD-000202/ }))
    const topToolbar = screen.getByRole('toolbar', { name: '订单管理标签切换' })
    await user.click(within(topToolbar).getByRole('button', { name: '登记货损赔付' }))
    expect(onOpenVariances).toHaveBeenLastCalledWith(
      expect.objectContaining({
        batchCode: 'PD-000202',
      }),
    )

    // Open receipt files modal and trigger 登记货损赔付 inside modal
    await user.click(within(normalRow).getByRole('button', { name: '1 份' }))
    const receiptDialog = await screen.findByRole('dialog', { name: '收货单据 · PD-000202' })
    await user.click(within(receiptDialog).getByRole('button', { name: '登记货损赔付' }))
    expect(onOpenVariances).toHaveBeenCalledTimes(4)
  })

  it('groups order row context menu by business category across pending_pickup, in_transit, confirmed receipt, and enforces readOnlyPreview protection', async () => {
    const user = userEvent.setup()
    const onOpenVariances = vi.fn()
    const contractsWithThreeStates: PactaContractSummary[] = [
      {
        ...mockContracts[0]!,
        orders: [
          {
            allocationId: 'alloc-ctx-1',
            fulfillmentLineId: 'line-ctx-1',
            dispatchBatchId: 'batch-ctx-1',
            batchCode: 'PD-000301',
            sourceKind: 'pacta_native',
            businessType: 'normal_trade',
            fulfillmentStatus: 'ordered',
            attributionStatus: 'matched',
            pickupStatus: 'pending_pickup',
            receiptStatus: 'pending_receipt',
            contractDirection: 'sale',
            allocationMode: 'single',
            splitSequence: 0,
            allocationStatus: 'confirmed',
            productId: 'prod-16',
            productCode: 'FP-000001',
            productName: '紫维艺起酥油',
            productSpec: '16 kg/箱',
            packageUnit: '箱',
            unitWeightKg: 16,
            customerGroupName: '正新集团',
            counterpartyName: '上海正新',
            receivingCompanyName: '上海正新食品有限公司',
            shipFromWarehouseName: '星双耀上海大仓',
            shipFromWarehouseKind: 'xsy_port_warehouse',
            shipToLocationName: '正新昆山DC仓',
            destinationCity: '昆山',
            vehicleGroupCode: null,
            vehicleNumber: null,
            orderDate: '2026-11-01',
            pickupDate: null,
            shippingDate: null,
            arrivalDate: null,
            actualReceivedDate: null,
            allocatedOrderedBoxQty: 60,
            allocatedOrderedQtyTon: 0.96,
            allocatedPickupBoxQty: null,
            allocatedPickupQtyTon: null,
            allocatedReceivedBoxQty: null,
            allocatedReceivedQtyTon: null,
            varianceBoxQty: null,
            varianceReason: null,
            varianceDisposition: 'keep_open',
            documentCount: 0,
            notes: null,
          },
          {
            allocationId: 'alloc-ctx-2',
            fulfillmentLineId: 'line-ctx-2',
            dispatchBatchId: 'batch-ctx-2',
            batchCode: 'PD-000302',
            sourceKind: 'pacta_native',
            businessType: 'normal_trade',
            fulfillmentStatus: 'dispatched',
            attributionStatus: 'matched',
            pickupStatus: 'picked_up',
            receiptStatus: 'pending_receipt',
            contractDirection: 'sale',
            allocationMode: 'single',
            splitSequence: 0,
            allocationStatus: 'confirmed',
            productId: 'prod-16',
            productCode: 'FP-000001',
            productName: '紫维艺起酥油',
            productSpec: '16 kg/箱',
            packageUnit: '箱',
            unitWeightKg: 16,
            customerGroupName: '正新集团',
            counterpartyName: '上海正新',
            receivingCompanyName: '上海正新食品有限公司',
            shipFromWarehouseName: '星双耀上海大仓',
            shipFromWarehouseKind: 'xsy_port_warehouse',
            shipToLocationName: '正新昆山DC仓',
            destinationCity: '昆山',
            vehicleGroupCode: 'PV-000302',
            vehicleNumber: '沪A66666',
            orderDate: '2026-11-02',
            pickupDate: '2026-11-02',
            shippingDate: '2026-11-02',
            arrivalDate: '2026-11-03',
            actualReceivedDate: null,
            allocatedOrderedBoxQty: 120,
            allocatedOrderedQtyTon: 1.92,
            allocatedPickupBoxQty: 120,
            allocatedPickupQtyTon: 1.92,
            allocatedReceivedBoxQty: null,
            allocatedReceivedQtyTon: null,
            varianceBoxQty: null,
            varianceReason: null,
            varianceDisposition: 'keep_open',
            documentCount: 1,
            notes: null,
          },
          {
            allocationId: 'alloc-ctx-3',
            fulfillmentLineId: 'line-ctx-3',
            dispatchBatchId: 'batch-ctx-3',
            batchCode: 'PD-000303',
            sourceKind: 'pacta_native',
            businessType: 'normal_trade',
            fulfillmentStatus: 'received',
            attributionStatus: 'matched',
            pickupStatus: 'picked_up',
            receiptStatus: 'received',
            contractDirection: 'sale',
            allocationMode: 'single',
            splitSequence: 0,
            allocationStatus: 'confirmed',
            productId: 'prod-16',
            productCode: 'FP-000001',
            productName: '紫维艺起酥油',
            productSpec: '16 kg/箱',
            packageUnit: '箱',
            unitWeightKg: 16,
            customerGroupName: '正新集团',
            counterpartyName: '上海正新',
            receivingCompanyName: '上海正新食品有限公司',
            shipFromWarehouseName: '星双耀上海大仓',
            shipFromWarehouseKind: 'xsy_port_warehouse',
            shipToLocationName: '正新昆山DC仓',
            destinationCity: '昆山',
            vehicleGroupCode: 'PV-000303',
            vehicleNumber: '沪A77777',
            orderDate: '2026-11-04',
            pickupDate: '2026-11-04',
            shippingDate: '2026-11-04',
            arrivalDate: '2026-11-05',
            actualReceivedDate: '2026-11-05',
            allocatedOrderedBoxQty: 80,
            allocatedOrderedQtyTon: 1.28,
            allocatedPickupBoxQty: 80,
            allocatedPickupQtyTon: 1.28,
            allocatedReceivedBoxQty: 80,
            allocatedReceivedQtyTon: 1.28,
            varianceBoxQty: 0,
            varianceReason: null,
            varianceDisposition: 'keep_open',
            documentCount: 1,
            receiptFileCount: 1,
            receiptFiles: [],
            notes: null,
          },
        ],
      },
    ]

    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: contractsWithThreeStates })
    vi.spyOn(api, 'listDispatches').mockResolvedValue({ batches: [] })

    const { unmount } = render(
      <OrdersPage
        catalog={mockCatalog}
        onLaunchOrderEntry={vi.fn()}
        onOpenDispatchBatch={vi.fn()}
        onOpenVariances={onOpenVariances}
        onDataChanged={vi.fn()}
      />,
    )

    // 1. 待排车订单
    const pendingRow = (await screen.findByText('PD-000301')).closest('tr') as HTMLElement
    fireEvent.contextMenu(pendingRow, { clientX: 200, clientY: 160 })
    let menu = await screen.findByRole('menu', { name: '订单 PD-000301 操作菜单' })
    expect(menu.querySelector('.trada-context-menu__header')).toBeNull()
    expect(within(menu).queryByText('PD-000301')).not.toBeInTheDocument()
    expect(within(menu).queryByText(/紫维艺起酥油/)).not.toBeInTheDocument()
    expect(within(menu).getAllByRole('menuitem').map((el) => el.textContent)).toEqual([
      '查看履约链路',
      '排车制单',
      '登记关联费用',
      '提交关联发票',
      '删除订单（移入回收站）',
      '作废批次',
    ])
    expect(within(within(menu).getByRole('group', { name: '签收与调度' })).getAllByRole('menuitem').map((el) => el.textContent)).toEqual([
      '排车制单',
    ])
    expect(within(within(menu).getByRole('group', { name: '费用与票据' })).getAllByRole('menuitem').map((el) => el.textContent)).toEqual([
      '登记关联费用',
      '提交关联发票',
    ])
    expect(within(menu).getAllByRole('separator')).toHaveLength(3)

    // 2. 在途待收订单（一级菜单清晰分列 4 项：足额实收 / 部分签收 / 部分退货 / 整单拒收）
    const inTransitRow = (await screen.findByText('PD-000302')).closest('tr') as HTMLElement
    fireEvent.contextMenu(inTransitRow, { clientX: 200, clientY: 160 })
    menu = await screen.findByRole('menu', { name: '订单 PD-000302 操作菜单' })
    expect(menu.querySelector('.trada-context-menu__header')).toBeNull()
    expect(within(menu).queryByText('PD-000302')).not.toBeInTheDocument()
    expect(within(within(menu).getByRole('group', { name: '签收与调度' })).getAllByRole('menuitem').map((el) => el.textContent)).toEqual([
      '足额实收',
      '部分签收',
      '部分退货',
      '整单拒收',
    ])
    expect(within(within(menu).getByRole('group', { name: '费用与票据' })).getAllByRole('menuitem').map((el) => el.textContent)).toEqual([
      '登记关联费用',
      '提交关联发票',
    ])
    expect(within(menu).getAllByRole('separator')).toHaveLength(3)

    // 3. 已确认收货订单
    const receivedRow = (await screen.findByText('PD-000303')).closest('tr') as HTMLElement
    fireEvent.contextMenu(receivedRow, { clientX: 200, clientY: 160 })
    menu = await screen.findByRole('menu', { name: '订单 PD-000303 操作菜单' })
    expect(menu.querySelector('.trada-context-menu__header')).toBeNull()
    expect(within(menu).queryByText('PD-000303')).not.toBeInTheDocument()
    expect(within(within(menu).getByRole('group', { name: '签收与调度' })).getAllByRole('menuitem').map((el) => el.textContent)).toEqual([
      '更正收货结果',
      '查看 / 补传收货单据',
    ])
    expect(within(within(menu).getByRole('group', { name: '费用与票据' })).getAllByRole('menuitem').map((el) => el.textContent)).toEqual([
      '登记关联费用',
      '提交关联发票',
      '登记货损赔付',
    ])
    // Verify 作废批次 still triggers hold-confirm dialog
    await user.click(within(menu).getByRole('menuitem', { name: '作废批次' }))
    const cancelDialog = await screen.findByRole('dialog', { name: '确认作废发运批次' })
    expect(within(cancelDialog).getByRole('button', { name: /按住作废批次/ })).toBeInTheDocument()
    await user.click(within(cancelDialog).getByRole('button', { name: '取消' }))

    unmount()

    // 4. 只读模拟下所有写操作均不可触发（无空分组与多余分隔线）
    vi.spyOn(browserTransport, 'isReadOnlyPreviewActive').mockReturnValue(true)
    render(
      <OrdersPage
        catalog={mockCatalog}
        onLaunchOrderEntry={vi.fn()}
        onOpenDispatchBatch={vi.fn()}
        onOpenVariances={onOpenVariances}
        onDataChanged={vi.fn()}
      />,
    )

    for (const batchCode of ['PD-000301', 'PD-000302', 'PD-000303']) {
      const targetRow = (await screen.findByText(batchCode)).closest('tr') as HTMLElement
      fireEvent.contextMenu(targetRow, { clientX: 200, clientY: 160 })
      const roMenu = await screen.findByRole('menu', { name: `订单 ${batchCode} 操作菜单` })
      expect(roMenu.querySelector('.trada-context-menu__header')).toBeNull()
      expect(within(roMenu).getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['查看履约链路'])
      expect(within(roMenu).queryAllByRole('group')).toHaveLength(0)
      expect(within(roMenu).queryAllByRole('separator')).toHaveLength(0)
    }
  })

  it('supports partial_receipt with sale vs stockpile adaptive copy, removes secondary toggle from partial_return, and visually distinguishes partial_receipt vs partial_return rows', async () => {
    const user = userEvent.setup()
    const recordReceiptSpy = vi.spyOn(api, 'recordReceipt').mockResolvedValue({
      result: {
        receiptStatus: 'partial_receipt',
        varianceBoxQty: 20,
        batchFulfillmentStatus: 'received',
      },
      batch: {} as never,
    })

    const mixedContracts: PactaContractSummary[] = [
      {
        ...mockContracts[0]!,
        orders: [
          {
            allocationId: 'alloc-direct',
            fulfillmentLineId: 'line-direct',
            dispatchBatchId: 'batch-direct',
            batchCode: 'PD-000401',
            sourceKind: 'pacta_native',
            businessType: 'normal_trade',
            fulfillmentStatus: 'dispatched',
            attributionStatus: 'matched',
            pickupStatus: 'picked_up',
            receiptStatus: 'pending_receipt',
            contractDirection: 'sale',
            allocationMode: 'single',
            splitSequence: 1,
            allocationStatus: 'confirmed',
            productId: 'prod-16',
            productCode: 'FP-000001',
            productName: '紫维艺起酥油',
            productSpec: '16 kg/箱',
            packageUnit: '箱',
            unitWeightKg: 16,
            customerGroupName: '正新集团',
            counterpartyName: '正新上海',
            receivingCompanyName: '上海正新食品',
            shipFromWarehouseName: '星双耀上海仓',
            shipFromWarehouseKind: 'xsy_port_warehouse',
            shipToLocationName: '昆山DC仓',
            destinationCity: '江苏昆山',
            vehicleGroupCode: 'PV-000401',
            vehicleNumber: '沪A40001',
            orderDate: '2026-08-10',
            pickupDate: '2026-08-11',
            shippingDate: '2026-08-11',
            arrivalDate: '2026-08-12',
            actualReceivedDate: null,
            lineOrderedBoxQty: 100,
            linePickupBoxQty: 100,
            lineReceivedBoxQty: null,
            allocatedOrderedBoxQty: 100,
            allocatedOrderedQtyTon: 1.6,
            allocatedPickupBoxQty: 100,
            allocatedPickupQtyTon: 1.6,
            allocatedReceivedBoxQty: null,
            allocatedReceivedQtyTon: null,
            varianceBoxQty: null,
            varianceReason: null,
            varianceDisposition: 'keep_open',
            returnDisposition: null,
            documentCount: 1,
            receiptFileCount: 0,
            receiptFiles: [],
            notes: null,
            createdByAuthUserId: 'u-1',
            createdByDisplayName: '王晓燕',
            createdAt: '2026-08-10T02:00:00.000Z',
          },
          {
            allocationId: 'alloc-pr',
            fulfillmentLineId: 'line-pr',
            dispatchBatchId: 'batch-pr',
            batchCode: 'PD-000402',
            sourceKind: 'pacta_native',
            businessType: 'normal_trade',
            fulfillmentStatus: 'received',
            attributionStatus: 'matched',
            pickupStatus: 'picked_up',
            receiptStatus: 'partial_receipt',
            contractDirection: 'sale',
            allocationMode: 'single',
            splitSequence: 1,
            allocationStatus: 'confirmed',
            productId: 'prod-16',
            productCode: 'FP-000001',
            productName: '紫维艺起酥油',
            productSpec: '16 kg/箱',
            packageUnit: '箱',
            unitWeightKg: 16,
            customerGroupName: '正新集团',
            counterpartyName: '正新上海',
            receivingCompanyName: '上海正新食品',
            shipFromWarehouseName: '星双耀上海仓',
            shipFromWarehouseKind: 'xsy_port_warehouse',
            shipToLocationName: '昆山DC仓',
            destinationCity: '江苏昆山',
            vehicleGroupCode: 'PV-000402',
            vehicleNumber: '沪A40002',
            orderDate: '2026-08-10',
            pickupDate: '2026-08-11',
            shippingDate: '2026-08-11',
            arrivalDate: '2026-08-12',
            actualReceivedDate: '2026-08-12',
            lineOrderedBoxQty: 100,
            linePickupBoxQty: 100,
            lineReceivedBoxQty: 80,
            allocatedOrderedBoxQty: 100,
            allocatedOrderedQtyTon: 1.6,
            allocatedPickupBoxQty: 100,
            allocatedPickupQtyTon: 1.6,
            allocatedReceivedBoxQty: 80,
            allocatedReceivedQtyTon: 1.28,
            varianceBoxQty: 20,
            varianceReason: '途中短少',
            varianceDisposition: 'keep_open',
            returnDisposition: 'damaged_loss',
            documentCount: 1,
            receiptFileCount: 0,
            receiptFiles: [],
            notes: null,
            createdByAuthUserId: 'u-1',
            createdByDisplayName: '王晓燕',
            createdAt: '2026-08-10T02:00:00.000Z',
          },
          {
            allocationId: 'alloc-ret',
            fulfillmentLineId: 'line-ret',
            dispatchBatchId: 'batch-ret',
            batchCode: 'PD-000403',
            sourceKind: 'pacta_native',
            businessType: 'normal_trade',
            fulfillmentStatus: 'received',
            attributionStatus: 'matched',
            pickupStatus: 'picked_up',
            receiptStatus: 'partial_return',
            contractDirection: 'sale',
            allocationMode: 'single',
            splitSequence: 1,
            allocationStatus: 'confirmed',
            productId: 'prod-16',
            productCode: 'FP-000001',
            productName: '紫维艺起酥油',
            productSpec: '16 kg/箱',
            packageUnit: '箱',
            unitWeightKg: 16,
            customerGroupName: '正新集团',
            counterpartyName: '正新上海',
            receivingCompanyName: '上海正新食品',
            shipFromWarehouseName: '星双耀上海仓',
            shipFromWarehouseKind: 'xsy_port_warehouse',
            shipToLocationName: '昆山DC仓',
            destinationCity: '江苏昆山',
            vehicleGroupCode: 'PV-000403',
            vehicleNumber: '沪A40003',
            orderDate: '2026-08-10',
            pickupDate: '2026-08-11',
            shippingDate: '2026-08-11',
            arrivalDate: '2026-08-12',
            actualReceivedDate: '2026-08-12',
            lineOrderedBoxQty: 100,
            linePickupBoxQty: 100,
            lineReceivedBoxQty: 90,
            allocatedOrderedBoxQty: 100,
            allocatedOrderedQtyTon: 1.6,
            allocatedPickupBoxQty: 100,
            allocatedPickupQtyTon: 1.6,
            allocatedReceivedBoxQty: 90,
            allocatedReceivedQtyTon: 1.44,
            varianceBoxQty: 10,
            varianceReason: '爆仓退回',
            varianceDisposition: 'keep_open',
            returnDisposition: 'reusable',
            documentCount: 1,
            receiptFileCount: 0,
            receiptFiles: [],
            notes: null,
            createdByAuthUserId: 'u-1',
            createdByDisplayName: '王晓燕',
            createdAt: '2026-08-10T02:00:00.000Z',
          },
        ],
      },
      {
        ...mockContracts[0]!,
        contractId: 'fc-purchase-sp',
        code: 'FC-P-SP01',
        title: '备库采购合同',
        contractKind: 'purchase',
        orders: [
          {
            allocationId: 'alloc-sp',
            fulfillmentLineId: 'line-sp',
            dispatchBatchId: 'batch-sp',
            batchCode: 'PD-000404',
            sourceKind: 'pacta_native',
            businessType: 'stockpile',
            fulfillmentStatus: 'dispatched',
            attributionStatus: 'matched',
            pickupStatus: 'picked_up',
            receiptStatus: 'pending_receipt',
            contractDirection: 'purchase',
            allocationMode: 'single',
            splitSequence: 1,
            allocationStatus: 'confirmed',
            productId: 'prod-16',
            productCode: 'FP-000001',
            productName: '紫维艺起酥油',
            productSpec: '16 kg/箱',
            packageUnit: '箱',
            unitWeightKg: 16,
            customerGroupName: null,
            counterpartyName: '南侨食品',
            receivingCompanyName: null,
            shipFromWarehouseName: '南侨工厂',
            shipFromWarehouseKind: 'supplier_factory',
            shipToLocationName: '星双耀上海仓',
            destinationCity: '上海',
            vehicleGroupCode: 'PV-000404',
            vehicleNumber: '沪A40004',
            orderDate: '2026-08-10',
            pickupDate: '2026-08-11',
            shippingDate: '2026-08-11',
            arrivalDate: '2026-08-12',
            actualReceivedDate: null,
            lineOrderedBoxQty: 100,
            linePickupBoxQty: 100,
            lineReceivedBoxQty: null,
            allocatedOrderedBoxQty: 100,
            allocatedOrderedQtyTon: 1.6,
            allocatedPickupBoxQty: 100,
            allocatedPickupQtyTon: 1.6,
            allocatedReceivedBoxQty: null,
            allocatedReceivedQtyTon: null,
            varianceBoxQty: null,
            varianceReason: null,
            varianceDisposition: 'keep_open',
            returnDisposition: null,
            documentCount: 1,
            receiptFileCount: 0,
            receiptFiles: [],
            notes: null,
            createdByAuthUserId: 'u-1',
            createdByDisplayName: '王晓燕',
            createdAt: '2026-08-10T02:00:00.000Z',
          },
        ],
      },
    ]

    vi.spyOn(api, 'listContracts').mockResolvedValue({ contracts: mixedContracts })
    vi.spyOn(api, 'listDispatches').mockResolvedValue({ batches: [] })

    render(
      <OrdersPage
        catalog={mockCatalog}
        onLaunchOrderEntry={vi.fn()}
        onOpenDispatchBatch={vi.fn()}
        onOpenVariances={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    // 1. Table clearly distinguishes 部分签收 (短少 20 箱) vs 部分退货 (退 10 箱)
    expect(await screen.findByText('部分签收 (短少 20 箱)')).toBeInTheDocument()
    expect(screen.getByText('部分退货 (退 10 箱)')).toBeInTheDocument()

    // 2. Open 部分签收 on sale-side direct-ship row -> sale copy + submits partial_receipt & damaged_loss
    const directRow = (await screen.findByText('PD-000401')).closest('tr') as HTMLElement
    fireEvent.contextMenu(directRow, { clientX: 200, clientY: 160 })
    const menu1 = await screen.findByRole('menu', { name: '订单 PD-000401 操作菜单' })
    await user.click(within(menu1).getByRole('menuitem', { name: '部分签收' }))

    const saleDialog = await screen.findByRole('dialog', { name: /部分签收确认 · PD-000401/ })
    expect(within(saleDialog).getByLabelText(/客户实签数量/)).toBeInTheDocument()
    expect(within(saleDialog).getByLabelText(/短少\/货损数量/)).toBeInTheDocument()
    expect(within(saleDialog).getByRole('combobox', { name: /销售合同余量处理/ })).toBeInTheDocument()
    expect(within(saleDialog).getByText(/差额货款直接计入当单毛利损耗/)).toBeInTheDocument()
    expect(within(saleDialog).queryByRole('radiogroup', { name: '退回货物处理口径' })).not.toBeInTheDocument()

    await user.type(within(saleDialog).getByLabelText(/客户实签数量/), '80')
    await user.click(within(saleDialog).getByRole('button', { name: '途中短少' }))
    await user.click(within(saleDialog).getByRole('button', { name: '确认部分签收' }))

    await waitFor(() => {
      expect(recordReceiptSpy).toHaveBeenCalledWith(
        'line-direct',
        expect.objectContaining({
          receivedBoxQty: 80,
          receiptMode: 'partial_receipt',
          returnDisposition: 'damaged_loss',
        }),
      )
    })

    // 3. Open 部分退货 on sale-side row -> confirms old secondary radio toggle is completely gone
    fireEvent.contextMenu(directRow, { clientX: 200, clientY: 160 })
    const menu2 = await screen.findByRole('menu', { name: '订单 PD-000401 操作菜单' })
    await user.click(within(menu2).getByRole('menuitem', { name: '部分退货' }))
    const retDialog = await screen.findByRole('dialog', { name: /部分退货确认 · PD-000401/ })
    expect(within(retDialog).queryByRole('radiogroup', { name: '退回货物处理口径' })).not.toBeInTheDocument()
    await user.click(within(retDialog).getByRole('button', { name: '关闭' }))

    // 4. Open 部分签收 on pure purchase stockpile row -> adaptive stockpile copy & hides 销售合同余量处理
    const spRow = (await screen.findByText('PD-000404')).closest('tr') as HTMLElement
    fireEvent.contextMenu(spRow, { clientX: 200, clientY: 160 })
    const menu3 = await screen.findByRole('menu', { name: '订单 PD-000404 操作菜单' })
    await user.click(within(menu3).getByRole('menuitem', { name: '部分签收' }))
    const spDialog = await screen.findByRole('dialog', { name: /部分签收确认 · PD-000404/ })
    expect(within(spDialog).getByLabelText(/实际入仓数量/)).toBeInTheDocument()
    expect(within(spDialog).getByLabelText(/途损短少数量/)).toBeInTheDocument()
    expect(within(spDialog).queryByRole('combobox', { name: /销售合同余量处理/ })).not.toBeInTheDocument()
    expect(within(spDialog).getByText(/防止途损虚增库存/)).toBeInTheDocument()
  })
})
