// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { QueryResult, QueryResultRow } from 'pg'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'
import { upsertInventory } from '../../server/modules/inventory/inventoryService'
import { createSeededTestApp } from '../fixtures/testApp'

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
    if (normalized.startsWith('select * from folio_business_snapshots') ||
        normalized.startsWith("select 'customers' as source_table") ||
        normalized.startsWith('select source_table, source_id, folio_record_id, status, field_bindings from folio_source_bindings') ||
        normalized.startsWith('insert into folio_business_snapshots')) return queryResult<T>()
    if (normalized.startsWith('select pg_advisory_xact_lock')) {
      return queryResult<T>()
    }
    if (normalized.startsWith('select id, warehouse_id, product_id from inventories where id in')) {
      return queryResult([{
        id: inventoryRow.id,
        warehouse_id: inventoryRow.warehouse_id,
        product_id: inventoryRow.product_id,
      }] as T[])
    }
    if (normalized.startsWith('select * from inventories where id = $1')) {
      return queryResult([inventoryRow] as T[])
    }
    if (normalized === 'select 1 from folio_intake_sources where source_table=$1 and source_id=$2 and business_ready=false' ||
        normalized === 'select availability from folio_source_availability where source_table=$1 and source_id=$2' ||
        normalized === 'select status,field_bindings from folio_source_bindings where source_table=$1 and source_id=$2') {
      return queryResult<T>()
    }
    if (normalized.startsWith('select 1 from warehouses where id = $1')) {
      return queryResult([{ exists: 1 }] as T[], 1)
    }
    if (normalized.startsWith('select box_weight_kg from products where id = $1')) {
      return queryResult([{ box_weight_kg: '16' }] as unknown as T[], 1)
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

function createConcurrentNewPairPool() {
  const events: string[] = []
  const inventories: Array<{
    id: string
    warehouse_id: string
    product_id: string
    on_hand_qty_ton: string

    balance_date: string | null
    update_source: string
    status: string
  }> = []
  let clientSequence = 0
  let advisoryLockHolder: number | null = null
  const advisoryLockQueue: Array<() => void> = []

  function releaseAdvisoryLock(clientId: number) {
    if (advisoryLockHolder !== clientId) return
    const next = advisoryLockQueue.shift()
    if (next) {
      next()
      return
    }
    advisoryLockHolder = null
  }

  async function acquireAdvisoryLock(clientId: number) {
    if (advisoryLockHolder === null) {
      advisoryLockHolder = clientId
      return
    }
    await new Promise<void>((resolve) => {
      advisoryLockQueue.push(() => {
        advisoryLockHolder = clientId
        resolve()
      })
    })
  }

  async function runQuery<T extends QueryResultRow>(
    clientId: number,
    text: string,
    values: unknown[] = [],
  ): Promise<QueryResult<T>> {
    const normalized = text.replace(/\s+/g, ' ').trim()
    events.push(`client${clientId}:${normalized}`)

    if (normalized === 'begin') return queryResult<T>()
    if (normalized.startsWith('select * from folio_business_snapshots') ||
        normalized.startsWith("select 'customers' as source_table") ||
        normalized.startsWith('select source_table, source_id, folio_record_id, status, field_bindings from folio_source_bindings') ||
        normalized.startsWith('insert into folio_business_snapshots')) return queryResult<T>()
    if (normalized === 'commit' || normalized === 'rollback') {
      releaseAdvisoryLock(clientId)
      return queryResult<T>()
    }
    if (normalized.startsWith('select pg_advisory_xact_lock')) {
      await acquireAdvisoryLock(clientId)
      return queryResult<T>()
    }
    if (normalized === 'select 1 from folio_intake_sources where source_table=$1 and source_id=$2 and business_ready=false' ||
        normalized === 'select availability from folio_source_availability where source_table=$1 and source_id=$2' ||
        normalized === 'select status,field_bindings from folio_source_bindings where source_table=$1 and source_id=$2') {
      return queryResult<T>()
    }
    if (normalized.startsWith('select 1 from warehouses where id = $1')) {
      return queryResult([{ exists: 1 }] as T[], 1)
    }
    if (normalized.startsWith('select box_weight_kg from products where id = $1')) {
      return queryResult([{ box_weight_kg: '16' }] as unknown as T[], 1)
    }
    if (
      normalized.startsWith('select id, warehouse_id, product_id, on_hand_qty_ton') &&
      normalized.includes('for update')
    ) {
      const [warehouseId, productId] = values
      const current = inventories.findLast((row) =>
        row.warehouse_id === warehouseId &&
        row.product_id === productId &&
        row.status === 'normal',
      )
      return queryResult((current ? [current] : []) as T[])
    }
    if (normalized.startsWith('insert into inventories')) {
      const [
        id,
        warehouseId,
        productId,
        onHandQtyTon,
        balanceDate,
        updateSource,
        status,
      ] = values as string[]
      const existing = inventories.find((row) => row.id === id)
      const next = {
        id,
        warehouse_id: warehouseId,
        product_id: productId,
        on_hand_qty_ton: onHandQtyTon,

        balance_date: balanceDate,
        update_source: updateSource,
        status,
      }
      if (existing) {
        Object.assign(existing, next)
      } else {
        inventories.push(next)
      }
      return queryResult<T>([], 1)
    }
    if (normalized.startsWith('insert into inventory_snapshots')) {
      return queryResult<T>([], 1)
    }

    throw new Error(`unexpected query: ${normalized}`)
  }

  const pool: TestPool = {
    query: (text: string, values?: unknown[]): never => {
      throw new Error(`unexpected pool query outside transaction: ${text} ${JSON.stringify(values ?? [])}`)
    },
    async connect(): Promise<TransactionClient> {
      clientSequence += 1
      const clientId = clientSequence
      const client: TransactionClient = {
        query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) =>
          runQuery<T>(clientId, text, values),
        release: () => {
          releaseAdvisoryLock(clientId)
          events.push(`client${clientId}:release`)
        },
      }
      return client
    },
  }

  return { events, inventories, pool }
}

