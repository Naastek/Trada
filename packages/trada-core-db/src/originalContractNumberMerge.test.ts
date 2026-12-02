import { describe, expect, it } from 'vitest'
import { newDb } from 'pg-mem'
import type { Pool, PoolClient } from 'pg'
import {
  containsNormalizedContractRef,
  matchContractByRef,
  mergeOriginalContractNumberIntoTitle,
  resolvePrintableContractRef,
} from './contractRef.js'
import {
  ensureOriginalContractNumberMerged,
  previewOriginalContractNumberMerge,
} from './originalContractNumberMerge.js'
import { syncFormDeskExportToPacta } from './pacta.js'
import { ensureCoreSchema } from './sequences.js'

function createMemPool(): Pool {
  const db = newDb({ autoCreateForeignKeyIndices: true })
  const { Pool: MemPool } = db.adapters.createPg()
  return new MemPool() as unknown as Pool
}

describe('contractRef pure helpers', () => {
  it('merges four categories deterministically and detects hyphenated conflicts and full-width containment', () => {
    expect(mergeOriginalContractNumberIntoTitle('采购合同 2026101203', '2026101203', 'FC-000005')).toEqual({
      category: 'A_already_contained',
      mergedTitle: '采购合同 2026101203',
      changed: false,
    })

    // Full-width ASCII normalization matches half-width original number
    expect(mergeOriginalContractNumberIntoTitle('采购合同（ＡＢ１２３４）', 'AB1234', 'FC-000008')).toEqual({
      category: 'A_already_contained',
      mergedTitle: '采购合同（ＡＢ１２３４）',
      changed: false,
    })

    expect(mergeOriginalContractNumberIntoTitle('爱味客采购合同', '2026110502', 'FC-000006')).toEqual({
      category: 'B_appended',
      mergedTitle: '爱味客采购合同 2026110502',
      changed: true,
    })

    // Numeric conflict
    expect(mergeOriginalContractNumberIntoTitle('采购合同2026112003', '2026110203', 'FC-000014')).toEqual({
      category: 'C_conflict',
      mergedTitle: '采购合同2026112003',
      changed: false,
    })

    // Hyphenated contract-number conflict must NOT concatenate two different numbers
    expect(mergeOriginalContractNumberIntoTitle('采购合同 XS-2026-01', 'XS-2026-02', 'FC-000015')).toEqual({
      category: 'C_conflict',
      mergedTitle: '采购合同 XS-2026-01',
      changed: false,
    })

    expect(mergeOriginalContractNumberIntoTitle('', 'XS-2026-01', 'FC-000016')).toEqual({
      category: 'D_empty_title',
      mergedTitle: 'XS-2026-01',
      changed: true,
    })

    expect(mergeOriginalContractNumberIntoTitle('', null, 'FC-000017')).toEqual({
      category: 'A_empty_orig',
      mergedTitle: 'FC-000017',
      changed: true,
    })
  })

  it('normalizes full-width/spaces/parentheses when checking containment', () => {
    expect(containsNormalizedContractRef('采购合同（２０２６１０１２０３）', '2026101203')).toBe(true)
    expect(containsNormalizedContractRef('采购合同（ＡＢ１２３４）', 'AB1234')).toBe(true)
    expect(containsNormalizedContractRef('采购合同 2026112003', '2026110203')).toBe(false)
  })

  it('extracts clean printable contract ref while excluding dates and specs', () => {
    expect(resolvePrintableContractRef('采购合同 2026112003', 'FC-000015')).toBe('2026112003')
    expect(resolvePrintableContractRef('采购合同2026112003', 'FC-000015')).toBe('2026112003')
    expect(resolvePrintableContractRef('购销协议 XS-2026-01', 'FC-000016')).toBe('XS-2026-01')
    expect(resolvePrintableContractRef('2026年采购合同 2026112003', 'FC-000017')).toBe('2026112003')
    expect(resolvePrintableContractRef('采购合同 2026-12-02 HT-001', 'FC-000018')).toBe('HT-001')
    expect(resolvePrintableContractRef('采购合同 2026/12/02 XS-2026-01', 'FC-000019')).toBe('XS-2026-01')
    expect(resolvePrintableContractRef('采购合同 2026-12-02', 'FC-000020')).toBe('采购合同 2026-12-02')
    expect(resolvePrintableContractRef('2026年爱味客10kg薯条采购合同', 'FC-000021')).toBe('2026年爱味客10kg薯条采购合同')
    expect(resolvePrintableContractRef('星双耀年度框架协议', 'FC-000022')).toBe('星双耀年度框架协议')
    expect(resolvePrintableContractRef('2026112003', 'FC-000023')).toBe('2026112003')
    expect(resolvePrintableContractRef('', 'FC-000024')).toBe('FC-000024')
  })

  it('matches only complete contract-number tokens and rejects partial fragments like 2026 or 2026-01', () => {
    const contracts = [
      { id: 'c1', code: 'FC-000015', title: '采购合同 2026112003' },
      { id: 'c2', code: 'FC-000016', title: '采购合同 20261120031' },
      { id: 'c3', code: 'FC-000017', title: '购销协议 XS-2026-01' },
      { id: 'c4', code: 'FC-000018', title: '星双耀年度框架协议' },
    ]

    expect(matchContractByRef(contracts, 'FC-000015')).toMatchObject({ status: 'matched', tier: 'code', match: { id: 'c1' } })
    expect(matchContractByRef(contracts, '星双耀年度框架协议')).toMatchObject({ status: 'matched', tier: 'title_exact', match: { id: 'c4' } })
    expect(matchContractByRef(contracts, '2026112003')).toMatchObject({ status: 'matched', tier: 'title_token', match: { id: 'c1' } })
    expect(matchContractByRef(contracts, 'xs-2026-01')).toMatchObject({ status: 'matched', tier: 'title_token', match: { id: 'c3' } })
    // Partial fragments inside XS-2026-01 must NOT match
    expect(matchContractByRef(contracts, '2026')).toMatchObject({ status: 'unmatched', match: null })
    expect(matchContractByRef(contracts, '2026-01')).toMatchObject({ status: 'unmatched', match: null })
    expect(matchContractByRef(contracts, '9999999999')).toMatchObject({ status: 'unmatched', match: null })

    const dupContracts = [
      { id: 'd1', code: 'FC-000021', title: '采购合同 2026112003' },
      { id: 'd2', code: 'FC-000022', title: '补充协议 2026112003' },
    ]
    expect(matchContractByRef(dupContracts, '2026112003')).toMatchObject({ status: 'ambiguous', tier: 'title_token', match: null })
  })
})

