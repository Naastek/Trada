import { describe, expect, it } from 'vitest'
import { newDb } from 'pg-mem'
import type { Pool } from 'pg'
import {
  FOLIO_CORE_SUPPLIER_SUBTYPES,
  FOLIO_ROLE_FIELD,
  FOLIO_SUPPLIER_SUBTYPE_FIELD,
  ensureCoreSchema,
  ensureFolioRoleModelMigrated,
  folioEntityRoles,
  folioEntitySupplierSubtypes,
  folioGroupRoles,
  isFolioCarrierEntity,
  isFolioCounterpartyEntity,
  isFolioCustomerEntity,
  isFolioCustomerGroup,
  isFolioGoodsSupplierEntity,
  isFolioOwnEntity,
  isFolioOwnGroup,
  isFolioSupplierOnlyGroup,
  previewFolioRoleModelMigration,
} from './index.js'

function createMemPool(): Pool {
  const db = newDb({ autoCreateForeignKeyIndices: true })
  const adapter = db.adapters.createPg()
  return new adapter.Pool() as unknown as Pool
}

describe('folioFields two-layer role helpers', () => {
  it('reads unified 角色 and 供应商细分 cleanly for groups and entities', () => {
    const ownGroup = { kind: 'groups', fields: { 集团名称: '我方集团', 角色: ['我方'] } }
    expect(isFolioOwnGroup(ownGroup)).toBe(true)
    expect(isFolioCustomerGroup(ownGroup)).toBe(false)
    expect(isFolioSupplierOnlyGroup(ownGroup)).toBe(false)

    const supplierGroup = { kind: 'groups', fields: { 集团名称: '星双耀', 角色: ['供应商'] } }
    expect(isFolioSupplierOnlyGroup(supplierGroup)).toBe(true)
    expect(isFolioCustomerGroup(supplierGroup)).toBe(false)

    const customerGroup = { kind: 'groups', fields: { 集团名称: '正新', 角色: ['客户'] } }
    expect(isFolioCustomerGroup(customerGroup)).toBe(true)
    expect(isFolioSupplierOnlyGroup(customerGroup)).toBe(false)

    const goodsAndLogistics = {
      kind: 'entities',
      fields: { 全名: '综合供应链', 角色: ['我方', '供应商'], 供应商细分: ['货品', '物流', '报关'] },
    }
    expect(isFolioOwnEntity(goodsAndLogistics)).toBe(true)
    expect(isFolioCounterpartyEntity(goodsAndLogistics)).toBe(true)
    expect(isFolioGoodsSupplierEntity(goodsAndLogistics)).toBe(true)
    expect(isFolioCarrierEntity(goodsAndLogistics)).toBe(true)
    expect(folioEntitySupplierSubtypes(goodsAndLogistics.fields)).toEqual(['货品', '物流', '报关'])

    const carrierOnly = {
      kind: 'entities',
      fields: { 全名: '物流车队', 角色: ['供应商'], 供应商细分: ['物流'] },
    }
    expect(isFolioCarrierEntity(carrierOnly)).toBe(true)
    expect(isFolioGoodsSupplierEntity(carrierOnly)).toBe(false)
  })

  it('remains backwards-compatible with legacy 主体用途 and 往来角色 fields', () => {
    const legacyDual = {
      kind: 'entities',
      fields: { 全名: '吉维尼', 主体用途: ['我方主体', '往来主体'], 往来角色: ['供应商'] },
    }
    expect(folioEntityRoles(legacyDual.fields)).toEqual(['我方', '供应商'])
    expect(folioEntitySupplierSubtypes(legacyDual.fields)).toEqual(['货品'])
    expect(isFolioOwnEntity(legacyDual)).toBe(true)
    expect(isFolioGoodsSupplierEntity(legacyDual)).toBe(true)

    const legacyCarrier = {
      kind: 'entities',
      fields: { 全名: '老物流商', 主体用途: ['往来主体'], 往来角色: ['物流商'] },
    }
    expect(folioEntityRoles(legacyCarrier.fields)).toEqual(['供应商'])
    expect(folioEntitySupplierSubtypes(legacyCarrier.fields)).toEqual(['物流'])
    expect(isFolioCarrierEntity(legacyCarrier)).toBe(true)
    expect(isFolioGoodsSupplierEntity(legacyCarrier)).toBe(false)

    const legacyCustomer = {
      kind: 'entities',
      fields: { 全名: '老客户', 主体用途: ['往来主体'], 往来角色: ['客户'] },
    }
    expect(isFolioCustomerEntity(legacyCustomer)).toBe(true)
    expect(folioGroupRoles({ 往来角色: ['客户', '供应商'] })).toEqual(['客户', '供应商'])
  })
})

