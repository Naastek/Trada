// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import {
  enrichCustomersWithPlanningMeta,
  getPlanningCustomerScope,
  listPlanningCustomers,
  savePlanningCustomers,
  sortAndFilterPlanningCustomers,
} from './planningCustomersService.js'

describe('planningCustomersService', () => {
  it('defaults to unconfigured (all customers enabled) and persists ordered selection without deleting data', async () => {
    const pool = await createTestPool()
    await pool.query(
      `insert into customers (id, customer_code, customer_name) values
        ('CUST-A', 'CUST-A', '客户甲'),
        ('CUST-B', 'CUST-B', '客户乙'),
        ('CUST-C', 'CUST-C', '客户丙')`,
    )

    const initialScope = await getPlanningCustomerScope(pool)
    expect(initialScope.configured).toBe(false)

    const initialList = await listPlanningCustomers(pool)
    expect(initialList.configured).toBe(false)
    expect(initialList.items.every((item) => item.enabled)).toBe(true)
    expect(initialList.items.map((item) => item.customerId)).toEqual(
      expect.arrayContaining(['CUST-A', 'CUST-B', 'CUST-C']),
    )

    const saved = await savePlanningCustomers(pool, undefined, {
      customerIds: ['CUST-C', 'CUST-A'],
    })
    expect(saved.configured).toBe(true)
    expect(saved.items.slice(0, 2).map((item) => [item.customerId, item.enabled, item.sortOrder])).toEqual([
      ['CUST-C', true, 0],
      ['CUST-A', true, 1],
    ])
    expect(saved.items.find((item) => item.customerId === 'CUST-B')).toMatchObject({
      enabled: false,
      sortOrder: null,
    })

    const scope = await getPlanningCustomerScope(pool)
    expect(scope.configured).toBe(true)
    expect(scope.enabledIds).toEqual(['CUST-C', 'CUST-A'])

    const filtered = sortAndFilterPlanningCustomers(
      [
        { id: 'CUST-A', customer_code: 'CUST-A' },
        { id: 'CUST-B', customer_code: 'CUST-B' },
        { id: 'CUST-C', customer_code: 'CUST-C' },
      ],
      scope,
    )
    expect(filtered.map((row) => row.id)).toEqual(['CUST-C', 'CUST-A'])

    const enriched = await enrichCustomersWithPlanningMeta(pool, [
      { id: 'CUST-A', customer_code: 'CUST-A' },
      { id: 'CUST-B', customer_code: 'CUST-B' },
      { id: 'CUST-C', customer_code: 'CUST-C' },
    ])
    expect(enriched).toEqual([
      { id: 'CUST-A', customer_code: 'CUST-A', planning_enabled: true, planning_sort_order: 1 },
      { id: 'CUST-B', customer_code: 'CUST-B', planning_enabled: false, planning_sort_order: null },
      { id: 'CUST-C', customer_code: 'CUST-C', planning_enabled: true, planning_sort_order: 0 },
    ])

    const remaining = await pool.query<{ id: string }>(
      "select id from customers where id in ('CUST-A', 'CUST-B', 'CUST-C') order by id",
    )
    expect(remaining.rows.map((row) => row.id)).toEqual(['CUST-A', 'CUST-B', 'CUST-C'])
  })

  it('rejects empty, duplicate, or unknown customer selections', async () => {
    const pool = await createTestPool()
    await pool.query(
      `insert into customers (id, customer_code, customer_name) values ('CUST-A', 'CUST-A', '客户甲')`,
    )
    await expect(savePlanningCustomers(pool, undefined, { customerIds: [] })).rejects.toThrow('请至少勾选一个参与计划的客户')
    await expect(savePlanningCustomers(pool, undefined, { customerIds: ['CUST-A', 'CUST-A'] })).rejects.toThrow('重复客户')
    await expect(savePlanningCustomers(pool, undefined, { customerIds: ['CUST-UNKNOWN'] })).rejects.toThrow('不存在')
  })
})
