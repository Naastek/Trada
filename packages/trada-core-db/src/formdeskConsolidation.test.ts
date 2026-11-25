import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { newDb } from 'pg-mem'
import type { Pool } from 'pg'
import { afterEach, describe, expect, it } from 'vitest'
import { consolidateFormdeskToFolio } from './formdeskConsolidation.js'
import { ensureCoreSchema, syncSequencesToMax } from './sequences.js'

const tempDirs: string[] = []

function createTempFormdeskSqlite(): string {
  const dir = mkdtempSync(join(tmpdir(), 'formdesk-consolidation-'))
  tempDirs.push(dir)
  const dbPath = join(dir, 'formdesk.sqlite')
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(`
      pragma foreign_keys = on;
      create table users (id text primary key, username text not null);
      create table customers (
        id text primary key, name text not null, short_name text not null default '',
        created_by_user_id text not null default '',
        pickup_service_company_id text not null default '',
        delivery_service_company_id text not null default ''
      );
      create table service_companies (id text primary key, name text not null, short_name text not null default '');
      create table upstream_companies (id text primary key, name text not null, short_name text not null default '');
      create table products (
        id text primary key, official_name text not null, alias_name text not null default '',
        specification text not null default '', unit text not null default '', requires_contract integer not null default 0
      );
      create table warehouses (
        id text primary key, customer_id text not null, destination_name text not null,
        warehouse_name text not null, receiver_name text not null default '',
        receiver_phone text not null default '', receiver_address text not null default ''
      );
      create table folio_shared_warehouses (
        id text primary key, customer_id text, destination_name text not null,
        warehouse_name text not null, receiver_name text not null default '',
        receiver_phone text not null default '', receiver_address text not null default ''
      );
      create table contracts (
        id text primary key, customer_id text not null, contract_number text not null,
        contract_type text not null, added_date text not null, description text not null default ''
      );
      create table folio_source_bindings (
        resource_type text not null, source_id text not null, folio_record_id text not null,
        creator_user_id text not null default '', field_records_json text not null default '{}',
        status text not null default 'active', created_at text not null default '',
        activated_at text, updated_at text not null default '',
        binding_origin text not null default 'existing', pending_values_json text not null default '{}',
        primary key (resource_type, source_id)
      );
      create table folio_legacy_product_bindings (source_id text primary key, product_id text not null);
      create table user_customer_permissions (
        user_id text not null references users(id) on delete cascade,
        customer_id text not null references customers(id) on delete cascade,
        primary key (user_id, customer_id)
      );
      create table user_product_preferences (
        user_id text not null references users(id) on delete cascade,
        product_id text not null references products(id) on delete cascade,
        is_favorite integer not null check(is_favorite in (0, 1)),
        updated_at text not null,
        primary key (user_id, product_id)
      );
      create table user_customer_header_preferences (
        user_id text not null references users(id) on delete cascade,
        customer_id text not null references customers(id) on delete cascade,
        pickup_service_company_id text not null default '',
        delivery_service_company_id text not null default '',
        updated_at text not null,
        primary key (user_id, customer_id)
      );
      create table user_master_data_preferences (
        user_id text not null references users(id) on delete cascade,
        resource_type text not null, record_key text not null,
        created_at text not null, updated_at text not null,
        primary key (user_id, resource_type, record_key)
      );
      create table master_data_visibility_configurations (
        resource_type text not null, record_id text not null, user_ids text not null,
        primary key (resource_type, record_id)
      );
      create table signing_presets (
        id text primary key, name text not null, kind text not null,
        user_id text not null default '', service_company_id text not null default '',
        image_data text not null default 'data:image/png;base64,AAA'
      );
      create table document_export_evidence (export_id text primary key, draft_json text not null);

      insert into users values ('user-1', 'lizizhao');
      insert into service_companies values ('sc-hw', '恒伟实创（上海）食品科技有限公司', '恒伟实创');
      insert into upstream_companies values ('up-xsy', '星双耀食品供应链有限公司', '星双耀');
      insert into customers values
        ('cust-jg', '上海佳规供应链管理有限公司', '佳规', '', '', ''),
        ('cust-zx-group', '正新集团', '正新', '', '', ''),
        ('cust-bw', '贝沃（河南）食品有限公司', '贝沃', '', '', '');
      insert into products values
        ('prod-zwy', '紫维艺起酥油', '紫维艺', '16kg/箱', '箱', 1),
        ('prod-palm', '棕榈液油', '棕榈液油', '散装', '吨', 1),
        ('prod-arch', '奥尔良风味鸡腿排', '', '2.42kg*4袋箱', '箱', 1);
      insert into warehouses values
        ('wh-jj', 'cust-jg', '晋江', '晋江', '旧联系人-不应覆盖', '13900000000', '福建省晋江市旧地址'),
        ('wh-bw', 'cust-bw', '河南工厂', '河南工厂', '冯海', '15937145804', '河南省周口市西华县中华路759号');
      insert into folio_shared_warehouses values
        ('wh-stoka-sh', null, '上海仓', '上海仓', '', '', '');
      insert into contracts values
        ('con-1', 'cust-zx-group', '2026110502', 'upstream', '2026-11-08', ''),
        ('con-2', 'cust-jg', 'SALE-2026-01', 'downstream', '2026-11-09', '佳规销售合同');
      insert into user_customer_permissions values ('user-1', 'cust-jg'), ('user-1', 'cust-zx-group');
      insert into user_product_preferences values ('user-1', 'prod-zwy', 1, '2026-11-01T00:00:00.000Z');
      insert into user_customer_header_preferences values ('user-1', 'cust-jg', 'sc-hw', 'sc-hw', '2026-11-01T00:00:00.000Z');
      insert into user_master_data_preferences values ('user-1', 'products', 'local:prod-palm', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z');
      insert into master_data_visibility_configurations values ('serviceCompanies', 'sc-hw', '["user-1"]');
      insert into signing_presets values ('sp-1', '恒伟章', 'stamp', '', 'sc-hw', 'data:image/png;base64,KEEPME');
      insert into document_export_evidence values ('exp-1', '{"preserved":true}');
    `)
  } finally {
    db.close()
  }
  return dbPath
}

