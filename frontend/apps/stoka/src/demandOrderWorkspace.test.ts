import { describe, expect, it } from 'vitest'
import { emptyData, type AppData, type User } from './types'
import {
  buildDemandOrderSummary,
  demandOrderWorkspaceGrants,
  isAllCustomersScope,
  planAmplificationForSplit,
  planRowsForCustomerScope,
  preferredCustomerId,
  resolveWorkspaceCustomerId,
} from './demandOrderWorkspace'

const customers = [
  { id: 'CUST-001' },
  { id: 'CUST-002' },
]

const user: User = {
  id: 'USER-PLANNER',
  username: 'planner',
  displayName: '计划员',
  role: 'planner',
  defaultCustomerId: 'CUST-002',
  defaultManagedCustomerIds: ['CUST-001'],
}

describe('demandOrderWorkspace', () => {
  it('prefers the personal default customer before managed-customer filters', () => {
    expect(preferredCustomerId(customers, user)).toBe('CUST-002')
    expect(preferredCustomerId(customers, { ...user, defaultCustomerId: null })).toBe('CUST-001')
    expect(preferredCustomerId(customers)).toBe('CUST-001')
  })

  it('keeps a valid URL customer ahead of personal defaults', () => {
    expect(resolveWorkspaceCustomerId(customers, user, 'CUST-001')).toBe('CUST-001')
    expect(resolveWorkspaceCustomerId(customers, user, 'CUST-MISSING')).toBe('CUST-002')
    expect(resolveWorkspaceCustomerId(customers, user, null)).toBe('CUST-002')
  })

  it('summarizes current plans and near-term order coverage for one customer', () => {
    const data: AppData = {
      ...emptyData,
      planSplitTemplates: [{
        id: 'TPL-001',
        customerId: 'CUST-001',
        templateName: '默认模板',
        seasonLabel: null,
        status: 'active',
        createdBy: null,
        createdAt: '2026-05-01T08:00:00.000Z',
        updatedAt: '2026-05-01T08:00:00.000Z',
        lines: [],
      }],
      customerPlans: [
        {
          id: 'PLAN-001',
          customerId: 'CUST-001',
          productId: 'SKU-001',
          planStartDate: '2026-05-01',
          planEndDate: '2026-05-31',
          totalQtyTon: '50.000',
          totalBoxQty: 5000,
          planningBufferPct: '120',
          totalBufferedQtyTon: '60.000',
          totalBufferExtraQtyTon: '10.000',
          source: 'manual',
          status: 'confirmed',
          createdBy: null,
          createdAt: '2026-05-01T08:00:00.000Z',
          updatedAt: '2026-05-01T08:00:00.000Z',
          lifecycleStatus: 'in_progress',
          splits: [],
        },
        {
          id: 'PLAN-EXPIRED',
          customerId: 'CUST-001',
          productId: 'SKU-001',
          planStartDate: '2026-04-01',
          planEndDate: '2026-04-30',
          totalQtyTon: '20.000',
          totalBoxQty: 2000,
          planningBufferPct: '120',
          totalBufferedQtyTon: '24.000',
          totalBufferExtraQtyTon: '4.000',
          source: 'manual',
          status: 'confirmed',
          createdBy: null,
          createdAt: '2026-04-01T08:00:00.000Z',
          updatedAt: '2026-04-01T08:00:00.000Z',
          lifecycleStatus: 'expired',
          splits: [],
        },
      ],
      actualPickups: [
        {
          id: 'ORDER-RISK',
          customerId: 'CUST-001',
          warehouseId: 'WH-001',
          productId: 'SKU-001',
          outboundDate: '2026-09-03',
          qtyTon: '12.000',
          boxQty: 120,
          status: 'posted',
          isExpired: false,
          hasCoverageRisk: true,
          coverageShortageQtyTon: '4.000',
          source: 'manual',
          createdBy: null,
          createdAt: '2026-09-01T08:00:00.000Z',
          cancelledBy: null,
          cancelledAt: null,
          remark: null,
        },
        {
          id: 'ORDER-OTHER',
          customerId: 'CUST-002',
          warehouseId: 'WH-001',
          productId: 'SKU-001',
          outboundDate: '2026-09-03',
          qtyTon: '8.000',
          boxQty: 80,
          status: 'posted',
          isExpired: false,
          source: 'manual',
          createdBy: null,
          createdAt: '2026-09-01T08:00:00.000Z',
          cancelledBy: null,
          cancelledAt: null,
          remark: null,
        },
      ],
    }

    expect(buildDemandOrderSummary(data, 'CUST-001', '2026-09-03')).toEqual({
      currentPlanCount: 1,
      currentWeekEnd: '2026-09-06',
      currentWeekStart: '2026-08-31',
      orderCount: 1,
      orderQtyTon: 12,
      riskCount: 1,
      riskShortageQtyTon: 4,
      templateCount: 1,
      weekCount: 1,
      weekQtyTon: 12,
    })
    // The API returns the same group shortage on every order in that group.
    data.actualPickups.push({ ...data.actualPickups[0], id: 'ORDER-RISK-SECOND' })
    expect(buildDemandOrderSummary(data, 'CUST-001', '2026-09-03')).toMatchObject({
      orderCount: 2, orderQtyTon: 24, riskCount: 2, riskShortageQtyTon: 4,
    })
    data.actualPickups.push({ ...data.actualPickups[0], id: 'ORDER-NEXT-DAY', outboundDate: '2026-09-04' })
    expect(buildDemandOrderSummary(data, 'CUST-001', '2026-09-03').riskShortageQtyTon).toBe(8)
  })

  it('keeps the explicit all-customer scope and calculates only the supplied remaining plan tail', () => {
    expect(resolveWorkspaceCustomerId(customers, user, '__all_customers__')).toBe('__all_customers__')
    expect(isAllCustomersScope('__all_customers__')).toBe(true)
    expect(planRowsForCustomerScope([{ customerId: 'CUST-001' }, { customerId: 'CUST-002' }], '__all_customers__')).toHaveLength(2)
    expect(planAmplificationForSplit({ remainingQtyTon: '12.500' }, 'CUST-001', { 'CUST-001': '120' })).toEqual({
      percent: 120, remainingQtyTon: 12.5, extraQtyTon: 2.5, plannedQtyTon: 15,
    })
    expect(planAmplificationForSplit({}, 'CUST-001', { 'CUST-001': '120' })).toMatchObject({
      remainingQtyTon: null, extraQtyTon: null, plannedQtyTon: null,
    })
  })

  it('does not grant the opposite workspace permission from a one-sided key set', () => {
    expect(demandOrderWorkspaceGrants({
      ...user,
      modulePermissions: {
        effectivePermissionKeys: ['entry.demands.read', 'entry.demands.write'],
      },
    })).toEqual({
      canReadPlans: true,
      canEditPlans: true,
      canReadOrders: false,
      canEditOrders: false,
    })
    expect(demandOrderWorkspaceGrants({
      ...user,
      modulePermissions: {
        effectivePermissionKeys: ['entry.outbound_registration.read'],
      },
    })).toEqual({
      canReadPlans: false,
      canEditPlans: false,
      canReadOrders: true,
      canEditOrders: false,
    })
  })
})
