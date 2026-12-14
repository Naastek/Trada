import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PactaDraftWorkbenchPage } from './PactaDraftWorkbenchPage'
import { clearPactaListCaches } from '../dataCache'
import type { PactaBootstrapResponse, PactaContractSummary } from '../types'

const { listContractsMock, createOrderMock, previewSplitMock } = vi.hoisted(() => ({
  listContractsMock: vi.fn(),
  createOrderMock: vi.fn(),
  previewSplitMock: vi.fn(),
}))

vi.mock('../api', async () => {
  const actual = await vi.importActual<typeof import('../api')>('../api')
  return {
    ...actual,
    api: {
      ...actual.api,
      listContracts: listContractsMock,
      createOrder: createOrderMock,
      previewSplit: previewSplitMock,
    },
  }
})

const mockBootstrap: PactaBootstrapResponse = {
  actor: {
    authUserId: 'u-ops-1',
    username: 'ops',
    displayName: '李子钊',
    isPlatformAdmin: false,
    role: 'dispatcher',
    customerGroupIds: ['g-1'],
    phone: '13800001111',
  },
  catalog: {
    groups: [{ id: 'g-1', code: 'FG-001', name: '正新集团' }],
    entities: [
      { id: 'own-1', code: 'FE-1', name: '恒伟实创（上海）有限公司', shortName: '恒伟实创', usage: ['我方主体'], roles: ['我方'], groupIds: [] },
      { id: 'sup-1', code: 'FE-2', name: '星双耀食品供应链有限公司', shortName: '星双耀', usage: ['往来主体'], roles: ['供应商'], groupIds: [] },
      { id: 'cust-1', code: 'FE-3', name: '上海正新食品集团有限公司', shortName: '上海正新', usage: ['往来主体'], roles: ['客户'], groupIds: ['g-1'] },
    ],
    serviceCompanies: [
      { id: 'own-1', code: 'FE-1', name: '恒伟实创（上海）有限公司', shortName: '恒伟实创', usage: ['我方主体'], roles: ['我方'], groupIds: [] },
    ],
    customers: [
      { id: 'cust-1', code: 'FE-3', name: '上海正新食品集团有限公司', shortName: '上海正新', usage: ['往来主体'], roles: ['客户'], groupIds: ['g-1'] },
    ],
    upstreamCompanies: [
      { id: 'sup-1', code: 'FE-2', name: '星双耀食品供应链有限公司', shortName: '星双耀', usage: ['往来主体'], roles: ['供应商'], groupIds: [] },
    ],
    products: [
      { id: 'prod-1', code: 'FP-1', officialName: '紫维艺起酥油', aliasName: '紫维艺', specification: '16 kg/箱', packageUnit: '箱', unitWeightKg: 16, requiresContract: true },
    ],
    locations: [
      {
        id: 'wh-from-1',
        code: 'FL-1',
        name: '星双耀上海洋山港大仓',
        region: '上海',
        address: '洋山港',
        locationKind: 'xsy_port_warehouse',
        entityIds: [],
        groupIds: [],
        receiverName: '',
        receiverPhone: '',
        receiverAddress: '',
      },
      {
        id: 'wh-to-1',
        code: 'FL-2',
        name: '正新集团温州DC总仓',
        region: '温州',
        address: '温州市瓯海区正新园区',
        locationKind: 'external_other',
        entityIds: ['cust-1'],
        groupIds: ['g-1'],
        receiverName: '林主管',
        receiverPhone: '15857726012',
        receiverAddress: '温州市瓯海区正新园区 3 号月台',
      },
    ],
    shipFromWarehouses: [
      {
        id: 'wh-from-1',
        code: 'FL-1',
        name: '星双耀上海洋山港大仓',
        region: '上海',
        address: '洋山港',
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
        id: 'wh-to-1',
        code: 'FL-2',
        name: '正新集团温州DC总仓',
        region: '温州',
        address: '温州市瓯海区正新园区',
        locationKind: 'external_other',
        entityIds: ['cust-1'],
        groupIds: ['g-1'],
        receiverName: '林主管',
        receiverPhone: '15857726012',
        receiverAddress: '温州市瓯海区正新园区 3 号月台',
      },
    ],
  },
  preferences: {
    authUserId: 'u-ops-1',
    username: 'ops',
    displayName: '李子钊',
    role: 'dispatcher',
    phone: '13800001111',
    customerGroupIds: ['g-1'],
    defaultCustomerGroupId: 'g-1',
    customerHeaderDefaults: {},
    favoriteWarehouseIds: [],
    updatedAt: '2026-12-01T00:00:00Z',
  },
  personalSignatures: [],
  signingPresets: [],
  pendingAttributionCount: 0,
}