describe('inventory audit transactions', () => {
  it('keeps inventory updates, snapshots and operation logs in one rollbackable transaction', async () => {
    const { events, pool } = createAuditFailingPool()

    await expect(upsertInventory(pool, 'USER-ADMIN', {
      id: 'INV-AUDIT-TXN', warehouseId: 'WH-AUDIT-TXN', productId: 'SKU-AUDIT-TXN',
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
    expect(events.some((event) => event.startsWith('client:insert into folio_business_snapshots'))).toBe(true)
    expect(events.some((event) => event.startsWith('pool:insert into folio_business_snapshots'))).toBe(false)
  })

  it('serializes source updates for a new warehouse and SKU without creating duplicate current balances', async () => {
    const { events, inventories, pool } = createConcurrentNewPairPool()
    const input = { warehouseId: 'WH-NEW-PAIR', productId: 'SKU-NEW-PAIR', balanceDate: '2026-06-02',
      updateSource: 'feishu_sheets', sourceSnapshotId: 'SOURCE-BATCH' }
    const [first, second] = await Promise.all([
      upsertInventory(pool, 'USER-ADMIN', { ...input, onHandQtyTon: 10 }, { skipOperationLog: true }),
      upsertInventory(pool, 'USER-ADMIN', { ...input, onHandQtyTon: 20 }, { skipOperationLog: true }),
    ])
    expect(first.id).toBe(second.id)
    expect(inventories).toHaveLength(1)
    expect(inventories[0].on_hand_qty_ton).toBe('20.000')
    expect(events.filter((event) => event.endsWith(':commit'))).toHaveLength(2)
  })

  it('rejects new inventory for archived or pending Folio warehouse identities before creating snapshots', async () => {
    const { pool } = await createSeededTestApp()
    const input = { warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 10 }
    const before = await pool.query('select count(*)::text as count from inventory_snapshots')
    await pool.query("insert into folio_source_availability(source_table,source_id,availability) values('warehouses','WH-001','archived')")
    await expect(upsertInventory(pool, 'USER-ADMIN', input)).rejects.toThrow('仓库')
    await pool.query("delete from folio_source_availability where source_table='warehouses' and source_id='WH-001'")
    await pool.query("insert into folio_source_bindings(id,source_table,source_id,folio_record_id,field_bindings,record_versions,status) values('fixture-binding','warehouses','WH-001','fixture-folio','{}','{}','pending')")
    await expect(upsertInventory(pool, 'USER-ADMIN', input)).rejects.toThrow('仓库')
    const after = await pool.query('select count(*)::text as count from inventory_snapshots')
    expect(after.rows).toEqual(before.rows)
  })

  it('reuses the normal warehouse and product identity when an adapter omits an id', async () => {
    const { pool } = await createSeededTestApp()
    await pool.query('delete from shipments')
    await pool.query('delete from inventory_snapshots')
    await pool.query('delete from inventories')
    const first = await upsertInventory(pool, 'USER-ADMIN', {warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 10})
    const second = await upsertInventory(pool, 'USER-ADMIN', {warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 25})
    expect(second.id).toBe(first.id)
    const rows = await pool.query(`select id, on_hand_qty_ton from inventories
      where warehouse_id='WH-001' and product_id='SKU-001' and status='normal'`)
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0]?.id).toBe(first.id)
    expect(Number(rows.rows[0]?.on_hand_qty_ton)).toBe(25)
    const snapshots = await pool.query(`select count(*)::text as count from inventory_snapshots
      where warehouse_id='WH-001' and product_id='SKU-001'`)
    expect(snapshots.rows[0]?.count).toBe('2')
  })
})
