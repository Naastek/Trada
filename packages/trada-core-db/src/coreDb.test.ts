import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import {
  createFolioContract,
  ensureCoreSchema,
  getFolioContract,
  listFolioContracts,
  nextFolioCode,
  runCoreDbMigration,
  syncSequencesToMax,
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
})