const mockContracts: PactaContractSummary[] = [
  {
    contractId: 'c-buy-1',
    code: 'FC-000014',
    title: '采购合同2026112003',
    contractKind: 'purchase',
    documentNature: 'formal',
    status: 'active',
    customerGroupId: 'g-1',
    customerGroupName: '正新集团',
    parentContractId: null,
    effectiveDate: '2026-11-20',
    expiryDate: '2026-12-31',
    ownEntityIds: ['own-1'],
    ownEntityNames: ['恒伟实创'],
    counterpartyEntityIds: ['sup-1'],
    counterpartyEntityNames: ['星双耀食品供应链有限公司'],
    dealId: 'deal-1',
    dealCode: 'D-001',
    dealName: '正新-起酥油',
    productProgress: [
      {
        quotaId: 'q-buy-1',
        productId: 'prod-1',
        productCode: 'FP-1',
        productName: '紫维艺起酥油',
        productSpec: '16 kg/箱',
        packageUnit: '箱',
        unitWeightKg: 16,
        agreedQuantity: 62500,
        agreedUnit: '箱',
        agreedQtyTon: 1000,
        isFrameworkUnlimited: false,
        quotaDeductionBasis: 'auto_direction',
        orderedPendingPickupBoxQty: 0,
        orderedPendingPickupTon: 0,
        pickedUpInTransitBoxQty: 0,
        pickedUpInTransitTon: 0,
        inTransitPendingBoxQty: 0,
        inTransitPendingTon: 0,
        actualPickedUpBoxQty: 6250,
        actualPickedUpTon: 100,
        receivedBoxQty: 6250,
        receivedTon: 100,
        closedVarianceBoxQty: 0,
        closedVarianceTon: 0,
        remainingAvailableQty: 56250,
        remainingAvailableTon: 900,
      },
    ],
    orders: [],
    summary: { totalOrderLines: 1, pendingPickupLines: 0, pickedUpInTransitLines: 0, receivedLines: 1 },
  },
  {
    contractId: 'c-sale-1',
    code: 'FC-000018',
    title: '正新起酥油报价单148-20261120',
    contractKind: 'sale',
    documentNature: 'formal',
    status: 'active',
    customerGroupId: 'g-1',
    customerGroupName: '正新集团',
    parentContractId: null,
    effectiveDate: '2026-11-20',
    expiryDate: '2026-12-31',
    ownEntityIds: ['own-1'],
    ownEntityNames: ['恒伟实创'],
    counterpartyEntityIds: ['cust-1'],
    counterpartyEntityNames: ['上海正新食品集团有限公司'],
    dealId: 'deal-1',
    dealCode: 'D-001',
    dealName: '正新-起酥油',
    productProgress: [
      {
        quotaId: 'q-sale-1',
        productId: 'prod-1',
        productCode: 'FP-1',
        productName: '紫维艺起酥油',
        productSpec: '16 kg/箱',
        packageUnit: '箱',
        unitWeightKg: 16,
        agreedQuantity: 50000,
        agreedUnit: '箱',
        agreedQtyTon: 800,
        isFrameworkUnlimited: false,
        quotaDeductionBasis: 'auto_direction',
        orderedPendingPickupBoxQty: 0,
        orderedPendingPickupTon: 0,
        pickedUpInTransitBoxQty: 0,
        pickedUpInTransitTon: 0,
        inTransitPendingBoxQty: 0,
        inTransitPendingTon: 0,
        actualPickedUpBoxQty: 12500,
        actualPickedUpTon: 200,
        receivedBoxQty: 12500,
        receivedTon: 200,
        closedVarianceBoxQty: 0,
        closedVarianceTon: 0,
        remainingAvailableQty: 37500,
        remainingAvailableTon: 600,
      },
    ],
    orders: [],
    summary: { totalOrderLines: 1, pendingPickupLines: 0, pickedUpInTransitLines: 0, receivedLines: 1 },
  },
  {
    contractId: 'c-sale-unlimited',
    code: 'FC-000099',
    title: '正新年度框架不限量合同',
    contractKind: 'sale',
    documentNature: 'formal',
    status: 'active',
    customerGroupId: 'g-1',
    customerGroupName: '正新集团',
    parentContractId: null,
    effectiveDate: '2026-01-01',
    expiryDate: '2026-12-31',
    ownEntityIds: ['own-1'],
    ownEntityNames: ['恒伟实创'],
    counterpartyEntityIds: ['cust-1'],
    counterpartyEntityNames: ['上海正新食品集团有限公司'],
    dealId: 'deal-1',
    dealCode: 'D-001',
    dealName: '正新-起酥油',
    productProgress: [
      {
        quotaId: 'q-sale-unlimited',
        productId: 'prod-1',
        productCode: 'FP-1',
        productName: '紫维艺起酥油',
        productSpec: '16 kg/箱',
        packageUnit: '箱',
        unitWeightKg: 16,
        agreedQuantity: null,
        agreedUnit: '箱',
        agreedQtyTon: null,
        isFrameworkUnlimited: true,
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
        remainingAvailableQty: null,
        remainingAvailableTon: null,
      },
    ],
    orders: [],
    summary: { totalOrderLines: 0, pendingPickupLines: 0, pickedUpInTransitLines: 0, receivedLines: 0 },
  },
]

