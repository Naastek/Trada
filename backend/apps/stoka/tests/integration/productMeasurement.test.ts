// @vitest-environment node
import request from 'supertest'
import { readFile } from 'node:fs/promises'
import { newDb } from 'pg-mem'
import type { QueryResult, QueryResultRow } from 'pg'
import { describe, expect, it } from 'vitest'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createSeededTestApp } from '../fixtures/testApp'
import { backupTables } from '../../server/modules/backup/backupService'
import { assertProductActive, createProduct, deleteProduct, updateProduct } from '../../server/modules/masterData/masterDataService'
import { createSnapshotCapableTestPool } from '../fixtures/testDb'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'
import { productWeightFromMeasure } from '../../server/modules/shared/productPackaging'
import { resolveProductQuantity } from '../../server/modules/shared/productQuantity'

async function fixture() {
  const { app, pool } = await createSeededTestApp()
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return { agent, pool, app }
}

describe('structured product measurement and persistent inline unit choices', () => {
  it('promotes a pending specification atomically with the same id and never duplicates the visible product', async () => {
    const { agent, pool } = await fixture()
    const input = { id: 'UNIT-PROMOTE', productCode: 'PROMOTE-1', productName: '待转正规格', packageQuantity: 500, measureUnit: 'mL', packageUnit: '瓶' }
    await agent.post('/api/products').send(input).expect(409)
    await createProduct(pool, 'USER-ADMIN', input)
    const changed = await updateProduct(pool, 'USER-ADMIN', 'UNIT-PROMOTE', { packageQuantity: 500, measureUnit: 'g' })
    expect(changed).toMatchObject({ id: 'UNIT-PROMOTE', specification: '500 g/瓶', storageState: 'ready', boxWeightKg: '0.500' })
    const rows = (await agent.get('/api/products').expect(200)).body.rows.filter((p: { id: string }) => p.id === 'UNIT-PROMOTE')
    expect(rows).toHaveLength(1)
    expect(rows[0].storage_state).toBe('ready')
    expect((await pool.query("select lifecycle from pending_product_specifications where id = 'UNIT-PROMOTE'")).rows[0]).toEqual({ lifecycle: 'promoted' })
    await expect(updateProduct(pool, 'USER-ADMIN', 'UNIT-PROMOTE', { measureUnit: 'L' })).rejects.toThrow('请新增待配置产品')
    expect((await pool.query("select box_weight_kg from products where id = 'UNIT-PROMOTE'")).rows[0].box_weight_kg).toBe(0.5)
  })

  it('rejects id and code collisions across both stores before create, edit or promotion', async () => {
    const { agent, pool } = await fixture()
    const pending = { id: 'UNIT-IDENTITY', productCode: 'CODE-PENDING', productName: '待配置', packageQuantity: 2, measureUnit: 'L', packageUnit: '瓶' }
    await createProduct(pool, 'USER-ADMIN', pending)
    await expect(createProduct(pool, 'USER-ADMIN', { ...pending, id: 'SKU-001' })).rejects.toThrow()
    await expect(createProduct(pool, 'USER-ADMIN', { ...pending, id: 'UNIT-OTHER', productCode: 'SKU-001' })).rejects.toThrow()
    await expect(createProduct(pool, 'USER-ADMIN', { ...pending, id: 'UNIT-OTHER', measureUnit: 'kg' })).rejects.toThrow()
    await expect(createProduct(pool, 'USER-ADMIN', { ...pending, measureUnit: 'kg', productCode: 'CODE-OTHER' })).rejects.toThrow()
    await expect(updateProduct(pool, 'USER-ADMIN', 'UNIT-IDENTITY', { productCode: 'SKU-001', measureUnit: 'kg' })).rejects.toThrow()
    await expect(updateProduct(pool, 'USER-ADMIN', 'SKU-001', { productCode: 'CODE-PENDING' })).rejects.toThrow()
    await deleteProduct(pool, 'USER-ADMIN', 'UNIT-IDENTITY')
    await expect(createProduct(pool, 'USER-ADMIN', { ...pending, measureUnit: 'kg' })).rejects.toThrow()
    await agent.patch('/api/products/UNIT-IDENTITY').send({ measureUnit: 'kg' }).expect(409)
    await agent.delete('/api/products/UNIT-IDENTITY').expect(409)
  })

  it('rolls back an inserted product and lifecycle promotion when the audit fails', async () => {
    const db = await createSnapshotCapableTestPool()
    await createProduct(db.pool, undefined, { id: 'UNIT-ROLLBACK', productName: '原待配置', packageQuantity: 2, measureUnit: 'L', packageUnit: '瓶' })
    const events: string[] = []
    const transactional: Queryable & TransactionCapable = {
      query: db.pool.query.bind(db.pool),
      connect: async (): Promise<TransactionClient> => {
        const snapshot = db.snapshot()
        return {
          release() { events.push('release') },
          query: async <T extends QueryResultRow = QueryResultRow>(sql: string, values?: unknown[]): Promise<QueryResult<T>> => {
            events.push(sql)
            if (sql === 'rollback') { snapshot.restore(); return { rows: [], rowCount: 0 } as unknown as QueryResult<T> }
            if (sql === 'begin' || sql === 'commit') return { rows: [], rowCount: 0 } as unknown as QueryResult<T>
            if (sql.includes('insert into operation_logs') && values?.[2] === 'promote') throw new Error('injected promotion audit failure')
            return db.pool.query<T>(sql, values)
          },
        }
      },
    }
    await expect(updateProduct(transactional, undefined, 'UNIT-ROLLBACK', { measureUnit: 'kg' })).rejects.toThrow('injected promotion audit failure')
    expect(events).toContain('rollback')
    expect(events).not.toContain('commit')
    expect(events.findIndex((sql) => sql.includes('pg_advisory_xact_lock'))).toBeLessThan(events.findIndex((sql) => sql.includes('select * from products')))
    expect((await db.pool.query("select id from products where id = 'UNIT-ROLLBACK'")).rows).toEqual([])
    expect((await db.pool.query("select lifecycle, measure_unit from pending_product_specifications where id = 'UNIT-ROLLBACK'")).rows[0]).toEqual({ lifecycle: 'pending', measure_unit: 'L' })
  })

  it('adds the new model without mutating old records or removing required weight constraints', async () => {
    const db = newDb()
    db.public.none(`create table products (id text primary key, specification text not null, box_weight_kg numeric(12,3) not null, box_conversion_rate numeric(12,3) not null);
      insert into products values ('legacy', '旧人工说明', 16, 62.5);`)
    const migration = await readFile(new URL('../../drizzle/0041_product_measurement.sql', import.meta.url), 'utf8')
    expect(migration).not.toMatch(/DROP\s+NOT\s+NULL|INSERT\s+INTO|UPDATE\s+/i)
    db.public.none(migration.replaceAll('--> statement-breakpoint', ''))
    expect(db.public.one("select specification, box_weight_kg, box_conversion_rate from products where id = 'legacy'"))
      .toMatchObject({ specification: '旧人工说明', box_weight_kg: 16, box_conversion_rate: 62.5 })
    expect(() => db.public.none("insert into products(id, specification, box_weight_kg, box_conversion_rate) values ('bad', 'bad', null, null)"))
      .toThrow()
  })

  it('normalizes grams and tons without rounding, preserves legacy description, and prevents history changes', async () => {
    const { agent, pool } = await fixture()
    const response = await createProduct(pool, 'USER-ADMIN', {
      id: 'UNIT-BOTTLE', productName: '计量验收', packageQuantity: '500', measureUnit: 'G', packageUnit: '瓶', specification: '不能覆盖生成规格',
    })
    expect(response).toMatchObject({ specification: '500 g/瓶', boxWeightKg: '0.500', packageQuantity: '500.000', measureUnit: 'g' })
    const products = await agent.get('/api/products').expect(200)
    expect(products.body.rows.find((p: {id: string}) => p.id === 'UNIT-BOTTLE')).toMatchObject({ measure_unit: 'g', package_unit: '瓶' })
    await pool.query(`insert into inventories (id, warehouse_id, product_id, on_hand_qty_ton, status)
      values ('UNIT-HISTORY', 'WH-001', 'UNIT-BOTTLE', 1, 'normal')`)
    await updateProduct(pool, 'USER-ADMIN', 'UNIT-BOTTLE', { packageQuantity: '0.5', measureUnit: '千克' })
    await expect(updateProduct(pool, 'USER-ADMIN', 'UNIT-BOTTLE', { packageQuantity: '0.6', measureUnit: 'kg' })).rejects.toThrow('已有业务记录')
    await expect(updateProduct(pool, 'USER-ADMIN', 'UNIT-BOTTLE', { packageUnit: '桶' })).rejects.toThrow('已有业务记录')
    const old = (await pool.query('select specification from products where id = $1', ['SKU-001'])).rows[0]
    const edit = await updateProduct(pool, 'USER-ADMIN', 'SKU-001', { packageQuantity: '16', measureUnit: 'kg', packageUnit: '箱' })
    expect(edit.specificationNotes).toBe(old.specification)
    const businessSettings = await agent.patch('/api/products/UNIT-BOTTLE/business-settings').send({ specificationNotes: '本地业务备注' }).expect(200)
    expect(businessSettings.body.row).toMatchObject({ id: 'UNIT-BOTTLE', specificationNotes: '本地业务备注' })
    await agent.patch('/api/products/UNIT-BOTTLE').send({ specificationNotes: '不能从旧入口修改' }).expect(409)
    expect(productWeightFromMeasure('0.2', '吨')).toBe('200.000')
    expect(productWeightFromMeasure('0.2', 'MT')).toBe('200.000')
  })

  it('saves custom units without invented weight and rejects business quantities until configured', async () => {
    const { agent, pool } = await fixture()
    const response = await createProduct(pool, 'USER-ADMIN', { id: 'UNIT-VOLUME', productName: '容量验收', packageQuantity: 2, measureUnit: 'L', packageUnit: '瓶' })
    expect(response).toMatchObject({ specification: '2 L/瓶', boxWeightKg: null, boxConversionRate: null, storageState: 'pending' })
    await agent.get('/api/me').expect(200)
    const listed = await agent.get('/api/products').expect(200)
    expect(listed.body.rows.find((p: { id: string }) => p.id === 'UNIT-VOLUME')).toMatchObject({ storage_state: 'pending', box_weight_kg: null })
    await updateProduct(pool, 'USER-ADMIN', 'UNIT-VOLUME', { productName: '容量验收重命名' })
    await expect(assertProductActive(pool, 'UNIT-VOLUME')).rejects.toThrow('重量换算待配置')
    await agent.post('/api/inventories').send({ warehouseId: 'WH-001', productId: 'UNIT-VOLUME', onHandQtyTon: 1 }).expect(410)
    expect(() => resolveProductQuantity({ boxQty: 1000 }, { id: 'UNIT-VOLUME', box_weight_kg: null }, '数量', '包装数')).toThrow('重量换算待配置')
    expect((await pool.query('select id from products where id = $1', ['UNIT-VOLUME'])).rows).toEqual([])
    const stored = (await pool.query('select lifecycle, product_name, measure_unit from pending_product_specifications where id = $1', ['UNIT-VOLUME'])).rows[0]
    expect(stored).toEqual({ lifecycle: 'pending', product_name: '容量验收重命名', measure_unit: 'L' })
  })

  it('persists and deduplicates added choices with authorization and backup coverage', async () => {
    const { agent, pool, app } = await fixture()
    await request(app).post('/api/product-units').send({ kind: 'measure', name: 'L' }).expect(401)
    const ordinary = request.agent(app)
    await ordinary.post('/api/auth/login').send({ username: 'jessie', password: TEST_ONLY_PASSWORDS.compatibleUser }).expect(200)
    await ordinary.post('/api/product-units').send({ kind: 'measure', name: 'L' }).expect(403)
    await agent.post('/api/product-units').send({ kind: 'measure', name: ' KG ' }).expect(201)
    await agent.post('/api/product-units').send({ kind: 'measure', name: '公斤' }).expect(201)
    await agent.post('/api/product-units').send({ kind: 'package', name: '提' }).expect(201)
    await agent.post('/api/product-units').send({ kind: 'package', name: 'g' }).expect(400)
    await agent.post('/api/product-units').send({ kind: 'measure', name: ['L'] }).expect(400)
    await agent.post('/api/product-units').send({ kind: 'other', name: 'L' }).expect(400)
    const count = await pool.query("select count(*)::int as n from product_units where kind = 'measure' and name = 'kg'")
    expect(count.rows[0].n).toBe(1)
    await createProduct(pool, 'USER-ADMIN', { id: 'UNIT-EPHEMERAL', productName: '一次性', packageQuantity: 1, measureUnit: 'L', packageUnit: '提' })
    await deleteProduct(pool, 'USER-ADMIN', 'UNIT-EPHEMERAL')
    expect((await pool.query("select lifecycle from pending_product_specifications where id = 'UNIT-EPHEMERAL'")).rows[0]).toEqual({ lifecycle: 'deleted' })
    expect((await agent.get('/api/products').expect(200)).body.rows.some((p: { id: string }) => p.id === 'UNIT-EPHEMERAL')).toBe(false)
    const choices = await agent.get('/api/product-units').expect(200)
    expect(choices.body.rows).toContainEqual({ kind: 'package', name: '提' })
    expect(choices.body.rows).toContainEqual({ kind: 'measure', name: 'L' })
    expect(backupTables).toContain('product_units')
    expect(backupTables).toContain('pending_product_specifications')
  })

  it.each([
    { packageQuantity: '0.1', measureUnit: 'g' },
    { packageQuantity: '1.0001', measureUnit: 'kg' },
    { packageQuantity: '999999999', measureUnit: '吨' },
    { packageQuantity: '999999999', measureUnit: 'kg' },
    { packageQuantity: ['5'], measureUnit: 'kg' },
    { packageQuantity: '1e2', measureUnit: 'kg' },
    { packageQuantity: '0', measureUnit: 'kg' },
  ])('rejects invalid or lossy specification %j', async (input) => {
    const { pool } = await fixture()
    await expect(createProduct(pool, 'USER-ADMIN', { productName: '无效', packageUnit: '箱', ...input })).rejects.toThrow()
  })
})
