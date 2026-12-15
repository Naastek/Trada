import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PactaDraftWorkbenchPage } from './PactaDraftWorkbenchPage'
import { DocumentPreview, type PreviewFieldValues } from '../../../../integrations/logisticsDocumentPreview'
import { resolveDocument } from '@trada/formdesk-domain/documentResolver'
import { createBlankDraftValues } from '@trada/formdesk-domain/draftModel'
import { buildDocumentBootstrapFromPacta } from '../draftLaunch'
import { RAW_INPUT_TEMPLATES } from '../../../../integrations/logisticsDraftWorkbench'
import { clearPactaListCaches } from '../dataCache'
import type { PactaBootstrapResponse, PactaContractSummary } from '../types'

const { listContractsMock, createOrderMock, previewSplitMock, exportDocumentPdfMock } = vi.hoisted(() => ({
  listContractsMock: vi.fn(),
  createOrderMock: vi.fn(),
  previewSplitMock: vi.fn(),
  exportDocumentPdfMock: vi.fn(),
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
      exportDocumentPdf: exportDocumentPdfMock,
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
    groups: [
      { id: 'g-1', code: 'FG-001', name: '正新集团' },
      { id: 'g-2', code: 'FG-002', name: '华莱士集团' },
    ],
    entities: [
      { id: 'own-1', code: 'FE-1', name: '恒伟实创（上海）有限公司', shortName: '恒伟实创', usage: ['我方主体'], roles: ['我方'], groupIds: [] },
      { id: 'own-2', code: 'FE-4', name: '安邦贸易（上海）有限公司', shortName: '安邦贸易', usage: ['我方主体'], roles: ['我方'], groupIds: [] },
      { id: 'sup-1', code: 'FE-2', name: '星双耀食品供应链有限公司', shortName: '星双耀', usage: ['往来主体'], roles: ['供应商'], groupIds: [] },
      { id: 'sup-2', code: 'FE-5', name: '益海嘉里（上海）有限公司', shortName: '益海嘉里', usage: ['往来主体'], roles: ['供应商'], groupIds: [] },
      { id: 'cust-1', code: 'FE-3', name: '上海正新食品集团有限公司', shortName: '上海正新', usage: ['往来主体'], roles: ['客户'], groupIds: ['g-1'] },
      { id: 'cust-2', code: 'FE-6', name: '华莱士供应链管理有限公司', shortName: '华莱士', usage: ['往来主体'], roles: ['客户'], groupIds: ['g-2'] },
    ],
    serviceCompanies: [
      { id: 'own-1', code: 'FE-1', name: '恒伟实创（上海）有限公司', shortName: '恒伟实创', usage: ['我方主体'], roles: ['我方'], groupIds: [] },
      { id: 'own-2', code: 'FE-4', name: '安邦贸易（上海）有限公司', shortName: '安邦贸易', usage: ['我方主体'], roles: ['我方'], groupIds: [] },
    ],
    customers: [
      { id: 'cust-1', code: 'FE-3', name: '上海正新食品集团有限公司', shortName: '上海正新', usage: ['往来主体'], roles: ['客户'], groupIds: ['g-1'] },
      { id: 'cust-2', code: 'FE-6', name: '华莱士供应链管理有限公司', shortName: '华莱士', usage: ['往来主体'], roles: ['客户'], groupIds: ['g-2'] },
    ],
    upstreamCompanies: [
      { id: 'sup-1', code: 'FE-2', name: '星双耀食品供应链有限公司', shortName: '星双耀', usage: ['往来主体'], roles: ['供应商'], groupIds: [] },
      { id: 'sup-2', code: 'FE-5', name: '益海嘉里（上海）有限公司', shortName: '益海嘉里', usage: ['往来主体'], roles: ['供应商'], groupIds: [] },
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
      {
        id: 'wh-from-3',
        code: 'FL-5',
        name: '益海嘉里张家港库',
        region: '张家港',
        address: '张家港保税港区',
        locationKind: 'supplier_factory',
        entityIds: ['sup-2'],
        groupIds: [],
        receiverName: '',
        receiverPhone: '',
        receiverAddress: '',
      },
      {
        id: 'wh-to-3',
        code: 'FL-6',
        name: '华莱士福州冷链仓',
        region: '福州',
        address: '福州市仓山区金山园区',
        locationKind: 'external_other',
        entityIds: ['cust-2'],
        groupIds: ['g-2'],
        receiverName: '吴经理',
        receiverPhone: '13705918899',
        receiverAddress: '福州市仓山区金山园区 8 号库',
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
      {
        id: 'wh-from-3',
        code: 'FL-5',
        name: '益海嘉里张家港库',
        region: '张家港',
        address: '张家港保税港区',
        locationKind: 'supplier_factory',
        entityIds: ['sup-2'],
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
      {
        id: 'wh-to-3',
        code: 'FL-6',
        name: '华莱士福州冷链仓',
        region: '福州',
        address: '福州市仓山区金山园区',
        locationKind: 'external_other',
        entityIds: ['cust-2'],
        groupIds: ['g-2'],
        receiverName: '吴经理',
        receiverPhone: '13705918899',
        receiverAddress: '福州市仓山区金山园区 8 号库',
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
    customerGroupName: '华莱士集团',
    parentContractId: null,
    effectiveDate: '2026-12-01',
    expiryDate: '2026-12-31',
    ownEntityIds: ['own-2'],
    ownEntityNames: ['安邦贸易'],
    counterpartyEntityIds: ['sup-2'],
    counterpartyEntityNames: ['益海嘉里（上海）有限公司'],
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
    contractId: 'c-sale-hls',
    code: 'FC-000031',
    title: '华莱士销售合同20261208',
    contractKind: 'sale',
    documentNature: 'formal',
    status: 'active',
    customerGroupId: 'g-2',
    customerGroupName: '华莱士集团',
    parentContractId: null,
    effectiveDate: '2026-12-08',
    expiryDate: '2026-12-31',
    ownEntityIds: ['own-2'],
    ownEntityNames: ['安邦贸易'],
    counterpartyEntityIds: ['cust-2'],
    counterpartyEntityNames: ['华莱士供应链管理有限公司'],
    dealId: 'deal-other',
    dealCode: 'D-009',
    dealName: '华莱士-起酥油',
    productProgress: [
      {
        quotaId: 'q-sale-hls',
        productId: 'prod-1',
        productCode: 'FP-1',
        productName: '紫维艺起酥油',
        productSpec: '16 kg/箱',
        packageUnit: '箱',
        unitWeightKg: 16,
        agreedQuantity: 25000,
        agreedUnit: '箱',
        agreedQtyTon: 400,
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
        remainingAvailableQty: 25000,
        remainingAvailableTon: 400,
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
    contractId: 'c-sale-tight',
    code: 'FC-000025',
    title: '正新偏紧销售合同20261205',
    contractKind: 'sale',
    documentNature: 'formal',
    status: 'active',
    customerGroupId: 'g-1',
    customerGroupName: '正新集团',
    parentContractId: null,
    effectiveDate: '2026-12-05',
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
        quotaId: 'q-sale-tight',
        productId: 'prod-1',
        productCode: 'FP-1',
        productName: '紫维艺起酥油',
        productSpec: '16 kg/箱',
        packageUnit: '箱',
        unitWeightKg: 16,
        agreedQuantity: 3750,
        agreedUnit: '箱',
        agreedQtyTon: 60,
        isFrameworkUnlimited: false,
        quotaDeductionBasis: 'auto_direction',
        orderedPendingPickupBoxQty: 0,
        orderedPendingPickupTon: 0,
        pickedUpInTransitBoxQty: 0,
        pickedUpInTransitTon: 0,
        inTransitPendingBoxQty: 0,
        inTransitPendingTon: 0,
        actualPickedUpBoxQty: 2500,
        actualPickedUpTon: 40,
        receivedBoxQty: 2500,
        receivedTon: 40,
        closedVarianceBoxQty: 0,
        closedVarianceTon: 0,
        remainingAvailableQty: 1250,
        remainingAvailableTon: 20,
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

describe('PactaDraftWorkbenchPage (FormDesk-style flat workbench)', () => {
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
        vehicles: [{ id: 'vg-1' }],
        lines: [],
        documents: [],
      },
    })
    exportDocumentPdfMock.mockResolvedValue({
      blob: new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
      filename: 'test.pdf',
    })
    if (!URL.createObjectURL) {
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:mock') })
    }
    if (!URL.revokeObjectURL) {
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
    }
  })

  afterEach(() => {
    cleanup()
    window.localStorage?.clear?.()
    window.sessionStorage?.clear?.()
    vi.clearAllMocks()
  })

  it('renders 3 flat FormDesk-style Panels without hidden folds or redundant subtitles, single-row embedded-text quota bars, and strictly one primary CTA', async () => {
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

    // 3 flat Panels directly rendered
    expect(await screen.findByRole('heading', { level: 2, name: '提货信息' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: '送货信息' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: '产品和运输' })).toBeInTheDocument()

    // 4 contract-locked dropdowns are completely removed; contract selectors directly display 合同编号 · 我方抬头 · 供应商/客户
    expect(screen.queryByRole('combobox', { name: '提货抬头' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '上游公司' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '送货抬头' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '客户' })).not.toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: '上游采购合同' })).toHaveTextContent(
        '采购合同2026112003 · 恒伟实创 · 星双耀',
      )
      expect(screen.getByRole('combobox', { name: '下游销售合同' })).toHaveTextContent(
        '正新起酥油报价单148-20261120 · 恒伟实创 · 上海正新',
      )
      expect(screen.getByLabelText('收货人')).toHaveValue('林主管')
    })
    expect(screen.getByLabelText('收货电话')).toHaveValue('15857726012')
    expect(screen.getByLabelText('收货地址')).toHaveValue('温州市瓯海区正新园区 3 号月台')
    expect(screen.getByLabelText('车牌号')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '更改' })).not.toBeInTheDocument()

    // Removed redundant subtitles, split-screen toggle, and pending-truck / lock-quota controls
    expect(screen.queryByText(/横版 A4 实时同步/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '并排 PDF 预览' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '单屏宽表' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '暂不排车（先锁量）' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '存为待排车' })).not.toBeInTheDocument()

    // Strictly one primary CTA on the main page (制单并导出)
    expect(container.querySelectorAll('.primary-button')).toHaveLength(1)
    expect(screen.getByRole('button', { name: '制单并导出' })).toHaveClass('primary-button')

    // Old floating warehouse quick chips are removed; replaced by unified tagged combobox
    await waitFor(() => {
      expect(screen.getByLabelText('提货仓库')).toHaveValue('星双耀上海洋山港大仓')
    })
    expect(screen.queryByRole('group', { name: '常用提货仓' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '常用收货仓' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '展开提货仓库候选项' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '展开收货仓库候选项' })).toBeInTheDocument()

    // Bidirectional ton <-> box sync updates embedded-text quota bars in real time
    const boxInput = screen.getByLabelText('发运箱数')
    const tonInput = screen.getByLabelText('发运吨数')
    await user.type(boxInput, '1100')
    expect(tonInput).toHaveValue('17.6')
    expect(screen.getByText(/已提 100/)).toBeInTheDocument()
    expect(screen.getAllByText(/本单 17\.6/).length).toBe(2)
    expect(screen.getByText(/扣后余 882\.4 \/ 1,000 吨/)).toBeInTheDocument()
    expect(screen.getByText(/已发 200/)).toBeInTheDocument()

    await user.clear(tonInput)
    await user.type(tonInput, '24')
    expect(boxInput).toHaveValue('1500')

    await user.clear(tonInput)
    await user.type(tonInput, '17.5')
    expect(screen.getByText(/非整箱/)).toBeInTheDocument()

    // Grouped contract dropdown without ★, truncated box remaining, or meaningless empty/optional button
    await user.click(screen.getByRole('combobox', { name: '下游销售合同' }))
    expect(await screen.findByRole('group', { name: '同业务归组合同' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '其他可执行合同' })).toBeInTheDocument()
    expect(screen.queryByText(/不扣减下游销售合同/)).not.toBeInTheDocument()
    expect(screen.queryByText(/暂不选择合同/)).not.toBeInTheDocument()
    for (const option of screen.getAllByRole('option')) {
      expect(option.textContent).not.toContain('★')
      expect(option.textContent).not.toMatch(/余\s*\d/)
      expect(option.textContent).toMatch(/·/)
    }

    // Framework unlimited contract shows honest 框架不限量 & — (never fake 0%)
    await user.click(screen.getByRole('option', { name: /正新年度框架不限量合同/ }))
    expect(screen.getByText('框架不限量')).toBeInTheDocument()
    expect(screen.getByText(/按实履约 · —/)).toBeInTheDocument()
    expect(screen.queryByText('0%')).not.toBeInTheDocument()
  })

  it('expands paste accordion on click/focus, prevents false collapse on internal button clicks, retains unparsed draft on blur with amber state, and recognizes text cleanly', async () => {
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

    const accordion = await screen.findByRole('region', { name: '自动识别' })
    expect(accordion).toHaveAttribute('data-open', 'false')
    expect(accordion).toHaveAttribute('data-state', 'idle')

    // Click top bar -> expands overlay accordion
    const bar = within(accordion).getByRole('button', { name: /自动识别/ })
    await user.click(bar)
    expect(accordion).toHaveAttribute('data-open', 'true')

    // Clicking internal buttons inside expanded sheet (mode switch / copy template) NEVER collapses accordion
    await user.click(within(accordion).getByRole('button', { name: '多车模式' }))
    expect(accordion).toHaveAttribute('data-open', 'true')
    expect(within(accordion).getByLabelText('第1车原文识别')).toBeInTheDocument()

    await user.click(within(accordion).getByRole('button', { name: '单车模式' }))
    expect(accordion).toHaveAttribute('data-open', 'true')

    const rawBox = within(accordion).getByLabelText('原文识别')
    await user.type(rawBox, '车号：豫J27921\n车型：17.5米挂车\n司机姓名：赵德柱\n电话：13603937715\n装运数量：1100箱')

    // Blur outside -> collapses WITHOUT clearing unparsed draft, turns bar into amber draft state
    fireEvent.pointerDown(document.body)
    await waitFor(() => {
      expect(accordion).toHaveAttribute('data-open', 'false')
    })
    expect(accordion).toHaveAttribute('data-state', 'draft')
    expect(within(accordion).getByText(/未识别草稿（已保留/)).toBeInTheDocument()
    expect(within(accordion).getByRole('button', { name: '识别填入' })).toBeInTheDocument()
    expect(within(accordion).getByRole('button', { name: '清空' })).toBeInTheDocument()

    // Click quick 识别填入 directly from collapsed amber draft bar -> fills form & transitions to applied
    await user.click(within(accordion).getByRole('button', { name: '识别填入' }))
    expect(accordion).toHaveAttribute('data-open', 'false')
    expect(accordion).toHaveAttribute('data-state', 'applied')
    expect(within(accordion).getByText(/已识别填入/)).toBeInTheDocument()
    expect(screen.getByLabelText('发运箱数')).toHaveValue('1100')
    expect(screen.getByLabelText('车牌号')).toHaveValue('豫J27921')
    expect(screen.getByLabelText('司机姓名')).toHaveValue('赵德柱')

    // Reopen and verify Escape closes (while IME isComposing does NOT close)
    await user.click(bar)
    expect(accordion).toHaveAttribute('data-open', 'true')
    fireEvent.keyDown(accordion, { key: 'Escape', isComposing: true })
    expect(accordion).toHaveAttribute('data-open', 'true')
    fireEvent.keyDown(accordion, { key: 'Escape', isComposing: false })
    expect(accordion).toHaveAttribute('data-open', 'false')

    // Clear resets back to idle, then global Cmd+V recognizes directly
    await user.click(within(accordion).getByRole('button', { name: '清空' }))
    expect(accordion).toHaveAttribute('data-state', 'idle')

    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: { getData: () => '车号：沪B88990\n司机姓名：王师傅\n装运数量：1500箱' },
    })
    fireEvent(window, pasteEvent)
    expect(await screen.findByText(/已识别填入/)).toBeInTheDocument()
    expect(screen.getByLabelText('发运箱数')).toHaveValue('1500')
    expect(screen.getByLabelText('车牌号')).toHaveValue('沪B88990')
  })

  it('triggers api.previewSplit with 180ms debounce when order exceeds contract quota and shows split hint in quota bar', async () => {
    const user = userEvent.setup()
    previewSplitMock.mockResolvedValue({
      preview: {
        primaryContractId: 'c-sale-tight',
        requestedBoxQty: 1500,
        primaryAvailableBoxQty: 1250,
        needsSplit: true,
        allocations: [
          { folioContractId: 'c-sale-tight', contractCode: 'FC-000025', contractTitle: '正新偏紧销售合同20261205', allocatedBoxQty: 1250, allocatedTon: 20, allocationMode: 'cross_contract_split', splitSequence: 0, allocationStatus: 'confirmed' },
          { folioContractId: 'c-sale-1', contractCode: 'FC-000018', contractTitle: '正新起酥油报价单148-20261120', allocatedBoxQty: 250, allocatedTon: 4, allocationMode: 'cross_contract_split', splitSequence: 1, allocationStatus: 'confirmed' },
        ],
        overflowPendingBoxQty: 0,
      },
    })

    render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-tight', purchaseContractId: 'c-buy-1', nonce: 3 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    const boxInput = await screen.findByLabelText('发运箱数')
    await user.type(boxInput, '1500')

    await waitFor(() => {
      expect(previewSplitMock).toHaveBeenCalledWith(
        expect.objectContaining({
          primaryContractId: 'c-sale-tight',
          productId: 'prod-1',
          requestedBoxQty: 1500,
        }),
      )
    })

    expect(await screen.findByText(/超 4 \/ 60 吨 · 顺延拆分/)).toBeInTheDocument()
    expect(screen.getByText(/自动顺延拆分至 2 份同组有效合同/)).toBeInTheDocument()
  })

  it('renders full-width live A4 preview directly below the form, supports top-rail scroll positioning, sheet filter tabs, and fullscreen modal zoom', async () => {
    const user = userEvent.setup()
    const scrollIntoViewMock = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoViewMock

    render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-1', purchaseContractId: 'c-buy-1', nonce: 4 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    const previewSection = await screen.findByRole('region', { name: '单据预览' })
    expect(previewSection.querySelector('[data-export-sheet="pickup"]')).toBeInTheDocument()
    expect(previewSection.querySelector('[data-export-sheet="delivery"]')).toBeInTheDocument()

    // Top-rail 单据预览 scrolls to preview section
    await user.click(screen.getByRole('button', { name: '单据预览' }))
    expect(scrollIntoViewMock).toHaveBeenCalled()

    // Filter preview to pickup only, then delivery only
    await user.click(within(previewSection).getByRole('button', { name: '提货委托书' }))
    expect(previewSection.querySelector('[data-export-sheet="pickup"]')).toBeInTheDocument()
    expect(previewSection.querySelector('[data-export-sheet="delivery"]')).not.toBeInTheDocument()

    await user.click(within(previewSection).getByRole('button', { name: '送货单' }))
    expect(previewSection.querySelector('[data-export-sheet="pickup"]')).not.toBeInTheDocument()
    expect(previewSection.querySelector('[data-export-sheet="delivery"]')).toBeInTheDocument()

    // Open fullscreen preview modal
    await user.click(within(previewSection).getByRole('button', { name: '弹窗放大' }))
    const dialog = await screen.findByRole('dialog', { name: '单据 A4 纸面预览' })
    expect(dialog.querySelector('[data-export-sheet="delivery"]')).toBeInTheDocument()
    expect(within(dialog).queryByText('切至并排预览')).not.toBeInTheDocument()
  })

  it('adapts all 4 fulfillment modes non-destructively and submits immediate dispatch via 制单并导出', async () => {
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

    // Switch to 提货入备库仓 -> hides downstream sale contract & delivery receiver row, shows pickup sheet only
    await user.click(screen.getByRole('button', { name: '提货入备库仓' }))
    expect(screen.getByText('备货入我方公共采购池')).toBeInTheDocument()
    expect(screen.queryByLabelText('收货人')).not.toBeInTheDocument()
    const previewSection = screen.getByRole('region', { name: '单据预览' })
    expect(previewSection.querySelector('[data-export-sheet="pickup"]')).toBeInTheDocument()
    expect(previewSection.querySelector('[data-export-sheet="delivery"]')).not.toBeInTheDocument()
    expect(boxInput).toHaveValue('500')

    // Switch to 备库出仓送货 -> hides pickup-only fields & shows delivery sheet only
    await user.click(screen.getByRole('button', { name: '备库出仓送货' }))
    expect(screen.getByRole('heading', { level: 2, name: '货源与出库信息' })).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '提货抬头' })).not.toBeInTheDocument()
    expect(previewSection.querySelector('[data-export-sheet="pickup"]')).not.toBeInTheDocument()
    expect(previewSection.querySelector('[data-export-sheet="delivery"]')).toBeInTheDocument()

    // Switch back to 采销同车直发 -> preserves sale contract & quantity
    await user.click(screen.getByRole('button', { name: '采销同车直发' }))
    expect(screen.getByRole('combobox', { name: '下游销售合同' })).toHaveTextContent(/正新起酥油报价单148-20261120/)
    expect(boxInput).toHaveValue('500')

    // Fill required dates & vehicle info and submit immediate dispatch via 制单并导出
    fireEvent.change(screen.getByLabelText('提货日期'), { target: { value: '2026-12-15' } })
    await user.type(screen.getByLabelText('车牌号'), '豫J27921')
    await user.type(screen.getByLabelText('司机姓名'), '赵德柱')
    await user.type(screen.getByLabelText('司机电话'), '13603937715')
    await user.type(screen.getByLabelText('司机身份证'), '41092819880512341X')

    const exportBtn = screen.getByRole('button', { name: '制单并导出' })
    await waitFor(() => expect(exportBtn).not.toBeDisabled())
    await user.click(exportBtn)

    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(1))
    const payload = createOrderMock.mock.calls[0]![0] as {
      businessType?: string
      quickDispatch?: { vehicles?: unknown[] }
    }
    expect(payload.businessType).toBe('normal_trade')
    expect(Array.isArray(payload.quickDispatch?.vehicles)).toBe(true)
    expect(payload.quickDispatch?.vehicles).toHaveLength(1)
    await waitFor(() => expect(exportDocumentPdfMock).toHaveBeenCalledTimes(2))
  })

  it('uses inline arrival offset chips and copies raw template from collapsed bar without opening accordion', async () => {
    const user = userEvent.setup()
    const writeTextMock = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    })

    render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-1', purchaseContractId: 'c-buy-1', nonce: 6 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    const accordion = await screen.findByRole('region', { name: '自动识别' })
    const copyBtn = within(accordion).getByRole('button', { name: '复制模板' })
    await user.click(copyBtn)
    await waitFor(() => expect(writeTextMock).toHaveBeenCalledWith(RAW_INPUT_TEMPLATES.single))
    expect(accordion).toHaveAttribute('data-open', 'false')

    const pickupDateInput = screen.getByLabelText('提货日期') as HTMLInputElement
    const arrivalDateInput = screen.getByLabelText('到货日期') as HTMLInputElement
    fireEvent.change(pickupDateInput, { target: { value: '2026-12-10' } })
    await user.click(screen.getByRole('button', { name: '+2天' }))
    expect(arrivalDateInput.value).toBe('2026-12-12')

    fireEvent.change(pickupDateInput, { target: { value: '2026-12-15' } })
    expect(arrivalDateInput.value).toBe('2026-12-17')
  })

  it('supports manual + 添加车辆 up to 5 trucks, implicit multi-vehicle paste split, and clean return to single view', async () => {
    const user = userEvent.setup()
    render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-1', purchaseContractId: 'c-buy-1', nonce: 7 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    await user.type(await screen.findByLabelText('发运箱数'), '1100')
    await user.type(screen.getByLabelText('车牌号'), '豫J27921')
    await user.type(screen.getByLabelText('司机姓名'), '赵德柱')

    await user.click(screen.getByRole('button', { name: '+ 添加车辆 (1/5)' }))
    expect(screen.getByRole('heading', { level: 2, name: '产品和运输（共 2 车）' })).toBeInTheDocument()
    expect(screen.getByLabelText('第1车车号')).toHaveValue('豫J27921')
    expect(screen.getByLabelText('第1车司机')).toHaveValue('赵德柱')
    expect(screen.getByLabelText('第1车货物1提货件数')).toHaveValue('1100')

    await user.type(screen.getByLabelText('第2车车号'), '沪B88990')
    await user.type(screen.getByLabelText('第2车司机'), '王师傅')
    await user.type(screen.getByLabelText('第2车货物1提货件数'), '1500')
    expect(screen.getByLabelText('第2车货物1提货吨数')).toHaveValue('24')
    expect(screen.getByText('41.6 吨')).toBeInTheDocument()
    expect(screen.getByText(/客户送货单 ×2/)).toBeInTheDocument()

    // Add up to 5 trucks -> button disabled with cap notice
    await user.click(screen.getByRole('button', { name: '+ 添加车辆 (2/5)' }))
    await user.click(screen.getByRole('button', { name: '+ 添加车辆 (3/5)' }))
    await user.click(screen.getByRole('button', { name: '+ 添加车辆 (4/5)' }))
    expect(screen.getByRole('heading', { level: 2, name: '产品和运输（共 5 车）' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '已达 5 车上限' })).toBeDisabled()

    // Implicit multi-vehicle global paste splits into 2 trucks cleanly
    const multiPasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(multiPasteEvent, 'clipboardData', {
      value: {
        getData: () =>
          '车号：京A11111\n司机姓名：张师傅\n装运数量：1000箱\n\n车号：津B22222\n司机姓名：李师傅\n装运数量：1000箱',
      },
    })
    fireEvent(window, multiPasteEvent)
    expect(await screen.findByRole('heading', { level: 2, name: '产品和运输（共 2 车）' })).toBeInTheDocument()
    expect(screen.getByLabelText('第1车车号')).toHaveValue('京A11111')
    expect(screen.getByLabelText('第2车车号')).toHaveValue('津B22222')
  })

  it('supports editable warehouse combobox with dynamic contract/company tags, live filtering, keyboard selection, and custom free-text entry', async () => {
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

    const pickupInput = await screen.findByLabelText('提货仓库')
    await waitFor(() => expect(pickupInput).toHaveValue('星双耀上海洋山港大仓'))

    // Open pickup warehouse combobox -> displays contract default & own stockpile tags
    await user.click(screen.getByRole('button', { name: '展开提货仓库候选项' }))
    const pickupListbox = await screen.findByRole('listbox', { name: '提货仓库候选项' })
    const pickupOptions = within(pickupListbox).getAllByRole('option')
    expect(pickupOptions[0]).toHaveTextContent('星双耀上海洋山港大仓')
    expect(pickupOptions[0]).toHaveTextContent('合同默认')
    expect(pickupOptions[1]).toHaveTextContent('星双耀天津港保税仓')
    expect(pickupOptions[1]).toHaveTextContent('自有备库')

    // Select another warehouse from dropdown
    await user.click(pickupOptions[1]!)
    expect(pickupInput).toHaveValue('星双耀天津港保税仓')

    // Typing a custom non-catalog warehouse keeps user input cleanly
    await user.clear(pickupInput)
    await user.type(pickupInput, '临时中转冷库A区')
    const customListbox = await screen.findByRole('listbox', { name: '提货仓库候选项' })
    expect(within(customListbox).getByText('按当前输入使用：')).toBeInTheDocument()
    expect(within(customListbox).getByText('临时中转冷库A区')).toBeInTheDocument()
    // IME composing Escape must NOT close popover
    fireEvent.keyDown(pickupInput, { key: 'Escape', isComposing: true })
    expect(screen.getByRole('listbox', { name: '提货仓库候选项' })).toBeInTheDocument()
    // Normal Escape closes popover while preserving typed custom warehouse
    fireEvent.keyDown(pickupInput, { key: 'Escape', isComposing: false })
    expect(pickupInput).toHaveValue('临时中转冷库A区')

    // Open receiving warehouse combobox -> displays 合同默认 & 客户常用 tags and populates linked receiver on select
    await user.click(screen.getByRole('button', { name: '展开收货仓库候选项' }))
    const receivingListbox = await screen.findByRole('listbox', { name: '收货仓库候选项' })
    const receivingOptions = within(receivingListbox).getAllByRole('option')
    expect(receivingOptions[0]).toHaveTextContent('正新集团温州DC总仓')
    expect(receivingOptions[0]).toHaveTextContent('合同默认')
    expect(receivingOptions[1]).toHaveTextContent('正新集团杭州萧山分仓')
    expect(receivingOptions[1]).toHaveTextContent('客户常用')

    await user.click(receivingOptions[1]!)
    expect(screen.getByLabelText('收货仓库')).toHaveValue('正新集团杭州萧山分仓')
    expect(screen.getByLabelText('收货人')).toHaveValue('陈主管')
    expect(screen.getByLabelText('收货电话')).toHaveValue('13957112233')
  })

  it('provides 今天 / 明天 / 后天 quick chips next to 发货日期 and keeps pickup & arrival date linkage intact', async () => {
    const user = userEvent.setup()
    const formatLocalOffset = (offsetDays: number) => {
      const date = new Date()
      date.setHours(12, 0, 0, 0)
      date.setDate(date.getDate() + offsetDays)
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    }

    render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-1', purchaseContractId: 'c-buy-1', nonce: 9 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    const shippingGroup = await screen.findByRole('group', { name: '快捷发货日期' })
    const todayBtn = within(shippingGroup).getByRole('button', { name: '今天' })
    const tomorrowBtn = within(shippingGroup).getByRole('button', { name: '明天' })
    const dayAfterBtn = within(shippingGroup).getByRole('button', { name: '后天' })

    const shippingInput = screen.getByLabelText('发货日期') as HTMLInputElement
    const pickupInput = screen.getByLabelText('提货日期') as HTMLInputElement
    const arrivalInput = screen.getByLabelText('到货日期') as HTMLInputElement

    await user.click(todayBtn)
    expect(shippingInput.value).toBe(formatLocalOffset(0))
    expect(pickupInput.value).toBe(formatLocalOffset(0))
    expect(arrivalInput.value).toBe(formatLocalOffset(1))
    expect(todayBtn).toHaveAttribute('aria-pressed', 'true')

    // Change arrival offset to +2天, then click 明天 -> keeps +2天 offset cleanly
    await user.click(screen.getByRole('button', { name: '+2天' }))
    expect(arrivalInput.value).toBe(formatLocalOffset(2))

    await user.click(tomorrowBtn)
    expect(shippingInput.value).toBe(formatLocalOffset(1))
    expect(pickupInput.value).toBe(formatLocalOffset(1))
    expect(arrivalInput.value).toBe(formatLocalOffset(3))
    expect(tomorrowBtn).toHaveAttribute('aria-pressed', 'true')
    expect(todayBtn).toHaveAttribute('aria-pressed', 'false')

    await user.click(dayAfterBtn)
    expect(shippingInput.value).toBe(formatLocalOffset(2))
    expect(arrivalInput.value).toBe(formatLocalOffset(4))
    expect(dayAfterBtn).toHaveAttribute('aria-pressed', 'true')
  })

  it('supports adding/removing tall side-by-side vehicle columns in multi-car paste mode without false collapse and syncs bidirectionally with Panel 3', async () => {
    const user = userEvent.setup()
    render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-1', purchaseContractId: 'c-buy-1', nonce: 10 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    const accordion = await screen.findByRole('region', { name: '自动识别' })
    await user.click(within(accordion).getByRole('button', { name: /自动识别/ }))
    expect(accordion).toHaveAttribute('data-open', 'true')

    // Switch to 多车模式 -> renders 2 tall side-by-side columns with + 添加车辆 (2/5)
    await user.click(within(accordion).getByRole('button', { name: '多车模式' }))
    expect(accordion).toHaveAttribute('data-open', 'true')
    const multiGrid = within(accordion).getByRole('group', { name: '多车分列粘贴区' })
    expect(multiGrid).toHaveAttribute('data-columns', '2')

    // Add 3rd column inside accordion -> stays open, updates to 3 columns
    await user.click(within(accordion).getByRole('button', { name: '添加车辆 (2/5)' }))
    expect(accordion).toHaveAttribute('data-open', 'true')
    expect(multiGrid).toHaveAttribute('data-columns', '3')
    expect(within(accordion).getByLabelText('第3车原文识别')).toBeInTheDocument()

    // Fill all 3 columns and recognize -> syncs 3 vehicles & total tonnage/boxes into Panel 3
    fireEvent.change(within(accordion).getByLabelText('第1车原文识别'), {
      target: { value: '车号：豫J27921\n车型：17.5米厢式车\n司机姓名：赵德柱\n电话：13603937715\n装运数量：1000箱' },
    })
    fireEvent.change(within(accordion).getByLabelText('第2车原文识别'), {
      target: { value: '车号：沪B88990\n车型：13.5米高栏\n司机姓名：王师傅\n电话：13800002222\n装运数量：1000箱' },
    })
    fireEvent.change(within(accordion).getByLabelText('第3车原文识别'), {
      target: { value: '车号：浙C66552\n车型：9.6米冷藏车\n司机姓名：李师傅\n电话：13900003333\n装运数量：1000箱' },
    })

    await user.click(within(accordion).getByRole('button', { name: '识别填入' }))
    expect(accordion).toHaveAttribute('data-open', 'false')
    expect(screen.getByRole('heading', { level: 2, name: '产品和运输（共 3 车）' })).toBeInTheDocument()
    expect(screen.getByLabelText('第1车车号')).toHaveValue('豫J27921')
    expect(screen.getByLabelText('第2车车号')).toHaveValue('沪B88990')
    expect(screen.getByLabelText('第3车车号')).toHaveValue('浙C66552')
    expect(screen.getByText('48 吨')).toBeInTheDocument()
    expect(screen.getByText('3,000 箱')).toBeInTheDocument()

    // Re-open accordion in multi mode -> still displays 3 columns matching Panel 3
    await user.click(within(accordion).getByRole('button', { name: /自动识别/ }))
    expect(accordion).toHaveAttribute('data-open', 'true')
    expect(within(accordion).getByRole('group', { name: '多车分列粘贴区' })).toHaveAttribute('data-columns', '3')

    // Add up to 5 columns -> hits cap cleanly without collapsing
    await user.click(within(accordion).getByRole('button', { name: '添加车辆 (3/5)' }))
    await user.click(within(accordion).getByRole('button', { name: '添加车辆 (4/5)' }))
    expect(accordion).toHaveAttribute('data-open', 'true')
    expect(within(accordion).getByRole('group', { name: '多车分列粘贴区' })).toHaveAttribute('data-columns', '5')
    expect(within(accordion).getByRole('button', { name: '已达 5 车上限' })).toBeDisabled()

    // Remove 5th column -> stays open, drops to 4 columns
    await user.click(within(accordion).getByRole('button', { name: '移除第5车' }))
    expect(accordion).toHaveAttribute('data-open', 'true')
    expect(within(accordion).getByRole('group', { name: '多车分列粘贴区' })).toHaveAttribute('data-columns', '4')
  })

  it('never renders the 4 header/counterparty dropdowns in any mode when contracts are unselected, and strictly blocks export without required contracts', async () => {
    const user = userEvent.setup()
    render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'direct', nonce: 11 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    // Unselected state in 采销同车直发
    expect(await screen.findByRole('combobox', { name: '上游采购合同' })).toHaveTextContent('请选择上游采购合同')
    expect(screen.getByRole('combobox', { name: '下游销售合同' })).toHaveTextContent('请选择下游销售合同')
    expect(screen.queryByRole('combobox', { name: '提货抬头' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '上游公司' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '送货抬头' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '客户' })).not.toBeInTheDocument()

    // Bottom dock clearly warns contracts are required & disables export button
    expect(screen.getByText(/无合同不可出单/)).toBeInTheDocument()
    expect(screen.getByText(/上游采购合同 \/ 下游销售合同/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '制单并导出' })).toBeDisabled()

    // Verify none of the 4 dropdowns appear in the other 3 fulfillment modes either
    for (const modeLabel of ['提货入备库仓', '备库出仓送货', '移库调拨']) {
      await user.click(screen.getByRole('button', { name: modeLabel }))
      expect(screen.queryByRole('combobox', { name: '提货抬头' })).not.toBeInTheDocument()
      expect(screen.queryByRole('combobox', { name: '上游公司' })).not.toBeInTheDocument()
      expect(screen.queryByRole('combobox', { name: '送货抬头' })).not.toBeInTheDocument()
      expect(screen.queryByRole('combobox', { name: '客户' })).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: '制单并导出' })).toBeDisabled()
    }

    // Back to direct mode: fill non-contract fields, still blocked until BOTH contracts are selected
    await user.click(screen.getByRole('button', { name: '采销同车直发' }))
    await user.click(screen.getByRole('combobox', { name: '产品' }))
    await user.click(await screen.findByRole('option', { name: /紫维艺/ }))
    await user.type(screen.getByLabelText('发运箱数'), '500')
    await user.type(screen.getByLabelText('提货仓库'), '星双耀上海洋山港大仓')
    await user.type(screen.getByLabelText('收货仓库'), '正新集团温州DC总仓')
    await user.type(screen.getByLabelText('收货人'), '林主管')
    await user.type(screen.getByLabelText('车牌号'), '豫J27921')
    await user.type(screen.getByLabelText('司机姓名'), '赵德柱')
    expect(screen.getByRole('button', { name: '制单并导出' })).toBeDisabled()

    // Selecting ONLY purchase contract is still blocked in direct mode (needs sale contract too)
    await user.click(screen.getByRole('combobox', { name: '上游采购合同' }))
    await user.click(await screen.findByRole('option', { name: /采购合同2026112003 · 恒伟实创 · 星双耀/ }))
    const dock = screen.getByRole('group', { name: '制单工具' })
    expect(within(dock).getByRole('button', { name: '制单并导出' })).toBeDisabled()
    expect(within(dock).getByText(/下游销售合同/)).toBeInTheDocument()

    // Selecting sale contract unlocks export
    await user.click(screen.getByRole('combobox', { name: '下游销售合同' }))
    await user.click(await screen.findByRole('option', { name: /正新起酥油报价单148-20261120 · 恒伟实创 · 上海正新/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: '制单并导出' })).not.toBeDisabled())
  })

  it('auto-syncs A4 preview headers, counterparties, and default warehouses on contract switch, and blocks paper-edit or paste overrides of locked fields', async () => {
    const user = userEvent.setup()
    render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-1', purchaseContractId: 'c-buy-1', nonce: 12 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    const previewSection = await screen.findByRole('region', { name: '单据预览' })
    const pickupSheet = previewSection.querySelector('[data-export-sheet="pickup"]') as HTMLElement
    const deliverySheet = previewSection.querySelector('[data-export-sheet="delivery"]') as HTMLElement

    // Initial A4 sheets reflect c-buy-1 & c-sale-1
    await waitFor(() => {
      expect(pickupSheet).toHaveTextContent('恒伟实创（上海）有限公司')
      expect(pickupSheet).toHaveTextContent('星双耀食品供应链有限公司')
      expect(deliverySheet).toHaveTextContent('恒伟实创（上海）有限公司')
      expect(deliverySheet).toHaveTextContent('上海正新食品集团有限公司')
    })

    // Paper direct-edit clicks on locked fields (上游公司 / 客户 / 合同编号) must NOT open inline editor or mutate values
    const upstreamPaperBtn = within(pickupSheet).getByRole('button', { name: /上游公司：星双耀食品供应链有限公司/ })
    await user.click(upstreamPaperBtn)
    expect(within(pickupSheet).queryByLabelText('快速填写-上游公司')).not.toBeInTheDocument()

    const customerPaperBtn = within(deliverySheet).getByRole('button', { name: /客户：上海正新食品集团有限公司/ })
    await user.click(customerPaperBtn)
    expect(within(deliverySheet).queryByLabelText('快速选择-客户')).not.toBeInTheDocument()

    // Global WeChat paste mentioning another customer/supplier must NOT override contract-locked headers or counterparties
    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        getData: () => '客户：华莱士\n上游公司：益海嘉里\n车号：沪C12345\n司机姓名：周师傅\n装运数量：800箱',
      },
    })
    fireEvent(window, pasteEvent)
    await waitFor(() => expect(screen.getByLabelText('车牌号')).toHaveValue('沪C12345'))
    expect(screen.getByLabelText('司机姓名')).toHaveValue('周师傅')
    expect(pickupSheet).toHaveTextContent('恒伟实创（上海）有限公司')
    expect(pickupSheet).toHaveTextContent('星双耀食品供应链有限公司')
    expect(deliverySheet).toHaveTextContent('恒伟实创（上海）有限公司')
    expect(deliverySheet).toHaveTextContent('上海正新食品集团有限公司')

    // Switch purchase contract to c-buy-other (安邦贸易 · 益海嘉里) -> A4 pickup sheet & default warehouse switch immediately
    await user.click(screen.getByRole('combobox', { name: '上游采购合同' }))
    await user.click(await screen.findByRole('option', { name: /采购合同2026120108 · 安邦贸易 · 益海嘉里/ }))
    await waitFor(() => {
      expect(pickupSheet).toHaveTextContent('安邦贸易（上海）有限公司')
      expect(pickupSheet).toHaveTextContent('益海嘉里（上海）有限公司')
      expect(screen.getByLabelText('提货仓库')).toHaveValue('益海嘉里张家港库')
    })

    // Switch sale contract to c-sale-hls (安邦贸易 · 华莱士) -> A4 delivery sheet & default warehouse/receiver switch immediately
    await user.click(screen.getByRole('combobox', { name: '下游销售合同' }))
    await user.click(await screen.findByRole('option', { name: /华莱士销售合同20261208 · 安邦贸易 · 华莱士/ }))
    await waitFor(() => {
      expect(deliverySheet).toHaveTextContent('安邦贸易（上海）有限公司')
      expect(deliverySheet).toHaveTextContent('华莱士供应链管理有限公司')
      expect(screen.getByLabelText('收货仓库')).toHaveValue('华莱士福州冷链仓')
      expect(screen.getByLabelText('收货人')).toHaveValue('吴经理')
      expect(screen.getByLabelText('收货电话')).toHaveValue('13705918899')
    })
  })

  it('places 出单日期 in the top rail, mirrors 收货仓库 before 发货日期/到货日期, and syncs 出单日期 across both pickup and delivery A4 sheets', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <PactaDraftWorkbenchPage
        bootstrap={mockBootstrap}
        launch={{ mode: 'from_sale', saleContractId: 'c-sale-1', purchaseContractId: 'c-buy-1', nonce: 13 }}
        persistSession={false}
        onClearLaunch={vi.fn()}
        onDataChanged={vi.fn()}
      />,
    )

    // 1. Renamed panel headings
    const pickupHeading = await screen.findByRole('heading', { level: 2, name: '提货信息' })
    const deliveryHeading = screen.getByRole('heading', { level: 2, name: '送货信息' })
    expect(screen.getByRole('heading', { level: 2, name: '产品和运输' })).toBeInTheDocument()

    // 2. 填表日期 removed from 提货信息 panel; 出单日期 lives in top rail left of 单据预览/签章设置
    const pickupPanel = pickupHeading.closest('section') as HTMLElement
    expect(within(pickupPanel).queryByLabelText('填表日期')).not.toBeInTheDocument()
    expect(within(pickupPanel).queryByLabelText('出单日期')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('填表日期')).not.toBeInTheDocument()

    const topRail = container.querySelector('.pacta-wb-rail') as HTMLElement
    const issueDateInput = within(topRail).getByLabelText('出单日期') as HTMLInputElement
    const previewJumpBtn = within(topRail).getByRole('button', { name: '单据预览' })
    expect(issueDateInput.value).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(Boolean(issueDateInput.compareDocumentPosition(previewJumpBtn) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)

    // 3. Delivery row 2 column order: 收货仓库 (left) -> 发货日期 (mid) -> 到货日期 (right)
    const deliveryPanel = deliveryHeading.closest('section') as HTMLElement
    const receiverWarehouseInput = within(deliveryPanel).getByLabelText('收货仓库')
    const shippingDateInput = within(deliveryPanel).getByLabelText('发货日期')
    const arrivalDateInput = within(deliveryPanel).getByLabelText('到货日期')
    expect(Boolean(receiverWarehouseInput.compareDocumentPosition(shippingDateInput) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
    expect(Boolean(shippingDateInput.compareDocumentPosition(arrivalDateInput) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)

    // 4. Both pickup & delivery A4 previews show 出单日期 (never 填写日期) and sync with top-rail edits
    const previewSection = screen.getByRole('region', { name: '单据预览' })
    const pickupSheet = previewSection.querySelector('[data-export-sheet="pickup"]') as HTMLElement
    const deliverySheet = previewSection.querySelector('[data-export-sheet="delivery"]') as HTMLElement

    expect(pickupSheet).toHaveTextContent('出单日期：')
    expect(pickupSheet).not.toHaveTextContent('填写日期：')
    expect(deliverySheet).toHaveTextContent('出单日期')

    fireEvent.change(issueDateInput, { target: { value: '2026-12-20' } })
    await waitFor(() => {
      expect(pickupSheet).toHaveTextContent('2026/12/20')
      expect(deliverySheet).toHaveTextContent('2026/12/20')
    })

    // 5. Paper direct-edit of 出单日期 on delivery sheet syncs back to top-rail 出单日期 and pickup sheet
    const deliveryIssueDateBtn = within(deliverySheet).getByRole('button', { name: /出单日期：2026\/12\/20/ })
    await user.click(deliveryIssueDateBtn)
    const inlineDateInput = await within(deliverySheet).findByLabelText('快速填写-出单日期')
    fireEvent.change(inlineDateInput, { target: { value: '2026-12-22' } })
    fireEvent.blur(inlineDateInput)

    await waitFor(() => {
      expect(issueDateInput.value).toBe('2026-12-22')
      expect(pickupSheet).toHaveTextContent('2026/12/22')
      expect(deliverySheet).toHaveTextContent('2026/12/22')
    })
  })

  it('keeps DocumentPreview backward-compatible for FormDesk by default (填写日期 on pickup, no 出单日期 on delivery)', () => {
    const docBootstrap = buildDocumentBootstrapFromPacta(mockBootstrap, mockContracts)
    const draft = {
      ...createBlankDraftValues(docBootstrap),
      fillDate: '2026-12-18',
      shippingDate: '2026-12-18',
      arrivalDate: '2026-12-19',
    }
    const resolved = resolveDocument(docBootstrap, draft)
    const fieldValues: PreviewFieldValues = {
      serviceCompanyId: draft.serviceCompanyId,
      customerId: draft.customerId,
      productId: draft.productId,
      upstreamCompanyName: draft.upstreamCompanyName,
      pickupWarehouseName: draft.pickupWarehouseName,
      originName: draft.originName,
      destinationName: draft.destinationName,
      receiverWarehouseName: draft.receiverWarehouseName,
      receiverName: draft.receiverName,
      receiverPhone: draft.receiverPhone,
      receiverAddress: draft.receiverAddress,
      pickupDate: draft.pickupDate,
      shippingDate: draft.shippingDate,
      arrivalDate: draft.arrivalDate,
      fillDate: draft.fillDate,
      pickupTonnage: draft.pickupTonnage,
      deliveryTonnage: draft.deliveryTonnage,
      pickupQuantity: draft.pickupQuantity,
      deliveryQuantity: draft.deliveryQuantity,
      shipmentQuantity: draft.shipmentQuantity,
      batch: draft.batch,
      upstreamContractNumber: draft.upstreamContractNumber,
      downstreamContractNumber: draft.downstreamContractNumber,
      customerReceivingTime: draft.customerReceivingTime,
      vehicleNumber: draft.vehicleNumber,
      vehicleType: draft.vehicleType,
      driverName: draft.driverName,
      driverPhone: draft.driverPhone,
      driverIdCard: draft.driverIdCard,
      pickupNotes: draft.pickupNotes,
      deliveryNotes: draft.deliveryNotes,
    }

    const { container } = render(
      <DocumentPreview
        draft={resolved}
        editableField={null}
        fieldOptions={{}}
        fieldValues={fieldValues}
        onActivateField={vi.fn()}
        onChangeField={vi.fn()}
      />,
    )

    const pickupSheet = container.querySelector('[data-export-sheet="pickup"]') as HTMLElement
    const deliverySheet = container.querySelector('[data-export-sheet="delivery"]') as HTMLElement
    expect(pickupSheet).toHaveTextContent('填写日期：')
    expect(pickupSheet).not.toHaveTextContent('出单日期：')
    expect(pickupSheet).toHaveTextContent('2026/12/18')
    expect(deliverySheet).not.toHaveTextContent('出单日期')
    expect(deliverySheet).not.toHaveTextContent('填写日期')
  })
})
