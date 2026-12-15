import { describe, expect, it } from 'vitest'
import {
  applyContractLockedFields,
  buildDocumentBootstrapFromPacta,
  buildPactaOrderPayloadFromDraft,
  buildPrefilledDraftFromContracts,
  resolveInitialContractPair,
  sortAndFormatPactaContractOptions,
} from './draftLaunch'
import type { PactaBootstrapResponse, PactaContractSummary } from './types'

const baseBootstrap: PactaBootstrapResponse = {
  actor: {
    authUserId: 'u-1',
    username: 'ops',
    displayName: '运营甲',
    isPlatformAdmin: false,
    role: 'dispatcher',
    customerGroupIds: [],
    phone: '13800001111',
  },
  catalog: {
    groups: [{ id: 'g-1', code: 'FG-1', name: '正新集团' }],
    entities: [
      { id: 'own-1', code: 'FE-1', name: '恒伟实创（上海）有限公司', shortName: '恒伟实创', usage: ['我方主体'], roles: [], groupIds: [] },
      { id: 'sup-1', code: 'FE-2', name: '益海嘉里（上海）有限公司', shortName: '益海嘉里', usage: ['往来主体'], roles: ['供应商'], groupIds: [] },
      { id: 'cust-1', code: 'FE-3', name: '上海正新食品有限公司', shortName: '上海正新', usage: ['往来主体'], roles: ['客户'], groupIds: ['g-1'] },
    ],
    serviceCompanies: [
      { id: 'own-1', code: 'FE-1', name: '恒伟实创（上海）有限公司', shortName: '恒伟实创', usage: ['我方主体'], roles: [], groupIds: [] },
    ],
    customers: [
      { id: 'cust-1', code: 'FE-3', name: '上海正新食品有限公司', shortName: '上海正新', usage: ['往来主体'], roles: ['客户'], groupIds: ['g-1'] },
    ],
    upstreamCompanies: [
      { id: 'sup-1', code: 'FE-2', name: '益海嘉里（上海）有限公司', shortName: '益海嘉里', usage: ['往来主体'], roles: ['供应商'], groupIds: [] },
    ],
    products: [
      { id: 'prod-1', code: 'FP-1', officialName: '紫维艺起酥油', aliasName: '紫维艺', specification: '16 kg/箱', packageUnit: '箱', unitWeightKg: 16, requiresContract: true },
    ],
    locations: [],
    shipFromWarehouses: [],
    receivingWarehouses: [],
  },
  preferences: {
    authUserId: 'u-1',
    username: 'ops',
    displayName: '运营甲',
    role: 'dispatcher',
    phone: '13800001111',
    customerGroupIds: [],
    defaultCustomerGroupId: null,
    customerHeaderDefaults: {},
    favoriteWarehouseIds: [],
    updatedAt: '2026-06-01T00:00:00Z',
  },
  personalSignatures: [],
  signingPresets: [],
  pendingAttributionCount: 0,
}

function makeContract(overrides: Partial<PactaContractSummary>): PactaContractSummary {
  return {
    contractId: 'c-1',
    code: 'FC-1',
    title: '合同 HT-001',
    contractKind: 'sale',
    documentNature: 'formal',
    status: 'active',
    customerGroupId: 'g-1',
    customerGroupName: '正新集团',
    parentContractId: null,
    effectiveDate: '2026-06-01',
    expiryDate: '2026-12-31',
    ownEntityIds: ['own-1'],
    ownEntityNames: ['恒伟实创'],
    counterpartyEntityIds: ['cust-1'],
    counterpartyEntityNames: ['上海正新'],
    dealId: 'deal-1',
    dealCode: 'D-001',
    dealName: '正新采销组',
    productProgress: [
      {
        quotaId: 'q-1',
        productId: 'prod-1',
        productCode: 'FP-1',
        productName: '紫维艺起酥油',
        productSpec: '16 kg/箱',
        packageUnit: '箱',
        unitWeightKg: 16,
        agreedQuantity: 1000,
        agreedUnit: '箱',
        agreedQtyTon: 16,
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
        remainingAvailableQty: 1000,
        remainingAvailableTon: 16,
      },
    ],
    orders: [],
    summary: { totalOrderLines: 0, pendingPickupLines: 0, pickedUpInTransitLines: 0, receivedLines: 0 },
    ...overrides,
  }
}

