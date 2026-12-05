import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import ExcelJS from 'exceljs'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { acquireFulfillmentFinanceLocks } from '@trada/core-db/folio-master'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
import { recordPactaReceipt, sanitizePactaInvoicePreviewPayload } from '@trada/core-db/pacta-fulfillment'
import { ArApOpeningImportService } from './arApOpeningImport.js'
import { ArApRepository } from './arApRepository.js'
import type { RicherActor } from './domain.js'

const databaseUrl = process.env.RICHER_TEST_DATABASE_URL?.trim()
const testDatabaseName = databaseUrl ? new URL(databaseUrl).pathname.replace(/^\//, '') : ''
const enabled = Boolean(databaseUrl && testDatabaseName.toLowerCase().includes('richer_test'))

const financeGlobal: RicherActor = {
  authUserId: 'pg-fin-global',
  username: 'fin-global',
  displayName: '全局财务',
  role: 'finance',
  isPlatformAdmin: false,
}

const financeScopedA: RicherActor = {
  authUserId: 'pg-fin-a',
  username: 'fin-a',
  displayName: '受限财务A',
  role: 'sales',
  isPlatformAdmin: false,
  permissionKeys: ['settlements.manage'],
}

async function buildExcelBuffer(rows: Array<Array<string | number | null>>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Sheet1')
  ws.addRow([
    '序号',
    '单据状态',
    '单据日期',
    '单据编号',
    '客户',
    '已核销收款',
    '未核销收款',
    '开票金额',
    '未开票金额',
    '发票号码',
    '商品编码',
    '商品名称',
    '关联销售订单号',
    '关联销售退货单号',
  ])
  for (const r of rows) ws.addRow(r)
  const arrayBuf = await wb.xlsx.writeBuffer()
  return Buffer.from(arrayBuf)
}

describe.skipIf(!enabled)('Richer AR/AP real migrated PostgreSQL regression & concurrency suite', () => {
  let pool: pg.Pool
  let repo: ArApRepository
  let openingService: ArApOpeningImportService
  const runId = randomUUID().slice(0, 8)
  const invSeqBase = String(Date.now()).slice(-10)
  const makeDigitalInvNo = (tag: string) => `26${invSeqBase}${tag.padStart(8, '0')}`

  const ids = {
    ownEntity: `own-${runId}`,
    partyCust: `party-cust-${runId}`,
    partySup: `party-sup-${runId}`,
    category: `cat-${runId}`,
    product: `prod-${runId}`,
    folioProd: `f-prod-${runId}`,
    deal: `deal-${runId}`,
    doc: `doc-${runId}`,
    saleContract: `lc-sale-${runId}`,
    saleRev: `lcr-sale-${runId}`,
    saleBasis: `eb-sale-${runId}`,
    saleInterval: `pi-sale-${runId}`,
    saleLine: `cl-sale-${runId}`,
    buyContract: `lc-buy-${runId}`,
    buyRev: `lcr-buy-${runId}`,
  }

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: databaseUrl, max: 10 })
    // Build schema STRICTLY from repository migrations (ensureCoreSchema + Drizzle 0000..0044) — NO hand-crafted extra columns!
    await ensureCoreSchema(pool)
    await migrate(drizzle(pool), {
      migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)),
    })

    // Seed real master data conforming to every real FK & CHECK constraint (unique per runId for idempotent reruns)
    await pool.query(
      `INSERT INTO own_entities (id, name, tax_id, status) VALUES ($1, $2, $3, 'active')`,
      [ids.ownEntity, `广荟测试主体-${runId}`, `91310000${runId.toUpperCase()}A`],
    )
    await pool.query(
      `INSERT INTO parties (id, name, tax_id, status) VALUES
        ($1, $2, $5, 'active'),
        ($3, $4, $6, 'active')`,
      [
        ids.partyCust,
        `顺新晖测试客户-${runId}`,
        ids.partySup,
        `南侨测试供应商-${runId}`,
        `91441900${runId.toUpperCase()}B`,
        `91310000${runId.toUpperCase()}C`,
      ],
    )
    await pool.query(
      `INSERT INTO party_roles (id, party_id, role) VALUES ($1, $2, 'customer'), ($3, $4, 'supplier')`,
      [`pr-cust-${runId}`, ids.partyCust, `pr-sup-${runId}`, ids.partySup],
    )
    await pool.query(`INSERT INTO categories (id, name, status) VALUES ($1, $2, 'active')`, [
      ids.category,
      `乳制品-${runId}`,
    ])
    await pool.query(
      `INSERT INTO products (id, code, name, category_id, status) VALUES ($1, $2, $3, $4, 'active')`,
      [ids.product, `P-${runId}`, `测试牛油-${runId}`, ids.category],
    )
    await pool.query(
      `INSERT INTO folio.records (id, kind, code, fields) VALUES ($1, 'products', $2, '{}'::jsonb)`,
      [ids.folioProd, `FP-${runId}`],
    )
    await pool.query(
      `INSERT INTO trade_deals (id, code, product_id, customer_party_id, owner_auth_user_id, status)
       VALUES ($1, $2, $3, $4, 'sales-owner-a', 'active')`,
      [ids.deal, `TD-${runId}`, ids.product, ids.partyCust],
    )
    await pool.query(
      `INSERT INTO documents (id, file_name, mime_type, byte_size, sha256, storage_key, owner_auth_user_id)
       VALUES ($1, 'contract.pdf', 'application/pdf', 128, $2, $3, 'sales-owner-a')`,
      [ids.doc, runId.repeat(8), `doc-${runId}.pdf`],
    )
    // Sale contract leaves currency/unit_price/tax_basis NULL on header to prove valuation reads REAL price_intervals!
    await pool.query(
      `INSERT INTO legal_contracts (
         id, deal_id, contract_number, direction, own_entity_id, party_id,
         pricing_mode, quantity_unit, status, owner_auth_user_id
       ) VALUES ($1, $2, $3, 'sale', $4, $5, 'unit_price', '箱', 'effective', 'sales-owner-a')`,
      [ids.saleContract, ids.deal, `SC-${runId}`, ids.ownEntity, ids.partyCust],
    )
    await pool.query(
      `INSERT INTO legal_contract_revisions (
         id, contract_id, revision_number, amendment_type, contract_number,
         own_entity_id, party_id, pricing_mode, quantity_unit, status, created_by_auth_user_id
       ) VALUES ($1, $2, 1, 'initial', $3, $4, $5, 'unit_price', '箱', 'effective', 'sales-owner-a')`,
      [ids.saleRev, ids.saleContract, `SC-${runId}`, ids.ownEntity, ids.partyCust],
    )
    await pool.query(
      `INSERT INTO contract_lines (
         id, contract_id, product_id, quantity, quantity_unit, pricing_mode, unit_price, tax_basis, tax_rate, payment_days
       ) VALUES ($1, $2, $3, 1000, '箱', 'unit_price', 1.00, 'tax_inclusive', 13, 30)`,
      [ids.saleLine, ids.saleContract, ids.product],
    )
    await pool.query(
      `INSERT INTO execution_bases (
         id, contract_id, basis_number, source_type, source_document_id, contract_revision_id,
         entry_status, quantity, quantity_unit, created_by_auth_user_id
       ) VALUES ($1, $2, 'B-01', 'contract', $3, $4, 'completed', 1000, '箱', 'sales-owner-a')`,
      [ids.saleBasis, ids.saleContract, ids.doc, ids.saleRev],
    )
    // Real price_intervals holds currency, unit_price, tax_basis, tax_rate, payment_days!
    await pool.query(
      `INSERT INTO price_intervals (
         id, basis_id, contract_revision_id, source_document_id, currency, pricing_mode,
         unit_price, tax_basis, tax_rate, payment_days, entry_status, created_by_auth_user_id
       ) VALUES ($1, $2, $3, $4, 'CNY', 'unit_price', 1.00, 'tax_inclusive', 13, 30, 'completed', 'sales-owner-a')`,
      [ids.saleInterval, ids.saleBasis, ids.saleRev, ids.doc],
    )
    await pool.query(
      `INSERT INTO legal_contracts (
         id, deal_id, contract_number, direction, own_entity_id, party_id,
         currency, pricing_mode, unit_price, quantity_unit, tax_basis, tax_rate, payment_days, status, owner_auth_user_id
       ) VALUES ($1, $2, $3, 'purchase', $4, $5, 'CNY', 'unit_price', 0.80, '箱', 'tax_inclusive', 13, 15, 'effective', 'sales-owner-a')`,
      [ids.buyContract, ids.deal, `PC-${runId}`, ids.ownEntity, ids.partySup],
    )
    await pool.query(
      `INSERT INTO legal_contract_revisions (
         id, contract_id, revision_number, amendment_type, contract_number,
         own_entity_id, party_id, currency, pricing_mode, unit_price, quantity_unit, tax_basis, tax_rate, payment_days, status, created_by_auth_user_id
       ) VALUES ($1, $2, 1, 'initial', $3, $4, $5, 'CNY', 'unit_price', 0.80, '箱', 'tax_inclusive', 13, 15, 'effective', 'sales-owner-a')`,
      [ids.buyRev, ids.buyContract, `PC-${runId}`, ids.ownEntity, ids.partySup],
    )

    repo = new ArApRepository(pool)
    openingService = new ArApOpeningImportService(pool, repo)
  }, 60_000)

  afterAll(async () => {
    if (pool) await pool.end()
  })

  async function seedPactaExecution(opts: {
    suffix: string
    qty: number
    execDate?: string
    reference?: string
    usePriceInterval?: boolean
  }) {
    const batchId = `batch-${runId}-${opts.suffix}`
    const lineId = `line-${runId}-${opts.suffix}`
    const execId = `exec-${runId}-${opts.suffix}`
    await pool.query(`INSERT INTO pacta.dispatch_batches (id, code) VALUES ($1, $2)`, [
      batchId,
      `PD-${runId}-${opts.suffix}`,
    ])
    await pool.query(
      `INSERT INTO pacta.fulfillment_lines (id, dispatch_batch_id, line_no, product_id, ordered_box_qty, pickup_box_qty, received_box_qty, pickup_status, receipt_status)
       VALUES ($1, $2, 1, $3, $4, $4, $4, 'picked_up', 'received')`,
      [lineId, batchId, ids.folioProd, opts.qty],
    )
    await pool.query(
      `INSERT INTO executions (
         id, deal_id, sale_contract_id, sale_contract_revision_id,
         sale_execution_basis_id, sale_price_interval_id, sale_contract_line_id,
         pacta_fulfillment_line_id, pacta_batch_code, product_id,
         ordered_quantity, pickup_quantity, received_quantity, quantity_unit,
         settlement_qty_status, execution_date, actual_received_date, quantity, reference,
         created_by_auth_user_id, idempotency_key
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
         $11, $11, $11, '箱', 'actual_received', $12, $12, $11, $13, 'sales-owner-a', $14
       )`,
      [
        execId,
        ids.deal,
        ids.saleContract,
        ids.saleRev,
        ids.saleBasis,
        opts.usePriceInterval === false ? null : ids.saleInterval,
        ids.saleLine,
        lineId,
        `PD-${runId}-${opts.suffix}`,
        ids.product,
        opts.qty,
        opts.execDate ?? '2026-07-01',
        opts.reference ?? `ORD-${runId}-${opts.suffix}`,
        `idem-exec-${runId}-${opts.suffix}`,
      ],
    )
    return { batchId, lineId, execId }
  }

  it('P0-1: real migrated PostgreSQL evaluates price_intervals & contract_amount_items.expected_payment_date cleanly across valuation, invoicing, and settlement', async () => {
    const { execId } = await seedPactaExecution({ suffix: 'p01', qty: 100, execDate: '2026-07-01' })
    const caiId = `cai-${runId}-p01`
    await pool.query(
      `INSERT INTO contract_amount_items (
         id, contract_id, amount_type, financial_effect, amount, currency, occurred_on, expected_payment_date, status, reason, created_by_auth_user_id
       ) VALUES ($1, $2, 'price_difference', 'increase_receivable', 25.00, 'CNY', '2026-07-02', '2026-07-20', 'confirmed', '价差补差', 'sales-owner-a')`,
      [caiId, ids.saleContract],
    )

    const sources = await repo.listBillableSources(financeGlobal, { direction: 'receivable', ownEntityId: ids.ownEntity })
    const execSrc = sources.find((s) => s.valuation.sourceId === execId)
    expect(execSrc?.valuation.valuationStatus).toBe('ready')
    expect(execSrc?.valuation.currency).toBe('CNY')
    expect(execSrc?.valuation.billableAmount).toBe('100.00')
    expect(execSrc?.valuation.dueDate).toBe('2026-07-31')

    const caiSrc = sources.find((s) => s.valuation.sourceId === caiId)
    expect(caiSrc?.valuation.valuationStatus).toBe('ready')
    expect(caiSrc?.valuation.billableAmount).toBe('25.00')
    expect(caiSrc?.valuation.dueDate).toBe('2026-07-20')

    // Full transactional write path (invoice + payment) on real PostgreSQL without any 25P02 aborted TX
    const inv = await repo.createInvoice(financeGlobal, {
      idempotencyKey: `pg-inv-p01-${runId}`,
      direction: 'receivable',
      invoiceKind: 'vat_digital_special',
      invoiceNumber: makeDigitalInvNo('10001'),
      issueDate: '2026-07-05',
      ownEntityId: ids.ownEntity,
      partyId: ids.partyCust,
      currency: 'CNY',
      totalAmount: '125.00',
      allocations: [
        { allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: execId, allocatedAmount: '100.00' },
        { allocationMode: 'direct_source', sourceType: 'contract_amount_item', sourceId: caiId, allocatedAmount: '25.00' },
      ],
    })
    expect(inv.totalAmount).toBe('125.00')

    const pay = await repo.createPayment(financeGlobal, {
      idempotencyKey: `pg-pay-p01-${runId}`,
      direction: 'receivable',
      paymentDate: '2026-07-10',
      ownEntityId: ids.ownEntity,
      partyId: ids.partyCust,
      currency: 'CNY',
      totalAmount: '125.00',
      allocations: [{ targetKind: 'invoice', invoiceId: inv.id, allocatedAmount: '125.00' }],
    })
    expect(pay.status).toBe('allocated')
    const freshInv = await repo.getInvoice(financeGlobal, inv.id)
    expect(freshInv.status).toBe('settled')
  })

  it('P0-2: enforces object scope inside createInvoice TX, forbids overriding Pacta submission file ID, verifies direct file purpose, and strips 1B polluted values/warnings/sourceText', async () => {
    const { execId } = await seedPactaExecution({ suffix: 'p02', qty: 100 })
    const subFileId = `file-sub-${runId}`
    const otherFileId = `file-other-${runId}`
    const generalFileId = `file-gen-${runId}`
    const subId = `sub-${runId}`

    await pool.query(
      `INSERT INTO folio.files (id, file_name, mime_type, byte_size, sha256, storage_key, owner_auth_user_id, asset_purpose) VALUES
        ($1, 'sub.pdf', 'application/pdf', 100, $4, 'sub.pdf', 'sales-other-b', 'ar_ap_invoice'),
        ($2, 'other.pdf', 'application/pdf', 100, $5, 'other.pdf', 'pg-fin-global', 'ar_ap_invoice'),
        ($3, 'gen.pdf', 'application/pdf', 100, $6, 'gen.pdf', 'pg-fin-global', 'general')`,
      [subFileId, otherFileId, generalFileId, `a${runId.repeat(7)}`, `b${runId.repeat(7)}`, `c${runId.repeat(7)}`],
    )
    await pool.query(
      `INSERT INTO pacta.invoice_submissions (
         id, code, submission_kind, folio_file_id, file_sha256, status, submitted_by_auth_user_id
       ) VALUES ($1, $2, 'sale_invoice', $3, $4, 'pending_verification', 'sales-other-b')`,
      [subId, `PIS-${runId}`, subFileId, `a${runId.repeat(7)}`],
    )

    // Out-of-scope actor with settlements.manage MUST receive 403 inside createInvoice transaction
    await expect(
      repo.createInvoice(financeScopedA, {
        idempotencyKey: `pg-inv-sub-oob-${runId}`,
        direction: 'receivable',
        invoiceKind: 'vat_digital_special',
        invoiceNumber: makeDigitalInvNo('20001'),
        issueDate: '2026-07-05',
        ownEntityId: ids.ownEntity,
        partyId: ids.partyCust,
        currency: 'CNY',
        totalAmount: '50.00',
        pactaSubmissionId: subId,
        allocations: [{ allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: execId, allocatedAmount: '50.00' }],
      }),
    ).rejects.toThrow(/不在当前账号的数据范围内/)

    // Authorized finance attempting to override submission's bound folioFileId MUST be rejected!
    await expect(
      repo.createInvoice(financeGlobal, {
        idempotencyKey: `pg-inv-sub-override-${runId}`,
        direction: 'receivable',
        invoiceKind: 'vat_digital_special',
        invoiceNumber: makeDigitalInvNo('20002'),
        issueDate: '2026-07-05',
        ownEntityId: ids.ownEntity,
        partyId: ids.partyCust,
        currency: 'CNY',
        totalAmount: '50.00',
        pactaSubmissionId: subId,
        folioFileId: otherFileId,
        allocations: [{ allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: execId, allocatedAmount: '50.00' }],
      }),
    ).rejects.toThrow(/禁止外部覆盖原件文件 ID/)

    // Direct posting cannot attach a generic `general` file
    await expect(
      repo.createInvoice(financeGlobal, {
        idempotencyKey: `pg-inv-gen-file-${runId}`,
        direction: 'receivable',
        invoiceKind: 'vat_digital_special',
        invoiceNumber: makeDigitalInvNo('20003'),
        issueDate: '2026-07-05',
        ownEntityId: ids.ownEntity,
        partyId: ids.partyCust,
        currency: 'CNY',
        totalAmount: '50.00',
        folioFileId: generalFileId,
        allocations: [{ allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: execId, allocatedAmount: '50.00' }],
      }),
    ).rejects.toThrow(/禁止挂接通用附件/)

    // Authorized finance posting submission cleanly binds subFileId
    const postedFromSub = await repo.createInvoice(financeGlobal, {
      idempotencyKey: `pg-inv-sub-ok-${runId}`,
      direction: 'receivable',
      invoiceKind: 'vat_digital_special',
      invoiceNumber: makeDigitalInvNo('20004'),
      issueDate: '2026-07-05',
      ownEntityId: ids.ownEntity,
      partyId: ids.partyCust,
      currency: 'CNY',
      totalAmount: '50.00',
      pactaSubmissionId: subId,
      allocations: [{ allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: execId, allocatedAmount: '50.00' }],
    })
    expect(postedFromSub.folioFileId).toBe(subFileId)

    // 1B double-pass sanitizer rejects amount-polluted values, drops ALL OCR warnings & sourceText
    const polluted = {
      fields: {
        invoiceKind: { value: 'vat_digital_special', sourceText: '专票 100.00', confidence: 'high' },
        invoiceCode: { value: '合计1234567890', sourceText: '1234567890', confidence: 'high' },
        invoiceNumber: { value: '26312000006285410176', sourceText: '票号 26312000006285410176', confidence: 'high' },
        issueDate: { value: '2026-10-01', sourceText: '2026-10-01', confidence: 'high' },
        sellerName: { value: '广荟食品有限公司', sourceText: '广荟食品有限公司', confidence: 'high' },
        sellerTaxId: { value: '91310000111111111A', sourceText: '91310000111111111A', confidence: 'high' },
        buyerName: { value: '某公司 合计 100.00 元', sourceText: '某公司 合计 100.00 元', confidence: 'high' },
        buyerTaxId: { value: '91441900222222222B', sourceText: '税号', confidence: 'high' },
        totalAmount: { value: '100.00', sourceText: '¥100.00', confidence: 'high' },
      },
      warnings: ['应付一百元', '请核对公司名'],
      model: 'qwen3.8-max',
    }
    const once = sanitizePactaInvoicePreviewPayload(polluted)
    const twice = sanitizePactaInvoicePreviewPayload(once)
    expect(twice.invoiceNumber.value).toBe('26312000006285410176')
    expect(twice.sellerName.value).toBe('广荟食品有限公司')
    expect(twice.buyerName.value).toBeNull()
    expect(twice.invoiceCode.value).toBeNull()
    expect(twice.warnings).toEqual([])
    expect(twice.invoiceNumber.sourceText).toBeNull()
    expect(twice.sellerName.sourceText).toBeNull()
    const serialized = JSON.stringify(twice)
    expect(serialized).not.toContain('100.00')
    expect(serialized).not.toContain('一百元')
    expect(serialized).not.toContain('totalAmount')
  })

  it('P0-3: blocks multi-line same-invoice over-settlement in ONE payment (>100 cap) and refunds along exact original explicit order breakdown capped by target allocation', async () => {
    const a = await seedPactaExecution({ suffix: 'p03a', qty: 100 })
    const b = await seedPactaExecution({ suffix: 'p03b', qty: 200 })

    // 100 CNY single-order invoice
    const inv100 = await repo.createInvoice(financeGlobal, {
      idempotencyKey: `pg-inv-p03-100-${runId}`,
      direction: 'receivable',
      invoiceKind: 'vat_digital_special',
      invoiceNumber: makeDigitalInvNo('30001'),
      issueDate: '2026-07-05',
      ownEntityId: ids.ownEntity,
      partyId: ids.partyCust,
      currency: 'CNY',
      totalAmount: '100.00',
      allocations: [{ allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: a.execId, allocatedAmount: '100.00' }],
    })

    // ONE payment of 120 CNY split into TWO lines of 60 + 60 pointing to the SAME 100 CNY invoice MUST fail!
    await expect(
      repo.createPayment(financeGlobal, {
        idempotencyKey: `pg-pay-p03-dup-${runId}`,
        direction: 'receivable',
        paymentDate: '2026-07-06',
        ownEntityId: ids.ownEntity,
        partyId: ids.partyCust,
        currency: 'CNY',
        totalAmount: '120.00',
        allocations: [
          { targetKind: 'invoice', invoiceId: inv100.id, allocatedAmount: '60.00' },
          { targetKind: 'invoice', invoiceId: inv100.id, allocatedAmount: '60.00' },
        ],
      }),
    ).rejects.toThrow(/超出可收付上限/)

    // Combined 300 CNY invoice across Order A2 (100) + Order B (200)
    const a2 = await seedPactaExecution({ suffix: 'p03a2', qty: 100 })
    const combInv = await repo.createInvoice(financeGlobal, {
      idempotencyKey: `pg-inv-p03-comb-${runId}`,
      direction: 'receivable',
      invoiceKind: 'vat_digital_special',
      invoiceNumber: makeDigitalInvNo('30002'),
      issueDate: '2026-07-05',
      ownEntityId: ids.ownEntity,
      partyId: ids.partyCust,
      currency: 'CNY',
      totalAmount: '300.00',
      allocations: [
        { allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: a2.execId, allocatedAmount: '100.00' },
        { allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: b.execId, allocatedAmount: '200.00' },
      ],
    })

    // Payment 1 explicitly clears ONLY Order A2 (100 CNY) on combined invoice
    const payAOnly = await repo.createPayment(financeGlobal, {
      idempotencyKey: `pg-pay-p03-aonly-${runId}`,
      direction: 'receivable',
      paymentDate: '2026-07-08',
      ownEntityId: ids.ownEntity,
      partyId: ids.partyCust,
      currency: 'CNY',
      totalAmount: '100.00',
      allocations: [
        {
          targetKind: 'invoice',
          invoiceId: combInv.id,
          allocatedAmount: '100.00',
          explicitSourceBreakdown: [{ sourceType: 'execution_sale', sourceId: a2.execId, amount: '100.00' }],
        },
      ],
    })
    const allocAId = payAOnly.allocations[0]!.id

    // Payment 2 explicitly pays 50 CNY on Order B (same invoice, separate allocation)
    await repo.createPayment(financeGlobal, {
      idempotencyKey: `pg-pay-p03-b50-${runId}`,
      direction: 'receivable',
      paymentDate: '2026-07-08',
      ownEntityId: ids.ownEntity,
      partyId: ids.partyCust,
      currency: 'CNY',
      totalAmount: '50.00',
      allocations: [
        {
          targetKind: 'invoice',
          invoiceId: combInv.id,
          allocatedAmount: '50.00',
          explicitSourceBreakdown: [{ sourceType: 'execution_sale', sourceId: b.execId, amount: '50.00' }],
        },
      ],
    })

    // Refund 40 CNY against payAOnly's allocation -> MUST reverse ONLY Order A2 (never touch Order B!)
    await repo.createPayment(financeGlobal, {
      idempotencyKey: `pg-ref-p03-a40-${runId}`,
      direction: 'receivable',
      paymentKind: 'refund',
      originalPaymentId: payAOnly.id,
      refundTargetAllocationId: allocAId,
      paymentDate: '2026-07-09',
      ownEntityId: ids.ownEntity,
      partyId: ids.partyCust,
      currency: 'CNY',
      totalAmount: '40.00',
    })

    const ledgerAfterRef = await repo.computeSourceLedgerMap(pool, { direction: 'receivable', sourceIds: [a2.execId, b.execId] })
    const rowA2 = ledgerAfterRef.get(`execution_sale:${a2.execId}`)!
    const rowB = ledgerAfterRef.get(`execution_sale:${b.execId}`)!
    expect(rowA2.settledOnSourceAmount).toBe('60.00')
    expect(rowA2.remainingClaimAmount).toBe('40.00')
    expect(rowA2.settlementStatus).toBe('partially_settled')
    // Order B MUST remain completely untouched (still 50 settled, 150 remaining)!
    expect(rowB.settledOnSourceAmount).toBe('50.00')
    expect(rowB.remainingClaimAmount).toBe('150.00')

    // Trying to refund 60.01 against allocAId MUST fail (strictly capped by that allocation's remaining 60.00)
    await expect(
      repo.createPayment(financeGlobal, {
        idempotencyKey: `pg-ref-p03-over-${runId}`,
        direction: 'receivable',
        paymentKind: 'refund',
        originalPaymentId: payAOnly.id,
        refundTargetAllocationId: allocAId,
        paymentDate: '2026-07-09',
        ownEntityId: ids.ownEntity,
        partyId: ids.partyCust,
        currency: 'CNY',
        totalAmount: '60.01',
      }),
    ).rejects.toThrow(/超出该笔已核销记录可退上限|超出原流水剩余可退上限/)

    // Original payment rollup reflects allocated=60, refunded=40, unallocated=0 cleanly
    const freshOrigPay = await repo.getPayment(financeGlobal, payAOnly.id)
    expect(freshOrigPay.allocatedAmount).toBe('60.00')
    expect(freshOrigPay.refundedAmount).toBe('40.00')
    expect(freshOrigPay.unallocatedAmount).toBe('0.00')
  })

  it('P0-4: marks order settled when split across two 50 CNY invoices both collected without explicit breakdown, and overview splits in-invoice + out-of-invoice balances (100 order with 60 invoice => 100 uncollected)', async () => {
    // Use an isolated ownEntity so overview sum is deterministic and unpolluted by other tests
    const isoOwnId = `own-p04-${runId}`
    const isoPartyId = `party-p04-${runId}`
    const isoContractId = `lc-p04-${runId}`
    const isoRevId = `lcr-p04-${runId}`
    await pool.query(`INSERT INTO own_entities (id, name, status) VALUES ($1, $2, 'active')`, [
      isoOwnId,
      `总览隔离主体-${runId}`,
    ])
    await pool.query(`INSERT INTO parties (id, name, status) VALUES ($1, $2, 'active')`, [
      isoPartyId,
      `总览隔离客户-${runId}`,
    ])
    await pool.query(`INSERT INTO party_roles (id, party_id, role) VALUES ($1, $2, 'customer')`, [
      `pr-p04-${runId}`,
      isoPartyId,
    ])
    await pool.query(
      `INSERT INTO legal_contracts (
         id, deal_id, contract_number, direction, own_entity_id, party_id,
         currency, pricing_mode, unit_price, quantity_unit, tax_basis, tax_rate, payment_days, status, owner_auth_user_id
       ) VALUES ($1, $2, $3, 'sale', $4, $5, 'EUR', 'unit_price', 1.00, '箱', 'tax_inclusive', 13, 30, 'effective', 'sales-owner-a')`,
      [isoContractId, ids.deal, `SC-P04-${runId}`, isoOwnId, isoPartyId],
    )
    await pool.query(
      `INSERT INTO legal_contract_revisions (
         id, contract_id, revision_number, amendment_type, contract_number,
         own_entity_id, party_id, currency, pricing_mode, unit_price, quantity_unit, tax_basis, tax_rate, payment_days, status, created_by_auth_user_id
       ) VALUES ($1, $2, 1, 'initial', $3, $4, $5, 'EUR', 'unit_price', 1.00, '箱', 'tax_inclusive', 13, 30, 'effective', 'sales-owner-a')`,
      [isoRevId, isoContractId, `SC-P04-${runId}`, isoOwnId, isoPartyId],
    )

    // Order 1 (100 EUR) -> split into two 50 EUR invoices, both paid implicitly
    const b1 = `batch-p04-1-${runId}`
    const l1 = `line-p04-1-${runId}`
    const e1 = `exec-p04-1-${runId}`
    await pool.query(`INSERT INTO pacta.dispatch_batches (id, code) VALUES ($1, $2)`, [b1, `PD-P04-1-${runId}`])
    await pool.query(
      `INSERT INTO pacta.fulfillment_lines (id, dispatch_batch_id, line_no, product_id, ordered_box_qty, pickup_box_qty, received_box_qty, pickup_status, receipt_status)
       VALUES ($1, $2, 1, $3, 100, 100, 100, 'picked_up', 'received')`,
      [l1, b1, ids.folioProd],
    )
    await pool.query(
      `INSERT INTO executions (
         id, deal_id, sale_contract_id, sale_contract_revision_id, pacta_fulfillment_line_id, product_id,
         ordered_quantity, pickup_quantity, received_quantity, quantity_unit, settlement_qty_status,
         execution_date, actual_received_date, quantity, reference, created_by_auth_user_id, idempotency_key
       ) VALUES ($1, $2, $3, $4, $5, $6, 100, 100, 100, '箱', 'actual_received', '2026-07-01', '2026-07-01', 100, 'ORD-SPLIT2', 'sales-owner-a', $7)`,
      [e1, ids.deal, isoContractId, isoRevId, l1, ids.product, `idem-p04-1-${runId}`],
    )

    const inv50a = await repo.createInvoice(financeGlobal, {
      idempotencyKey: `pg-p04-50a-${runId}`,
      direction: 'receivable',
      invoiceKind: 'overseas_commercial',
      invoiceNumber: `EUR-50A-${runId}`,
      issueDate: '2026-07-02',
      ownEntityId: isoOwnId,
      partyId: isoPartyId,
      currency: 'EUR',
      totalAmount: '50.00',
      allocations: [{ allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: e1, allocatedAmount: '50.00' }],
    })
    const inv50b = await repo.createInvoice(financeGlobal, {
      idempotencyKey: `pg-p04-50b-${runId}`,
      direction: 'receivable',
      invoiceKind: 'overseas_commercial',
      invoiceNumber: `EUR-50B-${runId}`,
      issueDate: '2026-07-03',
      ownEntityId: isoOwnId,
      partyId: isoPartyId,
      currency: 'EUR',
      totalAmount: '50.00',
      allocations: [{ allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: e1, allocatedAmount: '50.00' }],
    })

    // Pay inv50a & inv50b WITHOUT explicitSourceBreakdown
    await repo.createPayment(financeGlobal, {
      idempotencyKey: `pg-p04-pay50a-${runId}`,
      direction: 'receivable',
      paymentDate: '2026-07-04',
      ownEntityId: isoOwnId,
      partyId: isoPartyId,
      currency: 'EUR',
      totalAmount: '50.00',
      allocations: [{ targetKind: 'invoice', invoiceId: inv50a.id, allocatedAmount: '50.00' }],
    })
    await repo.createPayment(financeGlobal, {
      idempotencyKey: `pg-p04-pay50b-${runId}`,
      direction: 'receivable',
      paymentDate: '2026-07-05',
      ownEntityId: isoOwnId,
      partyId: isoPartyId,
      currency: 'EUR',
      totalAmount: '50.00',
      allocations: [{ targetKind: 'invoice', invoiceId: inv50b.id, allocatedAmount: '50.00' }],
    })

    const proj1 = (
      await pool.query(
        `SELECT invoice_status, settlement_status FROM pacta.order_finance_status_projections WHERE target_id = $1 AND direction = 'receivable'`,
        [l1],
      )
    ).rows[0]
    expect(proj1).toEqual({ invoice_status: 'invoiced', settlement_status: 'settled' })

    // Order 2 (100 EUR, NO statement) -> directly invoiced 60 EUR, 0 paid -> overview uncollected MUST be 100.00 EUR!
    const b2 = `batch-p04-2-${runId}`
    const l2 = `line-p04-2-${runId}`
    const e2 = `exec-p04-2-${runId}`
    await pool.query(`INSERT INTO pacta.dispatch_batches (id, code) VALUES ($1, $2)`, [b2, `PD-P04-2-${runId}`])
    await pool.query(
      `INSERT INTO pacta.fulfillment_lines (id, dispatch_batch_id, line_no, product_id, ordered_box_qty, pickup_box_qty, received_box_qty, pickup_status, receipt_status)
       VALUES ($1, $2, 1, $3, 100, 100, 100, 'picked_up', 'received')`,
      [l2, b2, ids.folioProd],
    )
    await pool.query(
      `INSERT INTO executions (
         id, deal_id, sale_contract_id, sale_contract_revision_id, pacta_fulfillment_line_id, product_id,
         ordered_quantity, pickup_quantity, received_quantity, quantity_unit, settlement_qty_status,
         execution_date, actual_received_date, quantity, reference, created_by_auth_user_id, idempotency_key
       ) VALUES ($1, $2, $3, $4, $5, $6, 100, 100, 100, '箱', 'actual_received', '2026-07-01', '2026-07-01', 100, 'ORD-PART60', 'sales-owner-a', $7)`,
      [e2, ids.deal, isoContractId, isoRevId, l2, ids.product, `idem-p04-2-${runId}`],
    )
    await repo.createInvoice(financeGlobal, {
      idempotencyKey: `pg-p04-60-${runId}`,
      direction: 'receivable',
      invoiceKind: 'overseas_commercial',
      invoiceNumber: `EUR-60-${runId}`,
      issueDate: '2026-07-06',
      ownEntityId: isoOwnId,
      partyId: isoPartyId,
      currency: 'EUR',
      totalAmount: '60.00',
      allocations: [{ allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: e2, allocatedAmount: '60.00' }],
    })

    const overview = await repo.getOverview(financeGlobal, { currency: 'EUR', asOfDate: '2026-07-10' })
    const isoItems = overview.reminderItems.filter((r) => r.currency === 'EUR' && r.ownEntityId === isoOwnId)
    const isoTotal = isoItems.reduce((sum, item) => sum + Number(item.remainingAmount), 0)
    expect(isoTotal).toBe(100)
    expect(isoItems.find((r) => r.authorityLevel === 'invoice')?.remainingAmount).toBe('60.00')
    expect(isoItems.find((r) => r.authorityLevel === 'unbilled_source')?.remainingAmount).toBe('40.00')
    // When running against a clean isolated DB, the EUR summary bucket itself equals 100.00
    const eurBucket = overview.summaryByCurrency.find((c) => c.currency === 'EUR')
    expect(Number(eurBucket?.totalUncollectedReceivable ?? '0')).toBeGreaterThanOrEqual(100)
  })

  it('P0-5: checks legacy settlement_periods using real direction (receivable/payable) & linked sources, and preserves prior-month asOfDate cutoff balance after next-month reversal', async () => {
    const leg = await seedPactaExecution({ suffix: 'p05-leg', qty: 100, execDate: '2026-08-15' })
    const spId = `sp-${runId}-aug`
    const srId = `sr-${runId}-aug`
    const slId = `sl-${runId}-aug`

    // Real schema CHECK constraint enforces direction IN ('receivable', 'payable')
    await pool.query(
      `INSERT INTO settlement_periods (id, deal_id, legal_contract_id, party_id, direction, period_start, period_end, status, current_revision)
       VALUES ($1, $2, $3, $4, 'receivable', '2026-08-01', '2026-08-31', 'confirmed', 1)`,
      [spId, ids.deal, ids.saleContract, ids.partyCust],
    )
    await pool.query(
      `INSERT INTO settlement_revisions (id, period_id, revision_number, total_confirmed_amount, confirmed_by_auth_user_id, idempotency_key)
       VALUES ($1, $2, 1, 100.00, 'pg-fin-global', $3)`,
      [srId, spId, `idem-sr-${runId}`],
    )
    await pool.query(
      `INSERT INTO settlement_lines (id, revision_id, execution_id, estimated_amount, confirmed_amount, adjustment_amount)
       VALUES ($1, $2, $3, 100.00, 100.00, 0.00)`,
      [slId, srId, leg.execId],
    )

    // 1. Legacy receivable source cannot be re-confirmed in new statement
    await expect(
      repo.createStatement(financeGlobal, {
        direction: 'receivable',
        ownEntityId: ids.ownEntity,
        partyId: ids.partyCust,
        currency: 'CNY',
        periodStart: '2026-08-01',
        periodEnd: '2026-08-31',
        lines: [{ sourceType: 'execution_sale', sourceId: leg.execId }],
      }),
    ).rejects.toThrow(/历史结算期间/)

    // 2. Backdating invoice into legacy confirmed receivable August period MUST be blocked!
    await expect(
      repo.createInvoice(financeGlobal, {
        idempotencyKey: `pg-p05-backdate-${runId}`,
        direction: 'receivable',
        invoiceKind: 'vat_digital_special',
        invoiceNumber: makeDigitalInvNo('50001'),
        issueDate: '2026-08-20',
        ownEntityId: ids.ownEntity,
        partyId: ids.partyCust,
        currency: 'CNY',
        totalAmount: '100.00',
        allocations: [{ allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: leg.execId, allocatedAmount: '100.00' }],
      }),
    ).rejects.toThrow(/历史结算期间/)

    // 3. Open-period September invoice & payment -> next-month October reversal MUST NOT alter Sept 30 cutoff balance!
    const cut = await seedPactaExecution({ suffix: 'p05-cut', qty: 100, execDate: '2026-09-01' })
    const invSep = await repo.createInvoice(financeGlobal, {
      idempotencyKey: `pg-p05-invsep-${runId}`,
      direction: 'receivable',
      invoiceKind: 'vat_digital_special',
      invoiceNumber: makeDigitalInvNo('50002'),
      issueDate: '2026-09-05',
      ownEntityId: ids.ownEntity,
      partyId: ids.partyCust,
      currency: 'CNY',
      totalAmount: '100.00',
      allocations: [{ allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: cut.execId, allocatedAmount: '100.00' }],
    })
    const paySep = await repo.createPayment(financeGlobal, {
      idempotencyKey: `pg-p05-paysep-${runId}`,
      direction: 'receivable',
      paymentDate: '2026-09-10',
      ownEntityId: ids.ownEntity,
      partyId: ids.partyCust,
      currency: 'CNY',
      totalAmount: '100.00',
      allocations: [{ targetKind: 'invoice', invoiceId: invSep.id, allocatedAmount: '100.00' }],
    })

    // Snapshot BEFORE October reversal at Sept 30
    const beforeInvSep30 = (await repo.listInvoices(financeGlobal, { asOfDate: '2026-09-30' })).find((i) => i.id === invSep.id)!
    const beforeSrcSep30 = (await repo.computeSourceLedgerMap(pool, { direction: 'receivable', sourceIds: [cut.execId], asOfDate: '2026-09-30' })).get(`execution_sale:${cut.execId}`)!
    expect(beforeInvSep30.settledAmount).toBe('100.00')
    expect(beforeInvSep30.remainingAmount).toBe('0.00')
    expect(beforeSrcSep30.settledOnSourceAmount).toBe('100.00')
    expect(beforeSrcSep30.remainingClaimAmount).toBe('0.00')

    // Reverse in NEXT MONTH (2026-10-05)
    await repo.reversePaymentAllocation(financeGlobal, paySep.allocations[0]!.id, {
      reason: '次月发现串户反核销',
      effectiveDate: '2026-10-05',
    })

    // Sept 30 historical cutoff balance MUST stay UNCHANGED (100 settled, 0 remaining)!
    const afterInvSep30 = (await repo.listInvoices(financeGlobal, { asOfDate: '2026-09-30' })).find((i) => i.id === invSep.id)!
    const afterSrcSep30 = (await repo.computeSourceLedgerMap(pool, { direction: 'receivable', sourceIds: [cut.execId], asOfDate: '2026-09-30' })).get(`execution_sale:${cut.execId}`)!
    expect(afterInvSep30.settledAmount).toBe('100.00')
    expect(afterInvSep30.remainingAmount).toBe('0.00')
    expect(afterSrcSep30.settledOnSourceAmount).toBe('100.00')
    expect(afterSrcSep30.remainingClaimAmount).toBe('0.00')

    // Oct 5 & current view MUST show reversed (0 settled, 100 remaining)!
    const afterInvOct05 = (await repo.listInvoices(financeGlobal, { asOfDate: '2026-10-05' })).find((i) => i.id === invSep.id)!
    const afterSrcOct05 = (await repo.computeSourceLedgerMap(pool, { direction: 'receivable', sourceIds: [cut.execId], asOfDate: '2026-10-05' })).get(`execution_sale:${cut.execId}`)!
    expect(afterInvOct05.settledAmount).toBe('0.00')
    expect(afterInvOct05.remainingAmount).toBe('100.00')
    expect(afterSrcOct05.settledOnSourceAmount).toBe('0.00')
    expect(afterSrcOct05.remainingClaimAmount).toBe('100.00')
  })

  it('P1-6: real two-connection PostgreSQL concurrency — Pacta receipt correction commits first under shared batch lock, Richer waits and re-reads 80 CNY (rejecting stale 100 CNY invoice & draft confirmation)', async () => {
    const conc1 = await seedPactaExecution({ suffix: 'p16-inv', qty: 100, execDate: '2026-09-10' })
    const conc2 = await seedPactaExecution({ suffix: 'p16-stmt', qty: 100, execDate: '2026-09-10' })

    // Prepare draft statement for conc2 while receipt is still 100 boxes
    const draftStmt = await repo.createStatement(financeGlobal, {
      direction: 'receivable',
      ownEntityId: ids.ownEntity,
      partyId: ids.partyCust,
      currency: 'CNY',
      periodStart: '2026-09-01',
      periodEnd: '2026-09-30',
      lines: [{ sourceType: 'execution_sale', sourceId: conc2.execId }],
    })

    // --- Connection A (Pacta receipt correction on conc1: 100 -> 80) holds batch lock first ---
    const clientA = await pool.connect()
    try {
      await clientA.query('BEGIN')
      await acquireFulfillmentFinanceLocks(clientA, [conc1.batchId])
      await recordPactaReceipt(clientA, conc1.lineId, {
        receivedBoxQty: 80,
        returnDisposition: 'reusable',
        varianceReason: '客户实收更正为80箱',
        actorAuthUserId: 'sales-owner-a',
      })

      let richerFinished = false
      const invoicePromise = repo
        .createInvoice(financeGlobal, {
          idempotencyKey: `pg-p16-stale100-${runId}`,
          direction: 'receivable',
          invoiceKind: 'vat_digital_special',
          invoiceNumber: makeDigitalInvNo('60001'),
          issueDate: '2026-09-12',
          ownEntityId: ids.ownEntity,
          partyId: ids.partyCust,
          currency: 'CNY',
          totalAmount: '100.00',
          allocations: [{ allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: conc1.execId, allocatedAmount: '100.00' }],
        })
        .finally(() => {
          richerFinished = true
        })

      // Give Connection B enough time to enter TX and contend on `pacta:batch-lifecycle:<batchId>`
      await new Promise((r) => setTimeout(r, 150))
      expect(richerFinished).toBe(false)

      // Commit Pacta's receipt correction (80 boxes)
      await clientA.query('COMMIT')

      // Connection B now acquires the lock, re-reads live 80 boxes (= 80.00 CNY), and MUST reject 100.00 CNY invoice!
      await expect(invoicePromise).rejects.toThrow(/超出其未开票余额（80\.00）/)
    } finally {
      clientA.release()
    }

    // Invoicing the corrected 80.00 CNY succeeds cleanly
    const inv80 = await repo.createInvoice(financeGlobal, {
      idempotencyKey: `pg-p16-ok80-${runId}`,
      direction: 'receivable',
      invoiceKind: 'vat_digital_special',
      invoiceNumber: makeDigitalInvNo('60002'),
      issueDate: '2026-09-12',
      ownEntityId: ids.ownEntity,
      partyId: ids.partyCust,
      currency: 'CNY',
      totalAmount: '80.00',
      allocations: [{ allocationMode: 'direct_source', sourceType: 'execution_sale', sourceId: conc1.execId, allocatedAmount: '80.00' }],
    })
    expect(inv80.totalAmount).toBe('80.00')

    // --- Connection A2 (Pacta receipt correction on conc2: 100 -> 80) before Richer confirms draft statement ---
    const clientA2 = await pool.connect()
    try {
      await clientA2.query('BEGIN')
      await acquireFulfillmentFinanceLocks(clientA2, [conc2.batchId])
      await recordPactaReceipt(clientA2, conc2.lineId, {
        receivedBoxQty: 80,
        returnDisposition: 'reusable',
        varianceReason: '对账确认前实收更正为80箱',
        actorAuthUserId: 'sales-owner-a',
      })

      let confirmFinished = false
      const confirmPromise = repo
        .confirmStatement(financeGlobal, draftStmt.id, { idempotencyKey: `pg-p16-confirm-${runId}` })
        .finally(() => {
          confirmFinished = true
        })

      await new Promise((r) => setTimeout(r, 150))
      expect(confirmFinished).toBe(false)

      await clientA2.query('COMMIT')

      // Connection B2 acquires lock, re-reads live 80.00 != draft 100.00 -> MUST reject stale confirmation!
      await expect(confirmPromise).rejects.toThrow(/最新实收\/应结金额已变更（原 100\.00，最新 80\.00）/)
    } finally {
      clientA2.release()
    }
  })

  it('P1-7: opening import forbids substring match (SO-10 != SO-100), keeps blank cells unknown & blocks insufficient evidence, while explicit 0 validates cleanly', async () => {
    const partyName = `顺新晖测试客户-${runId}`
    // Seed ONLY SO-100 (using a dedicated contract with explicit currency on header so opening import candidate query matches)
    const openContractId = `lc-open-${runId}`
    const openRevId = `lcr-open-${runId}`
    await pool.query(
      `INSERT INTO legal_contracts (
         id, deal_id, contract_number, direction, own_entity_id, party_id,
         currency, pricing_mode, unit_price, quantity_unit, tax_basis, tax_rate, payment_days, status, owner_auth_user_id
       ) VALUES ($1, $2, $3, 'sale', $4, $5, 'CNY', 'unit_price', 1.00, '箱', 'tax_inclusive', 13, 30, 'effective', 'sales-owner-a')`,
      [openContractId, ids.deal, `SC-OPEN-${runId}`, ids.ownEntity, ids.partyCust],
    )
    await pool.query(
      `INSERT INTO legal_contract_revisions (
         id, contract_id, revision_number, amendment_type, contract_number,
         own_entity_id, party_id, currency, pricing_mode, unit_price, quantity_unit, tax_basis, tax_rate, payment_days, status, created_by_auth_user_id
       ) VALUES ($1, $2, 1, 'initial', $3, $4, $5, 'CNY', 'unit_price', 1.00, '箱', 'tax_inclusive', 13, 30, 'effective', 'sales-owner-a')`,
      [openRevId, openContractId, `SC-OPEN-${runId}`, ids.ownEntity, ids.partyCust],
    )
    const exec100Id = `exec-so100-${runId}`
    await pool.query(
      `INSERT INTO executions (
         id, deal_id, sale_contract_id, sale_contract_revision_id, purchase_contract_id, purchase_contract_revision_id,
         product_id, received_quantity, settlement_qty_status, execution_date, quantity, reference,
         created_by_auth_user_id, idempotency_key
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, 100, 'actual_received', '2026-09-25', 100, $8, 'sales-owner-a', $9)`,
      [exec100Id, ids.deal, openContractId, openRevId, ids.buyContract, ids.buyRev, ids.product, `SO-100-${runId}`, `idem-so100-${runId}`],
    )

    const openingInvNo = makeDigitalInvNo('70001')
    // 1. Substring SO-10 MUST NOT match SO-100
    const subBuf = await buildExcelBuffer([
      [1, '未收款 > 全部开票', '2026-10-01', `SO-10`, partyName, 0, 100, 100, 0, openingInvNo, 'SP1', '牛油', null, null],
    ])
    const subPreview = await openingService.previewImport(financeGlobal, {
      direction: 'receivable',
      ownEntityId: ids.ownEntity,
      currency: 'CNY',
      cutoffDate: '2026-10-01',
      fileName: 'substring.xlsx',
      fileBuffer: subBuf,
    })
    expect(subPreview.canCommit).toBe(false)
    expect(subPreview.rows[0]!.matchedSourceId).toBeNull()
    expect(subPreview.rows[0]!.errors.some((e) => e.includes('未在系统中匹配'))).toBe(true)

    // 2. Blank cell remains unknown (null) and blocks commit even if the other cell on each side has a number
    const blankBuf = await buildExcelBuffer([
      [1, '未收款 > 全部开票', '2026-10-01', `SO-100-${runId}`, partyName, null, 100, 100, null, openingInvNo, 'SP1', '牛油', null, null],
    ])
    const blankPreview = await openingService.previewImport(financeGlobal, {
      direction: 'receivable',
      ownEntityId: ids.ownEntity,
      currency: 'CNY',
      cutoffDate: '2026-10-01',
      fileName: 'blank.xlsx',
      fileBuffer: blankBuf,
    })
    expect(blankPreview.canCommit).toBe(false)
    expect(blankPreview.rows[0]!.matchedSourceId).toBe(exec100Id)
    expect(blankPreview.rows[0]!.settledPaidRaw).toBeNull()
    expect(blankPreview.rows[0]!.uninvoicedRaw).toBeNull()
    expect(blankPreview.rows[0]!.effectiveDocTotal).toBeNull()
    expect(blankPreview.rows[0]!.errors.some((e) => e.includes('空白单元格保持未知'))).toBe(true)

    // 3. Normalized exact full doc number + explicit 0 cells passes preview & commits cleanly!
    const okBuf = await buildExcelBuffer([
      [1, '未收款 > 全部开票', '2026-10-01', ` so-100-${runId} `, partyName, 0, 100, 100, 0, openingInvNo, 'SP1', '牛油', null, null],
    ])
    const okPreview = await openingService.previewImport(financeGlobal, {
      direction: 'receivable',
      ownEntityId: ids.ownEntity,
      currency: 'CNY',
      cutoffDate: '2026-10-01',
      fileName: 'explicit-zero.xlsx',
      fileBuffer: okBuf,
    })
    expect(okPreview.canCommit).toBe(true)
    expect(okPreview.rows[0]!.matchedSourceId).toBe(exec100Id)
    expect(okPreview.rows[0]!.settledPaidRaw).toBe('0.00')
    expect(okPreview.rows[0]!.uninvoicedRaw).toBe('0.00')
    expect(okPreview.rows[0]!.effectiveDocTotal).toBe('100.00')

    const committed = await openingService.commitImport(financeGlobal, {
      idempotencyKey: `pg-open-commit-${runId}`,
      direction: 'receivable',
      ownEntityId: ids.ownEntity,
      currency: 'CNY',
      cutoffDate: '2026-10-01',
      fileName: 'explicit-zero.xlsx',
      fileBuffer: okBuf,
    })
    expect(committed.status).toBe('committed')
  })
})
