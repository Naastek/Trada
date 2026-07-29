import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'
import { assertBatchInformationConfirmed, buildExpenseWorkbook } from './createApp.js'
import type { BatchItemForExport } from './repository.js'

function item(overrides: Partial<BatchItemForExport> = {}): BatchItemForExport {
  return {
    id: 'invoice-1',
    batch_id: 'batch-1',
    kind: 'invoice',
    original_filename: '小程序认证.pdf',
    stored_path: '/tmp/special.pdf',
    stored_size_bytes: 100,
    extracted_text_excerpt: '',
    matched_item_type_keys: [],
    classification_category: '通讯费',
    classification_status: 'confirmed',
    amount_cents: 30_000,
    amount_verification_status: 'verified',
    invoice_type: '增值税专用发票',
    tax_amount_cents: 1_698,
    information_confirmed: true,
    media_type: 'application/pdf',
    recognition_method: 'pdf_text',
    requires_manual_review: false,
    reimbursement_person: 'Operator',
    note: '',
    paired_item_id: null,
    sort_order: 0,
    upload_sequence: 1,
    duplicate_warning: null,
    created_at: '2026-07-29T00:00:00.000Z',
    updated_at: '2026-07-29T00:00:00.000Z',
    ...overrides,
  }
}

describe('invoice type and tax export', () => {
  it('exports separate invoice type and tax columns', async () => {
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await buildExpenseWorkbook({ items: [item()] }))
    const sheet = workbook.getWorksheet('报销台账')!

    expect(sheet.getRow(1).values).toEqual([undefined, '序号', '发票名称', '归属的报销类目', '金额', '发票类型', '税额', '备注'])
    expect(sheet.getRow(2).getCell(5).value).toBe('增值税专用发票')
    expect(sheet.getRow(2).getCell(6).value).toBe(16.98)
  })

  it('blocks a special VAT invoice with a missing tax amount but ignores tax for an ordinary invoice', () => {
    expect(() => assertBatchInformationConfirmed([item({ tax_amount_cents: null })])).toThrow('还有 1 张增值税专用发票未填写税额')
    expect(() => assertBatchInformationConfirmed([item({ invoice_type: '普通发票', tax_amount_cents: null })])).not.toThrow()
  })
})