async function createMockCorePg(): Promise<Pool> {
  const mem = newDb()
  const { Pool: MemPool } = mem.adapters.createPg()
  const pool = new MemPool() as unknown as Pool
  const client = await pool.connect()
  try {
    await ensureCoreSchema(client)
    const records = [
      { id: 'fg-zx', kind: 'groups', code: 'FG-000001', avail: 'available', fields: { 集团名称: '正新集团', 简称: '正新', 往来角色: ['客户'] } },
      { id: 'fg-xsy', kind: 'groups', code: 'FG-000004', avail: 'available', fields: { 集团名称: '星双耀集团', 简称: '星双耀', 往来角色: ['供应商'] } },
      { id: 'fe-hw', kind: 'entities', code: 'FE-000001', avail: 'available', fields: { 全名: '恒伟实创（上海）食品科技有限公司', 简称: '恒伟实创', 主体用途: ['我方主体'], 所属集团: [] } },
      { id: 'fe-jg', kind: 'entities', code: 'FE-000005', avail: 'available', fields: { 全名: '上海佳规供应链管理有限公司', 简称: null, 主体用途: ['往来主体'], 往来角色: ['客户'], 所属集团: ['fg-zx'] } },
      { id: 'fe-xsy', kind: 'entities', code: 'FE-000008', avail: 'available', fields: { 全名: '星双耀食品供应链有限公司', 简称: '星双耀', 主体用途: ['往来主体'], 往来角色: ['供应商'], 所属集团: [] } },
      { id: 'fe-bw', kind: 'entities', code: 'FE-000017', avail: 'available', fields: { 全名: '贝沃（河南）食品有限公司', 简称: '贝沃', 主体用途: ['往来主体'], 往来角色: ['客户'], 所属集团: [] } },
      { id: 'fp-zwy', kind: 'products', code: 'FP-000003', avail: 'available', fields: { 产品全名: '紫维艺起酥油 16KG/箱', 产品名称: '紫维艺起酥油', 规格名称: '16 kg/箱', 包装单位: '箱', 每包装净含量: 16, 计量单位: 'kg', 资料状态: '正常' } },
      { id: 'fp-arch', kind: 'products', code: 'FP-000008', avail: 'archived', fields: { 产品全名: '奥尔良风味鸡腿排 9.68KG/箱', 产品名称: '奥尔良风味鸡腿排', 规格名称: '9.68 kg/箱', 资料状态: '归档' } },
      { id: 'fl-jj', kind: 'locations', code: 'FL-000001', avail: 'available', fields: { 仓库名称: '晋江', 所属集团: ['fg-zx'], 所在地区: null, 联系人: 'Folio现有联系人', 联系电话: '18888888888', 详细地址: 'Folio现有地址' } },
      { id: 'fl-stoka-sh', kind: 'locations', code: 'FL-000061', avail: 'available', fields: { 仓库名称: '上海仓', 所属集团: ['fg-xsy'], 所在地区: null, 联系人: null, 联系电话: null, 详细地址: null } },
    ]
    for (const r of records) {
      await client.query(
        `INSERT INTO folio.records (id, kind, code, fields, version, availability) VALUES ($1, $2, $3, $4::jsonb, 1, $5)`,
        [r.id, r.kind, r.code, JSON.stringify(r.fields), r.avail],
      )
    }
    // Existing Richer contract must remain untouched
    await client.query(
      `INSERT INTO folio.contracts (id, code, title, original_contract_number, contract_kind, document_nature, status)
       VALUES ('fc-richer', 'FC-000004', '正新合作协议2026', NULL, 'sale', 'framework', 'active')`,
    )
    await syncSequencesToMax(client)
  } finally {
    client.release()
  }
  return pool
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('consolidateFormdeskToFolio', () => {
  it('supports read-only dry-run without mutating PG or SQLite, then applies idempotently with strict 3 principles', async () => {
    const sqlitePath = createTempFormdeskSqlite()
    const pool = await createMockCorePg()

    // 1. Dry-run must report exact plan without writing PG or SQLite
    const dryReport = await consolidateFormdeskToFolio({ formdeskSqlitePath: sqlitePath, pool, dryRun: true })
    expect(dryReport.dryRun).toBe(true)
    expect(dryReport.conflicts).toHaveLength(0)
    expect(dryReport.summary.products).toMatchObject({ scanned: 3, inserted: 1, aligned: 1, skippedArchived: 1, conflicts: 0 })
    expect(dryReport.summary.warehouses).toMatchObject({ scanned: 3, inserted: 1, backfilled: 1, aligned: 1, conflicts: 0 })
    expect(dryReport.summary.contracts).toMatchObject({ scanned: 2, inserted: 2, conflicts: 0 })
    expect(dryReport.sqliteAlignment.applied).toBe(false)

    // Verify PG was untouched during dry-run
    const pgCountAfterDry = (await pool.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM folio.records`)).rows[0]!.cnt
    expect(pgCountAfterDry).toBe(10)
    const contractCountAfterDry = (await pool.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM folio.contracts`)).rows[0]!.cnt
    expect(contractCountAfterDry).toBe(1)

    // 2. Real run
    const report = await consolidateFormdeskToFolio({ formdeskSqlitePath: sqlitePath, pool, dryRun: false })
    expect(report.dryRun).toBe(false)
    expect(report.conflicts).toHaveLength(0)
    expect(report.sqliteAlignment.applied).toBe(true)

    // Check inserted product (棕榈液油 -> FP-000009)
    const palmRes = await pool.query<{ code: string; fields: Record<string, unknown> }>(
      `SELECT code, fields FROM folio.records WHERE kind = 'products' AND fields->>'产品名称' = '棕榈液油'`,
    )
    expect(palmRes.rows).toHaveLength(1)
    expect(palmRes.rows[0]!.code).toBe('FP-000009')
    expect(palmRes.rows[0]!.fields['规格名称']).toBe('散装')

    // Check archived product was NOT duplicated or unarchived
    const archRes = await pool.query<{ availability: string }>(
      `SELECT availability FROM folio.records WHERE kind = 'products' AND fields->>'产品名称' = '奥尔良风味鸡腿排'`,
    )
    expect(archRes.rows).toHaveLength(1)
    expect(archRes.rows[0]!.availability).toBe('archived')

    // Check backfill ONLY filled empty fields and NEVER overwrote Folio non-empty fields
    const jjRes = await pool.query<{ fields: Record<string, unknown>; version: number }>(
      `SELECT fields, version FROM folio.records WHERE id = 'fl-jj'`,
    )
    expect(jjRes.rows[0]!.fields['所在地区']).toBe('晋江')
    expect(jjRes.rows[0]!.fields['联系人']).toBe('Folio现有联系人')
    expect(jjRes.rows[0]!.fields['详细地址']).toBe('Folio现有地址')
    expect(jjRes.rows[0]!.version).toBe(2)

    // Check customer 佳规 got backfilled 简称
    const jgRes = await pool.query<{ fields: Record<string, unknown> }>(
      `SELECT fields FROM folio.records WHERE id = 'fe-jg'`,
    )
    expect(jgRes.rows[0]!.fields['简称']).toBe('佳规')

    // Check Stoka shared warehouse was NOT mutated
    const stokaWhRes = await pool.query<{ fields: Record<string, unknown>; version: number }>(
      `SELECT fields, version FROM folio.records WHERE id = 'fl-stoka-sh'`,
    )
    expect(stokaWhRes.rows[0]!.fields['所在地区']).toBeNull()
    expect(stokaWhRes.rows[0]!.version).toBe(1)

    // Check inserted customer warehouse (河南工厂 -> FL-000062, 所属集团: [])
    const bwWhRes = await pool.query<{ code: string; fields: Record<string, unknown> }>(
      `SELECT code, fields FROM folio.records WHERE kind = 'locations' AND fields->>'仓库名称' = '河南工厂'`,
    )
    expect(bwWhRes.rows).toHaveLength(1)
    expect(bwWhRes.rows[0]!.code).toBe('FL-000062')
    expect(bwWhRes.rows[0]!.fields['所属集团']).toEqual([])
    expect(bwWhRes.rows[0]!.fields['联系人']).toBe('冯海')

    // Check inserted contracts (FC-000005, FC-000006) + untouched Richer contract (FC-000004)
    const contractsRes = await pool.query<{
      id: string
      code: string
      original_contract_number: string | null
      contract_kind: string
      customer_group_id: string | null
    }>(`SELECT id, code, original_contract_number, contract_kind, customer_group_id FROM folio.contracts ORDER BY code`)
    expect(contractsRes.rows).toHaveLength(3)
    const upCon = contractsRes.rows.find((c) => c.original_contract_number === '2026110502')!
    expect(upCon.code).toBe('FC-000005')
    expect(upCon.contract_kind).toBe('purchase')
    expect(upCon.customer_group_id).toBe('fg-zx')
    // Upstream contract must NOT mislabel customer as counterparty
    const upParties = await pool.query(`SELECT * FROM folio.contract_parties WHERE contract_id = $1`, [upCon.id])
    expect(upParties.rows).toHaveLength(0)

    const saleCon = contractsRes.rows.find((c) => c.original_contract_number === 'SALE-2026-01')!
    expect(saleCon.contract_kind).toBe('sale')
    expect(saleCon.customer_group_id).toBe('fg-zx')
    const saleParties = await pool.query<{ entity_id: string; party_side: string }>(
      `SELECT entity_id, party_side FROM folio.contract_parties WHERE contract_id = $1`,
      [saleCon.id],
    )
    expect(saleParties.rows).toEqual([{ entity_id: 'fe-jg', party_side: 'counterparty' }])

    // Check FormDesk SQLite alignment & preservation of export evidence / signing images
    const db = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      expect(db.prepare(`SELECT * FROM document_export_evidence`).all()).toEqual([{ export_id: 'exp-1', draft_json: '{"preserved":true}' }])
      expect(db.prepare(`SELECT service_company_id, image_data FROM signing_presets WHERE id = 'sp-1'`).get()).toEqual({
        service_company_id: 'fe-hw',
        image_data: 'data:image/png;base64,KEEPME',
      })
      expect(db.prepare(`SELECT customer_id FROM user_customer_permissions WHERE user_id = 'user-1' ORDER BY customer_id`).all()).toEqual([
        { customer_id: 'fe-jg' },
      ])
      expect(db.prepare(`SELECT product_id FROM user_product_preferences WHERE user_id = 'user-1'`).all()).toEqual([
        { product_id: 'fp-zwy' },
      ])
      expect(db.prepare(`SELECT alias_name, unit, requires_contract FROM formdesk_product_settings WHERE product_id = 'fp-zwy'`).get()).toEqual({
        alias_name: '紫维艺',
        unit: '箱',
        requires_contract: 1,
      })
      expect(db.prepare(`SELECT customer_id FROM formdesk_warehouse_customers WHERE warehouse_id = 'fl-jj'`).get()).toEqual({
        customer_id: 'fe-jg',
      })
      expect(db.prepare(`SELECT record_id FROM master_data_visibility_configurations WHERE resource_type = 'serviceCompanies'`).get()).toEqual({
        record_id: 'fe-hw',
      })
    } finally {
      db.close()
    }

    // 3. Preserves user-saved product settings (requires_contract = 0 and cleared alias) across reruns (Point 7)
    const rwDb = new DatabaseSync(sqlitePath)
    try {
      rwDb.prepare(`UPDATE formdesk_product_settings SET alias_name = '', requires_contract = 0 WHERE product_id = 'fp-zwy'`).run()
    } finally {
      rwDb.close()
    }

    // 4. Second run must be 100% idempotent (0 inserts, 0 backfills, 0 conflicts) and preserve user-saved 0/empty settings
    const secondReport = await consolidateFormdeskToFolio({ formdeskSqlitePath: sqlitePath, pool, dryRun: false })
    expect(secondReport.conflicts).toHaveLength(0)
    expect(secondReport.abortedOnConflicts).toBe(false)
    for (const bucket of Object.values(secondReport.summary)) {
      expect(bucket.inserted).toBe(0)
      expect(bucket.backfilled).toBe(0)
      expect(bucket.conflicts).toBe(0)
    }
    const verifyDb = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      expect(verifyDb.prepare(`SELECT alias_name, requires_contract FROM formdesk_product_settings WHERE product_id = 'fp-zwy'`).get()).toEqual({
        alias_name: '',
        requires_contract: 0,
      })
    } finally {
      verifyDb.close()
    }
  })

  it('prevents cross-customer warehouse merges, preserves ungrouped purchase contract links, refuses role mutations, and aborts PG commit on conflicts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'formdesk-consolidation-edge-'))
    tempDirs.push(dir)
    const sqlitePath = join(dir, 'formdesk.sqlite')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.exec(`
        create table users (id text primary key, username text not null);
        create table customers (id text primary key, name text not null, short_name text not null default '', created_by_user_id text not null default '', pickup_service_company_id text not null default '', delivery_service_company_id text not null default '');
        create table service_companies (id text primary key, name text not null, short_name text not null default '');
        create table upstream_companies (id text primary key, name text not null, short_name text not null default '');
        create table products (id text primary key, official_name text not null, alias_name text not null default '', specification text not null default '', unit text not null default '', requires_contract integer not null default 0);
        create table warehouses (id text primary key, customer_id text not null, destination_name text not null, warehouse_name text not null, receiver_name text not null default '', receiver_phone text not null default '', receiver_address text not null default '');
        create table folio_shared_warehouses (id text primary key, customer_id text, destination_name text not null, warehouse_name text not null, receiver_name text not null default '', receiver_phone text not null default '', receiver_address text not null default '');
        create table contracts (id text primary key, customer_id text not null, contract_number text not null, contract_type text not null, added_date text not null, description text not null default '');
        create table folio_source_bindings (resource_type text not null, source_id text not null, folio_record_id text not null, creator_user_id text not null default '', field_records_json text not null default '{}', status text not null default 'active', created_at text not null default '', activated_at text, updated_at text not null default '', binding_origin text not null default 'existing', pending_values_json text not null default '{}', primary key (resource_type, source_id));
        insert into customers values
          ('c-bw1', '贝沃（河南）食品有限公司', '贝沃', '', '', ''),
          ('c-bw2', '另一无集团客户有限公司', '另客', '', '', '');
        insert into warehouses values
          ('wh-1', 'c-bw1', '河南工厂', '河南工厂', '冯海', '15937145804', '河南省周口市地址A'),
          ('wh-2', 'c-bw2', '河南工厂', '河南工厂', '张三', '13800001111', '河南省郑州市地址B');
        insert into contracts values
          ('con-ungrouped', 'c-bw1', 'BW-UP-2026', 'upstream', '2026-11-10', '贝沃上游采购');
      `)
    } finally {
      db.close()
    }

    const pool = await createMockCorePg()
    const cleanReport = await consolidateFormdeskToFolio({ formdeskSqlitePath: sqlitePath, pool, dryRun: false })
    expect(cleanReport.conflicts).toHaveLength(0)
    expect(cleanReport.abortedOnConflicts).toBe(false)
    // Two ungrouped customers with same warehouse name "河南工厂" MUST get 2 distinct Folio locations
    const henanLocs = await pool.query<{ code: string; fields: Record<string, unknown> }>(
      `SELECT code, fields FROM folio.records WHERE kind = 'locations' AND fields->>'仓库名称' = '河南工厂' ORDER BY code`,
    )
    expect(henanLocs.rows).toHaveLength(2)
    expect(henanLocs.rows.map((r) => r.fields['详细地址'])).toEqual(['河南省周口市地址A', '河南省郑州市地址B'])

    // Ungrouped purchase contract preserves customer link in formdesk_contract_customers
    const contractRow = (
      await pool.query<{ id: string }>(`SELECT id FROM folio.contracts WHERE original_contract_number = 'BW-UP-2026'`)
    ).rows[0]!
    const checkDb = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      expect(checkDb.prepare(`SELECT customer_id FROM formdesk_contract_customers WHERE contract_id = ?`).get(contractRow.id)).toEqual({
        customer_id: 'fe-bw',
      })
    } finally {
      checkDb.close()
    }

    // Now test conflict abort: incompatible role on existing Folio entity + direction mismatch on contract + Stoka bound warehouse
    const conflictSqlite = join(dir, 'conflict.sqlite')
    const cdb = new DatabaseSync(conflictSqlite)
    try {
      cdb.exec(`
        create table users (id text primary key, username text not null);
        create table customers (id text primary key, name text not null, short_name text not null default '', created_by_user_id text not null default '', pickup_service_company_id text not null default '', delivery_service_company_id text not null default '');
        create table service_companies (id text primary key, name text not null, short_name text not null default '');
        create table upstream_companies (id text primary key, name text not null, short_name text not null default '');
        create table products (id text primary key, official_name text not null, alias_name text not null default '', specification text not null default '', unit text not null default '', requires_contract integer not null default 0);
        create table warehouses (id text primary key, customer_id text not null, destination_name text not null, warehouse_name text not null, receiver_name text not null default '', receiver_phone text not null default '', receiver_address text not null default '');
        create table folio_shared_warehouses (id text primary key, customer_id text, destination_name text not null, warehouse_name text not null, receiver_name text not null default '', receiver_phone text not null default '', receiver_address text not null default '');
        create table contracts (id text primary key, customer_id text not null, contract_number text not null, contract_type text not null, added_date text not null, description text not null default '');
        create table folio_source_bindings (resource_type text not null, source_id text not null, folio_record_id text not null, creator_user_id text not null default '', field_records_json text not null default '{}', status text not null default 'active', created_at text not null default '', activated_at text, updated_at text not null default '', binding_origin text not null default 'existing', pending_values_json text not null default '{}', primary key (resource_type, source_id));
        -- Try to treat supplier-only entity 星双耀 as a customer (incompatible populated role!)
        insert into customers values ('c-bad-role', '星双耀食品供应链有限公司', '星双耀', '', '', '');
        -- Try to insert a valid new product in the same run (must be rolled back on conflict!)
        insert into products values ('p-should-rollback', '冲突回滚测试品', '', '10kg/箱', '箱', 1);
        -- Explicit binding pointing customer warehouse to Stoka warehouse fl-stoka-sh
        insert into warehouses values ('wh-bad-stoka', 'c-bad-role', '上海仓', '上海仓', '张三', '138', '地址');
        insert into folio_source_bindings values ('warehouses', 'wh-bad-stoka', 'fl-stoka-sh', '', '{}', 'active', '', null, '', 'existing', '{}');
        -- Contract with same number as FC-000004 (sale) but FormDesk says upstream (purchase)
        insert into contracts values ('con-bad-dir', 'c-bad-role', 'FC-000004', 'upstream', '2026-11-11', '');
      `)
    } finally {
      cdb.close()
    }

    const beforeCount = (await pool.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM folio.records`)).rows[0]!.cnt
    const conflictReport = await consolidateFormdeskToFolio({ formdeskSqlitePath: conflictSqlite, pool, dryRun: false })
    expect(conflictReport.abortedOnConflicts).toBe(true)
    expect(conflictReport.sqliteAlignment.applied).toBe(false)
    expect(conflictReport.conflicts.length).toBeGreaterThanOrEqual(3)
    // PG transaction MUST have been rolled back — 冲突回滚测试品 must NOT exist!
    const afterCount = (await pool.query<{ cnt: number }>(`SELECT count(*)::int AS cnt FROM folio.records`)).rows[0]!.cnt
    expect(afterCount).toBe(beforeCount)
    // Existing supplier entity role MUST remain untouched
    const xsyRoles = (await pool.query<{ fields: Record<string, unknown> }>(`SELECT fields FROM folio.records WHERE id = 'fe-xsy'`)).rows[0]!.fields['往来角色']
    expect(xsyRoles).toEqual(['供应商'])
  })

  it('materializes legacy customer-linked serviceCompany visibility onto Folio UUIDs and overrides stale SKU bindings in legacy_folio_id_aliases', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'formdesk-consolidation-vis-sku-'))
    tempDirs.push(dir)
    const sqlitePath = join(dir, 'formdesk.sqlite')
    const db = new DatabaseSync(sqlitePath)
    try {
      db.exec(`
        pragma foreign_keys = on;
        create table users (id text primary key, username text not null);
        create table customers (
          id text primary key, name text not null, short_name text not null default '',
          created_by_user_id text not null default '',
          pickup_service_company_id text not null default '',
          delivery_service_company_id text not null default ''
        );
        create table service_companies (id text primary key, name text not null, short_name text not null default '');
        create table upstream_companies (id text primary key, name text not null, short_name text not null default '');
        create table products (
          id text primary key, official_name text not null, alias_name text not null default '',
          specification text not null default '', unit text not null default '', requires_contract integer not null default 0
        );
        create table warehouses (
          id text primary key, customer_id text not null, destination_name text not null,
          warehouse_name text not null, receiver_name text not null default '',
          receiver_phone text not null default '', receiver_address text not null default ''
        );
        create table folio_shared_warehouses (
          id text primary key, customer_id text, destination_name text not null,
          warehouse_name text not null, receiver_name text not null default '',
          receiver_phone text not null default '', receiver_address text not null default ''
        );
        create table contracts (
          id text primary key, customer_id text not null, contract_number text not null,
          contract_type text not null, added_date text not null, description text not null default ''
        );
        create table folio_source_bindings (
          resource_type text not null, source_id text not null, folio_record_id text not null,
          creator_user_id text not null default '', field_records_json text not null default '{}',
          status text not null default 'active', created_at text not null default '',
          activated_at text, updated_at text not null default '',
          binding_origin text not null default 'existing', pending_values_json text not null default '{}',
          primary key (resource_type, source_id)
        );
        create table user_customer_permissions (
          user_id text not null references users(id) on delete cascade,
          customer_id text not null references customers(id) on delete cascade,
          primary key (user_id, customer_id)
        );
        create table master_data_visibility_configurations (
          resource_type text not null, record_id text not null, user_ids text not null,
          primary key (resource_type, record_id)
        );

        insert into users values ('user-a', 'alice'), ('user-b', 'bob');
        insert into service_companies values ('sc-hw', '恒伟实创（上海）食品科技有限公司', '恒伟实创');
        -- cust-jg links sc-hw as pickup_service_company_id, and NO explicit master_data_visibility_configurations row exists for sc-hw
        insert into customers values
          ('cust-jg', '上海佳规供应链管理有限公司', '佳规', '', 'sc-hw', ''),
          ('cust-bw', '贝沃（河南）食品有限公司', '贝沃', '', '', '');
        insert into user_customer_permissions values ('user-a', 'cust-jg'), ('user-b', 'cust-bw');
        -- Legacy product prod-zwy has a stale SKU binding in folio_source_bindings
        insert into products values ('prod-zwy', '紫维艺起酥油', '紫维艺', '16kg/箱', '箱', 1);
        insert into folio_source_bindings values ('products', 'prod-zwy', 'stale-sku-999', '', '{}', 'active', '', null, '', 'existing', '{}');
      `)
    } finally {
      db.close()
    }

    const pool = await createMockCorePg()
    const report = await consolidateFormdeskToFolio({ formdeskSqlitePath: sqlitePath, pool, dryRun: false })
    expect(report.conflicts).toHaveLength(0)
    expect(report.sqliteAlignment.applied).toBe(true)

    const verifyDb = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      // Point 1: sc-hw visibility must be materialized on Folio UUID fe-hw restricted ONLY to user-a (NOT user-b)
      const visRow = verifyDb.prepare(
        `SELECT user_ids FROM master_data_visibility_configurations WHERE resource_type = 'serviceCompanies' AND record_id = 'fe-hw'`,
      ).get() as { user_ids: string } | undefined
      expect(visRow).toBeDefined()
      expect(JSON.parse(visRow!.user_ids)).toEqual(['user-a'])

      // Point 3: legacy_folio_id_aliases for prod-zwy must point to unified parent product fp-zwy, NOT stale-sku-999
      const aliasRow = verifyDb.prepare(
        `SELECT folio_record_id FROM legacy_folio_id_aliases WHERE resource_type = 'products' AND legacy_source_id = 'prod-zwy'`,
      ).get() as { folio_record_id: string } | undefined
      expect(aliasRow).toEqual({ folio_record_id: 'fp-zwy' })
    } finally {
      verifyDb.close()
    }

    // Re-running consolidation must keep both materialized visibility and parent product alias intact
    const secondReport = await consolidateFormdeskToFolio({ formdeskSqlitePath: sqlitePath, pool, dryRun: false })
    expect(secondReport.conflicts).toHaveLength(0)
    const verifyDb2 = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      const aliasRow2 = verifyDb2.prepare(
        `SELECT folio_record_id FROM legacy_folio_id_aliases WHERE resource_type = 'products' AND legacy_source_id = 'prod-zwy'`,
      ).get() as { folio_record_id: string } | undefined
      expect(aliasRow2).toEqual({ folio_record_id: 'fp-zwy' })
    } finally {
      verifyDb2.close()
    }
  })
})