describe('PactaDraftWorkbenchPage V2', () => {
  beforeEach(() => {
    clearPactaListCaches()
    window.localStorage?.clear?.()
    window.sessionStorage?.clear?.()
    listContractsMock.mockResolvedValue({ contracts: mockContracts })
    previewSplitMock.mockResolvedValue({ preview: null })
    createOrderMock.mockResolvedValue({
      dispatchBatchId: 'b-1',
      batchCode: 'PD-000101',
      batch: {
        id: 'b-1',
        code: 'PD-000101',
        vehicles: [],
        lines: [],
        documents: [],
      },
    })
  })

  afterEach(() => {
    cleanup()
    window.localStorage?.clear?.()
    window.sessionStorage?.clear?.()
    vi.clearAllMocks()
  })

  it('supports coupled ton<->box sync, 24px dual-step quota bar, honest unlimited display, and keeps strictly one primary CTA', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-1', purchaseContractId: 'c-buy-1', nonce: 1 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    expect(await screen.findByText('粘贴识别')).toBeInTheDocument()
    // Strictly one primary button on the main page (制单导出)
    expect(container.querySelectorAll('.primary-button')).toHaveLength(1)
    expect(screen.getByRole('button', { name: '制单导出' })).toHaveClass('primary-button')
    // Default layout is 单屏宽表: split preview pane is not mounted
    expect(screen.queryByLabelText('单据实时纸面预览')).not.toBeInTheDocument()

    // Type boxes -> updates tons & quota bars
    const boxInput = screen.getByLabelText('发运箱数')
    const tonInput = screen.getByLabelText('发运吨数')
    await user.type(boxInput, '1100')
    expect(tonInput).toHaveValue('17.6')
    expect(screen.getByText('整箱无尾差')).toBeInTheDocument()
    expect(screen.getByText(/已提 100 \+ 本单 17\.6 \/ 1,000 吨/)).toBeInTheDocument()
    expect(screen.getByText(/扣后余 882\.4 吨/)).toBeInTheDocument()
    expect(screen.getByText(/已发 200 \+ 本单 17\.6 \/ 800 吨/)).toBeInTheDocument()

    // Type tons -> updates boxes bidirectionally
    await user.clear(tonInput)
    await user.type(tonInput, '24')
    expect(boxInput).toHaveValue('1500')
    expect(screen.getByText('整箱无尾差')).toBeInTheDocument()

    // Non-whole box tonnage displays honest warning
    await user.clear(tonInput)
    await user.type(tonInput, '17.5')
    expect(screen.getByText(/非整箱/)).toBeInTheDocument()

    // Switch sale contract to unlimited framework -> shows honest — without fake 0%
    await user.click(screen.getByRole('combobox', { name: '下游销售合同' }))
    await user.click(await screen.findByRole('option', { name: /正新年度框架不限量合同/ }))
    expect(screen.getByText('框架不限量合同（按实履约）')).toBeInTheDocument()
    expect(screen.queryByText('0%')).not.toBeInTheDocument()
  })

  it('opens on-demand A4 PDF preview modal and toggles split PDF preview with localStorage persistence', async () => {
    const user = userEvent.setup()
    render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-1', purchaseContractId: 'c-buy-1', nonce: 2 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    expect(await screen.findByText('单据 PDF 预览')).toBeInTheDocument()
    // Click pickup PDF entry -> opens wide A4 modal
    await user.click(screen.getByRole('button', { name: /提货委托书\.pdf/ }))
    const dialog = await screen.findByRole('dialog', { name: '单据 PDF 预览' })
    expect(dialog.querySelector('[data-export-sheet="pickup"]')).toBeInTheDocument()

    // Switch to delivery sheet inside modal
    await user.click(screen.getByRole('button', { name: '客户送货单' }))
    expect(dialog.querySelector('[data-export-sheet="delivery"]')).toBeInTheDocument()

    // Close modal
    await user.click(screen.getByRole('button', { name: '返回表单' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '单据 PDF 预览' })).not.toBeInTheDocument()
    })

    // Switch to 并排 PDF 预览 -> mounts side-by-side live preview & persists preference
    await user.click(screen.getByRole('button', { name: '并排 PDF 预览' }))
    expect(await screen.findByLabelText('单据实时纸面预览')).toBeInTheDocument()
    expect(window.localStorage.getItem('pacta:draft-workbench:preview-layout')).toBe('split')
  })

  it('switches fulfillment modes non-destructively and submits stockpile businessType without losing saleContract state', async () => {
    const user = userEvent.setup()
    render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-1', purchaseContractId: 'c-buy-1', nonce: 3 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    const boxInput = await screen.findByLabelText('发运箱数')
    await user.type(boxInput, '500')

    // Switch to 提货入备库仓 -> hides downstream sale contract selector and shows stockpile note
    await user.click(screen.getByRole('button', { name: '提货入备库仓' }))
    expect(screen.getByText(/提货入我方备货与公共采购池/)).toBeInTheDocument()
    expect(boxInput).toHaveValue('500')

    // Save pending order in stockpile mode -> sends businessType: stockpile with only purchase allocation
    await user.click(screen.getByRole('button', { name: '保存待排车订单' }))
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(1))
    const payload = createOrderMock.mock.calls[0]![0] as Record<string, unknown>
    expect(payload.businessType).toBe('stockpile')
    const lines = payload.lines as Array<{ allocations: Array<{ contractDirection: string }> }>
    expect(lines[0]!.allocations).toHaveLength(1)
    expect(lines[0]!.allocations[0]!.contractDirection).toBe('purchase')

    // Switch back to 采销同车直发 -> original saleContract & quantity are preserved!
    await user.click(screen.getByRole('button', { name: '采销同车直发' }))
    expect(screen.getByText('FC-000018')).toBeInTheDocument()
    expect(boxInput).toHaveValue('500')
  })

  it('supports paste recognition and carrier expand/clear', async () => {
    const user = userEvent.setup()
    render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-1', purchaseContractId: 'c-buy-1', nonce: 4 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    const rawBox = await screen.findByLabelText('原文识别')
    await user.type(rawBox, '车号：豫J27921\n司机姓名：赵德柱\n电话：13603937715\n装运数量：1100箱')
    await user.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByLabelText('车牌号')).toHaveValue('豫J27921')
    expect(screen.getByLabelText('司机姓名')).toHaveValue('赵德柱')
    expect(screen.getByLabelText('发运箱数')).toHaveValue('1100')

    // Clear vehicle
    await user.click(screen.getByRole('button', { name: '清空车号' }))
    expect(screen.getByLabelText('车牌号')).toHaveValue('')
    expect(screen.getByText(/未填车号（可先保存待排车订单锁定合同额度）/)).toBeInTheDocument()

    // Collapse carrier detail inputs
    await user.click(screen.getByRole('button', { name: '收起明细' }))
    expect(screen.queryByLabelText('车牌号')).not.toBeInTheDocument()
  })
})
