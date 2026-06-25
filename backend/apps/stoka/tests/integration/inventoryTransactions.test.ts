// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { QueryResult, QueryResultRow } from 'pg'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'
import { deleteInventory, updateInventory } from '../../server/modules/inventory/inventoryService'

type TestPool = Queryable & TransactionCapable

function queryResult<T extends QueryResultRow>(rows: T[] = [], rowCount = rows.length): QueryResult<T> {
  return {
    rows,
    rowCount,
    command: '',
    oid: 0,
    fields: [],
  } as QueryResult<T>
}

function createAuditFailingPool() {
  const events: string[] = []
  const inventoryRow = {
    id: 'INV-AUDIT-TXN',
    warehouse_id: 'WH-AUDIT-TXN',
    product_id: 'SKU-AUDIT-TXN',
    on_hand_qty_ton: '10.000',
    available_qty_ton: '10.000',
    allocated_qty_ton: '0.000',
    frozen_qty_ton: '0.000',
    safety_stock_qty_ton: '0.000',
    expiry_date: null,
    balance_date: '2026-06-01',
    update_source: 'manual',
    status: 'normal',
  }

  async function runQuery<T extends QueryResultRow>(
    target: 'pool' | 'client',
    text: string,
  ): Promise<QueryResult<T>> {
    const normalized = text.replace(/\s+/g, ' ').trim()
    events.push(`${target}:${normalized}`)

    if (['begin', 'commit', 'rollback'].includes(normalized)) {
      return queryResult<T>()
    }
    if (normalized.startsWith('select * from inventories where id = $1')) {
      return queryResult([inventoryRow] as T[])
    }
    if (normalized.startsWith('select 1 from warehouses where id = $1')) {
      return queryResult([{ exists: 1 }] as T[], 1)
    }
    if (normalized.startsWith('select 1 from products where id = $1')) {
      return queryResult([{ exists: 1 }] as T[], 1)
    }
    if (normalized.startsWith('insert into operation_logs')) {
      throw new Error('audit log unavailable')
    }
    if (
      normalized.startsWith('insert into inventories') ||
      normalized.startsWith('insert into inventory_snapshots') ||
      normalized.startsWith('delete from inventories')
    ) {
      return queryResult<T>([], 1)
    }

    throw new Error(`unexpected query: ${normalized}`)
  }

  const pool: TestPool = {
    query: <T extends QueryResultRow = QueryResultRow>(text: string) => runQuery<T>('pool', text),
    async connect(): Promise<TransactionClient> {
      const client: TransactionClient = {
        query: <T extends QueryResultRow = QueryResultRow>(text: string) => runQuery<T>('client', text),
        release: () => {
          events.push('client:release')
        },
      }
      return client
    },
  }

  return { events, pool }
}

describe('inventory audit transactions', () => {
  it('keeps inventory updates, snapshots and operation logs in one rollbackable transaction', async () => {
    const { events, pool } = createAuditFailingPool()

    await expect(updateInventory(pool, 'USER-ADMIN', 'INV-AUDIT-TXN', {
      onHandQtyTon: 25,
      balanceDate: '2026-06-02',
    })).rejects.toThrow('audit log unavailable')

    expect(events).toContain('client:begin')
    expect(events).toContain('client:rollback')
    expect(events).toContain('client:release')
    expect(events).not.toContain('client:commit')
    expect(events.some((event) => event.startsWith('pool:insert into inventories'))).toBe(false)
    expect(events.some((event) => event.startsWith('pool:insert into inventory_snapshots'))).toBe(false)
    expect(events.some((event) => event.startsWith('pool:insert into operation_logs'))).toBe(false)
  })

  it('keeps inventory deletion and operation logs in one rollbackable transaction', async () => {
    const { events, pool } = createAuditFailingPool()

    await expect(deleteInventory(pool, 'USER-ADMIN', 'INV-AUDIT-TXN')).rejects.toThrow('audit log unavailable')

    expect(events).toContain('client:begin')
    expect(events).toContain('client:rollback')
    expect(events).toContain('client:release')
    expect(events).not.toContain('client:commit')
    expect(events.some((event) => event.startsWith('pool:delete from inventories'))).toBe(false)
    expect(events.some((event) => event.startsWith('pool:insert into operation_logs'))).toBe(false)
  })
})
