import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DataType, newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import {
  createFolioContract,
  getFolioContract,
  listFolioContracts,
  updateFolioContract,
} from '@trada/core-db/folio-master'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
import { createApp } from './createApp.js'
import { FileDocumentStorage } from './documentStorage.js'
import { PostgresRicherBusinessRepository } from './postgresBusinessRepository.js'
import { PostgresProfileRepository } from './profileRepository.js'

const admin = { authUserId: 'admin-1', displayName: '管理员', role: 'admin' as const, isPlatformAdmin: true }

async function createCoreRicherFixture() {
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
      id text PRIMARY KEY, code text NOT NULL UNIQUE, name text, trade_type text, category_id text, product_id text, customer_group_id text,
      business_portfolio_id text, customer_party_id text, owner_auth_user_id text NOT NULL, committed_quantity numeric(18,3),
      execution_start_date date, execution_end_date date, currency text, status text NOT NULL DEFAULT 'active',
      current_terms_version integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE deal_terms_versions (id text PRIMARY KEY, deal_id text NOT NULL, version integer NOT NULL, tax_basis text NOT NULL, created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE deal_leg_terms (id text PRIMARY KEY, terms_version_id text NOT NULL, direction text NOT NULL, party_id text NOT NULL, unit_price numeric(18,6) NOT NULL, tax_rate numeric(5,2), price_basis text NOT NULL, payment_days integer NOT NULL DEFAULT 0);
    CREATE TABLE direct_costs (id text PRIMARY KEY, terms_version_id text, contract_revision_id text, label text NOT NULL, amount numeric(18,2) NOT NULL, allocation_policy text NOT NULL DEFAULT 'quantity', created_at timestamptz NOT NULL DEFAULT now());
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
    CREATE TABLE contract_lines (
      id text PRIMARY KEY, contract_id text NOT NULL, product_id text NOT NULL,
      quantity numeric(18,3), quantity_unit text, unit_weight_kg numeric(18,4),
      pricing_mode text NOT NULL DEFAULT 'unit_price', unit_price numeric(18,6), total_amount numeric(18,2),
      tax_rate numeric(5,2), tax_basis text, trade_term text, price_basis text, payment_days integer,
      valid_from date, valid_to date, source_file_id text, change_reason text NOT NULL DEFAULT '',
      sort_order integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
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
    CREATE TABLE contract_links (id text PRIMARY KEY, deal_id text NOT NULL, purchase_contract_id text NOT NULL, sale_contract_id text NOT NULL, created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE other_cost_items (
      id text PRIMARY KEY, deal_id text, contract_id text, contract_link_id text, cost_type text NOT NULL, label text NOT NULL,
      currency text NOT NULL DEFAULT 'CNY', period_start date, period_end date, expected_payment_date date,
      notes text NOT NULL DEFAULT '', created_by_auth_user_id text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE other_cost_entries (
      id text PRIMARY KEY, cost_item_id text NOT NULL, entry_type text NOT NULL, amount numeric(18,2) NOT NULL,
      occurred_on date NOT NULL, evidence_document_id text, notes text NOT NULL DEFAULT '',
      created_by_auth_user_id text NOT NULL, idempotency_key text, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE execution_bases (id text PRIMARY KEY, contract_id text NOT NULL, basis_number text NOT NULL, source_type text NOT NULL, source_document_id text NOT NULL, contract_revision_id text NOT NULL, purpose text NOT NULL DEFAULT 'independent', target_basis_id text, entry_status text NOT NULL DEFAULT 'draft', quantity numeric(18,3), quantity_unit text, valid_from date, valid_to date, created_by_auth_user_id text NOT NULL, completed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE price_intervals (id text PRIMARY KEY, basis_id text NOT NULL, origin_draft_basis_id text, contract_revision_id text NOT NULL, source_document_id text NOT NULL, start_date date, end_date date, currency text, pricing_mode text NOT NULL DEFAULT 'unit_price', unit_price numeric(18,6), total_amount numeric(18,2), tax_basis text, tax_rate numeric(5,2), price_basis text, payment_days integer, direct_costs jsonb NOT NULL DEFAULT '[]'::jsonb, entry_status text NOT NULL DEFAULT 'draft', change_reason text NOT NULL DEFAULT '', created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE contract_legal_events (id text PRIMARY KEY, contract_id text NOT NULL, event_type text NOT NULL, last_executable_date date NOT NULL, reason text NOT NULL, evidence_document_id text NOT NULL, created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE contract_amount_items (id text PRIMARY KEY, contract_id text NOT NULL, legal_event_id text, execution_id text, settlement_period_id text, amount_type text NOT NULL, financial_effect text NOT NULL, amount numeric(18,2) NOT NULL, currency text NOT NULL, occurred_on date NOT NULL, expected_payment_date date, status text NOT NULL DEFAULT 'expected', reason text NOT NULL, notes text NOT NULL DEFAULT '', evidence_document_id text, created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE documents (id text PRIMARY KEY, file_name text NOT NULL, mime_type text NOT NULL, byte_size integer NOT NULL, sha256 text NOT NULL, storage_key text NOT NULL, owner_auth_user_id text NOT NULL, contract_revision_id text, root_document_id text, version integer NOT NULL DEFAULT 1, is_current integer NOT NULL DEFAULT 1, document_kind text NOT NULL DEFAULT 'supporting', change_reason text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE document_links (id text PRIMARY KEY, document_id text NOT NULL, linked_type text NOT NULL, linked_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE contract_document_heads (contract_id text PRIMARY KEY, document_id text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE executions (id text PRIMARY KEY, deal_id text NOT NULL, purchase_execution_basis_id text, sale_execution_basis_id text, quantity numeric(18,3) NOT NULL);
    CREATE TABLE settlement_periods (id text PRIMARY KEY, deal_id text NOT NULL);
    CREATE TABLE verified_profit_declarations (id text PRIMARY KEY, deal_id text NOT NULL);
    CREATE TABLE folio_source_bindings (
      id text PRIMARY KEY, source_table text NOT NULL, source_id text NOT NULL, folio_record_id text NOT NULL,
      field_bindings jsonb NOT NULL DEFAULT '{}'::jsonb, record_versions jsonb NOT NULL DEFAULT '{}'::jsonb,
      status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX uq_folio_source_bindings_source ON folio_source_bindings (source_table, source_id);
    CREATE UNIQUE INDEX uq_folio_source_bindings_folio ON folio_source_bindings (source_table, folio_record_id);
    CREATE TABLE folio_reference_snapshots (id text PRIMARY KEY, owner_type text NOT NULL, owner_id text NOT NULL, source_table text NOT NULL, source_record_id text NOT NULL, snapshot jsonb NOT NULL, is_current boolean NOT NULL DEFAULT true, selected_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE idempotency_requests (id text PRIMARY KEY, operation text NOT NULL, idempotency_key text NOT NULL, actor_auth_user_id text NOT NULL, request_fingerprint text NOT NULL, resource_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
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
  it('enforces strict 1:1 with folio.contracts, resolves folio_source_bindings, preserves exact dates, and exposes duplicate SHA-256 lookup', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'richer-core-db-'))
    try {
      const { pool, repo, profiles } = await createCoreRicherFixture()

      const catId = 'cat-1'
      const groupLocalId = 'grp-local-1'
      const ownLocalId = 'own-local-1'
      const supplierLocalId = 'sup-local-1'
      const p1LocalId = 'prod-local-1'
      const p2LocalId = 'prod-local-2'
      const folioGroupId = 'folio-grp-1'
      const folioOwnId = 'folio-own-1'
      const folioSupplierId = 'folio-sup-1'
      const folioP1Id = 'folio-prod-1'
      const folioP2Id = 'folio-prod-2'

      await pool.query(`INSERT INTO categories (id, name) VALUES ($1, '薯制品')`, [catId])
      await pool.query(`INSERT INTO customer_groups (id, name) VALUES ($1, '正新集团')`, [groupLocalId])
      await pool.query(`INSERT INTO own_entities (id, name, short_name) VALUES ($1, '恒伟实创（上海）', '恒伟实创')`, [ownLocalId])
      await pool.query(`INSERT INTO parties (id, name) VALUES ($1, '爱味客（上海）')`, [supplierLocalId])
      await pool.query(`INSERT INTO party_roles (id, party_id, role) VALUES ('pr-1', $1, 'supplier')`, [supplierLocalId])
      await pool.query(
        `INSERT INTO products (id, code, name, category_id) VALUES ($1, 'FP-000001', '1/4细薯', $3), ($2, 'FP-000002', '3/8粗薯', $3)`,
        [p1LocalId, p2LocalId, catId],
      )
      await pool.query(
        `INSERT INTO folio.records (id, kind, code, fields) VALUES
          ($1, 'groups', 'FG-000001', '{"集团名称":"正新集团"}'::jsonb),
          ($2, 'entities', 'FE-000001', '{"全名":"恒伟实创（上海）"}'::jsonb),
          ($3, 'entities', 'FE-000002', '{"全名":"爱味客（上海）"}'::jsonb),
          ($4, 'products', 'FP-000001', '{"产品名称":"1/4细薯"}'::jsonb),
          ($5, 'products', 'FP-000002', '{"产品名称":"3/8粗薯"}'::jsonb)`,
        [folioGroupId, folioOwnId, folioSupplierId, folioP1Id, folioP2Id],
      )
      // Simulate real production state where Richer local UUIDs differ from folio.records.id (Bug 3 regression)
      await pool.query(
        `INSERT INTO folio_source_bindings (id, source_table, source_id, folio_record_id, status) VALUES
          ('b-1', 'customer_groups', $1, $6, 'active'),
          ('b-2', 'own_entities', $2, $7, 'active'),
          ('b-3', 'parties', $3, $8, 'active'),
          ('b-4', 'products', $4, $9, 'active'),
          ('b-5', 'products', $5, $10, 'active')`,
        [groupLocalId, ownLocalId, supplierLocalId, p1LocalId, p2LocalId, folioGroupId, folioOwnId, folioSupplierId, folioP1Id, folioP2Id],
      )

      // 1. Create single-layer business project without businessPortfolioId or productId
      const project = await repo.createDeal({ customerGroupId: groupLocalId, name: '正新薯条' }, admin)
      expect(project.name).toBe('正新薯条')
      expect(project.businessPortfolioId).toBeNull()
      expect(project.productId).toBeNull()

      // 2. Register framework contract with BLANK contractNumber + PDF + multi-product lines -> creates folio.contracts with FC-000001
      const lc1 = await repo.createLegalContract(
        {
          dealId: project.id,
          direction: 'purchase',
          contractStructure: 'framework',
          contractNumber: '',
          ownEntityId: ownLocalId,
          partyId: supplierLocalId,
          productIds: [p1LocalId, p2LocalId],
          effectiveDate: '2026-09-01',
          expiryDate: '2027-03-31',
          lines: [
            { productId: p1LocalId, quantity: '100', quantityUnit: '吨', unitPrice: '8500', validFrom: '2026-09-01', validTo: '2026-10-31' },
            { productId: p2LocalId, quantity: '50', quantityUnit: '吨', unitPrice: '8300', validFrom: '2026-09-01', validTo: '2026-10-31' },
          ],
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
      expect(lc1.lines).toHaveLength(2)

      const folioC1 = await getFolioContract(pool, lc1.folioContractId!)
      expect(folioC1?.code).toBe('FC-000001')
      expect(folioC1?.customerGroupId).toBe(folioGroupId)
      expect(folioC1?.ownEntityIds).toEqual([folioOwnId])
      expect(folioC1?.counterpartyEntityIds).toEqual([folioSupplierId])
      expect(folioC1?.productIds.sort()).toEqual([folioP1Id, folioP2Id].sort())
      expect(folioC1?.effectiveDate).toBe('2026-09-01')
      expect(folioC1?.expiryDate).toBe('2027-03-31')
      expect(folioC1?.files).toHaveLength(1)
      // Verify physical agreed quantities synced to folio.contract_products without prices/tax
      expect(folioC1?.productQuotas).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ productId: folioP1Id, agreedQuantity: 100, agreedUnit: '吨', agreedQtyTon: 100 }),
          expect.objectContaining({ productId: folioP2Id, agreedQuantity: 50, agreedUnit: '吨', agreedQtyTon: 50 }),
        ]),
      )

      // 3. Strict 1:1 enforcement: trying to bind the same folioContractId again fails with 409
      await expect(
        repo.createLegalContract(
          {
            dealId: project.id,
            direction: 'purchase',
            contractStructure: 'framework',
            contractNumber: '',
            folioContractId: lc1.folioContractId!,
            ownEntityId: ownLocalId,
            partyId: supplierLocalId,
            productIds: [p1LocalId],
            effectiveDate: '2026-09-01',
            expiryDate: '2027-03-31',
          },
          admin,
        ),
      ).rejects.toMatchObject({ status: 409 })
      expect((await listFolioContracts(pool)).length).toBe(1)

      // Create an unbound Folio contract created by a subordinate sales user to verify 1:1 exclusion + sales visibility + local ID mapping
      const unboundFolio = await createFolioContract(pool, {
        title: '待认领采购合同',
        contractKind: 'purchase',
        documentNature: 'formal',
        ownEntityIds: [folioOwnId],
        counterpartyEntityIds: [folioSupplierId],
        productIds: [folioP1Id],
        signedDate: '2026-09-10',
        effectiveDate: '2026-09-15',
        expiryDate: '2027-03-15',
        actorAuthUserId: 'sales-sub',
      })

      // 4. HTTP endpoints: folio-contracts (RBAC + 1:1 bound exclusion + sales isolation + local IDs), by-sha256, PUT /lines (quote_update), POST /trade-deals/:id/other-costs, POST /folio-intake/ensure (carrier)
      const makeAuthedApp = (authOverride: { authUserId: string; username: string; displayName: string; role: 'admin' | 'finance' | 'sales'; isPlatformAdmin: boolean; subordinateAuthUserIds?: string[]; permissionKeys?: Array<'deals.manage' | 'contracts.manage'> }) =>
        createApp({
          coreDbPool: pool,
          profileRepository: profiles,
          businessRepository: repo,
          documentStorage: new FileDocumentStorage(dir),
          auth: { authOverride },
        })
      const app = makeAuthedApp({
        authUserId: admin.authUserId,
        username: 'admin',
        displayName: admin.displayName,
        role: 'admin',
        isPlatformAdmin: true,
      })

      // Admin sees only unbound FC-000002 (bound FC-000001 is excluded) with local reverse-mapped IDs
      const folioRes = await request(app)
        .get('/api/folio-contracts?direction=purchase')
        .set('Cookie', 'passauth_session=ok')
        .expect(200)
      expect(folioRes.body.contracts).toHaveLength(1)
      expect(folioRes.body.contracts[0]).toMatchObject({
        id: unboundFolio.id,
        code: 'FC-000002',
        localOwnEntityIds: [ownLocalId],
        localCounterpartyEntityIds: [supplierLocalId],
        localProductIds: [p1LocalId],
      })

      // Actor without contracts.manage permission gets 403 on /api/folio-contracts
      const noContractPermApp = makeAuthedApp({ authUserId: 'fin-1', username: 'fin', displayName: '受限用户', role: 'finance', isPlatformAdmin: false, permissionKeys: ['deals.manage'] })
      await request(noContractPermApp).get('/api/folio-contracts?direction=purchase').set('Cookie', 'passauth_session=ok').expect(403)

      // Unrelated sales user cannot see sales-sub's unbound contract; sales manager with subordinateAuthUserIds CAN
      const otherSalesApp = makeAuthedApp({ authUserId: 'sales-other', username: 'sales-other', displayName: '其他销售', role: 'sales', isPlatformAdmin: false })
      const otherSalesRes = await request(otherSalesApp).get('/api/folio-contracts?direction=purchase').set('Cookie', 'passauth_session=ok').expect(200)
      expect(otherSalesRes.body.contracts).toEqual([])

      const managerSalesApp = makeAuthedApp({
        authUserId: 'sales-mgr',
        username: 'sales-mgr',
        displayName: '销售主管',
        role: 'sales',
        isPlatformAdmin: false,
        subordinateAuthUserIds: ['sales-sub'],
      })
      const managerSalesRes = await request(managerSalesApp).get('/api/folio-contracts?direction=purchase').set('Cookie', 'passauth_session=ok').expect(200)
      expect(managerSalesRes.body.contracts.map((c: { id: string }) => c.id)).toEqual([unboundFolio.id])

      // Sales user can natively ensure a 物流商 entity from Folio -> carrier role without admin permission
      await pool.query(
        `INSERT INTO folio.records (id, kind, code, fields) VALUES ('folio-carrier-1', 'entities', 'FE-000099', '{"全名":"顺丰冷链物流","主体用途":["往来主体"],"往来角色":["物流商"]}'::jsonb)`,
      )
      const ensureCarrierRes = await request(otherSalesApp)
        .post('/api/folio-intake/ensure')
        .set('Cookie', 'passauth_session=ok')
        .send({ resource: 'parties', folioRecordId: 'folio-carrier-1', recordVersion: 1 })
        .expect(200)
      const ensuredRoles = (await pool.query<{ role: string }>('SELECT role FROM party_roles WHERE party_id = $1', [ensureCarrierRes.body.sourceRecordId])).rows.map((r) => r.role)
      expect(ensuredRoles).toEqual(['carrier'])

      const dupRes = await request(app)
        .get('/api/legal-contracts/by-sha256/sha256-awike-2026')
        .set('Cookie', 'passauth_session=ok')
        .expect(200)
      expect(dupRes.body.duplicate?.legalContract?.id).toBe(lc1.id)
      expect(dupRes.body.duplicate?.folioCode).toBe('FC-000001')

      // Draft update replaces Folio products authoritatively (replaceRelations: true), no 25P02
      await repo.updateDraftLegalContract(
        lc1.id,
        {
          contractNumber: 'FC-000001',
          contractStructure: 'framework',
          ownEntityId: ownLocalId,
          partyId: supplierLocalId,
          productIds: [p2LocalId],
          effectiveDate: '2026-09-02',
          expiryDate: '2027-03-31',
        },
        admin,
      )
      const folioAfterDraftUpdate = await getFolioContract(pool, lc1.folioContractId!)
      expect(folioAfterDraftUpdate?.productIds).toEqual([folioP2Id])
      expect(folioAfterDraftUpdate?.effectiveDate).toBe('2026-09-02')

      // Uploading a quotation document to legal_contract syncs to folio.contract_files in the same transaction
      await repo.insertDocument(
        {
          fileName: '爱味客9月报价单.pdf',
          mimeType: 'application/pdf',
          byteSize: 1234,
          sha256: 'sha256-quote-sep',
          storageKey: 'uploads/quote-sep.pdf',
          linkedType: 'legal_contract',
          linkedId: lc1.id,
          documentKind: 'quotation',
          changeReason: '补传报价单',
        },
        admin,
      )
      expect((await getFolioContract(pool, lc1.folioContractId!))?.files.map((f) => f.fileName)).toContain('爱味客9月报价单.pdf')

      // Invalid line productId returns 400 (not 500 FK error)
      await expect(
        repo.createLegalContract(
          {
            dealId: project.id,
            direction: 'purchase',
            contractStructure: 'framework',
            contractNumber: '',
            ownEntityId: ownLocalId,
            partyId: supplierLocalId,
            productIds: [p1LocalId],
            lines: [{ productId: 'non-existent-prod', quantity: '10', quantityUnit: '吨', unitPrice: '100' }],
          },
          admin,
        ),
      ).rejects.toMatchObject({ status: 400 })

      // quote_update auto-closes prior open/overlapping line for same product to validFrom - 1 day
      const linesRes = await request(app)
        .put(`/api/legal-contracts/${lc1.id}/lines`)
        .set('Cookie', 'passauth_session=ok')
        .send({
          mode: 'quote_update',
          lines: [
            { productId: p1LocalId, quantity: '120', quantityUnit: '吨', unitPrice: '8800', validFrom: '2026-10-01', changeReason: '10月调价' },
          ],
        })
        .expect(200)
      const p1Lines = (linesRes.body.legalContract.lines as Array<{ productId: string | null; validFrom: string | null; validTo: string | null; unitPrice: string | null }>)
        .filter((line) => line.productId === p1LocalId)
      expect(p1Lines).toHaveLength(2)
      expect(p1Lines.find((line) => Number(line.unitPrice) === 8500)?.validTo).toBe('2026-09-30')
      expect(p1Lines.find((line) => Number(line.unitPrice) === 8800)?.validFrom).toBe('2026-10-01')
      // quote_update re-attaches folioP1Id with its agreed quantity without double-summing prior intervals
      const folioAfterQuote = await getFolioContract(pool, lc1.folioContractId!)
      const p1QuotaAfterQuote = folioAfterQuote?.productQuotas.find((q) => q.productId === folioP1Id)
      expect(p1QuotaAfterQuote?.agreedQuantity).toBe(120)
      expect(p1QuotaAfterQuote?.agreedUnit).toBe('吨')
      // Subsequent quote_update for the same product must NOT overwrite or double-sum the established agreed quantity
      await request(app)
        .put(`/api/legal-contracts/${lc1.id}/lines`)
        .set('Cookie', 'passauth_session=ok')
        .send({
          mode: 'quote_update',
          lines: [
            { productId: p1LocalId, quantity: '120', quantityUnit: '吨', unitPrice: '9000', validFrom: '2026-11-01', changeReason: '11月调价' },
          ],
        })
        .expect(200)
      const folioAfterSecondQuote = await getFolioContract(pool, lc1.folioContractId!)
      expect(folioAfterSecondQuote?.productQuotas.find((q) => q.productId === folioP1Id)?.agreedQuantity).toBe(120)

      // Project-direct other cost without requiring contract_links
      const costRes = await request(app)
        .post(`/api/trade-deals/${project.id}/other-costs`)
        .set('Cookie', 'passauth_session=ok')
        .send({
          costType: 'warehousing',
          label: '冷链前置仓租',
          currency: 'CNY',
          entryType: 'estimate',
          amount: '12000',
          occurredOn: '2026-09-15',
          idempotencyKey: 'cost-direct-1',
        })
        .expect(201)
      expect(costRes.body.otherCost.dealId).toBe(project.id)
      expect(costRes.body.otherCost.contractLinkId).toBeNull()
      expect(costRes.body.otherCost.effectiveAmount).toBe('12000.00')

      // Deleting a project with direct other_cost_items (0 contracts) returns 409 (not 500 FK error)
      const costOnlyProject = await repo.createDeal({ customerGroupId: groupLocalId, name: '仅有费用的项目' }, admin)
      await repo.createDealOtherCost(
        costOnlyProject.id,
        { costType: 'warehousing', label: '冷链仓租', currency: 'CNY', entryType: 'estimate', amount: '500', occurredOn: '2026-09-16', idempotencyKey: 'cost-only-1' },
        admin,
      )
      await expect(repo.deleteDeal(costOnlyProject.id, admin)).rejects.toMatchObject({ status: 409 })

      // Deleting a project with verified_profit_declarations returns 409
      const declOnlyProject = await repo.createDeal({ customerGroupId: groupLocalId, name: '有核实利润申报的项目' }, admin)
      await pool.query(`INSERT INTO verified_profit_declarations (id, deal_id) VALUES ('vpd-1', $1)`, [declOnlyProject.id])
      await expect(repo.deleteDeal(declOnlyProject.id, admin)).rejects.toMatchObject({ status: 409 })

      // Optional dealId + custom title + documentNature + tradeTerm synced with Folio
      const standaloneRes = await request(app)
        .post('/api/legal-contracts')
        .set('Cookie', 'passauth_session=ok')
        .send({
          direction: 'purchase',
          title: '2026 华南薯条 DDP 补充协议',
          documentNature: 'addendum',
          tradeTerm: 'DDP',
          ownEntityId: ownLocalId,
          partyId: supplierLocalId,
          productIds: [p1LocalId],
          lines: [{ productId: p1LocalId, quantity: '50', quantityUnit: '吨', unitPrice: '8600', taxRate: '13' }],
          currency: 'CNY',
          taxBasis: 'tax_inclusive',
        })
        .expect(201)
      const standalone = standaloneRes.body.legalContract
      expect(standalone.dealId).toBeNull()
      expect(standalone.title).toBe('2026 华南薯条 DDP 补充协议')
      expect(standalone.documentNature).toBe('addendum')
      expect(standalone.tradeTerm).toBe('DDP')
      expect(standalone.priceBasis).toBe('delivered')
      expect(standalone.contractNumber).toMatch(/^FC-\d{6}$/)
      expect(standalone.folioContractId).toBeTruthy()
      const syncedFolio = await getFolioContract(pool, standalone.folioContractId)
      expect(syncedFolio?.title).toBe('2026 华南薯条 DDP 补充协议')
      expect(syncedFolio?.documentNature).toBe('addendum')

      // Unbound Folio counterparty entities (including customer-only or dual-role) are listed and directly usable on purchase contracts
      await pool.query(
        `INSERT INTO folio.records (id, kind, code, fields, availability) VALUES
         ('folio-dual-1', 'entities', 'FE-000101', '{"全名":"双角色往来科技有限公司","主体用途":["往来主体"],"往来角色":["客户"]}'::jsonb, 'available'),
         ('folio-own-only-1', 'entities', 'FE-000102', '{"全名":"仅我方主体公司","主体用途":["我方主体"]}'::jsonb, 'available')`,
      )
      await repo.ensureExternalDataSynced()
      const partiesRes = await request(app)
        .get('/api/parties')
        .set('Cookie', 'passauth_session=ok')
        .expect(200)
      const listedNames = (partiesRes.body.parties as Array<{ name: string }>).map((p) => p.name)
      expect(listedNames).toContain('双角色往来科技有限公司')
      expect(listedNames).not.toContain('仅我方主体公司')

      const crossRoleContractRes = await request(app)
        .post('/api/legal-contracts')
        .set('Cookie', 'passauth_session=ok')
        .send({
          direction: 'purchase',
          title: '客户角色主体签采购合同',
          documentNature: 'framework',
          ownEntityId: ownLocalId,
          partyId: 'folio-dual-1',
          productIds: [p1LocalId],
        })
        .expect(201)
      expect(crossRoleContractRes.body.legalContract.partyId).toBe('folio-dual-1')

      // Read-only next Folio contract code preview: repeated calls do NOT consume sequence, creating a contract advances it
      const previewBefore1 = await request(app).get('/api/folio-contracts/next-code').set('Cookie', 'passauth_session=ok').expect(200)
      const previewBefore2 = await request(app).get('/api/folio-contracts/next-code').set('Cookie', 'passauth_session=ok').expect(200)
      expect(previewBefore1.body.nextCode).toBe(previewBefore2.body.nextCode)
      expect(previewBefore1.body.nextSequence).toBe(previewBefore2.body.nextSequence)

      // Per-product commercial terms persistence on contract_lines (and auto-derived priceBasis from tradeTerm)
      const perProductRes = await request(app)
        .post('/api/legal-contracts')
        .set('Cookie', 'passauth_session=ok')
        .send({
          direction: 'purchase',
          title: '分产品商业条款测试合同',
          documentNature: 'formal',
          ownEntityId: ownLocalId,
          partyId: supplierLocalId,
          productIds: [p1LocalId, p2LocalId],
          currency: 'CNY',
          lines: [
            { productId: p1LocalId, quantity: '10', quantityUnit: '吨', unitPrice: '8500', taxRate: '13', taxBasis: 'tax_inclusive', tradeTerm: 'DDP', paymentDays: 15 },
            { productId: p2LocalId, quantity: '20', quantityUnit: '吨', unitPrice: '8000', taxRate: '9', taxBasis: 'tax_exclusive', tradeTerm: 'EXW', paymentDays: 30 },
          ],
        })
        .expect(201)
      expect(perProductRes.body.legalContract.folioCode).toBe(previewBefore1.body.nextCode)
      const previewAfter = await request(app).get('/api/folio-contracts/next-code').set('Cookie', 'passauth_session=ok').expect(200)
      expect(previewAfter.body.nextSequence).toBe(previewBefore1.body.nextSequence + 1)
      expect(perProductRes.body.legalContract.lines).toEqual([
        expect.objectContaining({ productId: p1LocalId, taxBasis: 'tax_inclusive', tradeTerm: 'DDP', priceBasis: 'delivered', paymentDays: 15 }),
        expect.objectContaining({ productId: p2LocalId, taxBasis: 'tax_exclusive', tradeTerm: 'EXW', priceBasis: 'ex_works', paymentDays: 30 }),
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('automatically syncs all Folio contracts (including incomplete parties and non-purchase/sale kinds) into Richer without duplicates or clobbering deal assignment', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'richer-folio-sync-'))
    try {
      const { pool, repo, profiles } = await createCoreRicherFixture()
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

      // Seed a customer group & deal so we can verify deal assignment is preserved across Folio updates
      await pool.query(`INSERT INTO customer_groups (id, name, status) VALUES ('cg-sync-1', '正新集团', 'active')`)
      await pool.query(
        `INSERT INTO trade_deals (id, code, name, customer_group_id, owner_auth_user_id, status)
         VALUES ('deal-sync-1', '20261126-ZXJT-001', '正新集团 · 薯条', 'cg-sync-1', $1, 'active')`,
        [admin.authUserId],
      )

      // Create two Folio contracts directly: one incomplete purchase contract (no ownEntity/counterparty) and one transport contract
      const incompletePurchase = await createFolioContract(pool, {
        title: '采购合同 2026101203',
        contractKind: 'purchase',
        documentNature: 'formal',
        ownEntityIds: [],
        counterpartyEntityIds: [],
        actorAuthUserId: admin.authUserId,
        actorDisplayName: admin.displayName,
      })
      const transportContract = await createFolioContract(pool, {
        title: '华东冷链运输协议 2026',
        contractKind: 'transport',
        documentNature: 'framework',
        ownEntityIds: [],
        counterpartyEntityIds: [],
        actorAuthUserId: admin.authUserId,
        actorDisplayName: admin.displayName,
      })

      // Explicit sync populates public.legal_contracts; GET /api/legal-contracts stays pure read-only
      await repo.ensureExternalDataSynced()
      const listRes1 = await request(app).get('/api/legal-contracts').set('Cookie', 'passauth_session=ok').expect(200)
      const syncedList1 = listRes1.body.legalContracts as Array<{
        id: string
        folioContractId: string | null
        folioCode: string | null
        title: string | null
        contractNumber: string
        direction: string
        folioContractKind: string | null
        partyId: string | null
        ownEntityId: string | null
        dealId: string | null
        status: string
      }>
      expect(syncedList1).toHaveLength(2)
      const syncedPurchase = syncedList1.find((c) => c.folioContractId === incompletePurchase.id)!
      const syncedTransport = syncedList1.find((c) => c.folioContractId === transportContract.id)!
      expect(syncedPurchase).toMatchObject({
        folioCode: incompletePurchase.code,
        title: '采购合同 2026101203',
        contractNumber: '采购合同 2026101203',
        direction: 'purchase',
        folioContractKind: 'purchase',
        partyId: null,
        ownEntityId: null,
        dealId: null,
        status: 'draft',
      })
      expect(syncedTransport).toMatchObject({
        folioCode: transportContract.code,
        title: '华东冷链运输协议 2026',
        contractNumber: '华东冷链运输协议 2026',
        direction: 'other',
        folioContractKind: 'transport',
        partyId: null,
        dealId: null,
        status: 'draft',
      })

      // Repeated reads produce no duplicates
      const listRes2 = await request(app).get('/api/legal-contracts').set('Cookie', 'passauth_session=ok').expect(200)
      expect(listRes2.body.legalContracts).toHaveLength(2)

      // Assign synced purchase contract to a deal in Richer
      await request(app)
        .patch(`/api/legal-contracts/${syncedPurchase.id}/deal`)
        .set('Cookie', 'passauth_session=ok')
        .send({ dealId: 'deal-sync-1' })
        .expect(200)

      // Update title in Folio and archive the transport contract in Folio
      await updateFolioContract(pool, incompletePurchase.id, {
        expectedVersion: incompletePurchase.version,
        title: '采购合同 2026101203（已补标题）',
        contractKind: 'purchase',
        documentNature: 'formal',
        ownEntityIds: [],
        counterpartyEntityIds: [],
        status: 'active',
        actorAuthUserId: admin.authUserId,
        actorDisplayName: admin.displayName,
      })
      await updateFolioContract(pool, transportContract.id, {
        expectedVersion: transportContract.version,
        title: '华东冷链运输协议 2026',
        contractKind: 'transport',
        documentNature: 'framework',
        ownEntityIds: [],
        counterpartyEntityIds: [],
        status: 'archived',
        actorAuthUserId: admin.authUserId,
        actorDisplayName: admin.displayName,
      })
      await repo.ensureExternalDataSynced()

      // Re-reading reflects Folio updates while preserving Richer's dealId
      const listRes3 = await request(app).get('/api/legal-contracts').set('Cookie', 'passauth_session=ok').expect(200)
      const syncedList3 = listRes3.body.legalContracts as typeof syncedList1
      expect(syncedList3).toHaveLength(2)
      const updatedPurchase = syncedList3.find((c) => c.folioContractId === incompletePurchase.id)!
      const updatedTransport = syncedList3.find((c) => c.folioContractId === transportContract.id)!
      expect(updatedPurchase.title).toBe('采购合同 2026101203（已补标题）')
      expect(updatedPurchase.dealId).toBe('deal-sync-1')
      expect(updatedTransport.status).toBe('archived')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('syncs Folio commercial terms & contract_lines into Richer while protecting stage-price history and confirmed settlements, and guards internal Qwen relay endpoints', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'richer-commercial-sync-'))
    try {
      const { pool, repo, profiles } = await createCoreRicherFixture()
      await pool.query(`
        ALTER TABLE settlement_periods ADD COLUMN IF NOT EXISTS legal_contract_id text;
        ALTER TABLE settlement_periods ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'open';
        INSERT INTO categories (id, name) VALUES ('cat-s', '薯制品');
        INSERT INTO own_entities (id, name, short_name) VALUES ('own-s', '恒伟实创', '恒伟');
        INSERT INTO parties (id, name) VALUES ('sup-s', '爱味客');
        INSERT INTO party_roles (id, party_id, role) VALUES ('pr-s', 'sup-s', 'supplier');
        INSERT INTO products (id, code, name, category_id) VALUES
          ('p-1', 'FP-000001', '1/4细薯', 'cat-s'),
          ('p-2', 'FP-000002', '3/8粗薯', 'cat-s');
        INSERT INTO folio.records (id, kind, code, fields) VALUES
          ('fe-own-s', 'entities', 'FE-000001', '{"全名":"恒伟实创"}'::jsonb),
          ('fe-sup-s', 'entities', 'FE-000002', '{"全名":"爱味客"}'::jsonb),
          ('fp-1-s', 'products', 'FP-000001', '{"产品名称":"1/4细薯"}'::jsonb),
          ('fp-2-s', 'products', 'FP-000002', '{"产品名称":"3/8粗薯"}'::jsonb);
        INSERT INTO folio_source_bindings (id, source_table, source_id, folio_record_id) VALUES
          ('bs-1', 'own_entities', 'own-s', 'fe-own-s'),
          ('bs-2', 'parties', 'sup-s', 'fe-sup-s'),
          ('bs-3', 'products', 'p-1', 'fp-1-s'),
          ('bs-4', 'products', 'p-2', 'fp-2-s');
      `)

      const folioContract = await createFolioContract(pool, {
        title: '爱味客商业条款合同 CG-TERM-01',
        contractKind: 'purchase',
        documentNature: 'formal',
        ownEntityIds: ['fe-own-s'],
        counterpartyEntityIds: ['fe-sup-s'],
        currency: 'CNY',
        totalAmount: 196000,
        commercialTermsScope: 'per_product',
        taxBasis: 'tax_inclusive',
        tradeTerm: 'DDP',
        priceBasis: 'delivered',
        paymentDays: 30,
        productQuotas: [
          {
            productId: 'fp-1-s',
            agreedQuantity: 1000,
            agreedUnit: '箱',
            unitWeightKg: 10,
            pricingMode: 'unit_price',
            unitPrice: 120,
            lineTotalAmount: 120000,
            taxRate: 13,
            taxBasis: 'tax_inclusive',
            tradeTerm: 'DDP',
            paymentDays: 30,
          },
          {
            productId: 'fp-2-s',
            agreedQuantity: 500,
            agreedUnit: '箱',
            unitWeightKg: 12,
            pricingMode: 'total_amount',
            lineTotalAmount: 76000,
            taxRate: 9,
            taxBasis: 'tax_exclusive',
            tradeTerm: 'EXW',
            paymentDays: 45,
          },
        ],
        actorAuthUserId: admin.authUserId,
      })

      const app = createApp({
        coreDbPool: pool,
        profileRepository: profiles,
        businessRepository: repo,
        documentStorage: new FileDocumentStorage(dir),
        internalPlatformToken: 'secret-internal-tok',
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

      // 1. Explicit sync aligns commercial terms & contract_lines 1:1; GET /api/legal-contracts stays pure read-only
      await repo.ensureExternalDataSynced()
      const res1 = await request(app).get('/api/legal-contracts').set('Cookie', 'passauth_session=ok').expect(200)
      expect(res1.body.legalContracts).toHaveLength(1)
      const lc = res1.body.legalContracts[0]
      expect(lc).toMatchObject({
        folioContractId: folioContract.id,
        currency: 'CNY',
        taxBasis: 'tax_inclusive',
        paymentDays: 30,
      })
      expect(Number(lc.totalAmount)).toBe(196000)

      const lines1 = (await pool.query('SELECT product_id, unit_price, total_amount, tax_rate, trade_term, payment_days FROM contract_lines WHERE contract_id = $1 ORDER BY sort_order ASC', [lc.id])).rows
      expect(lines1).toHaveLength(2)
      expect(Number(lines1[0].unit_price)).toBe(120)
      expect(lines1[0].trade_term).toBe('DDP')
      expect(Number(lines1[1].total_amount)).toBe(76000)
      expect(lines1[1].trade_term).toBe('EXW')
      expect(lines1[1].payment_days).toBe(45)

      // 2. Stage-price history protection: once valid_from is set on contract_lines, Folio edits must NOT clobber contract_lines
      await pool.query(`UPDATE contract_lines SET valid_from = '2026-09-01' WHERE contract_id = $1`, [lc.id])
      await new Promise((r) => setTimeout(r, 15))
      await updateFolioContract(pool, folioContract.id, {
        expectedVersion: folioContract.version,
        title: '爱味客商业条款合同（调价后） CG-TERM-01',
        contractKind: 'purchase',
        documentNature: 'formal',
        ownEntityIds: ['fe-own-s'],
        counterpartyEntityIds: ['fe-sup-s'],
        currency: 'CNY',
        totalAmount: 220000,
        commercialTermsScope: 'per_product',
        taxBasis: 'tax_inclusive',
        tradeTerm: 'DDP',
        paymentDays: 60,
        productQuotas: [
          { productId: 'fp-1-s', agreedQuantity: 1000, agreedUnit: '箱', pricingMode: 'unit_price', unitPrice: 999, lineTotalAmount: 999000, taxRate: 13 },
        ],
        status: 'active',
        actorAuthUserId: admin.authUserId,
      })
      await repo.ensureExternalDataSynced()
      await request(app).get('/api/legal-contracts').set('Cookie', 'passauth_session=ok').expect(200)
      const linesAfterStage = (await pool.query('SELECT unit_price FROM contract_lines WHERE contract_id = $1 ORDER BY sort_order ASC', [lc.id])).rows
      expect(linesAfterStage).toHaveLength(2)
      expect(Number(linesAfterStage[0].unit_price)).toBe(120)

      // 3. Confirmed settlement lock protection: header commercial fields are not overwritten when settled
      await pool.query(`INSERT INTO settlement_periods (id, deal_id, legal_contract_id, status) VALUES ('sp-lock-1', 'd-lock', $1, 'confirmed')`, [lc.id])
      const latestFolio = (await pool.query<{ version: number }>('SELECT version FROM folio.contracts WHERE id = $1', [folioContract.id])).rows[0]!
      await new Promise((r) => setTimeout(r, 15))
      await updateFolioContract(pool, folioContract.id, {
        expectedVersion: latestFolio.version,
        title: '爱味客商业条款合同（锁账后改价） CG-TERM-01',
        contractKind: 'purchase',
        documentNature: 'formal',
        ownEntityIds: ['fe-own-s'],
        counterpartyEntityIds: ['fe-sup-s'],
        currency: 'USD',
        totalAmount: 555555,
        paymentDays: 90,
        status: 'active',
        actorAuthUserId: admin.authUserId,
      })
      await repo.ensureExternalDataSynced()
      const resLocked = await request(app).get('/api/legal-contracts').set('Cookie', 'passauth_session=ok').expect(200)
      expect(resLocked.body.legalContracts[0].currency).toBe('CNY')
      expect(Number(resLocked.body.legalContracts[0].totalAmount)).toBe(220000)
      expect(resLocked.body.legalContracts[0].paymentDays).toBe(60)

      // 4. Internal Qwen relay requires X-Trada-Internal-Token and never exposes API keys
      await request(app).get('/internal/platform/contract-recognition/status').expect(401)
      const statusRes = await request(app)
        .get('/internal/platform/contract-recognition/status')
        .set('X-Trada-Internal-Token', 'secret-internal-tok')
        .expect(200)
      expect(statusRes.body).toMatchObject({ provider: 'qwen' })
      expect(JSON.stringify(statusRes.body)).not.toContain('apiKey')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
