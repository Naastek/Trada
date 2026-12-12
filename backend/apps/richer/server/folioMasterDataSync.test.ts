import { DataType, newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import { createFolioContract } from '@trada/core-db/folio-master'
import { ensureCoreSchema, resolveLocalSourceId } from '@trada/core-db/folio-read'
import { syncFolioContractsToRicher } from './folioContractSync.js'
import { syncFolioMasterDataToRicher } from './folioMasterDataSync.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'

const admin = { authUserId: 'admin-1', displayName: '管理员', role: 'admin' as const, isPlatformAdmin: true }

async function createMasterDataFixture() {
  const db = newDb()
  db.public.registerFunction({
    name: 'hashtextextended',
    args: [DataType.text, DataType.integer],
    returns: DataType.bigint,
    implementation: () => 0,
  })
  db.public.registerFunction({
    name: 'pg_advisory_xact_lock',
    args: [DataType.bigint],
    returns: DataType.integer,
    implementation: () => 0,
  })
  const { Pool } = db.adapters.createPg()
  const rawPool = new Pool()
  const sanitizeSql = (sql: unknown) =>
    typeof sql === 'string'
      ? sql
          .replace(/\s+for\s+update(?:\s+of\s+[a-z0-9_,\s]+)?/gi, '')
          .replace(/\bwhere\s+true\s+and\s+/gi, 'where ')
      : sql
  const wrapQueryable = <T extends { query: (...args: unknown[]) => unknown }>(q: T): T => {
    const orig = q.query.bind(q)
    q.query = ((sql: unknown, ...rest: unknown[]) => orig(sanitizeSql(sql), ...rest)) as T['query']
    return q
  }
  wrapQueryable(rawPool)
  const origConnect = rawPool.connect.bind(rawPool)
  rawPool.connect = (async () => wrapQueryable(await origConnect())) as typeof rawPool.connect
  const pool = rawPool
  await ensureCoreSchema(pool)

  await pool.query(`
    CREATE TABLE categories (id text PRIMARY KEY, name text NOT NULL UNIQUE, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE customer_groups (id text PRIMARY KEY, name text NOT NULL UNIQUE, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE own_entities (id text PRIMARY KEY, name text NOT NULL UNIQUE, short_name text, tax_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE parties (id text PRIMARY KEY, name text NOT NULL UNIQUE, tax_id text, customer_group_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE party_roles (id text PRIMARY KEY, party_id text NOT NULL, role text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE party_contacts (id text PRIMARY KEY, party_id text NOT NULL, name text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT '', is_primary integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE customer_titles (id text PRIMARY KEY, customer_party_id text NOT NULL, name text NOT NULL, tax_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE products (id text PRIMARY KEY, code text NOT NULL UNIQUE, name text NOT NULL, category_id text NOT NULL, specification text, unit text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE trade_deals (id text PRIMARY KEY, code text NOT NULL UNIQUE, product_id text, customer_group_id text, customer_party_id text, owner_auth_user_id text NOT NULL DEFAULT 'admin-1', status text NOT NULL DEFAULT 'active');
    CREATE TABLE deal_leg_terms (id text PRIMARY KEY, terms_version_id text NOT NULL, direction text NOT NULL, party_id text NOT NULL);
    CREATE TABLE freight_orders (id text PRIMARY KEY, carrier_party_id text NOT NULL);
    CREATE TABLE settlement_periods (id text PRIMARY KEY, deal_id text NOT NULL, party_id text NOT NULL);
    CREATE TABLE legal_contracts (
      id text PRIMARY KEY, deal_id text, direction text NOT NULL, folio_contract_kind text, own_entity_id text, party_id text,
      customer_title_id text, contract_number text NOT NULL, title text, document_nature text, contract_structure text NOT NULL DEFAULT 'complete',
      currency text, quantity numeric(18,3), quantity_unit text, pricing_mode text NOT NULL DEFAULT 'unit_price',
      unit_price numeric(18,6), total_amount numeric(18,2), tax_basis text, tax_rate numeric(5,2), price_basis text, trade_term text,
      payment_days integer, execution_start_date date, execution_end_date date, signed_date date, effective_date date,
      expiry_date date, status text NOT NULL DEFAULT 'draft', current_revision integer NOT NULL DEFAULT 1,
      owner_auth_user_id text NOT NULL DEFAULT 'system', folio_contract_id text, folio_code text,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX uq_legal_contracts_folio_contract_id ON legal_contracts (folio_contract_id) WHERE folio_contract_id IS NOT NULL;
    CREATE TABLE legal_contract_revisions (
      id text PRIMARY KEY, contract_id text NOT NULL, revision_number integer NOT NULL, amendment_type text NOT NULL,
      change_reason text NOT NULL DEFAULT '', contract_number text NOT NULL, own_entity_id text, party_id text,
      customer_title_id text, currency text, quantity numeric(18,3), quantity_unit text, pricing_mode text NOT NULL DEFAULT 'unit_price',
      unit_price numeric(18,6), total_amount numeric(18,2), tax_basis text, tax_rate numeric(5,2), price_basis text, trade_term text,
      payment_days integer, execution_start_date date, execution_end_date date, signed_date date, effective_date date,
      expiry_date date, status text NOT NULL, created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE legal_contract_products (contract_id text NOT NULL, product_id text NOT NULL, sort_order integer NOT NULL);
    CREATE TABLE legal_contract_revision_products (contract_revision_id text NOT NULL, product_id text NOT NULL, sort_order integer NOT NULL);
    CREATE TABLE contract_lines (id text PRIMARY KEY, contract_id text NOT NULL, product_id text NOT NULL);
    CREATE TABLE documents (id text PRIMARY KEY, file_name text NOT NULL, mime_type text NOT NULL, byte_size integer NOT NULL, sha256 text NOT NULL, storage_key text NOT NULL, owner_auth_user_id text NOT NULL, contract_revision_id text, root_document_id text, version integer NOT NULL DEFAULT 1, is_current integer NOT NULL DEFAULT 1, document_kind text NOT NULL DEFAULT 'supporting', change_reason text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE document_links (id text PRIMARY KEY, document_id text NOT NULL, linked_type text NOT NULL, linked_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE contract_document_heads (contract_id text PRIMARY KEY, document_id text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE folio_source_bindings (
      id text PRIMARY KEY, source_table text NOT NULL, source_id text NOT NULL, folio_record_id text NOT NULL,
      field_bindings jsonb NOT NULL DEFAULT '{}'::jsonb, record_versions jsonb NOT NULL DEFAULT '{}'::jsonb,
      status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX uq_folio_source_bindings_source ON folio_source_bindings (source_table, source_id);
    CREATE UNIQUE INDEX uq_folio_source_bindings_folio ON folio_source_bindings (source_table, folio_record_id);
    CREATE TABLE folio_reference_snapshots (id text PRIMARY KEY, owner_type text NOT NULL, owner_id text NOT NULL, source_table text NOT NULL, source_record_id text NOT NULL, snapshot jsonb NOT NULL, is_current boolean NOT NULL DEFAULT true, selected_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now());
  `)

  return { pool, repo: new PostgresRicherBusinessRepository(pool) }
}

describe('Richer <-> Folio four master data auto-sync & binding self-healing', () => {
  it('heals dangling bindings, backfills missing records, propagates updates, and safely cleans 0-ref duplicates/ghosts', async () => {
    const { pool, repo } = await createMasterDataFixture()

    await pool.query(`INSERT INTO categories (id, name) VALUES ('cat-default', '未分类'), ('cat-fries', '薯条')`)

    // Seed Folio authoritative records matching production audit #277 scenarios
    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields, availability, version) VALUES
        ('fg-1', 'groups', 'FG-000001', '{"集团名称":"正新集团","往来角色":["客户"]}'::jsonb, 'available', 1),
        ('fg-2', 'groups', 'FG-000002', '{"集团名称":"星双耀集团","往来角色":["供应商"]}'::jsonb, 'available', 1),
        ('fg-3', 'groups', 'FG-000003', '{"集团名称":"塔斯汀","往来角色":["客户"]}'::jsonb, 'available', 1),
        ('fe-1', 'entities', 'FE-000001', '{"全名":"恒伟实创（上海）食品科技有限公司","简称":"恒伟实创","税号":"913100001","主体用途":["我方主体"]}'::jsonb, 'available', 1),
        ('fe-2', 'entities', 'FE-000002', '{"全名":"吉维尼（上海）实业发展有限公司","简称":"吉维尼","主体用途":["我方主体","往来主体"],"往来角色":["供应商"]}'::jsonb, 'available', 1),
        ('fe-21', 'entities', 'FE-000021', '{"全名":"上海实创食品科技有限公司","简称":"上海实创","主体用途":["我方主体"]}'::jsonb, 'available', 1),
        ('fe-16', 'entities', 'FE-000016', '{"全名":"湖北麦浪朵朵食品有限公司","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["fg-3"]}'::jsonb, 'available', 1),
        ('fp-2', 'products', 'FP-000002', '{"产品名称":"1/4细薯","产品全名":"1/4细薯 12KG","规格名称":"12 kg"}'::jsonb, 'available', 1),
        ('fp-8', 'products', 'FP-000008', '{"产品名称":"奥尔良风味鸡腿排","规格名称":"9.68 kg/箱"}'::jsonb, 'archived', 1),
        ('fp-9', 'products', 'FP-000009', '{"产品名称":"棕榈液油","规格名称":"散装"}'::jsonb, 'available', 1)
    `)

    // Seed drifted Richer local tables
    await pool.query(`INSERT INTO customer_groups (id, name) VALUES ('local-cg-zx', '正新集团')`)
    await pool.query(`INSERT INTO own_entities (id, name, short_name) VALUES ('local-own-1', '恒伟实创（上海）食品科技有限公司', null), ('local-own-2', '吉维尼（上海）实业发展有限公司', null)`)
    // Ghost party "正新集团" with 0 references, plus a dangling binding for fe-16
    await pool.query(`INSERT INTO parties (id, name) VALUES ('ghost-party-zx', '正新集团')`)
    await pool.query(`INSERT INTO party_roles (id, party_id, role) VALUES ('pr-ghost', 'ghost-party-zx', 'customer')`)
    await pool.query(`
      INSERT INTO folio_source_bindings (id, source_table, source_id, folio_record_id, status)
      VALUES ('dangling-1', 'parties', 'FOLIO-missing-row', 'fe-16', 'active')
    `)
    // Duplicate products: PRD-000001 (referenced by a deal) vs PRD-000003 (0 references)
    await pool.query(`
      INSERT INTO products (id, code, name, category_id, specification) VALUES
        ('prod-ref', 'PRD-000001', '1/4细薯', 'cat-fries', '12kg'),
        ('prod-dup', 'PRD-000003', '1/4细薯', 'cat-fries', '12kg')
    `)
    await pool.query(`INSERT INTO trade_deals (id, code, product_id) VALUES ('deal-1', 'DEAL-001', 'prod-ref')`)

    // Verify resolveLocalSourceId ignores dangling binding before sync
    expect(await resolveLocalSourceId(pool, 'parties', 'fe-16')).toBeNull()

    // Trigger explicit sync before pure read-only repository list methods
    await syncFolioMasterDataToRicher(pool)
    const [groups, ownEntities, parties, products] = await Promise.all([
      repo.listCustomerGroups(),
      repo.listOwnEntities(),
      repo.listParties(),
      repo.listProducts(),
    ])

    // 1. Customer groups: 正新集团 (existing bound) + 塔斯汀 (backfilled); supplier-only 星双耀集团 excluded
    expect(groups.map((g) => g.name)).toEqual(['塔斯汀', '正新集团'])
    expect(groups.find((g) => g.name === '正新集团')?.id).toBe('local-cg-zx')

    // 2. Own entities: all 3 present with shortName populated from Folio
    expect(ownEntities.map((o) => ({ name: o.name, shortName: o.shortName }))).toEqual([
      { name: '上海实创食品科技有限公司', shortName: '上海实创' },
      { name: '吉维尼（上海）实业发展有限公司', shortName: '吉维尼' },
      { name: '恒伟实创（上海）食品科技有限公司', shortName: '恒伟实创' },
    ])
    expect(ownEntities.find((o) => o.name.startsWith('恒伟实创'))?.id).toBe('local-own-1')

    // 3. Parties: dangling binding healed -> fe-16 restored with customer group 塔斯汀; fe-2 added as supplier; 0-ref ghost 正新集团 removed
    expect(parties.map((p) => p.name)).toEqual(['吉维尼（上海）实业发展有限公司', '湖北麦浪朵朵食品有限公司'])
    const mailang = parties.find((p) => p.name === '湖北麦浪朵朵食品有限公司')!
    expect(mailang.roles).toEqual(['customer'])
    expect(mailang.customerGroupName).toBe('塔斯汀')

    // 4. Products: referenced PRD-000001 bound & spec updated; 0-ref duplicate PRD-000003 removed; FP-000009 backfilled; archived FP-000008 skipped
    expect(products.map((p) => ({ id: p.id, code: p.code, name: p.name, spec: p.specification, categoryId: p.categoryId }))).toEqual([
      { id: 'fp-9', code: 'FP-000009', name: '棕榈液油', spec: '散装', categoryId: 'cat-default' },
      { id: 'prod-ref', code: 'PRD-000001', name: '1/4细薯', spec: '12 kg', categoryId: 'cat-fries' },
    ])

    // 5. Subsequent Folio rename & archive automatically propagate to Richer
    await pool.query(`
      UPDATE folio.records
      SET fields = '{"全名":"恒伟实创（上海）科技有限公司","简称":"恒伟新简称","税号":"913100001","主体用途":["我方主体"]}'::jsonb,
          version = 2
      WHERE id = 'fe-1'
    `)
    await pool.query(`
      UPDATE folio.records
      SET availability = 'archived', version = 2
      WHERE id = 'fp-9'
    `)

    await syncFolioMasterDataToRicher(pool)
    const updatedOwn = await repo.listOwnEntities()
    const hw = updatedOwn.find((o) => o.id === 'local-own-1')!
    expect(hw.name).toBe('恒伟实创（上海）科技有限公司')
    expect(hw.shortName).toBe('恒伟新简称')

    const updatedProducts = await repo.listProducts()
    expect(updatedProducts.find((p) => p.id === 'fp-9')?.status).toBe('inactive')

    // 6. Idempotent re-run produces identical results with no errors
    await syncFolioMasterDataToRicher(pool)
    expect((await repo.listProducts()).length).toBe(2)
  })

  it('auto-creates missing Folio product when syncing a Folio contract into Richer', async () => {
    const { pool } = await createMasterDataFixture()
    await pool.query(`INSERT INTO categories (id, name) VALUES ('cat-default', '未分类')`)
    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields, availability, version) VALUES
        ('fe-own', 'entities', 'FE-000001', '{"全名":"恒伟实创","简称":"恒伟","主体用途":["我方主体"]}'::jsonb, 'available', 1),
        ('fe-sup', 'entities', 'FE-000002', '{"全名":"爱味客","主体用途":["往来主体"],"往来角色":["供应商"]}'::jsonb, 'available', 1),
        ('fp-new', 'products', 'FP-000009', '{"产品名称":"棕榈液油","规格名称":"散装"}'::jsonb, 'available', 1)
    `)

    const folioContract = await createFolioContract(pool, {
      title: '棕榈液油采购合同',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-sup'],
      productIds: ['fp-new'],
      actorAuthUserId: admin.authUserId,
    })

    await syncFolioContractsToRicher(pool)

    const lc = (await pool.query<{ id: string }>('select id from legal_contracts where folio_contract_id = $1', [folioContract.id])).rows[0]
    expect(lc).toBeTruthy()
    const linkedProds = (await pool.query<{ product_id: string }>('select product_id from legal_contract_products where contract_id = $1', [lc!.id])).rows
    expect(linkedProds.map((r) => r.product_id)).toEqual(['fp-new'])
    const localProd = (await pool.query<{ code: string; name: string }>('select code, name from products where id = $1', ['fp-new'])).rows[0]
    expect(localProd).toEqual({ code: 'FP-000009', name: '棕榈液油' })
  })

  it('uses unified 角色 + 供应商细分 for on-demand party binding in deals and contract sync when no local party exists yet', async () => {
    const { pool, repo } = await createMasterDataFixture()
    await pool.query(`INSERT INTO categories (id, name) VALUES ('cat-default', '未分类')`)
    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields, availability, version) VALUES
        ('fe-own-only', 'entities', 'FE-000101', '{"全名":"纯我方主体","角色":["我方"],"供应商细分":[],"资料状态":"正常"}'::jsonb, 'available', 1),
        ('fe-cust-new', 'entities', 'FE-000102', '{"全名":"首次绑定客户","角色":["客户"],"供应商细分":[],"资料状态":"正常"}'::jsonb, 'available', 1),
        ('fe-carrier-new', 'entities', 'FE-000103', '{"全名":"首次绑定物流商","角色":["供应商"],"供应商细分":["物流"],"资料状态":"正常"}'::jsonb, 'available', 1)
    `)

    // 1. On-demand deal/execution lookup (repo_requireActiveParty): rejects pure 我方, binds 客户 & 物流商 with accurate roles
    await expect(
      (repo as unknown as { requireActiveParty: (c: typeof pool, id: string) => Promise<unknown> }).requireActiveParty(pool, 'fe-own-only'),
    ).rejects.toThrow('请选择启用的往来主体')

    const ensuredCust = await (repo as unknown as { requireActiveParty: (c: typeof pool, id: string) => Promise<{ id: string; name: string }> }).requireActiveParty(pool, 'fe-cust-new')
    expect(ensuredCust).toEqual({ id: 'fe-cust-new', name: '首次绑定客户' })
    const custRoles = (await pool.query<{ role: string }>('select role from party_roles where party_id = $1', ['fe-cust-new'])).rows.map((r) => r.role)
    expect(custRoles).toEqual(['customer'])

    // 2. On-demand contract sync for transport contract with unbound carrier entity (no local parties row yet)
    const transportContract = await createFolioContract(pool, {
      title: '华东冷链运输合同',
      contractKind: 'transport',
      documentNature: 'formal',
      ownEntityIds: ['fe-own-only'],
      counterpartyEntityIds: ['fe-carrier-new'],
      productIds: [],
      actorAuthUserId: admin.authUserId,
    })
    await syncFolioContractsToRicher(pool)

    const carrierRoles = (await pool.query<{ role: string }>('select role from party_roles where party_id = $1', ['fe-carrier-new'])).rows.map((r) => r.role)
    expect(carrierRoles).toEqual(['carrier'])
    const syncedContract = (await pool.query<{ party_id: string }>('select party_id from legal_contracts where folio_contract_id = $1', [transportContract.id])).rows[0]
    expect(syncedContract?.party_id).toBe('fe-carrier-new')
  })
})
