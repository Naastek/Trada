import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import {
  archiveFolioContractDraft,
  attachFolioContractFile,
  completeFolioContractDraft,
  createFolioContract,
  ensureCoreSchema,
  findFolioContractByFileSha256,
  getFolioContract,
  listFolioContractDrafts,
  listFolioContracts,
  listPriceFreeFolioContracts,
  nextFolioCode,
  previewNextFolioContractCode,
  resolveFolioRecordId,
  resolveLocalSourceId,
  runCoreDbMigration,
  runRicherContractSimplification,
  saveFolioContractDraft,
  syncSequencesToMax,
  toDateOnly,
  upsertFolioContractFromRicher,
  upsertFolioFile,
} from './index.js'

function createTestPool() {
  const db = newDb()
  const { Pool } = db.adapters.createPg()
  return new Pool()
}

describe('@trada/core-db', () => {
  it('allocates FG/FE/FP/FL/FC codes via native sequences and syncs past existing max', async () => {
    const pool = createTestPool()
    await ensureCoreSchema(pool)

    expect(await nextFolioCode(pool, 'groups')).toBe('FG-000001')
    expect(await nextFolioCode(pool, 'entities')).toBe('FE-000001')
    expect(await nextFolioCode(pool, 'products')).toBe('FP-000001')
    expect(await nextFolioCode(pool, 'locations')).toBe('FL-000001')
    expect(await nextFolioCode(pool, 'contracts')).toBe('FC-000001')

    await pool.query(
      `INSERT INTO folio.records (id, kind, code, fields) VALUES ('loc-68', 'locations', 'FL-000068', '{"仓库名称":"上海港仓"}'::jsonb)`,
    )
    const watermarks = await syncSequencesToMax(pool)
    expect(watermarks.locations).toBe(68)
    expect(await nextFolioCode(pool, 'locations')).toBe('FL-000069')
  })

  it('creates Folio contracts and supports 1:N Richer reuse with product union and SHA-256 file dedup', async () => {
    const pool = createTestPool()
    await ensureCoreSchema(pool)

    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('grp-1', 'groups', 'FG-000001', '{"集团名称":"正新集团"}'::jsonb),
        ('own-1', 'entities', 'FE-000001', '{"全名":"恒伟实创（上海）"}'::jsonb),
        ('sup-1', 'entities', 'FE-000002', '{"全名":"爱味客（上海）"}'::jsonb),
        ('prod-1', 'products', 'FP-000001', '{"产品名称":"1/4细薯"}'::jsonb),
        ('prod-2', 'products', 'FP-000002', '{"产品名称":"3/8粗薯"}'::jsonb)
    `)

    const c1 = await upsertFolioContractFromRicher(pool, {
      direction: 'purchase',
      contractStructure: 'framework',
      title: '恒伟实创-爱味客 2026年度采购框架合同',
      originalContractNumber: null,
      ownEntityId: 'own-1',
      counterpartyEntityId: 'sup-1',
      productIds: ['prod-1'],
      effectiveDate: '2026-09-01',
      expiryDate: '2027-03-31',
      mainFile: {
        fileName: '爱味客年度合同2026.pdf',
        mimeType: 'application/pdf',
        byteSize: 405864,
        sha256: 'abc123sha256',
        storageKey: 'contracts/awike-2026.pdf',
        ownerAuthUserId: 'user-1',
      },
      actorAuthUserId: 'user-1',
      actorDisplayName: '业务员A',
    })

    expect(c1.code).toBe('FC-000001')
    expect(c1.originalContractNumber).toBeNull()
    expect(c1.productIds).toEqual(['prod-1'])
    expect(c1.files).toHaveLength(1)

    // Reuse the same Folio contract for a second TradeDeal (prod-2) with the same PDF SHA-256
    const c2 = await upsertFolioContractFromRicher(pool, {
      folioContractId: c1.id,
      direction: 'purchase',
      contractStructure: 'framework',
      title: 'ignored on reuse',
      ownEntityId: 'own-1',
      counterpartyEntityId: 'sup-1',
      productIds: ['prod-2'],
      mainFile: {
        fileName: '爱味客年度合同2026.pdf',
        mimeType: 'application/pdf',
        byteSize: 405864,
        sha256: 'abc123sha256',
        storageKey: 'contracts/duplicate-key.pdf',
        ownerAuthUserId: 'user-1',
      },
      actorAuthUserId: 'user-1',
    })

    expect(c2.id).toBe(c1.id)
    expect(c2.code).toBe('FC-000001')
    expect(c2.productIds.sort()).toEqual(['prod-1', 'prod-2'])
    expect(c2.files).toHaveLength(1)
    expect((await listFolioContracts(pool)).length).toBe(1)

    // Direct Folio contract creation (e.g. tripartite or transport)
    const file = await upsertFolioFile(pool, {
      fileName: '三方协议.pdf',
      mimeType: 'application/pdf',
      byteSize: 1024,
      sha256: 'tri-sha',
      storageKey: 'contracts/tri.pdf',
      ownerAuthUserId: 'user-1',
    })
    const tri = await createFolioContract(pool, {
      title: '恒伟-爱味客-正新三方协议',
      contractKind: 'tripartite',
      documentNature: 'formal',
      ownEntityIds: ['own-1'],
      counterpartyEntityIds: ['sup-1'],
      customerGroupId: 'grp-1',
      partyRolesSummary: '恒伟实创(买方)；爱味客(卖方)',
      fileIds: [file.id],
      actorAuthUserId: 'user-1',
    })
    expect(tri.code).toBe('FC-000002')
    expect((await getFolioContract(pool, tri.id))?.partyRolesSummary).toBe('恒伟实创(买方)；爱味客(卖方)')
  })

  it('migrates folio.sqlite records and merges Richer physical contracts idempotently with dry-run support', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'trada-core-db-mig-'))
    const sqlitePath = path.join(dir, 'folio.sqlite')

    try {
      const sqlite = new DatabaseSync(sqlitePath)
      sqlite.exec(`
        CREATE TABLE folio_records (
          id text primary key, kind text not null, code text, fields_json text not null,
          version integer not null, availability text not null, created_at text not null, updated_at text not null
        );
        CREATE TABLE folio_record_revisions (
          record_id text not null, version integer not null, fields_json text not null, code text,
          availability text, source text not null, actor_auth_user_id text not null, created_at text not null
        );
        CREATE TABLE folio_contacts (
          id text primary key, entity_id text not null, name text not null, phone text not null,
          role_phones_json text not null, status text not null, version integer not null, created_at text not null, updated_at text not null
        );
        CREATE TABLE folio_record_changes (
          id text primary key, record_id text not null, kind text not null, version integer,
          action text not null, origin_system text not null, actor_auth_user_id text,
          detected_at text not null, before_fields_json text, after_fields_json text, note text
        );
        CREATE TABLE folio_capability_overrides (
          auth_user_id text primary key, denied_keys_json text not null, version integer not null, updated_at text not null
        );
        INSERT INTO folio_record_changes VALUES
          ('chg-1', 'own-1', 'entities', 1, 'updated', 'folio', 'user-1', '2026-01-02T00:00:00Z', '{"全名":"旧名"}', '{"全名":"恒伟实创（上海）"}', 'rename');
        INSERT INTO folio_capability_overrides VALUES
          ('user-2', '["records.write"]', 1, '2026-01-02T00:00:00Z');
        INSERT INTO folio_records VALUES
          ('grp-1', 'groups', 'FG-000005', '{"集团名称":"正新集团"}', 1, 'available', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
          ('own-1', 'entities', 'FE-000010', '{"全名":"恒伟实创（上海）","主体用途":["我方主体"]}', 1, 'available', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
          ('sup-1', 'entities', 'FE-000020', '{"全名":"爱味客（上海）","主体用途":["往来主体"]}', 1, 'available', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
          ('prod-1', 'products', 'FP-000001', '{"产品名称":"1/4细薯"}', 1, 'available', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
          ('prod-2', 'products', 'FP-000002', '{"产品名称":"3/8粗薯"}', 1, 'available', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
          ('loc-68', 'locations', 'FL-000068', '{"仓库名称":"上海港仓"}', 1, 'available', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      `)
      sqlite.close()

      const setupRicherTables = async (targetPool: ReturnType<typeof createTestPool>) => {
        await targetPool.query(`
          CREATE TABLE trade_deals (id text primary key, customer_group_id text, product_id text);
          CREATE TABLE documents (id text primary key, file_name text, mime_type text, byte_size integer, sha256 text, storage_key text);
          CREATE TABLE legal_contracts (
            id text primary key, deal_id text, direction text, contract_structure text, own_entity_id text,
            party_id text, contract_number text, signed_date date, effective_date date, expiry_date date,
            currency text, total_amount numeric(18,2), folio_contract_id text, folio_code text, created_at timestamptz default now()
          );
          CREATE TABLE contract_document_heads (contract_id text primary key, document_id text);

          INSERT INTO trade_deals VALUES ('deal-1', 'grp-1', 'prod-1'), ('deal-2', 'grp-1', 'prod-2');
          INSERT INTO documents VALUES
            ('doc-1', '爱味客年度合同2026.pdf', 'application/pdf', 405864, 'sha-awike', 'docs/awike1.pdf'),
            ('doc-2', '爱味客年度合同2026.pdf', 'application/pdf', 405864, 'sha-awike', 'docs/awike2.pdf');
          INSERT INTO legal_contracts (id, deal_id, direction, contract_structure, own_entity_id, party_id, contract_number, effective_date, expiry_date) VALUES
            ('lc-1', 'deal-1', 'purchase', 'framework', 'own-1', 'sup-1', '0', '2026-09-01', '2027-03-31'),
            ('lc-2', 'deal-2', 'purchase', 'framework', 'own-1', 'sup-1', '0', '2026-09-01', '2027-03-31');
          INSERT INTO contract_document_heads VALUES ('lc-1', 'doc-1'), ('lc-2', 'doc-2');
        `)
      }

      // 1. Dry-run produces full reconciliation report
      const dryPool = createTestPool()
      await setupRicherTables(dryPool)
      const dryReport = await runCoreDbMigration({ folioSqlitePath: sqlitePath, pool: dryPool, dryRun: true })
      expect(dryReport.dryRun).toBe(true)
      expect(dryReport.folioRecordsMigrated).toBe(6)
      expect(dryReport.richerContractsScanned).toBe(2)
      expect(dryReport.richerContractsMergedIntoFolio).toBe(1)
      expect(dryReport.richerContractsBound).toBe(2)
      expect(dryReport.contractMergeGroups[0]?.originalContractNumber).toBeNull()
      expect(dryReport.contractMergeGroups[0]?.productIds.sort()).toEqual(['prod-1', 'prod-2'])

      // 2. Apply mode commits and is idempotent on second run
      const pool = createTestPool()
      await setupRicherTables(pool)
      const applyReport = await runCoreDbMigration({ folioSqlitePath: sqlitePath, pool, dryRun: false })
      expect(applyReport.dryRun).toBe(false)
      expect(applyReport.folioRecordsMigrated).toBe(6)
      expect(applyReport.richerContractsMergedIntoFolio).toBe(1)
      expect(applyReport.sequenceWatermarks.locations).toBe(68)
      expect(applyReport.sequenceWatermarks.entities).toBe(20)
      expect(applyReport.sequenceWatermarks.groups).toBe(5)

      const boundRows = (await pool.query(`SELECT id, folio_contract_id, folio_code FROM legal_contracts ORDER BY id`)).rows
      expect(boundRows[0].folio_contract_id).toBe(boundRows[1].folio_contract_id)
      expect(boundRows[0].folio_code).toMatch(/^FC-\d{6}$/)

      const secondRun = await runCoreDbMigration({ folioSqlitePath: sqlitePath, pool, dryRun: false })
      expect(secondRun.richerContractsScanned).toBe(0)
      expect(secondRun.richerContractsMergedIntoFolio).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('migrates real Stoka feishuSheets inventory/shipment/config tables (including JSONB arrays) into stoka schema, fails on missing tables or conflicts, and excludes mock plans/orders', async () => {
    const sourcePool = createTestPool()
    const targetPool = createTestPool()

    const multiSheetSources = [
      { sheetName: '华东大仓', rowCount: 18 },
      { sheetName: '华南大仓', rowCount: 11 },
    ]

    await sourcePool.query(`
      CREATE TABLE feishu_inventory_settings (id text primary key, spreadsheet_token text, source_rules jsonb);
      CREATE TABLE inventories (id text primary key, qty numeric);
      CREATE TABLE shipment_schedule_snapshots (id text primary key, sheet_sources jsonb not null, warnings jsonb not null);
      CREATE TABLE customer_plans (id text primary key, note text);
      INSERT INTO feishu_inventory_settings VALUES ('cfg-1', 'sht-real-token', '{"totalRowPolicy":"skip"}'::jsonb);
      INSERT INTO inventories VALUES ('inv-1', 42.5);
      INSERT INTO shipment_schedule_snapshots VALUES
        ('snap-multi', '${JSON.stringify(multiSheetSources)}'::jsonb, '[]'::jsonb),
        ('snap-empty', '[]'::jsonb, '[]'::jsonb);
      INSERT INTO customer_plans VALUES ('mock-plan-1', 'unlaunched mock');
    `)

    // 1. Fails explicitly when target tables are missing (never silently skips!)
    await expect(
      runCoreDbMigration({
        pool: targetPool,
        stokaSourcePool: sourcePool,
        stokaTargetSchema: 'stoka',
        dryRun: false,
      }),
    ).rejects.toThrow(/Required target table "stoka"\."/)

    // 2. Create target tables and run migration
    await targetPool.query(`
      CREATE SCHEMA IF NOT EXISTS stoka;
      CREATE TABLE stoka.feishu_inventory_settings (id text primary key, spreadsheet_token text, source_rules jsonb);
      CREATE TABLE stoka.inventories (id text primary key, qty numeric);
      CREATE TABLE stoka.shipment_schedule_snapshots (id text primary key, sheet_sources jsonb not null, warnings jsonb not null);
      CREATE TABLE stoka.customer_plans (id text primary key, note text);
    `)

    const report = await runCoreDbMigration({
      pool: targetPool,
      stokaSourcePool: sourcePool,
      stokaTargetSchema: 'stoka',
      dryRun: false,
    })

    expect(report.stokaTablesMigrated.feishu_inventory_settings).toEqual({ inserted: 1, unchanged: 0, conflicted: 0 })
    expect(report.stokaTablesMigrated.inventories).toEqual({ inserted: 1, unchanged: 0, conflicted: 0 })
    expect(report.stokaTablesMigrated.shipment_schedule_snapshots).toEqual({ inserted: 2, unchanged: 0, conflicted: 0 })
    expect(report.stokaTablesMigrated.customer_plans).toBeUndefined()

    // Verify JSONB arrays (both multi-sheet array and empty []) survived intact without PG array corruption
    const snaps = (
      await targetPool.query<{ id: string; sheet_sources: unknown; warnings: unknown }>(
        `SELECT id, sheet_sources, warnings FROM stoka.shipment_schedule_snapshots ORDER BY id`,
      )
    ).rows
    expect(snaps).toEqual([
      { id: 'snap-empty', sheet_sources: [], warnings: [] },
      { id: 'snap-multi', sheet_sources: multiSheetSources, warnings: [] },
    ])

    // 3. Re-running idempotently reports unchanged (not inserted)
    const rerun = await runCoreDbMigration({
      pool: targetPool,
      stokaSourcePool: sourcePool,
      stokaTargetSchema: 'stoka',
      dryRun: false,
    })
    expect(rerun.stokaTablesMigrated.inventories).toEqual({ inserted: 0, unchanged: 1, conflicted: 0 })

    // 4. Conflicting target row fails explicitly instead of silently counting as migrated
    await targetPool.query(`UPDATE stoka.inventories SET qty = 999 WHERE id = 'inv-1'`)
    await expect(
      runCoreDbMigration({
        pool: targetPool,
        stokaSourcePool: sourcePool,
        stokaTargetSchema: 'stoka',
        dryRun: false,
      }),
    ).rejects.toThrow(/Conflicting row in "stoka"\."inventories"/)

    const plans = (await targetPool.query(`SELECT id FROM stoka.customer_plans`)).rows
    expect(plans).toHaveLength(0)
  })

  it('preserves local calendar DATE values without UTC -1 day shift and resolves folio_source_bindings', async () => {
    expect(toDateOnly(new Date(2026, 8, 1, 0, 0, 0))).toBe('2026-09-01')
    expect(toDateOnly(new Date(2026, 0, 1, 0, 0, 0))).toBe('2026-01-01')
    expect(toDateOnly('2027-03-31')).toBe('2027-03-31')

    const pool = createTestPool()
    await ensureCoreSchema(pool)
    await pool.query(`
      CREATE TABLE folio_source_bindings (
        id text primary key, source_table text not null, source_id text not null,
        folio_record_id text not null, status text not null default 'active', updated_at timestamptz default now()
      );
      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('folio-own-1', 'entities', 'FE-000001', '{"全名":"恒伟实创"}'::jsonb),
        ('folio-prod-1', 'products', 'FP-000002', '{"产品名称":"1/4细薯"}'::jsonb);
      INSERT INTO folio_source_bindings (id, source_table, source_id, folio_record_id, status) VALUES
        ('b-1', 'own_entities', 'local-own-uuid', 'folio-own-1', 'active'),
        ('b-2', 'products', 'local-prod-uuid', 'folio-prod-1', 'active');
    `)

    expect(await resolveFolioRecordId(pool, 'own_entities', 'folio-own-1')).toBe('folio-own-1')
    expect(await resolveFolioRecordId(pool, 'own_entities', 'local-own-uuid')).toBe('folio-own-1')
    expect(await resolveFolioRecordId(pool, 'products', 'local-prod-uuid')).toBe('folio-prod-1')
    expect(await resolveFolioRecordId(pool, 'products', 'nonexistent')).toBeNull()
  })

  it('reconciles 4 duplicate Richer contracts & 3 deals into strict 2=2 alignment, repairs Folio dates/links, supports dry-run and is idempotent', async () => {
    const setupProdLikeDb = async () => {
      const pool = createTestPool()
      await ensureCoreSchema(pool)
      await pool.query(`
        CREATE TABLE customer_groups (id text primary key, name text not null);
        CREATE TABLE business_portfolios (id text primary key, customer_group_id text not null, name text not null);
        CREATE TABLE trade_deals (
          id text primary key, code text not null, customer_group_id text, business_portfolio_id text,
          product_id text, owner_auth_user_id text not null, status text not null default 'active',
          created_at timestamptz not null default now(), updated_at timestamptz not null default now()
        );
        CREATE TABLE legal_contracts (
          id text primary key, deal_id text not null, direction text not null, contract_structure text not null,
          own_entity_id text, party_id text not null, contract_number text not null,
          signed_date date, effective_date date, expiry_date date,
          execution_start_date date, execution_end_date date,
          currency text, quantity numeric(18,3), quantity_unit text, pricing_mode text not null default 'unit_price',
          unit_price numeric(18,6), total_amount numeric(18,2), status text not null default 'draft',
          current_revision int not null default 1, folio_contract_id text, folio_code text,
          created_at timestamptz not null default now(), updated_at timestamptz not null default now()
        );
        CREATE UNIQUE INDEX uq_legal_contracts_identity ON legal_contracts (deal_id, direction, contract_number);
        CREATE TABLE legal_contract_revisions (
          id text primary key, contract_id text not null, revision_number int not null, contract_number text not null
        );
        CREATE TABLE legal_contract_products (contract_id text not null, product_id text not null, sort_order int not null);
        CREATE TABLE legal_contract_revision_products (contract_revision_id text not null, product_id text not null, sort_order int not null);
        CREATE TABLE contract_links (
          id text primary key, deal_id text not null, purchase_contract_id text not null, sale_contract_id text not null
        );
        CREATE TABLE documents (
          id text primary key, file_name text not null, mime_type text not null, byte_size int not null,
          sha256 text not null, storage_key text not null, contract_revision_id text,
          document_kind text not null default 'supporting', is_current int not null default 1,
          created_at timestamptz not null default now()
        );
        CREATE TABLE document_links (
          id text primary key, document_id text not null, linked_type text not null, linked_id text not null
        );
        CREATE TABLE contract_document_heads (contract_id text primary key, document_id text not null);
        CREATE TABLE input_drafts (
          id text primary key, deal_id text, target_id text, status text not null, fields jsonb not null default '{}'::jsonb
        );
        CREATE TABLE folio_source_bindings (
          id text primary key, source_table text not null, source_id text not null,
          folio_record_id text not null, status text not null default 'active', updated_at timestamptz default now()
        );

        -- Folio canonical records (different UUIDs from Richer local UUIDs!)
        INSERT INTO folio.records (id, kind, code, fields) VALUES
          ('fg-zx', 'groups', 'FG-000001', '{"集团名称":"正新集团"}'::jsonb),
          ('fe-hw', 'entities', 'FE-000001', '{"全名":"恒伟实创"}'::jsonb),
          ('fe-aw', 'entities', 'FE-000011', '{"全名":"爱味客"}'::jsonb),
          ('fe-zx', 'entities', 'FE-000013', '{"全名":"上海正新"}'::jsonb),
          ('fp-thin', 'products', 'FP-000002', '{"产品名称":"1/4细薯"}'::jsonb),
          ('fp-thick', 'products', 'FP-000006', '{"产品名称":"3/8粗薯"}'::jsonb);

        INSERT INTO folio_source_bindings (id, source_table, source_id, folio_record_id) VALUES
          ('b1', 'customer_groups', 'local-cg-zx', 'fg-zx'),
          ('b2', 'own_entities', 'local-own-hw', 'fe-hw'),
          ('b3', 'parties', 'local-sup-aw', 'fe-aw'),
          ('b4', 'parties', 'local-cus-zx', 'fe-zx'),
          ('b5', 'products', 'local-p-thin', 'fp-thin'),
          ('b6', 'products', 'local-p-thick', 'fp-thick');

        -- Damaged Folio contracts: shifted -1 day, empty parties/products/group, missing quotation PDF
        INSERT INTO folio.files (id, file_name, mime_type, byte_size, sha256, storage_key, owner_auth_user_id) VALUES
          ('ff-aw', '爱味客年度合同2026.pdf', 'application/pdf', 405864, 'sha-awike', 'docs/aw.pdf', 'u1'),
          ('ff-zx', '正新合作协议2026.pdf', 'application/pdf', 194523, 'sha-zx', 'docs/zx.pdf', 'u1');
        INSERT INTO folio.contracts (id, code, title, contract_kind, document_nature, signed_date, effective_date, expiry_date, status, version) VALUES
          ('fc-3', 'FC-000003', '爱味客年度合同2026', 'purchase', 'framework', NULL, '2026-08-31', '2027-03-30', 'active', 1),
          ('fc-4', 'FC-000004', '正新合作协议2026', 'sale', 'framework', '2025-12-31', '2025-12-31', '2026-12-30', 'active', 1);
        INSERT INTO folio.contract_files (contract_id, file_id, sort_order) VALUES ('fc-3', 'ff-aw', 0), ('fc-4', 'ff-zx', 0);

        -- Richer 2 portfolios, 3 deals (2 split fries deals + 1 tasting butter deal)
        INSERT INTO customer_groups VALUES ('local-cg-tst', '塔斯汀'), ('local-cg-zx', '正新集团');
        INSERT INTO business_portfolios VALUES ('bp-tst', 'local-cg-tst', '乳制品'), ('bp-zx', 'local-cg-zx', '薯条');
        INSERT INTO trade_deals (id, code, customer_group_id, business_portfolio_id, product_id, owner_auth_user_id, created_at) VALUES
          ('deal-tst', '20260820-TST-001', 'local-cg-tst', 'bp-tst', 'local-p-butter', 'johnson', '2026-08-20T01:00:00Z'),
          ('deal-zx-1', '20260824-ZXJT-001', 'local-cg-zx', 'bp-zx', 'local-p-thin', 'lizizhao', '2026-08-24T01:00:00Z'),
          ('deal-zx-2', '20260824-ZXJT-002', 'local-cg-zx', 'bp-zx', 'local-p-thick', 'lizizhao', '2026-08-24T02:00:00Z');

        -- Richer 4 duplicate legal_contracts with placeholder numbers '0' and '1'
        -- (match production where deal-zx-2 contracts were created slightly before deal-zx-1 contracts)
        INSERT INTO legal_contracts (id, deal_id, direction, contract_structure, own_entity_id, party_id, contract_number, signed_date, effective_date, expiry_date, status, current_revision, folio_contract_id, folio_code, created_at) VALUES
          ('lc-p2', 'deal-zx-2', 'purchase', 'framework', 'local-own-hw', 'local-sup-aw', '0', NULL, '2026-09-01', '2027-03-31', 'draft', 1, 'fc-3', 'FC-000003', '2026-09-01T01:00:00Z'),
          ('lc-p1', 'deal-zx-1', 'purchase', 'framework', 'local-own-hw', 'local-sup-aw', '0', NULL, '2026-09-01', '2027-03-31', 'draft', 1, 'fc-3', 'FC-000003', '2026-09-01T02:00:00Z'),
          ('lc-s2', 'deal-zx-2', 'sale', 'framework', 'local-own-hw', 'local-cus-zx', '1', '2026-01-01', '2026-01-01', '2026-12-31', 'draft', 1, 'fc-4', 'FC-000004', '2026-09-01T03:00:00Z'),
          ('lc-s1', 'deal-zx-1', 'sale', 'framework', 'local-own-hw', 'local-cus-zx', '1', '2026-01-01', '2026-01-01', '2026-12-31', 'draft', 1, 'fc-4', 'FC-000004', '2026-09-01T04:00:00Z');

        INSERT INTO legal_contract_revisions VALUES
          ('rev-p1', 'lc-p1', 1, '0'), ('rev-p2', 'lc-p2', 1, '0'),
          ('rev-s1', 'lc-s1', 1, '1'), ('rev-s2', 'lc-s2', 1, '1');
        INSERT INTO legal_contract_products VALUES
          ('lc-p1', 'local-p-thin', 0), ('lc-p2', 'local-p-thick', 0),
          ('lc-s1', 'local-p-thin', 0), ('lc-s2', 'local-p-thick', 0);
        INSERT INTO legal_contract_revision_products VALUES
          ('rev-p1', 'local-p-thin', 0), ('rev-p2', 'local-p-thick', 0),
          ('rev-s1', 'local-p-thin', 0), ('rev-s2', 'local-p-thick', 0);
        INSERT INTO contract_links VALUES
          ('link-1', 'deal-zx-1', 'lc-p1', 'lc-s1'),
          ('link-2', 'deal-zx-2', 'lc-p2', 'lc-s2');
        INSERT INTO documents (id, file_name, mime_type, byte_size, sha256, storage_key, contract_revision_id, document_kind) VALUES
          ('d-aw-1', '爱味客年度合同2026.pdf', 'application/pdf', 405864, 'sha-awike', 'docs/aw1.pdf', 'rev-p1', 'main_contract'),
          ('d-aw-2', '爱味客年度合同2026.pdf', 'application/pdf', 405864, 'sha-awike', 'docs/aw2.pdf', 'rev-p2', 'main_contract'),
          ('d-zx-1', '正新合作协议2026.pdf', 'application/pdf', 194523, 'sha-zx', 'docs/zx1.pdf', 'rev-s1', 'main_contract'),
          ('d-zx-2', '正新合作协议2026.pdf', 'application/pdf', 194523, 'sha-zx', 'docs/zx2.pdf', 'rev-s2', 'main_contract'),
          ('d-q-1', '正新薯条报价2026.8.pdf', 'application/pdf', 576122, 'sha-quote', 'docs/q1.pdf', 'rev-s1', 'supporting'),
          ('d-q-2', '正新薯条报价2026.8.pdf', 'application/pdf', 576122, 'sha-quote', 'docs/q2.pdf', 'rev-s2', 'supporting');
        INSERT INTO document_links VALUES
          ('dl-1', 'd-aw-1', 'legal_contract', 'lc-p1'), ('dl-2', 'd-aw-2', 'legal_contract', 'lc-p2'),
          ('dl-3', 'd-zx-1', 'legal_contract', 'lc-s1'), ('dl-4', 'd-zx-2', 'legal_contract', 'lc-s2'),
          ('dl-5', 'd-q-1', 'legal_contract', 'lc-s1'), ('dl-6', 'd-q-2', 'legal_contract', 'lc-s2');
        INSERT INTO contract_document_heads VALUES
          ('lc-p1', 'd-aw-1'), ('lc-p2', 'd-aw-2'), ('lc-s1', 'd-zx-1'), ('lc-s2', 'd-zx-2');
        INSERT INTO input_drafts VALUES
          ('draft-1', 'deal-zx-2', NULL, 'editing', '{"dealId":"deal-zx-2"}'::jsonb);
      `)
      return pool
    }

    // 1. Dry-run executes ALL DDL and DML strictly inside BEGIN ... ROLLBACK (never COMMIT) and returns full reconciliation report
    const dryPool = await setupProdLikeDb()
    const issuedTxCommands: string[] = []
    const writeSqlOutsideTx: string[] = []
    let inTx = false
    const origConnect = dryPool.connect.bind(dryPool)
    dryPool.connect = (async () => {
      const client = await origConnect()
      const origQuery = client.query.bind(client)
      client.query = ((sql: unknown, ...rest: unknown[]) => {
        if (typeof sql === 'string') {
          const trimmed = sql.trim()
          if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(trimmed)) {
            const cmd = trimmed.toUpperCase()
            issuedTxCommands.push(cmd)
            inTx = cmd === 'BEGIN'
          } else if (!inTx && /^\s*(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|TRUNCATE)\b/i.test(trimmed)) {
            writeSqlOutsideTx.push(trimmed.slice(0, 80))
          }
        }
        return (origQuery as (...args: unknown[]) => unknown)(sql, ...rest)
      }) as typeof client.query
      return client
    }) as typeof dryPool.connect
    const dryReport = await runRicherContractSimplification({ pool: dryPool, dryRun: true })
    expect(dryReport.dryRun).toBe(true)
    expect(issuedTxCommands).toEqual(['BEGIN', 'ROLLBACK'])
    expect(writeSqlOutsideTx).toEqual([])
    expect(dryReport.beforeCounts).toMatchObject({ tradeDeals: 3, legalContracts: 4, folioContracts: 2, contractLinks: 2, documents: 6 })
    expect(dryReport.afterCounts).toMatchObject({ tradeDeals: 2, legalContracts: 2, folioContracts: 2, contractLinks: 1, documents: 3, contractLines: 4 })
    expect(dryReport.folioContractsRepaired).toHaveLength(2)
    expect(dryReport.projectsMerged).toHaveLength(1)
    expect(dryReport.contractsMerged).toHaveLength(2)
    expect(dryReport.contractsMerged.map((c) => [c.contractNumberBefore, c.contractNumberAfter])).toEqual([
      ['0', 'FC-000003'],
      ['1', 'FC-000004'],
    ])
    expect(dryReport.draftsRebound).toBe(1)

    // 2. Apply mode commits exact 2=2 alignment & repairs
    const pool = await setupProdLikeDb()
    const report = await runRicherContractSimplification({ pool, dryRun: false })
    expect(report.dryRun).toBe(false)
    expect(report.afterCounts).toMatchObject({ tradeDeals: 2, legalContracts: 2, folioContracts: 2, contractLinks: 1, documents: 3, contractLines: 4 })

    const fc3 = (await getFolioContract(pool, 'fc-3'))!
    expect(fc3.effectiveDate).toBe('2026-09-01')
    expect(fc3.expiryDate).toBe('2027-03-31')
    expect(fc3.ownEntityIds).toEqual(['fe-hw'])
    expect(fc3.counterpartyEntityIds).toEqual(['fe-aw'])
    expect(fc3.customerGroupId).toBe('fg-zx')
    expect(fc3.productIds.sort()).toEqual(['fp-thick', 'fp-thin'])

    const fc4 = (await getFolioContract(pool, 'fc-4'))!
    expect(fc4.signedDate).toBe('2026-01-01')
    expect(fc4.effectiveDate).toBe('2026-01-01')
    expect(fc4.expiryDate).toBe('2026-12-31')
    expect(fc4.ownEntityIds).toEqual(['fe-hw'])
    expect(fc4.counterpartyEntityIds).toEqual(['fe-zx'])
    expect(fc4.customerGroupId).toBe('fg-zx')
    expect(fc4.productIds.sort()).toEqual(['fp-thick', 'fp-thin'])
    expect(fc4.files.map((f) => f.fileName)).toContain('正新薯条报价2026.8.pdf')

    const foundBySha = await findFolioContractByFileSha256(pool, 'sha-awike')
    expect(foundBySha?.code).toBe('FC-000003')

    const deals = (await pool.query(`SELECT id, code, name FROM trade_deals ORDER BY code`)).rows
    expect(deals).toEqual([
      { id: 'deal-tst', code: '20260820-TST-001', name: '塔斯汀 · 乳制品' },
      { id: 'deal-zx-1', code: '20260824-ZXJT-001', name: '正新集团 · 薯条' },
    ])

    const contracts = (await pool.query(`SELECT id, deal_id, contract_number, folio_code FROM legal_contracts ORDER BY folio_code`)).rows
    expect(contracts).toEqual([
      { id: 'lc-p2', deal_id: 'deal-zx-1', contract_number: 'FC-000003', folio_code: 'FC-000003' },
      { id: 'lc-s2', deal_id: 'deal-zx-1', contract_number: 'FC-000004', folio_code: 'FC-000004' },
    ])

    const draft = (await pool.query(`SELECT deal_id, fields FROM input_drafts WHERE id = 'draft-1'`)).rows[0]
    expect(draft.deal_id).toBe('deal-zx-1')
    expect(draft.fields.dealId).toBe('deal-zx-1')

    // 3. Second run is completely idempotent (0 mutations)
    const rerun = await runRicherContractSimplification({ pool, dryRun: false })
    expect(rerun.folioContractsRepaired).toHaveLength(0)
    expect(rerun.projectsMerged).toHaveLength(0)
    expect(rerun.contractsMerged).toHaveLength(0)
    expect(rerun.contractLinesCreated).toBe(0)
    expect(rerun.duplicateLinksRemoved).toBe(0)
    expect(rerun.duplicateDocumentsRemoved).toBe(0)
    expect(rerun.draftsRebound).toBe(0)

    // 4. Verify replaceRelations authoritatively replaces parties/products/customerGroup & reverse lookup + file attach work
    await pool.query(`INSERT INTO folio.records (id, kind, code, fields) VALUES ('fg-tst', 'groups', 'FG-000002', '{"集团名称":"塔斯汀"}'::jsonb)`)
    expect(await resolveLocalSourceId(pool, 'own_entities', 'fe-hw')).toBe('local-own-hw')
    expect(await resolveLocalSourceId(pool, 'products', 'fp-thin')).toBe('local-p-thin')
    const replaced = await upsertFolioContractFromRicher(pool, {
      folioContractId: 'fc-3',
      direction: 'purchase',
      contractStructure: 'framework',
      title: '爱味客年度合同2026（已修订）',
      ownEntityId: 'fe-hw',
      counterpartyEntityId: 'fe-zx',
      customerGroupId: 'fg-tst',
      productIds: ['fp-thin'],
      replaceRelations: true,
      actorAuthUserId: 'admin',
    })
    expect(replaced.counterpartyEntityIds).toEqual(['fe-zx'])
    expect(replaced.customerGroupId).toBe('fg-tst')
    expect(replaced.productIds).toEqual(['fp-thin'])

    await attachFolioContractFile(pool, 'fc-3', {
      fileName: '补充报价单.pdf',
      mimeType: 'application/pdf',
      byteSize: 2048,
      sha256: 'sha-quote-extra',
      storageKey: 'docs/quote-extra.pdf',
      ownerAuthUserId: 'admin',
    })
    expect((await getFolioContract(pool, 'fc-3'))?.files.map((f) => f.fileName)).toContain('补充报价单.pdf')
  })

  it('resolves legacy Richer local UUIDs to folio.records by exact name when folio_source_bindings has no row', async () => {
    const pool = createTestPool()
    await ensureCoreSchema(pool)
    await pool.query(`
      CREATE TABLE customer_groups (id text primary key, name text not null);
      CREATE TABLE own_entities (id text primary key, name text not null);
      CREATE TABLE parties (id text primary key, name text not null);
      CREATE TABLE products (id text primary key, name text not null);
      CREATE TABLE folio_source_bindings (
        id text primary key, source_table text not null, source_id text not null,
        folio_record_id text not null, status text not null default 'active', updated_at timestamptz default now()
      );
      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('fg-zx', 'groups', 'FG-000001', '{"集团名称":"正新集团"}'::jsonb),
        ('fe-hw', 'entities', 'FE-000001', '{"全名":"恒伟实创（上海）食品科技有限公司"}'::jsonb),
        ('fe-aw', 'entities', 'FE-000011', '{"全名":"爱味客（上海）实业有限公司"}'::jsonb),
        ('fp-thin', 'products', 'FP-000002', '{"产品名称":"1/4细薯"}'::jsonb);
      INSERT INTO customer_groups VALUES ('legacy-cg-zx', '正新集团');
      INSERT INTO own_entities VALUES ('legacy-own-hw', '恒伟实创（上海）食品科技有限公司');
      INSERT INTO parties VALUES ('legacy-party-aw', '爱味客（上海）实业有限公司');
      INSERT INTO products VALUES ('legacy-prod-thin', '1/4细薯');
    `)

    expect(await resolveFolioRecordId(pool, 'customer_groups', 'legacy-cg-zx')).toBe('fg-zx')
    expect(await resolveFolioRecordId(pool, 'own_entities', 'legacy-own-hw')).toBe('fe-hw')
    expect(await resolveFolioRecordId(pool, 'parties', 'legacy-party-aw')).toBe('fe-aw')
    expect(await resolveFolioRecordId(pool, 'products', 'legacy-prod-thin')).toBe('fp-thin')

    expect(await resolveLocalSourceId(pool, 'customer_groups', 'fg-zx')).toBe('legacy-cg-zx')
    expect(await resolveLocalSourceId(pool, 'own_entities', 'fe-hw')).toBe('legacy-own-hw')
    expect(await resolveLocalSourceId(pool, 'parties', 'fe-aw')).toBe('legacy-party-aw')
    expect(await resolveLocalSourceId(pool, 'products', 'fp-thin')).toBe('legacy-prod-thin')
  })

  it('persists unified/per-product commercial terms in folio.contracts, previews FC codes without consuming sequence, strips prices in listPriceFreeFolioContracts, and manages contract drafts', async () => {
    const pool = createTestPool()
    await ensureCoreSchema(pool)
    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('fg-1', 'groups', 'FG-000001', '{"集团名称":"正新集团"}'::jsonb),
        ('fe-own', 'entities', 'FE-000001', '{"全名":"恒伟实创"}'::jsonb),
        ('fe-sup', 'entities', 'FE-000002', '{"全名":"爱味客"}'::jsonb),
        ('fp-1', 'products', 'FP-000001', '{"产品名称":"1/4细薯","包装单位":"箱","每包装净重":10,"净重单位":"kg"}'::jsonb),
        ('fp-2', 'products', 'FP-000002', '{"产品名称":"3/8粗薯","包装单位":"箱","每包装净重":12,"净重单位":"kg"}'::jsonb);
    `)

    // Read-only FC preview never consumes the sequence
    const preview1 = await previewNextFolioContractCode(pool)
    const preview2 = await previewNextFolioContractCode(pool)
    expect(preview1.nextCode).toBe('FC-000001')
    expect(preview2.nextCode).toBe('FC-000001')

    const created = await createFolioContract(pool, {
      title: '分产品商业条款测试合同',
      originalContractNumber: 'CG-2026-88',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: ['fe-own'],
      counterpartyEntityIds: ['fe-sup'],
      customerGroupId: 'fg-1',
      currency: 'CNY',
      totalAmount: 256000,
      commercialTermsScope: 'per_product',
      taxBasis: 'tax_inclusive',
      tradeTerm: 'DDP',
      priceBasis: 'delivered',
      paymentDays: 30,
      productQuotas: [
        {
          productId: 'fp-1',
          agreedQuantity: 1000,
          agreedUnit: '箱',
          unitWeightKg: 10,
          pricingMode: 'unit_price',
          unitPrice: 120,
          lineTotalAmount: 120000,
          taxRate: 13,
          taxBasis: 'tax_inclusive',
          tradeTerm: 'DDP',
          priceBasis: 'delivered',
          paymentDays: 30,
        },
        {
          productId: 'fp-2',
          agreedQuantity: 800,
          agreedUnit: '箱',
          unitWeightKg: 12,
          pricingMode: 'total_amount',
          lineTotalAmount: 136000,
          taxRate: 9,
          taxBasis: 'tax_exclusive',
          tradeTerm: 'EXW',
          priceBasis: 'ex_works',
          paymentDays: 45,
        },
      ],
      actorAuthUserId: 'u-1',
    })

    expect(created.code).toBe('FC-000001')
    expect((await previewNextFolioContractCode(pool)).nextCode).toBe('FC-000002')
    expect(created.commercialTermsScope).toBe('per_product')
    expect(created.productQuotas).toHaveLength(2)
    expect(created.productQuotas[0]).toMatchObject({
      productId: 'fp-1',
      pricingMode: 'unit_price',
      unitPrice: 120,
      lineTotalAmount: 120000,
      taxRate: 13,
      taxBasis: 'tax_inclusive',
      tradeTerm: 'DDP',
      paymentDays: 30,
    })
    expect(created.productQuotas[1]).toMatchObject({
      productId: 'fp-2',
      pricingMode: 'total_amount',
      lineTotalAmount: 136000,
      taxRate: 9,
      taxBasis: 'tax_exclusive',
      tradeTerm: 'EXW',
      paymentDays: 45,
    })

    // Price-free projection strips every commercial/price field at both contract & product-quota levels
    const priceFree = await listPriceFreeFolioContracts(pool)
    expect(priceFree).toHaveLength(1)
    const serialized = JSON.stringify(priceFree)
    expect(serialized).not.toContain('totalAmount')
    expect(serialized).not.toContain('unitPrice')
    expect(serialized).not.toContain('lineTotalAmount')
    expect(serialized).not.toContain('taxRate')
    expect(serialized).not.toContain('taxBasis')
    expect(serialized).not.toContain('paymentDays')
    expect(serialized).not.toContain('256000')
    expect(serialized).not.toContain('136000')

    // Contract drafts lifecycle (save -> list -> complete -> archive)
    const draft1 = await saveFolioContractDraft(pool, {
      ownerAuthUserId: 'u-1',
      originApp: 'pacta',
      title: '测试草稿 1',
      contractKind: 'purchase',
      payload: { title: '测试草稿 1', commercialTermsScope: 'unified' },
    })
    const draft2 = await saveFolioContractDraft(pool, {
      id: draft1.id,
      ownerAuthUserId: 'u-1',
      originApp: 'folio',
      title: '测试草稿 1（已更新）',
      contractKind: 'sale',
      payload: { title: '测试草稿 1（已更新）', commercialTermsScope: 'per_product' },
    })
    expect(draft2.id).toBe(draft1.id)
    expect((await listFolioContractDrafts(pool, 'u-1')).map((d) => d.title)).toEqual(['测试草稿 1（已更新）'])
    expect(await listFolioContractDrafts(pool, 'u-other')).toEqual([])

    await completeFolioContractDraft(pool, draft1.id, 'u-1', created.id)
    expect(await listFolioContractDrafts(pool, 'u-1')).toEqual([])
    const afterComplete = await listFolioContractDrafts(pool, 'u-1', { includeCompleted: true })
    expect(afterComplete[0]).toMatchObject({ status: 'completed', completedContractId: created.id })

    await archiveFolioContractDraft(pool, draft1.id, 'u-1')
    expect(await listFolioContractDrafts(pool, 'u-1', { includeCompleted: true })).toEqual([])
  })
})