describe('draftLaunch', () => {
  it('auto-pairs opposite contract when same deal has exactly one active counterpart', () => {
    const sale = makeContract({ contractId: 'sale-1', contractKind: 'sale', title: 'XS-001' })
    const purchase = makeContract({
      contractId: 'pur-1',
      contractKind: 'purchase',
      title: 'CG-001',
      counterpartyEntityIds: ['sup-1'],
      counterpartyEntityNames: ['益海嘉里'],
    })

    const res = resolveInitialContractPair({ mode: 'from_sale', saleContractId: 'sale-1' }, [sale, purchase])
    expect(res.saleContract?.contractId).toBe('sale-1')
    expect(res.purchaseContract?.contractId).toBe('pur-1')
    expect(res.autoPairedOpposite).toBe(true)
    expect(res.productId).toBe('prod-1')
  })

  it('does not auto-pair when same deal has multiple counterpart contracts, and pins them at top', () => {
    const sale = makeContract({ contractId: 'sale-1', contractKind: 'sale', title: 'XS-001' })
    const pur1 = makeContract({ contractId: 'pur-1', contractKind: 'purchase', title: 'CG-001', dealId: 'deal-1' })
    const pur2 = makeContract({ contractId: 'pur-2', contractKind: 'purchase', title: 'CG-002', dealId: 'deal-1' })
    const purOther = makeContract({ contractId: 'pur-3', contractKind: 'purchase', title: 'CG-000', dealId: 'deal-2' })

    const res = resolveInitialContractPair({ mode: 'from_sale', saleContractId: 'sale-1' }, [sale, pur1, pur2, purOther])
    expect(res.saleContract?.contractId).toBe('sale-1')
    expect(res.purchaseContract).toBeNull()
    expect(res.autoPairedOpposite).toBe(false)

    const options = sortAndFormatPactaContractOptions([purOther, pur1, pur2], sale, 'prod-1', baseBootstrap.catalog.entities)
    expect(options[0]!.isSameDeal).toBe(true)
    expect(options[0]!.group).toBe('同业务归组合同')
    expect(options[1]!.isSameDeal).toBe(true)
    expect(options[1]!.group).toBe('同业务归组合同')
    expect(options[2]!.isSameDeal).toBe(false)
    expect(options[2]!.group).toBe('其他可执行合同')
    for (const option of options) {
      expect(option.label).not.toContain('★')
      expect(option.label).not.toMatch(/余\s*\d/)
      expect(option.label).toContain('恒伟实创')
    }
    expect(options[0]!.label).toBe('CG-001 · 恒伟实创 · 上海正新')
  })

  it('rejects normal_trade export when purchase or sale contract is missing, while allowing stockpile with purchase contract only', () => {
    const sale = makeContract({ contractId: 'sale-1', contractKind: 'sale', title: 'XS-001' })
    const purchase = makeContract({
      contractId: 'pur-1',
      contractKind: 'purchase',
      title: 'CG-001',
      counterpartyEntityIds: ['sup-1'],
      counterpartyEntityNames: ['益海嘉里'],
    })
    const docBootstrap = buildDocumentBootstrapFromPacta(baseBootstrap, [sale, purchase])
    const draft = buildPrefilledDraftFromContracts({
      docBootstrap,
      bootstrap: baseBootstrap,
      purchaseContract: purchase,
      saleContract: null,
      productId: 'prod-1',
    })
    draft.lineItems[0]!.pickupQuantity = '200'
    draft.lineItems[0]!.deliveryQuantity = '200'

    const missingPurchase = buildPactaOrderPayloadFromDraft({
      draft,
      catalog: baseBootstrap.catalog,
      purchaseContract: null,
      saleContract: sale,
      purchaseSplitPreview: null,
      saleSplitPreview: null,
      includeVehicles: false,
      businessType: 'normal_trade',
    })
    expect(missingPurchase.payload).toBeNull()
    expect(missingPurchase.error).toBe('请先选择上游采购合同')

    const missingSale = buildPactaOrderPayloadFromDraft({
      draft,
      catalog: baseBootstrap.catalog,
      purchaseContract: purchase,
      saleContract: null,
      purchaseSplitPreview: null,
      saleSplitPreview: null,
      includeVehicles: false,
      businessType: 'normal_trade',
    })
    expect(missingSale.payload).toBeNull()
    expect(missingSale.error).toBe('请先选择下游销售合同')

    const stockpileOk = buildPactaOrderPayloadFromDraft({
      draft,
      catalog: baseBootstrap.catalog,
      purchaseContract: purchase,
      saleContract: null,
      purchaseSplitPreview: null,
      saleSplitPreview: null,
      includeVehicles: false,
      businessType: 'stockpile',
    })
    expect(stockpileOk.error).toBeNull()
    expect(stockpileOk.payload).not.toBeNull()
    expect(stockpileOk.payload?.pickupServiceEntityId).toBe('own-1')
    expect(stockpileOk.payload?.deliveryServiceEntityId).toBe('own-1')

    const lockedUnbound = applyContractLockedFields(draft, {
      purchaseContract: purchase,
      saleContract: sale,
      isSaleUnbound: true,
      catalog: baseBootstrap.catalog,
    })
    expect(lockedUnbound.pickupServiceCompanyId).toBe('own-1')
    expect(lockedUnbound.deliveryServiceCompanyId).toBe('own-1')
    expect(lockedUnbound.customerId).toBe('')
    expect(lockedUnbound.downstreamContractNumber).toBe('')
  })

  it('builds pending order payload without vehicles and deducts final switched contract', () => {
    const sale = makeContract({ contractId: 'sale-1', contractKind: 'sale', title: 'XS-001' })
    const switchedPurchase = makeContract({
      contractId: 'pur-new',
      contractKind: 'purchase',
      title: 'CG-NEW',
      counterpartyEntityIds: ['sup-1'],
      counterpartyEntityNames: ['益海嘉里'],
    })
    const docBootstrap = buildDocumentBootstrapFromPacta(baseBootstrap, [sale, switchedPurchase])
    const draft = buildPrefilledDraftFromContracts({
      docBootstrap,
      bootstrap: baseBootstrap,
      purchaseContract: switchedPurchase,
      saleContract: sale,
      productId: 'prod-1',
    })
    draft.lineItems[0]!.pickupQuantity = '200'
    draft.lineItems[0]!.deliveryQuantity = '200'

    const { payload, error } = buildPactaOrderPayloadFromDraft({
      draft,
      catalog: baseBootstrap.catalog,
      purchaseContract: switchedPurchase,
      saleContract: sale,
      purchaseSplitPreview: null,
      saleSplitPreview: null,
      includeVehicles: false,
    })

    expect(error).toBeNull()
    expect(payload).not.toBeNull()
    expect(payload?.quickDispatch).toBeUndefined()
    const lines = payload?.lines as Array<{ orderedBoxQty: number; allocations: Array<{ folioContractId: string; contractDirection: string }> }>
    expect(lines).toHaveLength(1)
    expect(lines[0]!.orderedBoxQty).toBe(200)
    expect(lines[0]!.allocations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ contractDirection: 'purchase', folioContractId: 'pur-new' }),
        expect.objectContaining({ contractDirection: 'sale', folioContractId: 'sale-1' }),
      ]),
    )
  })
})
