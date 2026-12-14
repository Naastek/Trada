import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PactaDraftWorkbenchPage } from './PactaDraftWorkbenchPage'
import { RAW_INPUT_TEMPLATES } from '../../../../integrations/logisticsDraftWorkbench'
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
        id: 'wh-from-2',
        code: 'FL-3',
        name: '星双耀天津港保税仓',
        region: '天津',
        address: '天津港',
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
      {
        id: 'wh-to-2',
        code: 'FL-4',
        name: '正新集团杭州萧山分仓',
        region: '杭州',
        address: '杭州市萧山区物流园',
        locationKind: 'external_other',
        entityIds: ['cust-1'],
        groupIds: ['g-1'],
        receiverName: '陈主管',
        receiverPhone: '13957112233',
        receiverAddress: '杭州市萧山区物流园 2 号仓',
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
        entityIds: ['sup-1'],
        groupIds: [],
        receiverName: '',
        receiverPhone: '',
        receiverAddress: '',
      },
      {
        id: 'wh-from-2',
        code: 'FL-3',
        name: '星双耀天津港保税仓',
        region: '天津',
        address: '天津港',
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
      {
        id: 'wh-to-2',
        code: 'FL-4',
        name: '正新集团杭州萧山分仓',
        region: '杭州',
        address: '杭州市萧山区物流园',
        locationKind: 'external_other',
        entityIds: ['cust-1'],
        groupIds: ['g-1'],
        receiverName: '陈主管',
        receiverPhone: '13957112233',
        receiverAddress: '杭州市萧山区物流园 2 号仓',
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
    favoriteWarehouseIds: ['wh-to-1'],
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
    contractId: 'c-buy-other',
    code: 'FC-000022',
    title: '采购合同2026120108',
    contractKind: 'purchase',
    documentNature: 'formal',
    status: 'active',
    customerGroupId: 'g-2',
    customerGroupName: '其他集团',
    parentContractId: null,
    effectiveDate: '2026-12-01',
    expiryDate: '2026-12-31',
    ownEntityIds: ['own-1'],
    ownEntityNames: ['恒伟实创'],
    counterpartyEntityIds: ['sup-1'],
    counterpartyEntityNames: ['星双耀食品供应链有限公司'],
    dealId: 'deal-other',
    dealCode: 'D-009',
    dealName: '通用采购池',
    productProgress: [
      {
        quotaId: 'q-buy-2',
        productId: 'prod-1',
        productCode: 'FP-1',
        productName: '紫维艺起酥油',
        productSpec: '16 kg/箱',
        packageUnit: '箱',
        unitWeightKg: 16,
        agreedQuantity: 31250,
        agreedUnit: '箱',
        agreedQtyTon: 500,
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
        remainingAvailableQty: 31250,
        remainingAvailableTon: 500,
      },
    ],
    orders: [],
    summary: { totalOrderLines: 0, pendingPickupLines: 0, pickedUpInTransitLines: 0, receivedLines: 0 },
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
    dealId: 'deal-other',
    dealCode: 'D-009',
    dealName: '年度框架',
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

describe('PactaDraftWorkbenchPage V3', () => {
  beforeEach(() => {
    clearPactaListCaches()
    if (!window.localStorage || typeof window.localStorage.getItem !== 'function') {
      const store = new Map<string, string>()
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, val: string) => {
            store.set(key, String(val))
          },
          removeItem: (key: string) => {
            store.delete(key)
          },
          clear: () => {
            store.clear()
          },
        },
      })
    }
    window.localStorage.clear()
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

  it('renders slim idle paste strip, clean grouped contracts without star glyphs, two-tier quota meter, coupled ton<->box sync, and strictly one primary CTA', async () => {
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

    // Idle paste strip is slim: no empty textarea mounted by default
    expect(await screen.findByText('粘贴微信派车信息自动填单')).toBeInTheDocument()
    expect(screen.queryByLabelText('原文识别')).not.toBeInTheDocument()

    // Strictly one primary button on the main page (制单并导出)
    expect(container.querySelectorAll('.primary-button')).toHaveLength(1)
    expect(screen.getByRole('button', { name: '制单并导出' })).toHaveClass('primary-button')
    // No redundant 3rd PDF preview corner card
    expect(screen.queryByText('提货委托书.pdf')).not.toBeInTheDocument()
    // Default layout is 单屏宽表: split preview pane is not mounted
    expect(screen.queryByLabelText('单据实时纸面预览')).not.toBeInTheDocument()

    // Warehouse candidate chips filter out already-selected warehouse (zero self-duplication)
    await waitFor(() => {
      expect(screen.getByLabelText('提货仓库')).toHaveValue('星双耀上海洋山港大仓')
    })
    const pickupCandidates = screen.getByRole('group', { name: '常用提货仓' })
    expect(within(pickupCandidates).queryByRole('button', { name: '星双耀上海洋山港大仓' })).not.toBeInTheDocument()
    expect(within(pickupCandidates).getByRole('button', { name: '星双耀天津港保税仓' })).toBeInTheDocument()

    // Type boxes -> updates tons & separated two-tier quota meter
    const boxInput = screen.getByLabelText('发运箱数')
    const tonInput = screen.getByLabelText('发运吨数')
    await user.type(boxInput, '1100')
    expect(tonInput).toHaveValue('17.6')
    expect(screen.getByText(/已提 100 吨/)).toBeInTheDocument()
    expect(screen.getAllByText(/本单 \+17\.6 吨/).length).toBe(2)
    expect(screen.getByText(/扣后余 882\.4 \/ 1,000 吨/)).toBeInTheDocument()
    expect(screen.getByText(/已发 200 吨/)).toBeInTheDocument()
    // Whole box does not shout green checkmark copy
    expect(screen.queryByText('整箱无尾差')).not.toBeInTheDocument()

    // Type tons -> updates boxes bidirectionally & non-whole shows honest warning
    await user.clear(tonInput)
    await user.type(tonInput, '24')
    expect(boxInput).toHaveValue('1500')

    await user.clear(tonInput)
    await user.type(tonInput, '17.5')
    expect(screen.getByText(/非整箱/)).toBeInTheDocument()

    // Open contract dropdown: grouped into 同业务归组合同 / 其他可执行合同, zero ★, zero truncated box remaining
    await user.click(screen.getByRole('combobox', { name: '下游销售合同' }))
    expect(await screen.findByRole('group', { name: '同业务归组合同' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '其他可执行合同' })).toBeInTheDocument()
    const options = screen.getAllByRole('option')
    for (const option of options) {
      expect(option.textContent).not.toContain('★')
      expect(option.textContent).not.toMatch(/余\s*\d/)
    }

    // Switch sale contract to unlimited framework -> shows honest — without fake 0%
    await user.click(screen.getByRole('option', { name: /正新年度框架不限量合同/ }))
    expect(screen.getByText('框架不限量合同（按实履约）')).toBeInTheDocument()
    expect(screen.queryByText('0%')).not.toBeInTheDocument()
  })

  it('transitions paste bar through idle -> editing -> applied auto-collapse and supports global paste without repeating carrier summary in edit mode', async () => {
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

    // idle -> editing via one-click 单车粘贴
    await user.click(await screen.findByRole('button', { name: '单车粘贴' }))
    const rawBox = screen.getByLabelText('原文识别')
    await user.type(rawBox, '车号：豫J27921\n车型：17.5米挂车\n司机姓名：赵德柱\n电话：13603937715\n装运数量：1100箱')
    await user.click(screen.getByRole('button', { name: '填入表单' }))

    // editing -> applied (auto-collapses textarea and shows calm receipt bar)
    expect(screen.queryByLabelText('原文识别')).not.toBeInTheDocument()
    expect(screen.getByText(/已从粘贴文本填入/)).toBeInTheDocument()
    expect(screen.getByText(/豫J27921 · 17\.6 吨/)).toBeInTheDocument()
    expect(screen.getByLabelText('发运箱数')).toHaveValue('1100')

    // Complete vehicle collapses to single-line summary bar (no 6 inputs shown)
    expect(screen.queryByLabelText('车牌号')).not.toBeInTheDocument()
    expect(screen.getByText('豫J27921')).toBeInTheDocument()
    expect(screen.getByText(/136-0393-7715/)).toBeInTheDocument()

    // Click 编辑 inside 承运派车 -> opens labeled inputs ONLY, never repeats the summary sentence above them
    const carrierCard = screen.getByRole('region', { name: '承运派车' })
    await user.click(within(carrierCard).getByRole('button', { name: '编辑' }))
    expect(screen.getByLabelText('车牌号')).toHaveValue('豫J27921')
    expect(screen.getByLabelText('司机姓名')).toHaveValue('赵德柱')
    expect(within(carrierCard).queryByText(/136-0393-7715/)).not.toBeInTheDocument()

    // 查看原文 -> returns to editing with original text preserved; 清空重填 -> back to idle
    const pasteRegion = screen.getByRole('region', { name: '粘贴识别' })
    await user.click(within(pasteRegion).getByRole('button', { name: '查看原文' }))
    expect(screen.getByLabelText('原文识别')).toBeInTheDocument()
    await user.click(within(pasteRegion).getByRole('button', { name: '收起' }))
    await user.click(within(pasteRegion).getByRole('button', { name: '清空重填' }))
    expect(screen.getByText('粘贴微信派车信息自动填单')).toBeInTheDocument()

    // Global paste event when idle directly recognizes and collapses to applied
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: { getData: () => '车号：沪B88990\n司机姓名：王师傅\n装运数量：1500箱' },
    })
    fireEvent(window, pasteEvent)
    expect(await screen.findByText(/已从粘贴文本填入/)).toBeInTheDocument()
    expect(screen.getByLabelText('发运箱数')).toHaveValue('1500')
  })

  it('switches dispatchMode between 立即派车 and 暂不排车（先锁量）, hiding vehicle inputs and promoting 保存待排车订单 to sole primary CTA', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-1', purchaseContractId: 'c-buy-1', nonce: 3 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    expect(await screen.findByLabelText('车牌号')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '制单并导出' })).toHaveClass('primary-button')

    // Switch to 暂不排车（先锁量）
    await user.click(screen.getByRole('button', { name: '暂不排车（先锁量）' }))
    expect(screen.queryByLabelText('车牌号')).not.toBeInTheDocument()
    expect(screen.getByText('暂未指派车辆，保存后进入订单管理「待排车」队列')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '制单并导出' })).not.toBeInTheDocument()
    expect(container.querySelectorAll('.primary-button')).toHaveLength(1)
    expect(screen.getByRole('button', { name: '保存待排车订单' })).toHaveClass('primary-button')

    // Switch back to 立即派车 -> restores labeled inputs and primary 制单并导出
    await user.click(screen.getByRole('button', { name: '立即派车' }))
    expect(screen.getByLabelText('车牌号')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '制单并导出' })).toHaveClass('primary-button')
  })

  it('opens on-demand A4 PDF preview modal from dock and toggles split PDF preview with localStorage persistence', async () => {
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

    await user.click(await screen.findByRole('button', { name: '预览单据 (2)' }))
    const dialog = await screen.findByRole('dialog', { name: '单据 PDF 预览' })
    expect(dialog.querySelector('[data-export-sheet="pickup"]')).toBeInTheDocument()

    // Switch to delivery sheet inside modal
    await user.click(screen.getByRole('button', { name: '客户送货单' }))
    expect(dialog.querySelector('[data-export-sheet="delivery"]')).toBeInTheDocument()

    // One-click switch to split preview right from modal
    await user.click(screen.getByRole('button', { name: '切至并排预览' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '单据 PDF 预览' })).not.toBeInTheDocument()
    })
    expect(await screen.findByLabelText('单据实时纸面预览')).toBeInTheDocument()
    expect(window.localStorage.getItem('pacta:draft-workbench:preview-layout')).toBe('split')
  })

  it('switches fulfillment modes non-destructively, updates document count accurately, and submits stockpile businessType without losing saleContract state', async () => {
    const user = userEvent.setup()
    render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-1', purchaseContractId: 'c-buy-1', nonce: 5 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    const boxInput = await screen.findByLabelText('发运箱数')
    await user.type(boxInput, '500')
    expect(screen.getByRole('button', { name: '预览单据 (2)' })).toBeInTheDocument()

    // Switch to 提货入备库仓 -> hides downstream sale contract selector and updates expected doc count to 1
    await user.click(screen.getByRole('button', { name: '提货入备库仓' }))
    expect(screen.getByText(/提货入我方备货与公共采购池/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '预览单据 (1)' })).toBeInTheDocument()
    expect(boxInput).toHaveValue('500')

    // Save pending order in stockpile mode -> sends businessType: stockpile with only purchase allocation
    await user.click(screen.getByRole('button', { name: '存为待排车' }))
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(1))
    const payload = createOrderMock.mock.calls[0]![0] as Record<string, unknown>
    expect(payload.businessType).toBe('stockpile')
    const lines = payload.lines as Array<{ allocations: Array<{ contractDirection: string }> }>
    expect(lines[0]!.allocations).toHaveLength(1)
    expect(lines[0]!.allocations[0]!.contractDirection).toBe('purchase')

    // Switch back to 采销同车直发 -> original saleContract & quantity are preserved!
    await user.click(screen.getByRole('button', { name: '采销同车直发' }))
    expect(screen.getByText('FC-000018')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '预览单据 (2)' })).toBeInTheDocument()
    expect(boxInput).toHaveValue('500')
  })

  it('uses inline arrival date offset chips without legacy offset numeric stepper', async () => {
    const user = userEvent.setup()
    render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-1', purchaseContractId: 'c-buy-1', nonce: 6 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    expect(await screen.findByRole('group', { name: '快捷到货天数' })).toBeInTheDocument()
    expect(screen.queryByText('到货偏移天数')).not.toBeInTheDocument()

    const pickupDateInput = screen.getByLabelText('提货日期') as HTMLInputElement
    const arrivalDateInput = screen.getByLabelText('到货日期') as HTMLInputElement
    fireEvent.change(pickupDateInput, { target: { value: '2026-12-10' } })
    await user.click(screen.getByRole('button', { name: '+2天' }))
    expect(arrivalDateInput.value).toBe('2026-12-12')

    // Changing pickup date preserves the +2天 offset
    fireEvent.change(pickupDateInput, { target: { value: '2026-12-15' } })
    expect(arrivalDateInput.value).toBe('2026-12-17')
  })

  it('copies raw single-vehicle template with one click from slim idle paste bar and shows calm inline feedback without CopyButton box chrome', async () => {
    const user = userEvent.setup()
    const writeTextMock = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    })

    const { container } = render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-1', purchaseContractId: 'c-buy-1', nonce: 7 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    const copyBtn = await screen.findByRole('button', { name: '复制模板' })
    expect(container.querySelector('.trada-copy-button')).not.toBeInTheDocument()
    expect(copyBtn.querySelector('svg')).not.toBeInTheDocument()

    await user.click(copyBtn)
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledTimes(1)
    })
    expect(writeTextMock).toHaveBeenCalledWith(RAW_INPUT_TEMPLATES.single)
    expect(await screen.findByRole('button', { name: '已复制模板' })).toBeInTheDocument()
  })

  it('opens split multi-vehicle paste slots directly from idle 多车粘贴 and recognizes two-truck global paste without explicit 第1车 prefix', async () => {
    const user = userEvent.setup()
    render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-1', purchaseContractId: 'c-buy-1', nonce: 8 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    // One-click 多车粘贴 opens multi-vehicle slots immediately
    await user.click(await screen.findByRole('button', { name: '多车粘贴' }))
    const truck1Box = screen.getByLabelText('第1车原文识别')
    const truck2Box = screen.getByLabelText('第2车原文识别')
    await user.type(truck1Box, '车号：豫J27921\n司机姓名：赵德柱\n装运数量：1100箱')
    await user.type(truck2Box, '车号：沪B88990\n司机姓名：王师傅\n装运数量：1500箱')
    await user.click(screen.getByRole('button', { name: '填入表单' }))

    expect(await screen.findByText('承运派车（共 2 车）')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车车号')).toHaveValue('豫J27921')
    expect(screen.getByLabelText('第2车车号')).toHaveValue('沪B88990')
    expect(screen.getByText('41.6 吨')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '预览单据 (3)' })).toBeInTheDocument()

    // Reset back to idle and verify global Cmd+V with two raw 车号： blocks auto-splits into 2 trucks
    const pasteRegion = screen.getByRole('region', { name: '粘贴识别' })
    await user.click(within(pasteRegion).getByRole('button', { name: '清空重填' }))
    const multiPasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(multiPasteEvent, 'clipboardData', {
      value: {
        getData: () =>
          '车号：京A11111\n司机姓名：张师傅\n装运数量：1000箱\n\n车号：津B22222\n司机姓名：李师傅\n装运数量：1000箱',
      },
    })
    fireEvent(window, multiPasteEvent)

    expect(await screen.findByText('承运派车（共 2 车）')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车车号')).toHaveValue('京A11111')
    expect(screen.getByLabelText('第2车车号')).toHaveValue('津B22222')
    expect(screen.getByText('32 吨')).toBeInTheDocument()
  })

  it('supports manual + 添加车辆 in 承运派车 card, syncs total tonnage and split delivery docs, caps at 5 trucks, and returns cleanly to single view when reduced to 1 truck', async () => {
    const user = userEvent.setup()
    render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-1', purchaseContractId: 'c-buy-1', nonce: 9 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    // Fill 1st vehicle in single mode
    await user.type(await screen.findByLabelText('发运箱数'), '1100')
    await user.type(screen.getByLabelText('车牌号'), '豫J27921')
    await user.type(screen.getByLabelText('司机姓名'), '赵德柱')
    expect(screen.getByRole('button', { name: '预览单据 (2)' })).toBeInTheDocument()

    // Click + 添加车辆 from 承运派车 header
    const carrierCard = screen.getByRole('region', { name: '承运派车' })
    await user.click(within(carrierCard).getByRole('button', { name: '+ 添加车辆' }))

    expect(screen.getByText('承运派车（共 2 车）')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车车号')).toHaveValue('豫J27921')
    expect(screen.getByLabelText('第1车司机')).toHaveValue('赵德柱')
    expect(screen.getByLabelText('第1车货物1提货件数')).toHaveValue('1100')

    // Fill 2nd vehicle & verify bidirectional ton/box calculation, combined tonnage, and document count (1 pickup + 2 delivery = 3)
    await user.type(screen.getByLabelText('第2车车号'), '沪B88990')
    await user.type(screen.getByLabelText('第2车司机'), '王师傅')
    await user.type(screen.getByLabelText('第2车货物1提货件数'), '1500')
    expect(screen.getByLabelText('第2车货物1提货吨数')).toHaveValue('24')
    expect(screen.getByText('41.6 吨')).toBeInTheDocument()
    expect(screen.getByText(/客户送货单 ×2/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '预览单据 (3)' })).toBeInTheDocument()

    // Add up to max 5 trucks -> button becomes disabled with cap notice
    await user.click(within(carrierCard).getByRole('button', { name: '+ 添加车辆' }))
    await user.click(within(carrierCard).getByRole('button', { name: '+ 添加车辆' }))
    await user.click(within(carrierCard).getByRole('button', { name: '+ 添加车辆' }))
    expect(screen.getByText('承运派车（共 5 车）')).toBeInTheDocument()
    const cappedBtn = within(carrierCard).getByRole('button', { name: '已达 5 车上限' })
    expect(cappedBtn).toBeDisabled()

    // Remove down to 1 truck -> smoothly returns to single-vehicle view preserving remaining truck info
    await user.click(within(carrierCard).getByRole('button', { name: '删除第5车' }))
    await user.click(within(carrierCard).getByRole('button', { name: '删除第4车' }))
    await user.click(within(carrierCard).getByRole('button', { name: '删除第3车' }))
    await user.click(within(carrierCard).getByRole('button', { name: '删除第2车' }))
    expect(screen.queryByText(/承运派车（共/)).not.toBeInTheDocument()
    expect(screen.getByLabelText('车牌号')).toHaveValue('豫J27921')
    expect(screen.getByLabelText('发运箱数')).toHaveValue('1100')
    expect(screen.getByRole('button', { name: '预览单据 (2)' })).toBeInTheDocument()
  })
})