describe('ensureFolioRoleModelMigrated', () => {
  it('seeds core supplier subtypes and idempotently migrates legacy groups, entities, and catalog_groupings', async () => {
    const pool = createMemPool()
    await ensureCoreSchema(pool)

    const opts = await pool.query<{ option_value: string; is_core: boolean }>(
      `SELECT option_value, is_core FROM folio.field_options WHERE kind = 'entities' AND field_name = $1 ORDER BY sort_order ASC`,
      [FOLIO_SUPPLIER_SUBTYPE_FIELD],
    )
    expect(opts.rows.map((r) => r.option_value)).toEqual([...FOLIO_CORE_SUPPLIER_SUBTYPES])
    expect(opts.rows.every((r) => r.is_core)).toBe(true)

    // Seed legacy records + groupings
    await pool.query(
      `INSERT INTO folio.records (id, kind, code, fields, version, availability) VALUES
       ('g1', 'groups', 'FG-000001', $1::jsonb, 1, 'available'),
       ('e1', 'entities', 'FE-000001', $2::jsonb, 1, 'available'),
       ('e2', 'entities', 'FE-000002', $3::jsonb, 2, 'available'),
       ('e3', 'entities', 'FE-000003', $4::jsonb, 1, 'available')`,
      [
        JSON.stringify({ 集团名称: '正新集团', 集团类型: '集团', 往来角色: ['客户'], 资料状态: '正常' }),
        JSON.stringify({ 全名: '恒伟实创', 主体用途: ['我方主体'], 往来角色: [], 资料状态: '正常' }),
        JSON.stringify({ 全名: '吉维尼', 主体用途: ['我方主体', '往来主体'], 往来角色: ['供应商'], 资料状态: '正常' }),
        JSON.stringify({ 全名: '顺丰物流', 主体用途: ['往来主体'], 往来角色: ['物流商'], 资料状态: '正常' }),
      ],
    )
    await pool.query(
      `INSERT INTO folio.catalog_groupings (kind, field) VALUES ('groups', '往来角色'), ('entities', '主体用途')`,
    )

    const preview = await previewFolioRoleModelMigration(pool)
    expect(preview.filter((row) => row.changed)).toHaveLength(4)

    const first = await ensureFolioRoleModelMigrated(pool)
    expect(first).toMatchObject({
      migratedGroups: 1,
      migratedEntities: 3,
      updatedGroupings: 2,
    })

    // Second run is strictly a no-op
    const second = await ensureFolioRoleModelMigrated(pool)
    expect(second).toMatchObject({
      migratedGroups: 0,
      migratedEntities: 0,
      updatedGroupings: 0,
    })

    const rows = (
      await pool.query<{ id: string; version: number; fields: Record<string, unknown> }>(
        `SELECT id, version, fields FROM folio.records ORDER BY id ASC`,
      )
    ).rows
    const byId = new Map(rows.map((r) => [r.id, r]))

    expect(byId.get('g1')?.version).toBe(2)
    expect(byId.get('g1')?.fields).toEqual({ 集团名称: '正新集团', [FOLIO_ROLE_FIELD]: ['客户'], 资料状态: '正常' })

    expect(byId.get('e1')?.version).toBe(2)
    expect(byId.get('e1')?.fields).toEqual({ 全名: '恒伟实创', [FOLIO_ROLE_FIELD]: ['我方'], [FOLIO_SUPPLIER_SUBTYPE_FIELD]: [], 资料状态: '正常' })

    expect(byId.get('e2')?.version).toBe(3)
    expect(byId.get('e2')?.fields).toEqual({
      全名: '吉维尼',
      [FOLIO_ROLE_FIELD]: ['供应商', '我方'].sort((a, b) => a.localeCompare(b)),
      [FOLIO_SUPPLIER_SUBTYPE_FIELD]: ['货品'],
      资料状态: '正常',
    })

    expect(byId.get('e3')?.version).toBe(2)
    expect(byId.get('e3')?.fields).toEqual({
      全名: '顺丰物流',
      [FOLIO_ROLE_FIELD]: ['供应商'],
      [FOLIO_SUPPLIER_SUBTYPE_FIELD]: ['物流'],
      资料状态: '正常',
    })

    const groupings = (await pool.query<{ kind: string; field: string }>(`SELECT kind, field FROM folio.catalog_groupings ORDER BY kind`)).rows
    expect(groupings).toEqual([
      { kind: 'entities', field: FOLIO_ROLE_FIELD },
      { kind: 'groups', field: FOLIO_ROLE_FIELD },
    ])
  })

  it('does not overwrite a concurrent normal business save and keeps version and revisions consistent', async () => {
    const pool = createMemPool()
    await ensureCoreSchema(pool)

    await pool.query(
      `INSERT INTO folio.records (id, kind, code, fields, version, availability)
       VALUES ('e-race', 'entities', 'FE-000099', $1::jsonb, 1, 'available')`,
      [JSON.stringify({ 全名: '原始名称', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '正常' })],
    )

    // Wrap pool to simulate a normal business save committing between migration's FOR UPDATE read and conditional UPDATE
    let injectedConcurrentSave = false
    const origConnect = pool.connect.bind(pool)
    const racingPool = Object.create(pool) as Pool
    racingPool.connect = (async () => {
      const conn = await origConnect()
      const origQuery = conn.query.bind(conn)
      conn.query = (async (sql: unknown, params?: unknown[]) => {
        const text = typeof sql === 'string' ? sql : ''
        if (!injectedConcurrentSave && text.includes('UPDATE folio.records') && text.includes('WHERE id = $1 AND version = $4')) {
          injectedConcurrentSave = true
          // Simulate concurrent business save updating 全名 and bumping version 1 -> 2 (still legacy or already new)
          await origQuery(
            `UPDATE folio.records
             SET fields = $1::jsonb, version = 2, updated_at = now()
             WHERE id = 'e-race'`,
            [JSON.stringify({ 全名: '业务并发保存的新名称', 角色: ['客户'], 供应商细分: [], 资料状态: '正常' })],
          )
          await origQuery(
            `INSERT INTO folio.record_revisions (id, record_id, version, fields, code, availability, source, actor_auth_user_id)
             VALUES ('rev-biz-2', 'e-race', 2, $1::jsonb, 'FE-000099', 'available', 'folio', 'biz-user')`,
            [JSON.stringify({ 全名: '业务并发保存的新名称', 角色: ['客户'], 供应商细分: [], 资料状态: '正常' })],
          )
        }
        return origQuery(sql as never, params as never)
      }) as typeof conn.query
      return conn
    }) as typeof pool.connect

    const result = await ensureFolioRoleModelMigrated(racingPool)
    expect(injectedConcurrentSave).toBe(true)
    // Because the concurrent business save already migrated the record to version 2, migration skips overwriting it
    expect(result.migratedEntities).toBe(0)

    const current = (await pool.query<{ version: number; fields: Record<string, unknown> }>(
      `SELECT version, fields FROM folio.records WHERE id = 'e-race'`,
    )).rows[0]!
    expect(current.version).toBe(2)
    expect(current.fields['全名']).toBe('业务并发保存的新名称')

    const revisions = (await pool.query<{ version: number; source: string; fields: Record<string, unknown> }>(
      `SELECT version, source, fields FROM folio.record_revisions WHERE record_id = 'e-race' ORDER BY version ASC`,
    )).rows
    expect(revisions).toHaveLength(1)
    expect(revisions[0]).toMatchObject({
      version: 2,
      source: 'folio',
      fields: { 全名: '业务并发保存的新名称', 角色: ['客户'], 供应商细分: [], 资料状态: '正常' },
    })
  })
})