describe('ensureOriginalContractNumberMerged', () => {
  it('previews, merges contracts/drafts/richer contracts idempotently and records audit snapshots', async () => {
    const pool = createMemPool()
    await ensureCoreSchema(pool)

    await pool.query(`
      CREATE TABLE public.legal_contracts (
        id text PRIMARY KEY,
        folio_contract_id text,
        contract_number text NOT NULL,
        title text,
        status text NOT NULL DEFAULT 'active',
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.settlement_periods (
        id text PRIMARY KEY,
        legal_contract_id text,
        status text NOT NULL DEFAULT 'open'
      );
    `)

    await pool.query(
      `INSERT INTO folio.contracts (id, code, title, original_contract_number, contract_kind, document_nature, status)
       VALUES
         ('c-a', 'FC-000005', '采购合同 2026101203', '2026101203', 'purchase', 'formal', 'active'),
         ('c-fw', 'FC-000006', '采购合同（ＡＢ１２３４）', 'AB1234', 'purchase', 'formal', 'active'),
         ('c-b', 'FC-000007', '爱味客采购合同', '2026110502', 'purchase', 'formal', 'active'),
         ('c-c', 'FC-000014', '采购合同2026112003', '2026110203', 'purchase', 'formal', 'active'),
         ('c-c2', 'FC-000015', '采购合同 XS-2026-01', 'XS-2026-02', 'sale', 'formal', 'active'),
         ('c-d', 'FC-000016', '', 'XS-2026-01', 'sale', 'formal', 'active')`,
    )

    await pool.query(
      `INSERT INTO folio.contract_drafts (id, owner_auth_user_id, origin_app, title, contract_kind, payload, status, version)
       VALUES ('d-1', 'u-1', 'pacta', '草稿合同', 'purchase', $1::jsonb, 'editing', 2)`,
      [JSON.stringify({ title: '草稿合同', originalContractNumber: '2026120101', contractKind: 'purchase' })],
    )

    await pool.query(
      `INSERT INTO public.legal_contracts (id, folio_contract_id, contract_number, title, status)
       VALUES
         ('lc-open', 'c-b', '2026110502', '爱味客采购合同', 'active'),
         ('lc-locked', 'c-d', 'XS-2026-01', '', 'active')`,
    )
    await pool.query(
      `INSERT INTO public.settlement_periods (id, legal_contract_id, status)
       VALUES ('sp-1', 'lc-locked', 'confirmed')`,
    )

    const preview = await previewOriginalContractNumberMerge(pool)
    expect(preview.map((r) => [r.code, r.category, r.titleAfter])).toEqual([
      ['FC-000005', 'A_already_contained', '采购合同 2026101203'],
      ['FC-000006', 'A_already_contained', '采购合同（ＡＢ１２３４）'],
      ['FC-000007', 'B_appended', '爱味客采购合同 2026110502'],
      ['FC-000014', 'C_conflict', '采购合同2026112003'],
      ['FC-000015', 'C_conflict', '采购合同 XS-2026-01'],
      ['FC-000016', 'D_empty_title', 'XS-2026-01'],
    ])

    const summary = await ensureOriginalContractNumberMerged(pool)
    expect(summary.scannedContracts).toBe(6)
    expect(summary.mergedContracts).toBe(6)
    expect(summary.conflictContractsKeptTitle).toEqual(['FC-000014', 'FC-000015'])
    expect(summary.updatedDrafts).toBe(1)

    const after = await pool.query<{ code: string; title: string; original_contract_number: string | null }>(
      `SELECT code, title, original_contract_number FROM folio.contracts ORDER BY code ASC`,
    )
    expect(after.rows).toEqual([
      { code: 'FC-000005', title: '采购合同 2026101203', original_contract_number: null },
      { code: 'FC-000006', title: '采购合同（ＡＢ１２３４）', original_contract_number: null },
      { code: 'FC-000007', title: '爱味客采购合同 2026110502', original_contract_number: null },
      { code: 'FC-000014', title: '采购合同2026112003', original_contract_number: null },
      { code: 'FC-000015', title: '采购合同 XS-2026-01', original_contract_number: null },
      { code: 'FC-000016', title: 'XS-2026-01', original_contract_number: null },
    ])

    const auditRes = await pool.query<{ code: string; evidence: Record<string, unknown> }>(
      `SELECT code, evidence FROM folio.record_changes WHERE origin_app = 'core_db_migration' ORDER BY code ASC`,
    )
    expect(auditRes.rows).toHaveLength(6)
    expect(auditRes.rows.find((r) => r.code === 'FC-000015')?.evidence).toMatchObject({
      category: 'C_conflict',
      originalContractNumberBefore: 'XS-2026-02',
      titleAfter: '采购合同 XS-2026-01',
    })

    const draftAfter = await pool.query<{ title: string; payload: Record<string, unknown>; version: number }>(
      `SELECT title, payload, version FROM folio.contract_drafts WHERE id = 'd-1'`,
    )
    expect(draftAfter.rows[0].title).toBe('草稿合同 2026120101')
    expect(draftAfter.rows[0].payload.originalContractNumber).toBeUndefined()
    expect(draftAfter.rows[0].version).toBe(3)

    const richerAfter = await pool.query<{ id: string; contract_number: string; title: string }>(
      `SELECT id, contract_number, title FROM public.legal_contracts ORDER BY id ASC`,
    )
    expect(richerAfter.rows).toEqual([
      { id: 'lc-locked', contract_number: 'XS-2026-01', title: 'XS-2026-01' },
      { id: 'lc-open', contract_number: '爱味客采购合同 2026110502', title: '爱味客采购合同 2026110502' },
    ])

    // Second run is a no-op
    const second = await ensureOriginalContractNumberMerged(pool)
    expect(second.scannedContracts).toBe(0)
    expect(second.mergedContracts).toBe(0)
    expect(second.updatedDrafts).toBe(0)
  })

  it('locks inside an explicit transaction before reading and rolls back contract updates when audit insert fails', async () => {
    const pool = createMemPool()
    await ensureCoreSchema(pool)

    await pool.query(
      `INSERT INTO folio.contracts (id, code, title, original_contract_number, contract_kind, document_nature, status)
       VALUES ('c-rollback', 'FC-000099', '测试回滚合同', 'RB-2026-01', 'purchase', 'formal', 'active')`,
    )

    const txSqlLog: string[] = []
    const wrappedPool: Pool = Object.assign(Object.create(pool), {
      query: async (sql: string, params?: unknown[]) => {
        // Simulate real PostgreSQL reporting pg_advisory_xact_lock availability
        if (typeof sql === 'string' && sql.includes('pg_proc') && sql.includes('pg_advisory_xact_lock')) {
          return { rows: [{ '?column?': 1 }], rowCount: 1 }
        }
        return pool.query(sql, params)
      },
      connect: async () => {
        const realClient: PoolClient = await pool.connect()
        const wrappedClient: PoolClient = Object.assign(Object.create(realClient), {
          query: async (sql: string, params?: unknown[]) => {
            txSqlLog.push(sql.trim().split(/\s+/).slice(0, 3).join(' '))
            if (sql.includes('pg_advisory_xact_lock')) {
              return { rows: [{ pg_advisory_xact_lock: '' }], rowCount: 1 }
            }
            if (sql.includes('INSERT INTO folio.record_changes')) {
              throw new Error('simulated audit write failure')
            }
            return realClient.query(sql, params)
          },
          release: () => realClient.release(),
        })
        return wrappedClient
      },
    })

    await expect(ensureOriginalContractNumberMerged(wrappedPool)).rejects.toThrow('simulated audit write failure')

    // Verify lock happened inside BEGIN before reading folio.contracts, followed by ROLLBACK
    expect(txSqlLog[0]).toBe('BEGIN')
    expect(txSqlLog[1]).toContain('pg_advisory_xact_lock')
    expect(txSqlLog[2]).toContain('SELECT id, code,')
    expect(txSqlLog[txSqlLog.length - 1]).toBe('ROLLBACK')

    // Original column and title must be completely untouched after rollback
    const row = (
      await pool.query<{ title: string; original_contract_number: string | null }>(
        `SELECT title, original_contract_number FROM folio.contracts WHERE id = 'c-rollback'`,
      )
    ).rows[0]!
    expect(row).toEqual({
      title: '测试回滚合同',
      original_contract_number: 'RB-2026-01',
    })
  })

  it('leaves partial contract-number fragments pending attribution in Pacta while matching full hyphenated numbers', async () => {
    const pool = createMemPool()
    await ensureCoreSchema(pool)

    await pool.query(`
      INSERT INTO folio.records (id, kind, code, fields) VALUES
        ('prod-1', 'products', 'FP-000001', '{"产品名称":"紫维艺起酥油","包装单位":"箱","每包装净重":16,"净重单位":"kg"}'::jsonb)
    `)
    await pool.query(
      `INSERT INTO folio.contracts (id, code, title, contract_kind, document_nature, status)
       VALUES ('c-xs', 'FC-000030', '采购合同 XS-2026-01', 'purchase', 'formal', 'active')`,
    )

    // Partial fragment "2026" must NOT auto-match and must remain pending_attribution
    const partialRes = await syncFormDeskExportToPacta(pool, {
      sessionId: 'sess-partial',
      exportId: 'exp-partial',
      side: 'pickup',
      fileName: 'pickup-partial.pdf',
      rawUpstreamContractNumber: '2026',
      lines: [{ productId: 'prod-1', orderedBoxQty: 100 }],
    })
    expect(partialRes.attributionStatus).toBe('pending_attribution')

    // Full hyphenated token "XS-2026-01" matches cleanly
    const exactRes = await syncFormDeskExportToPacta(pool, {
      sessionId: 'sess-full',
      exportId: 'exp-full',
      side: 'pickup',
      fileName: 'pickup-full.pdf',
      rawUpstreamContractNumber: 'XS-2026-01',
      lines: [{ productId: 'prod-1', orderedBoxQty: 100 }],
    })
    expect(exactRes.attributionStatus).toBe('matched')
  })
})
