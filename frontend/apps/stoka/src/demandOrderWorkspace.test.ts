import { describe, expect, it } from 'vitest'
import { emptyData, type AppData, type User } from './types'
import {
  buildDemandOrderSummary,
  availableDefaultCustomerIds,
  dataForDefaultCustomers,
  orderedWorkspaceCustomers,
  prioritizeCustomerRows,
  demandOrderWorkspaceGrants,
  formatPlanPeriod,
  isAllCustomersScope,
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
  it('opens the configured customer group, preserving priority and a valid explicit URL', () => {
    const preferences = { ...user, defaultCustomerIds: ['CUST-002', 'CUST-001'], responsibleCustomerIds: ['CUST-001'] }
    expect(preferredCustomerId(customers, preferences)).toBe('__default_customers__')
    expect(resolveWorkspaceCustomerId(customers, preferences, '__default_customers__')).toBe('__default_customers__')
    expect(resolveWorkspaceCustomerId(customers, preferences, 'CUST-001')).toBe('CUST-001')
    expect(orderedWorkspaceCustomers(customers, preferences).map((row) => row.id)).toEqual(['CUST-002', 'CUST-001'])
    expect(availableDefaultCustomerIds([{ id: 'CUST-001' }], preferences)).toEqual(['CUST-001'])
    expect(resolveWorkspaceCustomerId([{ id: 'CUST-001' }], preferences, '__default_customers__')).toBe('CUST-001')
    expect(orderedWorkspaceCustomers(customers, { responsibleCustomerIds: ['CUST-002'] }).map((row) => row.id)).toEqual(['CUST-002', 'CUST-001'])
    const rows = [{ customerId: 'CUST-001', id: 1 }, { customerId: 'CUST-002', id: 2 }, { customerId: 'CUST-002', id: 3 }]
    expect(prioritizeCustomerRows(rows, preferences).map((row) => row.id)).toEqual([2, 3, 1])
    expect(rows.map((row) => row.id)).toEqual([1, 2, 3])
  })

  it('restricts the configured group to already loaded authorized data', () => {
    const scoped = dataForDefaultCustomers({
      ...emptyData,
      customerPlans: [{ id: 'PLAN-1', customerId: 'CUST-001' }, { id: 'PLAN-2', customerId: 'CUST-002' }] as AppData['customerPlans'],
      actualPickups: [{ id: 'ORDER-1', customerId: 'CUST-001' }, { id: 'ORDER-2', customerId: 'CUST-002' }] as AppData['actualPickups'],
    }, ['CUST-002', 'INACCESSIBLE'])
    expect(scoped.customerPlans.map((row) => row.id)).toEqual(['PLAN-2'])
    expect(scoped.actualPickups.map((row) => row.id)).toEqual(['ORDER-2'])
  })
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

  it('uses an explicit all-customer default without changing unset preference fallback or URL selection', () => {
    const allUser = { ...user, defaultCustomerId: null, defaultAllCustomers: true }
    expect(preferredCustomerId(customers, allUser)).toBe('__all_customers__')
    expect(resolveWorkspaceCustomerId(customers, allUser, null)).toBe('__all_customers__')
    expect(resolveWorkspaceCustomerId(customers, allUser, 'CUST-MISSING')).toBe('__all_customers__')
    expect(resolveWorkspaceCustomerId(customers, allUser, 'CUST-001')).toBe('CUST-001')
    expect(preferredCustomerId(customers, { ...allUser, defaultAllCustomers: false })).toBe('CUST-001')
  })

  it('uses a single-line month label only for a true calendar-month plan', () => {
    expect(formatPlanPeriod('2026-09-01', '2026-09-30', 2026)).toBe('9月份')
    expect(formatPlanPeriod('2025-09-01', '2025-09-30', 2026)).toBe('2025年9月份')
    expect(formatPlanPeriod('2026-09-02', '2026-09-30', 2026)).toBe('2026/09/02 至 2026/09/30')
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
          coverageKnown: true,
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
      upcomingOrderCount: 1,
      upcomingOrderQtyTon: 12,
      coverageUnknownCount: 0,
      nearTermOrderCount: 1,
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
    data.actualPickups.push(
      { ...data.actualPickups[0], id: 'ORDER-YESTERDAY', outboundDate: '2026-09-02' },
      { ...data.actualPickups[0], id: 'ORDER-FAR-FUTURE', outboundDate: '2026-10-01' },
      { ...data.actualPickups[0], id: 'ORDER-CANCELLED', status: 'cancelled' },
    )
    expect(buildDemandOrderSummary(data, 'CUST-001', '2026-09-03')).toMatchObject({
      upcomingOrderCount: 4, upcomingOrderQtyTon: 48,
      riskCount: 3, riskShortageQtyTon: 8, weekCount: 3, weekQtyTon: 36,
    })
    data.actualPickups.push({ ...data.actualPickups[0], id: 'ORDER-NOT-CALCULATED', coverageKnown: false, hasCoverageRisk: false, coverageShortageQtyTon: null })
    expect(buildDemandOrderSummary(data, 'CUST-001', '2026-09-03')).toMatchObject({
      coverageUnknownCount: 1, nearTermOrderCount: 4, riskShortageQtyTon: 8,
    })
    data.actualPickups.push({ ...data.actualPickups[0], id: 'ORDER-COVERED', coverageKnown: true, hasCoverageRisk: false, coverageShortageQtyTon: '0.000' })
    expect(buildDemandOrderSummary(data, 'CUST-001', '2026-09-03')).toMatchObject({
      coverageUnknownCount: 1, nearTermOrderCount: 5, riskShortageQtyTon: 8,
    })
  })

  it('keeps the explicit all-customer scope', () => {
    expect(resolveWorkspaceCustomerId(customers, user, '__all_customers__')).toBe('__all_customers__')
    expect(isAllCustomersScope('__all_customers__')).toBe(true)
    expect(planRowsForCustomerScope([{ customerId: 'CUST-001' }, { customerId: 'CUST-002' }], '__all_customers__')).toHaveLength(2)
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
