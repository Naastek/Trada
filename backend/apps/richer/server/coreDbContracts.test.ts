import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { ensureCoreSchema, getFolioContract, listFolioContracts } from '@trada/core-db'
import { createApp } from './createApp.js'
import { FileDocumentStorage } from './documentStorage.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { PostgresProfileRepository } from './profileRepository.js'

const admin = { authUserId: 'admin-1', displayName: '管理员', role: 'admin' as const, isPlatformAdmin: true }

async function createCoreRicherFixture() {
  const db = newDb()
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
    CREATE TABLE richer_profiles (
      id text PRIMARY KEY, auth_user_id text NOT NULL UNIQUE, display_name text NOT NULL,
      role text NOT NULL, status text NOT NULL DEFAULT 'active',
      permission_overrides jsonb NOT NULL DEFAULT '{"allow":[],"deny":[]}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE categories (id text PRIMARY KEY, name text NOT NULL UNIQUE, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE customer_groups (id text PRIMARY KEY, name text NOT NULL UNIQUE, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE business_portfolios (id text PRIMARY KEY, customer_group_id text NOT NULL, name text NOT NULL, status text NOT NULL DEFAULT 'active', created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE own_entities (id text PRIMARY KEY, name text NOT NULL UNIQUE, short_name text, tax_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE parties (id text PRIMARY KEY, name text NOT NULL UNIQUE, tax_id text, customer_group_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE party_roles (id text PRIMARY KEY, party_id text NOT NULL, role text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE party_contacts (id text PRIMARY KEY, party_id text NOT NULL, name text NOT NULL DEFAULT '', phone text NOT NULL DEFAULT '', is_primary integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE customer_titles (id text PRIMARY KEY, customer_party_id text NOT NULL, name text NOT NULL, tax_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE products (id text NOT NULL, code text NOT NULL UNIQUE, name text NOT NULL, category_id text NOT NULL, specification text, unit text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE trade_deals (
      id text PRIMARY KEY, code text NOT NULL UNIQUE, category_id text NOT NULL, product_id text, customer_group_id text,
      business_portfolio_id text, customer_party_id text, owner_auth_user_id text NOT NULL, committed_quantity numeric(18,3),
      execution_start_date date, execution_end_date date, currency text, status text NOT NULL DEFAULT 'active',
      current_terms_version integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE deal_terms_versions (id text PRIMARY KEY, deal_id text NOT NULL, version integer NOT NULL, tax_basis text NOT NULL, created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE deal_leg_terms (id text PRIMARY KEY, terms_version_id text NOT NULL, direction text NOT NULL, party_id text NOT NULL, unit_price numeric(18,6) NOT NULL, tax_rate numeric(5,2), price_basis text NOT NULL, payment_days integer NOT NULL DEFAULT 0);
    CREATE TABLE direct_costs (id text PRIMARY KEY, terms_version_id text, contract_revision_id text, label text NOT NULL, amount numeric(18,2) NOT NULL, allocation_policy text NOT NULL DEFAULT 'quantity', created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE legal_contracts (
      id text PRIMARY KEY, deal_id text NOT NULL, direction text NOT NULL, own_entity_id text, party_id text NOT NULL,
      customer_title_id text, contract_number text NOT NULL, contract_structure text NOT NULL DEFAULT 'complete',
      currency text, quantity numeric(18,3), quantity_unit text, pricing_mode text NOT NULL DEFAULT 'unit_price',
      unit_price numeric(18,6), total_amount numeric(18,2), tax_basis text, tax_rate numeric(5,2), price_basis text,
      payment_days integer, execution_start_date date, execution_end_date date, signed_date date, effective_date date,
      expiry_date date, status text NOT NULL DEFAULT 'draft', current_revision integer NOT NULL DEFAULT 1,
      owner_auth_user_id text NOT NULL DEFAULT 'system', folio_contract_id text, folio_code text,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE legal_contract_revisions (
      id text PRIMARY KEY, contract_id text NOT NULL, revision_number integer NOT NULL, amendment_type text NOT NULL,
      change_reason text NOT NULL DEFAULT '', contract_number text NOT NULL, own_entity_id text, party_id text,
      customer_title_id text, currency text, quantity numeric(18,3), quantity_unit text, pricing_mode text NOT NULL DEFAULT 'unit_price',
      unit_price numeric(18,6), total_amount numeric(18,2), tax_basis text, tax_rate numeric(5,2), price_basis text,
      payment_days integer, execution_start_date date, execution_end_date date, signed_date date, effective_date date,
      expiry_date date, status text NOT NULL, created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE legal_contract_products (contract_id text NOT NULL, product_id text NOT NULL, sort_order integer NOT NULL);
    CREATE TABLE legal_contract_revision_products (contract_revision_id text NOT NULL, product_id text NOT NULL, sort_order integer NOT NULL);
    CREATE TABLE execution_bases (id text PRIMARY KEY, contract_id text NOT NULL, basis_number text NOT NULL, source_type text NOT NULL, source_document_id text NOT NULL, contract_revision_id text NOT NULL, purpose text NOT NULL DEFAULT 'independent', target_basis_id text, entry_status text NOT NULL DEFAULT 'draft', quantity numeric(18,3), quantity_unit text, valid_from date, valid_to date, created_by_auth_user_id text NOT NULL, completed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE price_intervals (id text PRIMARY KEY, basis_id text NOT NULL, origin_draft_basis_id text, contract_revision_id text NOT NULL, source_document_id text NOT NULL, start_date date, end_date date, currency text, pricing_mode text NOT NULL DEFAULT 'unit_price', unit_price numeric(18,6), total_amount numeric(18,2), tax_basis text, tax_rate numeric(5,2), price_basis text, payment_days integer, direct_costs jsonb NOT NULL DEFAULT '[]'::jsonb, entry_status text NOT NULL DEFAULT 'draft', change_reason text NOT NULL DEFAULT '', created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE contract_legal_events (id text PRIMARY KEY, contract_id text NOT NULL, event_type text NOT NULL, last_executable_date date NOT NULL, reason text NOT NULL, evidence_document_id text NOT NULL, created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE contract_amount_items (id text PRIMARY KEY, contract_id text NOT NULL, legal_event_id text, execution_id text, settlement_period_id text, amount_type text NOT NULL, financial_effect text NOT NULL, amount numeric(18,2) NOT NULL, currency text NOT NULL, occurred_on date NOT NULL, expected_payment_date date, status text NOT NULL DEFAULT 'expected', reason text NOT NULL, notes text NOT NULL DEFAULT '', evidence_document_id text, created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE documents (id text PRIMARY KEY, file_name text NOT NULL, mime_type text NOT NULL, byte_size integer NOT NULL, sha256 text NOT NULL, storage_key text NOT NULL, owner_auth_user_id text NOT NULL, contract_revision_id text, root_document_id text, version integer NOT NULL DEFAULT 1, is_current integer NOT NULL DEFAULT 1, document_kind text NOT NULL DEFAULT 'supporting', change_reason text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE document_links (id text PRIMARY KEY, document_id text NOT NULL, linked_type text NOT NULL, linked_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE contract_document_heads (contract_id text PRIMARY KEY, document_id text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE executions (id text PRIMARY KEY, deal_id text NOT NULL, purchase_execution_basis_id text, sale_execution_basis_id text, quantity numeric(18,3) NOT NULL);
    CREATE TABLE folio_reference_snapshots (id text PRIMARY KEY, owner_type text NOT NULL, owner_id text NOT NULL, source_table text NOT NULL, source_record_id text NOT NULL, snapshot jsonb NOT NULL, is_current boolean NOT NULL DEFAULT true, selected_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE audit_events (id text PRIMARY KEY, action text NOT NULL, actor_auth_user_id text NOT NULL, target_type text NOT NULL, target_id text NOT NULL, reason text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now());
  `)

  const repo = new PostgresRicherBusinessRepository(pool)
  const profiles = new PostgresProfileRepository(pool)
  await pool.query(
    `INSERT INTO richer_profiles (id, auth_user_id, display_name, role) VALUES ('prof-1', $1, $2, 'admin')`,
    [admin.authUserId, admin.displayName],
  )
  return { pool, repo, profiles }
}

describe('Richer + Folio Core PG single-transaction contracts', () => {
  it('writes folio.contracts in the same transaction, supports blank framework contract number, and reuses 1:N across deals without re-uploading PDF', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'richer-core-db-'))
    try {
      const { pool, repo, profiles } = await createCoreRicherFixture()

      const catId = 'cat-1'
      const groupId = 'grp-1'
      const ownId = 'own-1'
      const supplierId = 'sup-1'
      const p1Id = 'prod-1'
      const p2Id = 'prod-2'
      const portfolioId = 'pf-1'
      const deal1Id = 'deal-1'
      const deal2Id = 'deal-2'

      await pool.query(`INSERT INTO categories (id, name) VALUES ($1, '薯制品')`, [catId])
      await pool.query(`INSERT INTO customer_groups (id, name) VALUES ($1, '正新集团')`, [groupId])
      await pool.query(`INSERT INTO own_entities (id, name, short_name) VALUES ($1, '恒伟实创（上海）', '恒伟实创')`, [ownId])
      await pool.query(`INSERT INTO parties (id, name) VALUES ($1, '爱味客（上海）')`, [supplierId])
      await pool.query(`INSERT INTO party_roles (id, party_id, role) VALUES ('pr-1', $1, 'supplier')`, [supplierId])
      await pool.query(`INSERT INTO products (id, code, name, category_id) VALUES ($1, 'FP-000001', '1/4细薯', $3), ($2, 'FP-000002', '3/8粗薯', $3)`, [p1Id, p2Id, catId])
      await pool.query(`INSERT INTO business_portfolios (id, customer_group_id, name, created_by_auth_user_id) VALUES ($1, $2, '正新薯条', 'admin-1')`, [portfolioId, groupId])
      await pool.query(
        `INSERT INTO trade_deals (id, code, category_id, product_id, customer_group_id, business_portfolio_id, owner_auth_user_id) VALUES
          ($1, '20260824-ZXJT-001', $3, $4, $6, $7, 'admin-1'),
          ($2, '20260824-ZXJT-002', $3, $5, $6, $7, 'admin-1')`,
        [deal1Id, deal2Id, catId, p1Id, p2Id, groupId, portfolioId],
      )
      await pool.query(
        `INSERT INTO folio.records (id, kind, code, fields) VALUES
          ($1, 'groups', 'FG-000001', '{"集团名称":"正新集团"}'::jsonb),
          ($2, 'entities', 'FE-000001', '{"全名":"恒伟实创（上海）"}'::jsonb),
          ($3, 'entities', 'FE-000002', '{"全名":"爱味客（上海）"}'::jsonb),
          ($4, 'products', 'FP-000001', '{"产品名称":"1/4细薯"}'::jsonb),
          ($5, 'products', 'FP-000002', '{"产品名称":"3/8粗薯"}'::jsonb)`,
        [groupId, ownId, supplierId, p1Id, p2Id],
      )

      // 1. Register framework contract with BLANK contractNumber + PDF -> creates folio.contracts with FC-000001 in SAME transaction
      const lc1 = await repo.createLegalContract(
        {
          dealId: deal1Id,
          direction: 'purchase',
          contractStructure: 'framework',
          contractNumber: '',
          ownEntityId: ownId,
          partyId: supplierId,
          effectiveDate: '2026-09-01',
          expiryDate: '2027-03-31',
          mainDocument: {
            fileName: '爱味客年度合同2026.pdf',
            mimeType: 'application/pdf',
            byteSize: 405864,
            sha256: 'sha256-awike-2026',
            storageKey: 'uploads/awike-2026.pdf',
          },
        },
        admin,
      )

      expect(lc1.folioCode).toBe('FC-000001')
      expect(lc1.folioContractId).toBeTruthy()
      expect(lc1.contractNumber).toBe('FC-000001')

      const folioC1 = await getFolioContract(pool, lc1.folioContractId!)
      expect(folioC1?.code).toBe('FC-000001')
      expect(folioC1?.originalContractNumber).toBeNull()
      expect(folioC1?.productIds).toEqual([p1Id])
      expect(folioC1?.files).toHaveLength(1)

      // 2. Register second deal's contract by REUSING folioContractId (no re-upload!)
      const lc2 = await repo.createLegalContract(
        {
          dealId: deal2Id,
          direction: 'purchase',
          contractStructure: 'framework',
          contractNumber: '',
          folioContractId: lc1.folioContractId!,
          ownEntityId: ownId,
          partyId: supplierId,
          effectiveDate: '2026-09-01',
          expiryDate: '2027-03-31',
        },
        admin,
      )

      expect(lc2.folioContractId).toBe(lc1.folioContractId)
      expect(lc2.folioCode).toBe('FC-000001')
      const headDocs = (
        await pool.query(
          `SELECT d.file_name, d.sha256 FROM contract_document_heads h JOIN documents d ON d.id = h.document_id WHERE h.contract_id = $1`,
          [lc2.id],
        )
      ).rows
      expect(headDocs).toHaveLength(1)
      expect(headDocs[0].file_name).toBe('爱味客年度合同2026.pdf')
      expect(headDocs[0].sha256).toBe('sha256-awike-2026')

      const folioC1After = await getFolioContract(pool, lc1.folioContractId!)
      expect(folioC1After?.productIds.sort()).toEqual([p1Id, p2Id].sort())
      expect((await listFolioContracts(pool)).length).toBe(1)

      // 3. GET /api/folio-contracts exposes active Folio contracts directly from Core PG
      const app = createApp({
        coreDbPool: pool,
        profileRepository: profiles,
        businessRepository: repo,
        documentStorage: new FileDocumentStorage(dir),
        auth: {
          authOverride: {
            authUserId: admin.authUserId,
            username: 'admin',
            displayName: admin.displayName,
            role: 'admin',
            isPlatformAdmin: true,
          },
        },
      })

      const res = await request(app)
        .get('/api/folio-contracts?direction=purchase')
        .set('Cookie', 'passauth_session=ok')
      expect(res.status).toBe(200)
      expect(res.body.contracts).toHaveLength(1)
      expect(res.body.contracts[0].code).toBe('FC-000001')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
