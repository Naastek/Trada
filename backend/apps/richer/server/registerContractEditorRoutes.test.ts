import express from 'express'
import { DataType, newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
import type { RicherAuthenticatedRequest } from './auth.js'
import type { ContractRecognitionResult, ContractRecognizer, RecognizedField } from './contractRecognition.js'
import type { ContractVisionPreparer } from './contractVision.js'
import type { RicherActor } from './domain.js'
import { HttpError } from './httpError.js'
import { registerRicherContractEditorRoutes } from './registerContractEditorRoutes.js'

const emptyField: RecognizedField = { value: null, sourceText: null, confidence: 'low' }

function sampleRecognition(): ContractRecognitionResult {
  return {
    fields: {
      contractTitle: { value: '年度原料采购协议', sourceText: '年度原料采购协议', confidence: 'high' },
      contractNumber: { value: 'PO-2026-01', sourceText: '合同编号 PO-2026-01', confidence: 'high' },
      orderReference: emptyField,
      ownEntityName: { value: '我方主体公司', sourceText: '买方 我方主体公司', confidence: 'high' },
      ownEntityTaxId: emptyField,
      counterpartyName: { value: '上游供应商公司', sourceText: '卖方 上游供应商公司', confidence: 'high' },
      counterpartyTaxId: emptyField,
      signedDate: emptyField,
      effectiveDate: emptyField,
      expiryDate: emptyField,
      currency: { value: 'CNY', sourceText: '人民币', confidence: 'high' },
      quantity: emptyField,
      quantityUnit: emptyField,
      unitPrice: emptyField,
      totalAmount: emptyField,
      taxBasis: emptyField,
      taxRate: emptyField,
      priceBasis: emptyField,
      paymentDays: emptyField,
      executionStartDate: emptyField,
      executionEndDate: emptyField,
    },
    directCosts: [],
    warnings: [],
    provider: 'qwen',
    model: 'qwen3.7-plus',
  }
}

async function createContractEditorFixture() {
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
    CREATE TABLE own_entities (id text PRIMARY KEY, name text NOT NULL UNIQUE, short_name text, tax_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE parties (id text PRIMARY KEY, name text NOT NULL UNIQUE, tax_id text, customer_group_id text, status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE party_roles (id text PRIMARY KEY, party_id text NOT NULL, role text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE products (id text NOT NULL, code text NOT NULL UNIQUE, name text NOT NULL, category_id text NOT NULL, specification text, unit text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE trade_deals (id text PRIMARY KEY, owner_auth_user_id text NOT NULL);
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
    CREATE TABLE documents (id text PRIMARY KEY, file_name text NOT NULL, mime_type text NOT NULL, byte_size integer NOT NULL, sha256 text NOT NULL, storage_key text NOT NULL, owner_auth_user_id text NOT NULL, contract_revision_id text, root_document_id text, version integer NOT NULL DEFAULT 1, is_current integer NOT NULL DEFAULT 1, document_kind text NOT NULL DEFAULT 'supporting', change_reason text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE document_links (id text PRIMARY KEY, document_id text NOT NULL, linked_type text NOT NULL, linked_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE contract_document_heads (contract_id text PRIMARY KEY, document_id text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE execution_bases (id text PRIMARY KEY, contract_id text NOT NULL, basis_number text NOT NULL, source_type text NOT NULL, source_document_id text NOT NULL, contract_revision_id text NOT NULL, purpose text NOT NULL DEFAULT 'independent', target_basis_id text, entry_status text NOT NULL DEFAULT 'draft', quantity numeric(18,3), quantity_unit text, valid_from date, valid_to date, created_by_auth_user_id text NOT NULL, completed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE price_intervals (id text PRIMARY KEY, basis_id text NOT NULL, origin_draft_basis_id text, contract_revision_id text NOT NULL, source_document_id text NOT NULL, start_date date, end_date date, currency text, pricing_mode text NOT NULL DEFAULT 'unit_price', unit_price numeric(18,6), total_amount numeric(18,2), tax_basis text, tax_rate numeric(5,2), price_basis text, payment_days integer, direct_costs jsonb NOT NULL DEFAULT '[]'::jsonb, entry_status text NOT NULL DEFAULT 'draft', change_reason text NOT NULL DEFAULT '', created_by_auth_user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE contract_lines (
      id text PRIMARY KEY, contract_id text NOT NULL, product_id text NOT NULL,
      quantity numeric(18,3), quantity_unit text, unit_weight_kg numeric(18,4),
      pricing_mode text NOT NULL DEFAULT 'unit_price', unit_price numeric(18,6), total_amount numeric(18,2),
      tax_rate numeric(5,2), tax_basis text, trade_term text, price_basis text, payment_days integer,
      valid_from date, valid_to date, source_file_id text, change_reason text NOT NULL DEFAULT '',
      sort_order integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE folio_source_bindings (
      id text PRIMARY KEY, source_table text NOT NULL, source_id text NOT NULL, folio_record_id text NOT NULL,
      field_bindings jsonb NOT NULL DEFAULT '{}'::jsonb, record_versions jsonb NOT NULL DEFAULT '{}'::jsonb,
      status text NOT NULL DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
  `)

  // Seed Folio entities (one own entity, one supplier counterparty)
  await pool.query(
    `INSERT INTO folio.records (id, kind, code, fields) VALUES
      ('ent-own-1', 'entities', 'FE-000001', '{"全名":"我方主体公司","简称":"我方主体","主体用途":["我方主体"],"税号":"91310000OWN"}'::jsonb),
      ('ent-sup-1', 'entities', 'FE-000002', '{"全名":"上游供应商公司","简称":"上游供应","主体用途":["往来主体"],"角色":["供应商"],"税号":"91310000SUP"}'::jsonb)`,
  )

  return { pool }
}

function buildApp(
  pool: Parameters<typeof registerRicherContractEditorRoutes>[1]['pool'],
  options: {
    actor: RicherActor
    readonlyPreview?: boolean
    contractRecognizer?: ContractRecognizer & { isConfigured?: () => Promise<boolean> }
    contractVisionPreparer?: ContractVisionPreparer
    apiSettingsStore?: Parameters<typeof registerRicherContractEditorRoutes>[1]['apiSettingsStore']
  },
) {
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => {
    const authReq = req as RicherAuthenticatedRequest
    authReq.actor = options.actor
    if (options.readonlyPreview) {
      authReq.readonlyPreview = {
        previewId: 'prev-1',
        actorAccountId: 'admin-preview',
        actorUsername: 'admin',
        actorDisplayName: 'Admin',
        targetAccountId: options.actor.authUserId,
        targetUsername: options.actor.username,
        targetDisplayName: options.actor.displayName,
        moduleKey: 'richer',
      }
    }
    next()
  })
  registerRicherContractEditorRoutes(app, {
    pool,
    contractRecognizer: options.contractRecognizer,
    contractVisionPreparer: options.contractVisionPreparer,
    apiSettingsStore: options.apiSettingsStore,
  })
  app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    void next
    if (error instanceof HttpError) {
      res.status(error.status).json({ message: error.message })
      return
    }
    res.status(500).json({ message: error instanceof Error ? error.message : 'Internal error' })
  })
  return app
}

const adminActor: RicherActor = {
  authUserId: 'admin-1',
  username: 'admin',
  displayName: '管理员',
  role: 'admin',
  isPlatformAdmin: true,
  permissionKeys: ['contracts.manage'],
}

const viewerActor: RicherActor = {
  authUserId: 'viewer-1',
  username: 'viewer',
  displayName: '只读成员',
  role: 'sales',
  isPlatformAdmin: false,
  permissionKeys: [],
}

const salesOwner: RicherActor = {
  authUserId: 'sales-1',
  username: 'sales1',
  displayName: '业务员A',
  role: 'sales',
  isPlatformAdmin: false,
  permissionKeys: ['contracts.manage'],
}

const otherSales: RicherActor = {
  authUserId: 'sales-2',
  username: 'sales2',
  displayName: '业务员B',
  role: 'sales',
  isPlatformAdmin: false,
  permissionKeys: ['contracts.manage'],
}

describe('registerRicherContractEditorRoutes (contractEditorKernel integration)', () => {
  it('enforces contracts.manage and readonlyPreview across bootstrap and write routes', async () => {
    const { pool } = await createContractEditorFixture()

    const adminBoot = await request(buildApp(pool, { actor: adminActor }))
      .get('/api/contract-editor/bootstrap')
      .expect(200)
    expect(adminBoot.body.permissions).toEqual({ canCreate: true, canEdit: true, canUpload: true })
    expect(adminBoot.body.recognition).toEqual({
      available: false,
      visionReady: false,
      provider: 'qwen',
      model: null,
    })

    const previewApp = buildApp(pool, { actor: adminActor, readonlyPreview: true })
    const previewBoot = await request(previewApp).get('/api/contract-editor/bootstrap').expect(200)
    expect(previewBoot.body.permissions).toEqual({ canCreate: false, canEdit: false, canUpload: false })
    await request(previewApp)
      .post('/api/contract-editor/drafts')
      .send({ title: 'Blocked' })
      .expect(403, { message: '只读预览模式不能写入数据' })

    const viewerApp = buildApp(pool, { actor: viewerActor })
    const viewerBoot = await request(viewerApp).get('/api/contract-editor/bootstrap').expect(200)
    expect(viewerBoot.body.permissions).toEqual({ canCreate: false, canEdit: false, canUpload: false })
    await request(viewerApp)
      .post('/api/contract-editor/contracts')
      .send({})
      .expect(403, { message: '没有 Richer 合同维护权限' })
  })

  it('persists attachments, scopes SHA-256 duplicate visibility by handler ownership, and syncs Folio contracts into Richer', async () => {
    const { pool } = await createContractEditorFixture()
    const adminApp = buildApp(pool, { actor: adminActor })
    const pdfBytes = Buffer.from('%PDF-1.7 richer kernel test contract')

    const uploaded = await request(adminApp)
      .post('/api/contract-editor/attachments')
      .set('x-file-name', encodeURIComponent('采购合同.pdf'))
      .set('content-type', 'application/pdf')
      .send(pdfBytes)
      .expect(201)
    expect(uploaded.body.file.fileName).toBe('采购合同.pdf')
    expect(uploaded.body.duplicateContract).toBeNull()

    const downloaded = await request(adminApp)
      .get(`/api/contract-editor/attachments/${uploaded.body.file.id}?inline=1`)
      .expect(200)
    expect(downloaded.headers['content-disposition']).toContain('inline;')
    expect(Buffer.from(downloaded.body).equals(pdfBytes)).toBe(true)

    const created = await request(adminApp)
      .post('/api/contract-editor/contracts')
      .send({
        title: '年度采购主合同',
        contractKind: 'purchase',
        documentNature: 'formal',
        ownEntityIds: ['ent-own-1'],
        counterpartyEntityIds: ['ent-sup-1'],
        fileIds: [uploaded.body.file.id],
        currency: 'CNY',
      })
      .expect(201)
    const contractId = created.body.contract.id as string

    // syncFolioContractsToRicher synced the contract into Richer's legal_contracts table
    const syncedRows = await pool.query<{ id: string; title: string; folio_contract_id: string }>(
      `SELECT id, title, folio_contract_id FROM legal_contracts WHERE folio_contract_id = $1`,
      [contractId],
    )
    expect(syncedRows.rows).toHaveLength(1)
    expect(syncedRows.rows[0].title).toBe('年度采购主合同')

    // Assign synced legal_contract ownership to sales-1
    await pool.query(`UPDATE legal_contracts SET owner_auth_user_id = $1 WHERE folio_contract_id = $2`, [
      salesOwner.authUserId,
      contractId,
    ])

    // Duplicate upload by owner sees duplicateContract
    const ownerDup = await request(buildApp(pool, { actor: salesOwner }))
      .post('/api/contract-editor/attachments')
      .set('x-file-name', encodeURIComponent('重复.pdf'))
      .set('content-type', 'application/pdf')
      .send(pdfBytes)
      .expect(201)
    expect(ownerDup.body.duplicateContract).toMatchObject({ id: contractId, title: '年度采购主合同' })
    expect(ownerDup.body.duplicateProtected).toBeUndefined()

    // Duplicate upload by unrelated sales gets duplicateProtected: true without leaking metadata
    const otherDup = await request(buildApp(pool, { actor: otherSales }))
      .post('/api/contract-editor/attachments')
      .set('x-file-name', encodeURIComponent('重复.pdf'))
      .set('content-type', 'application/pdf')
      .send(pdfBytes)
      .expect(201)
    expect(otherDup.body.duplicateContract).toBeNull()
    expect(otherDup.body.duplicateProtected).toBe(true)

    // Update contract and verify sync updates Richer mirror
    const updated = await request(adminApp)
      .put(`/api/contract-editor/contracts/${contractId}`)
      .send({
        title: '年度采购主合同（修订）',
        contractKind: 'purchase',
        documentNature: 'formal',
        ownEntityIds: ['ent-own-1'],
        counterpartyEntityIds: ['ent-sup-1'],
        fileIds: [uploaded.body.file.id],
        currency: 'CNY',
        version: created.body.contract.version,
      })
      .expect(200)
    expect(updated.body.contract.title).toBe('年度采购主合同（修订）')

    const updatedSync = await pool.query<{ title: string }>(
      `SELECT title FROM legal_contracts WHERE folio_contract_id = $1`,
      [contractId],
    )
    expect(updatedSync.rows[0].title).toBe('年度采购主合同（修订）')

    // Missing contract PUT still returns 404 before payload validation
    await request(adminApp)
      .put('/api/contract-editor/contracts/non-existent-id')
      .send({})
      .expect(404, { message: '合同不存在' })

    // Archive contract
    await request(adminApp)
      .post(`/api/contract-editor/contracts/${contractId}/archive`)
      .send({ expectedVersion: updated.body.contract.version })
      .expect(200)
  })

  it('preserves 503 recognition configuration guards and runs vision recognition with entity matching', async () => {
    const { pool } = await createContractEditorFixture()

    // Unconfigured recognizer returns 503
    const unconfiguredApp = buildApp(pool, {
      actor: adminActor,
      contractRecognizer: {
        isConfigured: async () => false,
        recognize: vi.fn(),
      },
      contractVisionPreparer: { prepare: vi.fn() },
    })
    await request(unconfiguredApp)
      .post('/api/contract-editor/recognize')
      .send({ fileId: 'any' })
      .expect(503, { message: '千问合同识别服务尚未配置，可直接手动填写合同信息' })

    // Missing vision preparer returns 503
    const noVisionApp = buildApp(pool, {
      actor: adminActor,
      contractRecognizer: { recognize: vi.fn() },
    })
    await request(noVisionApp)
      .post('/api/contract-editor/recognize')
      .send({ fileId: 'any' })
      .expect(503, { message: '合同视觉输入尚未配置，可直接手动填写合同信息' })

    // Configured vision + recognizer runs full pipeline
    const prepare = vi.fn(async () => ({
      images: [{ mimeType: 'image/png' as const, base64: 'cGFnZQ==', pageNumber: 1 }],
      pagesProcessed: 1,
      pagesTotal: 1,
    }))
    const recognize = vi.fn(async () => sampleRecognition())
    const readyApp = buildApp(pool, {
      actor: adminActor,
      contractRecognizer: { recognize },
      contractVisionPreparer: { prepare },
      apiSettingsStore: {
        getStatus: async () => ({
          enabled: true,
          configured: true,
          baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          model: 'qwen3.7-plus',
          timeoutMs: 30000,
          updatedAt: null,
          updatedByAuthUserId: null,
          source: 'database',
        }),
      } as Parameters<typeof registerRicherContractEditorRoutes>[1]['apiSettingsStore'],
    })

    const boot = await request(readyApp).get('/api/contract-editor/bootstrap').expect(200)
    expect(boot.body.recognition).toEqual({
      available: true,
      visionReady: true,
      provider: 'qwen',
      model: 'qwen3.7-plus',
    })

    const uploaded = await request(readyApp)
      .post('/api/contract-editor/attachments')
      .set('x-file-name', encodeURIComponent('scan.pdf'))
      .set('content-type', 'application/pdf')
      .send(Buffer.from('%PDF-vision-test'))
      .expect(201)

    const rec = await request(readyApp)
      .post('/api/contract-editor/recognize')
      .send({ fileId: uploaded.body.file.id, direction: 'purchase', documentType: 'contract' })
      .expect(200)
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(recognize).toHaveBeenCalledTimes(1)
    expect(rec.body.recognition.input).toEqual({ method: 'qwen_vision', pagesProcessed: 1, pagesTotal: 1 })
    expect(rec.body.matches).toMatchObject({
      ownEntityId: 'ent-own-1',
      counterpartyEntityId: 'ent-sup-1',
    })
  })
})
