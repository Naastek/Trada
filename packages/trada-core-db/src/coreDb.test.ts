import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import {
  archiveFolioContractDraft,
  completeFolioContractDraft,
  createFolioContract,
  ensureCoreSchema,
  getFolioContract,
  listFolioContractDrafts,
  listFolioContracts,
  listPriceFreeFolioContracts,
  nextFolioCode,
  previewNextFolioContractCode,
  resolveFolioRecordId,
  resolveLocalSourceId,
  saveFolioContractDraft,
  syncSequencesToMax,
  toDateOnly,
  upsertFolioFile,
} from './index.js'
import { upsertFolioContractFromRicher } from './richerFinance.js'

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
      actorDisplayName: '张三',
    })
    expect(tri.code).toBe('FC-000002')
    const fetchedTri = await getFolioContract(pool, tri.id)
    expect(fetchedTri?.partyRolesSummary).toBe('恒伟实创(买方)；爱味客(卖方)')
    expect(fetchedTri?.createdByAuthUserId).toBe('user-1')
    expect(fetchedTri?.createdByDisplayName).toBe('张三')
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
      title: '分产品商业条款测试合同 CG-2026-88',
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
