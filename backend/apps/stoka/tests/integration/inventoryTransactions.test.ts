// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { describe, expect, it } from 'vitest'
import request from 'supertest'
import type { QueryResult, QueryResultRow } from 'pg'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'
import { adjustInventoryOnHand, deleteInventories, deleteInventory, updateInventory } from '../../server/modules/inventory/inventoryService'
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

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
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

function createBulkDeleteLockOrderPool() {
  const rows = [
    { id: 'INV-Z', warehouse_id: 'WH-Z', product_id: 'SKU-A' },
    { id: 'INV-A', warehouse_id: 'WH-A', product_id: 'SKU-Z' },
    { id: 'INV-B', warehouse_id: 'WH-A', product_id: 'SKU-A' },
  ].map((row) => ({
    ...row,
    on_hand_qty_ton: '10.000',
    allocated_qty_ton: '0.000',
    frozen_qty_ton: '0.000',
    safety_stock_qty_ton: '0.000',
    expiry_date: null,
    balance_date: '2026-06-01',
    update_source: 'manual',
    status: 'normal',
  }))
  const events: Array<{ text: string; values: unknown[] }> = []

  async function runQuery<T extends QueryResultRow>(text: string, values: unknown[] = []): Promise<QueryResult<T>> {
    const normalized = text.replace(/\s+/g, ' ').trim()
    events.push({ text: normalized, values })
    if (['begin', 'commit', 'rollback'].includes(normalized)) return queryResult<T>()
    if (normalized.startsWith('select id, warehouse_id, product_id from inventories where id in')) {
      return queryResult(rows.map(({ id, warehouse_id, product_id }) => ({ id, warehouse_id, product_id })) as T[])
    }
    if (normalized.startsWith('select pg_advisory_xact_lock')) return queryResult<T>()
    if (normalized.startsWith('select * from inventories where id = $1 for update')) {
      return queryResult(rows.filter((row) => row.id === values[0]) as T[])
    }
    if (
      normalized.startsWith('insert into inventory_snapshots')
      || normalized.startsWith('delete from inventories')
      || normalized.startsWith('insert into operation_logs')
    ) {
      return queryResult<T>([], 1)
    }
    throw new Error(`unexpected query: ${normalized}`)
  }

  const pool: TestPool = {
    query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => runQuery<T>(text, values),
    async connect(): Promise<TransactionClient> {
      return {
        query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => runQuery<T>(text, values),
        release: () => undefined,
      }
    },
  }
  return { events, pool }
}

