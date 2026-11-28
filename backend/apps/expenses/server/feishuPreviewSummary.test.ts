import { describe, expect, it } from 'vitest'
import type { ExpensesActor } from './auth.js'
import { cornerText } from './expensesFields.js'
import { previewFromItems } from './feishuPreviewSummary.js'
import type { BatchItemForExport } from './repository.js'

const actor: ExpensesActor = {
  authUserId: 'user-1',
  username: 'zhangsan',
  displayName: '张三',
  isPlatformAdmin: false,
}

function makeItem(overrides: Partial<BatchItemForExport> = {}): BatchItemForExport {
  return {
    id: 'item-1',
    batch_id: 'batch-1',
    kind: 'invoice',
    original_filename: '发票.pdf',
    stored_path: '/tmp/invoice.pdf',
    media_type: 'application/pdf',
    recognition_method: 'pdf_text',
    requires_manual_review: false,
    extracted_text_excerpt: '',
    matched_item_type_keys: [],
    classification_category: '差旅费',
    classification_status: 'confirmed',
    amount_cents: 10000,
    amount_verification_status: 'verified',
    invoice_type: '普通发票',
    tax_amount_cents: null,
    invoice_date: '2026-07-18',
    information_confirmed: true,
    note: '仅留在表格里的单张发票备注',
    paired_item_id: null,
    sort_order: 0,
    upload_sequence: 1,
    duplicate_warning: null,
    created_at: '2026-07-20T09:00:00.000Z',
    updated_at: '2026-07-20T09:00:00.000Z',
    ...overrides,
  }
}

describe('feishuPreviewSummary', () => {
  it('includes special VAT count, deductible tax total, ordinary count, and attachment count when present without leaking item notes', () => {
    const items = [
      makeItem({ id: 'i-1', classification_category: '交通费', amount_cents: 4800, invoice_type: '普通发票', note: '私密单票备注不应进飞书' }),
      makeItem({ id: 'i-2', classification_category: '差旅费', amount_cents: 55300, invoice_type: '普通发票', sort_order: 1 }),
      makeItem({ id: 'i-3', classification_category: '差旅费', amount_cents: 50648, invoice_type: '增值税专用发票', tax_amount_cents: 501, sort_order: 2 }),
    ]

    const preview = previewFromItems(items, actor, [], undefined, 2)
    expect(preview.summary).toBe([
      '报销人：张三',
      '报销总金额：¥1107.48',
      '票据构成：共 3 张（专票 1 张，可抵扣税额 ¥5.01；普票 2 张）',
      '配套附件：已附 2 份证明材料（行程单/付费截图等）',
      '',
      '分类明细：',
      '交通费：¥48.00，共 1 张发票',
      '差旅费：¥1059.48，共 2 张发票',
    ].join('\n'))
    expect(preview.summary).not.toContain('私密单票备注')
  })

  it('omits attachment line when attachmentCount is zero and handles special-VAT-only batches', () => {
    const items = [
      makeItem({ id: 'i-1', classification_category: '办公费', amount_cents: 21200, invoice_type: '增值税专用发票', tax_amount_cents: 1200 }),
    ]

    const preview = previewFromItems(items, actor, [], undefined, 0)
    expect(preview.summary).toBe([
      '报销人：张三',
      '报销总金额：¥212.00',
      '票据构成：共 1 张（专票 1 张，可抵扣税额 ¥12.00）',
      '',
      '分类明细：',
      '办公费：¥212.00，共 1 张发票',
    ].join('\n'))
    expect(preview.summary).not.toContain('配套附件')
  })
})

describe('PDF info band truncation rules', () => {
  it('keeps filename compact at 28 chars while allowing notes up to 100 chars without 28-char hard truncation', () => {
    const longFilename = '这是一段超过二十八个字符的超长原始发票文件名用于验证导出截断规则.pdf'
    const midNote = '这是一段超过二十八个字但不超过一百个字的详细报销备注说明用于核实导出时不硬截断后半句'
    const overLimitNote = '备'.repeat(110)

    const item = makeItem({ original_filename: longFilename, note: midNote })
    expect(cornerText('filename', item, '2026-07-24', 0)).toBe(`文件 ${longFilename.slice(0, 27)}…`)
    expect(cornerText('note', item, '2026-07-24', 0)).toBe(`备注 ${midNote}`)

    const overflowItem = makeItem({ note: overLimitNote })
    expect(cornerText('note', overflowItem, '2026-07-24', 0)).toBe(`备注 ${'备'.repeat(99)}…`)
  })
})
