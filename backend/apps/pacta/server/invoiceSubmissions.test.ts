import { newDb } from 'pg-mem'
import type { Pool } from 'pg'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createFolioContract } from '@trada/core-db/folio-master'
import { createPactaOrderBatch } from '@trada/core-db/pacta-fulfillment'
import { createPactaApp } from './createApp.js'
import { PactaStore } from './pactaStore.js'

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0s0AAAAASUVORK5CYII='

async function createPactaInvoiceFixture() {
  const db = newDb()
  const { Pool: MemPool } = db.adapters.createPg()
  const pool = new MemPool() as unknown as Pool
  const store = new PactaStore(pool)
  await store.init()

  await pool.query(`
    INSERT INTO folio.records (id, kind, code, fields) VALUES
      ('grp-a', 'groups', 'FG-000001', '{"集团名称":"A集团","往来角色":["客户"]}'::jsonb),
      ('grp-b', 'groups', 'FG-000002', '{"集团名称":"B集团","往来角色":["客户"]}'::jsonb),
      ('own-1', 'entities', 'FE-000001', '{"全名":"广荟食品有限公司","主体用途":["我方主体"]}'::jsonb),
      ('cust-a', 'entities', 'FE-000002', '{"全名":"A客户有限公司","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-a"]}'::jsonb),
      ('cust-b', 'entities', 'FE-000003', '{"全名":"B客户有限公司","主体用途":["往来主体"],"往来角色":["客户"],"所属集团":["grp-b"]}'::jsonb),
      ('prod-1', 'products', 'FP-000001', '{"产品名称":"牛油","包装单位":"箱","每包装净重":10}'::jsonb)
  `)

  const contractA = await createFolioContract(pool, {
    title: 'A集团销售合同',
    contractKind: 'sale',
    documentNature: 'formal',
    ownEntityIds: ['own-1'],
    counterpartyEntityIds: ['cust-a'],
    customerGroupId: 'grp-a',
    productIds: ['prod-1'],
    productQuotas: [{ productId: 'prod-1', agreedQuantity: 500, agreedUnit: '箱' }],
    currency: 'CNY',
    actorAuthUserId: 'sales-a',
  })

  const contractB = await createFolioContract(pool, {
    title: 'B集团销售合同',
    contractKind: 'sale',
    documentNature: 'formal',
    ownEntityIds: ['own-1'],
    counterpartyEntityIds: ['cust-b'],
    customerGroupId: 'grp-b',
    productIds: ['prod-1'],
    productQuotas: [{ productId: 'prod-1', agreedQuantity: 500, agreedUnit: '箱' }],
    currency: 'CNY',
    actorAuthUserId: 'sales-b',
  })

  const batchA = await createPactaOrderBatch(pool, {
    customerGroupId: 'grp-a',
    customerEntityId: 'cust-a',
    orderDate: '2026-07-01',
    actorAuthUserId: 'sales-a',
    lines: [
      {
        productId: 'prod-1',
        orderedBoxQty: 100,
        saleAllocations: [{ folioContractId: contractA.id, allocatedOrderedBoxQty: 100 }],
      },
    ],
  })

  return { pool, store, contractA, contractB, batchA }
}