function createDeltaPool() {
  const events: string[] = []
  const inventoryRow = {
    id: 'INV-DELTA-TXN',
    warehouse_id: 'WH-DELTA-TXN',
    product_id: 'SKU-DELTA-TXN',
    on_hand_qty_ton: '10.000',
    available_qty_ton: '10.000',
    allocated_qty_ton: '2.000',
    frozen_qty_ton: '1.000',
    safety_stock_qty_ton: '0.500',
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
    if (normalized.startsWith('select pg_advisory_xact_lock')) {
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
      return queryResult([inventoryRow] as T[])
    }
    if (
      normalized.startsWith('insert into inventories') ||
      normalized.startsWith('insert into inventory_snapshots')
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

function createConcurrentNewPairDeltaPool() {
  const events: string[] = []
  const inventories: Array<{
    id: string
    warehouse_id: string
    product_id: string
    on_hand_qty_ton: string
    available_qty_ton: string
    allocated_qty_ton: string
    frozen_qty_ton: string
    safety_stock_qty_ton: string
    expiry_date: string | null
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
    if (normalized === 'commit' || normalized === 'rollback') {
      releaseAdvisoryLock(clientId)
      return queryResult<T>()
    }
    if (normalized.startsWith('select pg_advisory_xact_lock')) {
      await acquireAdvisoryLock(clientId)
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
        availableQtyTon,
        allocatedQtyTon,
        frozenQtyTon,
        safetyStockQtyTon,
        expiryDate,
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
        available_qty_ton: availableQtyTon,
        allocated_qty_ton: allocatedQtyTon,
        frozen_qty_ton: frozenQtyTon,
        safety_stock_qty_ton: safetyStockQtyTon,
        expiry_date: expiryDate,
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
    expect(events.findIndex((event) => event.includes('select pg_advisory_xact_lock'))).toBeLessThan(
      events.findIndex((event) => event.includes('select * from inventories where id = $1 for update')),
    )
  })

  it('locks every inventory bucket before rows and uses one stable order for bulk deletion', async () => {
    const { events, pool } = createBulkDeleteLockOrderPool()

    await expect(deleteInventories(pool, 'USER-ADMIN', ['INV-Z', 'INV-A', 'INV-B'])).resolves.toHaveLength(3)

    const advisoryLocks = events.filter((event) => event.text.startsWith('select pg_advisory_xact_lock'))
    expect(advisoryLocks.map((event) => event.values)).toEqual([
      ['WH-A', 'SKU-A'],
      ['WH-A', 'SKU-Z'],
      ['WH-Z', 'SKU-A'],
    ])
    const lastAdvisoryLockIndex = events.findLastIndex((event) => event.text.startsWith('select pg_advisory_xact_lock'))
    const firstRowLockIndex = events.findIndex((event) => event.text.startsWith('select * from inventories where id = $1 for update'))
    expect(lastAdvisoryLockIndex).toBeLessThan(firstRowLockIndex)
    expect(events
      .filter((event) => event.text.startsWith('select * from inventories where id = $1 for update'))
      .map((event) => event.values[0])).toEqual(['INV-B', 'INV-A', 'INV-Z'])
  })

  it('locks the current inventory row before applying a shipment inventory delta', async () => {
    const { events, pool } = createDeltaPool()

    await expect(adjustInventoryOnHand(pool, 'USER-ADMIN', {
      warehouseId: 'WH-DELTA-TXN',
      productId: 'SKU-DELTA-TXN',
      deltaQtyTon: 5,
      source: 'shipment:SHIP-DELTA-TXN',
      balanceDate: '2026-06-02',
    })).resolves.toMatchObject({
      id: 'INV-DELTA-TXN',
      onHandQtyTon: '15.000',
      updateSource: 'shipment:SHIP-DELTA-TXN',
    })

    const lockIndex = events.findIndex((event) =>
      event.startsWith('client:select id, warehouse_id, product_id, on_hand_qty_ton') &&
      event.includes('for update'),
    )
    const writeIndex = events.findIndex((event) => event.startsWith('client:insert into inventories'))
    expect(lockIndex).toBeGreaterThan(-1)
    expect(writeIndex).toBeGreaterThan(lockIndex)
    expect(events).toContain('client:commit')
    expect(events).toContain('client:release')
  })

  it('serializes concurrent shipment inventory deltas for a brand-new warehouse and SKU', async () => {
    const { events, inventories, pool } = createConcurrentNewPairDeltaPool()

    const [first, second] = await Promise.all([
      adjustInventoryOnHand(pool, 'USER-ADMIN', {
        warehouseId: 'WH-NEW-PAIR',
        productId: 'SKU-NEW-PAIR',
        deltaQtyTon: 10,
        source: 'shipment:SHIP-NEW-PAIR-A',
        balanceDate: '2026-06-02',
      }),
      adjustInventoryOnHand(pool, 'USER-ADMIN', {
        warehouseId: 'WH-NEW-PAIR',
        productId: 'SKU-NEW-PAIR',
        deltaQtyTon: 15,
        source: 'shipment:SHIP-NEW-PAIR-B',
        balanceDate: '2026-06-02',
      }),
    ])

    expect(first).toMatchObject({ onHandQtyTon: '10.000' })
    expect(second).toMatchObject({ onHandQtyTon: '25.000' })
    expect(inventories).toHaveLength(1)
    expect(inventories[0]).toMatchObject({
      warehouse_id: 'WH-NEW-PAIR',
      product_id: 'SKU-NEW-PAIR',
      on_hand_qty_ton: '25.000',
      update_source: 'shipment:SHIP-NEW-PAIR-B',
    })
    expect(events.filter((event) => event.includes('select pg_advisory_xact_lock'))).toHaveLength(2)
  })
})

describe('inventory current bucket integrity', () => {
  it('computes available inventory in exact scale-3 units', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const base = { warehouseId: 'WH-001', productId: 'SKU-001', balanceDate: '2026-06-01' }

    const exactZero = await agent.post('/api/inventories').send({
      ...base,
      id: 'INV-EXACT-SCALE3',
      onHandQtyTon: '0.300',
      allocatedQtyTon: '0.100',
      frozenQtyTon: '0.200',
      safetyStockQtyTon: '0.000',
    }).expect(201)
    expect(exactZero.body.row.availableQtyTon).toBe('0.000')

    await agent.post('/api/inventories').send({
      ...base,
      id: 'INV-EXACT-NEGATIVE',
      onHandQtyTon: '0.299',
      allocatedQtyTon: '0.100',
      frozenQtyTon: '0.200',
      safetyStockQtyTon: '0.000',
    }).expect(400, { message: '可用库存不能小于 0' })
  })

  it('rejects direct inventory values outside non-negative numeric(12,3) boundaries', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const base = { warehouseId: 'WH-001', productId: 'SKU-001', balanceDate: '2026-06-01' }

    await agent.post('/api/inventories').send({ ...base, onHandQtyTon: '1.0001' }).expect(400)
    await agent.post('/api/inventories').send({ ...base, onHandQtyTon: '1000000000' }).expect(400)
    await agent.post('/api/inventories').send({ ...base, onHandQtyTon: '-0.001' }).expect(400)
  })

  it('updates the existing normal warehouse/product row when POST omits an id', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await pool.query('delete from shipments')
    await pool.query('delete from inventory_snapshots')
    await pool.query('delete from inventories')

    const first = await agent
      .post('/api/inventories')
      .send({ warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 10 })
      .expect(201)
    const second = await agent
      .post('/api/inventories')
      .send({ warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 25 })
      .expect(201)

    expect(second.body.row.id).toBe(first.body.row.id)
    const rows = await pool.query<{ id: string; on_hand_qty_ton: string }>(
      `select id, on_hand_qty_ton
       from inventories
       where warehouse_id = 'WH-001'
         and product_id = 'SKU-001'
         and status = 'normal'`,
    )
    expect(rows.rows).toHaveLength(1)
    expect(rows.rows[0]?.id).toBe(first.body.row.id)
    expect(Number(rows.rows[0]?.on_hand_qty_ton)).toBe(25)
    const snapshots = await pool.query<{ count: string }>(
      `select count(*)::text as count
       from inventory_snapshots
       where warehouse_id = 'WH-001'
         and product_id = 'SKU-001'`,
    )
    expect(snapshots.rows[0]?.count).toBe('2')
  })
})