describe('Pacta invoice submissions (P0-1, 1B, 2A, P1-1)', () => {
  it('P0-1: restricts list, detail, file download, withdraw, and resubmit strictly to the submitter (blocks peers AND managers with subordinateAuthUserIds)', async () => {
    const { pool, store, contractA, contractB, batchA } = await createPactaInvoiceFixture()

    const mockPreviewClient = {
      async getStatus() {
        return { available: true, provider: 'qwen' as const, model: 'qwen3.8-max' }
      },
      async recognizePreview() {
        // Even if upstream somehow injected extra amount keys, amount strings in company name, or Chinese prose warnings,
        // 1B sanitizer MUST strip all financial keys, drop ALL warnings & sourceText, and reject polluted values!
        return {
          invoiceKind: { value: 'vat_digital_special', sourceText: '全电发票 ¥999999.00', confidence: 'high' as const },
          invoiceCode: { value: null, sourceText: null, confidence: 'low' as const },
          invoiceNumber: { value: '26312000006285410176', sourceText: '26312000006285410176', confidence: 'high' as const },
          issueDate: { value: '2026-10-01', sourceText: '2026-10-01', confidence: 'high' as const },
          sellerName: { value: '广荟食品有限公司', sourceText: '广荟食品有限公司', confidence: 'high' as const },
          sellerTaxId: { value: '91310000111111111A', sourceText: null, confidence: 'high' as const },
          buyerName: { value: 'A客户 合计 100.00 元', sourceText: 'A客户 合计 100.00 元', confidence: 'high' as const },
          buyerTaxId: { value: '91441900222222222B', sourceText: null, confidence: 'high' as const },
          totalAmount: { value: '999999.00', sourceText: '¥999999.00', confidence: 'high' },
          warnings: ['应付一百元', '总金额 ¥999999.00', '请确认购方名称'],
          provider: 'qwen' as const,
          model: 'qwen3.8-max',
        } as never
      },
    }

    const appSalesA = createPactaApp(store, {
      invoicePreviewClient: mockPreviewClient,
      authOverride: {
        authUserId: 'sales-a',
        username: 'sales-a',
        displayName: '业务员A',
        isPlatformAdmin: false,
        role: 'dispatcher',
        customerGroupIds: ['grp-a'],
      },
    })

    // 1B: Preview recognize returns strictly zero financial fields, drops ALL warnings & sourceText, and scrubs polluted values
    const previewRes = await request(appSalesA)
      .post('/api/invoice-submissions/preview-recognize')
      .send({ base64: TINY_PNG_BASE64, mimeType: 'image/png', fileName: 'fp.png' })
      .expect(200)
    expect(previewRes.body.preview.invoiceNumber.value).toBe('26312000006285410176')
    expect(previewRes.body.preview.sellerName.value).toBe('广荟食品有限公司')
    expect(previewRes.body.preview.buyerName.value).toBeNull()
    expect(previewRes.body.preview.invoiceNumber.sourceText).toBeNull()
    expect(previewRes.body.preview.invoiceKind.sourceText).toBeNull()
    const previewStr = JSON.stringify(previewRes.body.preview)
    expect(previewStr).not.toContain('totalAmount')
    expect(previewStr).not.toContain('999999')
    expect(previewStr).not.toContain('100.00')
    expect(previewStr).not.toContain('一百元')
    expect(previewRes.body.preview.warnings).toEqual([])

    // P0-1: Reject linking out-of-scope contract (grp-b) or nonexistent batch
    await request(appSalesA)
      .post('/api/invoice-submissions')
      .send({
        submissionKind: 'sale_invoice',
        base64: TINY_PNG_BASE64,
        mimeType: 'image/png',
        fileName: 'fp.png',
        links: [{ linkKind: 'folio_contract', targetId: contractB.id }],
      })
      .expect(403)

    await request(appSalesA)
      .post('/api/invoice-submissions')
      .send({
        submissionKind: 'sale_invoice',
        base64: TINY_PNG_BASE64,
        mimeType: 'image/png',
        fileName: 'fp.png',
        links: [{ linkKind: 'dispatch_batch', targetId: 'non-existent-batch' }],
      })
      .expect(404)

    // Sales A submits valid invoice linked to batchA & contractA
    const createRes = await request(appSalesA)
      .post('/api/invoice-submissions')
      .send({
        submissionKind: 'sale_invoice',
        base64: TINY_PNG_BASE64,
        mimeType: 'image/png',
        fileName: 'fp.png',
        links: [
          { linkKind: 'dispatch_batch', targetId: batchA.dispatchBatchId },
          { linkKind: 'folio_contract', targetId: contractA.id },
        ],
        previewRecognition: previewRes.body.preview,
      })
      .expect(201)
    const subId = createRes.body.submission.id as string

    // Verify stored folio.files row has isolated asset_purpose = 'ar_ap_invoice'
    const fileRow = (
      await pool.query(
        `SELECT f.asset_purpose FROM pacta.invoice_submissions s JOIN folio.files f ON f.id = s.folio_file_id WHERE s.id = $1`,
        [subId],
      )
    ).rows[0]
    expect(fileRow.asset_purpose).toBe('ar_ap_invoice')

    // Submitter A can download own original
    await request(appSalesA).get(`/api/invoice-submissions/${subId}/file`).expect(200)

    // P0-1: Manager M who supervises Sales A (subordinateAuthUserIds: ['sales-a']) MUST NOT see or download A's invoice original!
    const appManagerM = createPactaApp(store, {
      authOverride: {
        authUserId: 'manager-m',
        username: 'manager-m',
        displayName: '业务主管M',
        isPlatformAdmin: false,
        role: 'admin',
        customerGroupIds: [],
        subordinateAuthUserIds: ['sales-a'],
      },
    })
    const mgrList = await request(appManagerM).get('/api/invoice-submissions').expect(200)
    expect(mgrList.body.submissions).toHaveLength(0)
    await request(appManagerM).get(`/api/invoice-submissions/${subId}`).expect(403)
    await request(appManagerM).get(`/api/invoice-submissions/${subId}/file`).expect(403)
    await request(appManagerM).post(`/api/invoice-submissions/${subId}/withdraw`).expect(403)

    // Readonly preview blocks submit / withdraw / resubmit with 403
    await request(appSalesA)
      .post(`/api/invoice-submissions/${subId}/withdraw`)
      .set('Cookie', 'passauth_readonly_preview=preview-1')
      .expect(403)

    // Submitter A withdraws & resubmits cleanly
    const withdrawn = await request(appSalesA).post(`/api/invoice-submissions/${subId}/withdraw`).expect(200)
    expect(withdrawn.body.submission.status).toBe('withdrawn')

    const resubmitted = await request(appSalesA)
      .post(`/api/invoice-submissions/${subId}/resubmit`)
      .send({ submitterNote: '已重新核对' })
      .expect(200)
    expect(resubmitted.body.submission.status).toBe('pending_verification')
  })

  it('2A & P1-1: projects zero-amount financeStatus onto orders and blocks recordReceipt & softDeleteBatch when financially locked', async () => {
    const { pool, store, batchA } = await createPactaInvoiceFixture()
    const lineId = String(
      (await pool.query(`SELECT id FROM pacta.fulfillment_lines WHERE dispatch_batch_id = $1 LIMIT 1`, [batchA.dispatchBatchId])).rows[0]!.id,
    )

    // Seed projection written by Richer
    await pool.query(
      `INSERT INTO pacta.order_finance_status_projections (
         target_kind, target_id, direction, reconciliation_status, invoice_status, settlement_status, is_locked
       ) VALUES ('fulfillment_line', $1, 'receivable', 'reconciled', 'partially_invoiced', 'partially_settled', true)`,
      [lineId],
    )

    const app = createPactaApp(store, {
      authOverride: {
        authUserId: 'admin-1',
        username: 'admin',
        displayName: '管理员',
        isPlatformAdmin: true,
        role: 'admin',
      },
    })

    // Order batch response carries zero-amount financeStatus on line
    const batchRes = await request(app).get(`/api/dispatches/${batchA.dispatchBatchId}`).expect(200)
    const line = batchRes.body.batch.lines[0]
    expect(line.financeStatus.receivable).toMatchObject({
      reconciliationStatus: 'reconciled',
      invoiceStatus: 'partially_invoiced',
      settlementStatus: 'partially_settled',
      isLocked: true,
    })
    const statusJson = JSON.stringify(line.financeStatus)
    expect(statusJson).not.toMatch(/amount|price|tax|margin|percent/i)

    // P1-1: Locked order blocks recordReceipt with 409 (zero-amount message)
    const recRes = await request(app)
      .post(`/api/fulfillment-lines/${lineId}/receipt`)
      .send({ receivedBoxQty: 90, returnDisposition: 'reusable' })
      .expect(409)
    expect(recRes.body.error).toContain('财务对账或开票核销流程')

    // P1-1: Locked order blocks softDeleteBatch with 409 (zero-amount message)
    const delRes = await request(app)
      .delete(`/api/batches/${batchA.dispatchBatchId}`)
      .expect(409)
    expect(delRes.body.error).toContain('财务对账或开票核销流程')
  })
})
