import { resolve } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { PDFParse } from 'pdf-parse'
import { describe, expect, it } from 'vitest'
import { buildFeishuApprovalFormPdf } from './feishuApprovalPdf.js'

const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')

describe('buildFeishuApprovalFormPdf', () => {
  it('renders Feishu approval form with Chinese glyphs, emoji sanitization, fieldList details, timeline, and multi-page pagination', async () => {
    const longNote = Array.from({ length: 45 }, (_, i) => `第 ${i + 1} 条报销明细用途说明：华东区客户季度拜访接待费用`).join('\n')
    const pdf = await buildFeishuApprovalFormPdf({
      instance: {
        approval_name: '费用报销',
        serial_number: '202611300008',
        user_id: 'feishu-u1',
        department_name: '市场营运部/销售部',
        start_time: String(new Date('2026-11-30T09:30:00+08:00').getTime()),
        status: 'APPROVED',
        form: JSON.stringify([
          { id: 'tip', name: '⚠️请使用 Expenses 流程报销⚠️ https://111.231.23.215/trada/expenses/', type: 'text', value: '' },
          { id: 'company', name: '公司名称', type: 'radioV2', value: { text: '恒伟实创（上海）食品科技有限公司' } },
          { id: 'reason', name: '报销事由', type: 'textarea', value: `报销用途：亿滋业务招待费\n\n${longNote}` },
          {
            id: 'details',
            name: '费用明细',
            type: 'fieldList',
            value: [[
              { id: 'type', name: '报销类型', type: 'radioV2', value: '招待费' },
              { id: 'amount', name: '报销金额', type: 'amount', value: 13290 },
              { id: 'date', name: '费用发生日期', type: 'date', value: '2026-11-30T00:00:00+08:00' },
            ]],
          },
          { id: 'connect', name: '关联出差审批', type: 'connect', value: [{ serial_id: '202611280001', title: '上海出差申请' }] },
        ]),
        timeline: [
          { type: 'START', user_id: 'feishu-u1', create_time: String(new Date('2026-11-30T09:30:00+08:00').getTime()) },
          { type: 'PASS', user_id: 'feishu-boss', task_id: 'task-1', create_time: String(new Date('2026-12-01T10:15:00+08:00').getTime()), comment: '同意报销 ✅' },
        ],
        task_list: [
          { id: 'task-1', node_name: '部门主管审批', user_id: 'feishu-boss', status: 'APPROVED' },
        ],
      },
      applicantDisplayName: '王钧宇',
      departmentDisplay: '市场营运部/销售部',
      printerDisplayName: '王钧宇',
      printedAt: new Date('2026-12-04T12:15:00+08:00'),
      resolveUserName: (uid) => (uid === 'feishu-u1' ? '王钧宇' : `飞书用户 (${uid})`),
      pdfFontPath: fontPath,
    })

    const doc = await PDFDocument.load(pdf)
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(2)
    expect(doc.getPage(0).getSize().width).toBeCloseTo(595.28, 1)
    expect(doc.getPage(0).getSize().height).toBeCloseTo(841.89, 1)
  })

  it('formats attachmentV2 clean filenames from widget.ext instead of leaking signed URLs and translates REMOVE_REPEAT', async () => {
    const pdf = await buildFeishuApprovalFormPdf({
      instance: {
        approval_name: '费用报销',
        serial_number: '202612050001',
        user_id: 'feishu-u1',
        department_name: '销售部',
        start_time: String(new Date('2026-12-05T09:30:00+08:00').getTime()),
        status: 'APPROVED',
        form: JSON.stringify([
          {
            id: 'att-1',
            name: '附件',
            type: 'attachmentV2',
            ext: '报销明细.xlsx,报销附件.pdf',
            value: [
              'https://lf6-approval-sign.feishucdn.com/obj/ee-approval-attachment/v2/abc123?x-expires=1799999999&x-signature=secret_sig_1',
              'https://lf6-approval-sign.feishucdn.com/obj/ee-approval-attachment/v2/def456?x-expires=1799999999&x-signature=secret_sig_2',
            ],
          },
          {
            id: 'att-2',
            name: '补充附件',
            type: 'attachmentV2',
            value: [
              'https://lf6-approval-sign.feishucdn.com/obj/ee-approval-attachment/v2/travel_receipt_20261205.pdf?x-expires=1799999999&x-signature=secret_sig_3',
            ],
          },
        ]),
        timeline: [
          { type: 'START', user_id: 'feishu-u1', create_time: String(new Date('2026-12-05T09:30:00+08:00').getTime()) },
          { type: 'REMOVE_REPEAT', user_id: 'feishu-u1', create_time: String(new Date('2026-12-05T09:31:00+08:00').getTime()) },
        ],
        task_list: [],
      },
      applicantDisplayName: '王钧宇',
      departmentDisplay: '销售部',
      printerDisplayName: '王钧宇',
      printedAt: new Date('2026-12-05T10:00:00+08:00'),
      resolveUserName: (uid) => (uid === 'feishu-u1' ? '王钧宇' : `飞书用户 (${uid})`),
      pdfFontPath: fontPath,
    })

    const parser = new PDFParse({ data: pdf })
    const text = (await parser.getText()).text
    await parser.destroy()
    expect(text).toContain('附件 1：报销明细.xlsx')
    expect(text).toContain('附件 2：报销附件.pdf')
    expect(text).toContain('travel_receipt_20261205.pdf')
    expect(text).not.toContain('x-signature')
    expect(text).not.toContain('https://')
    expect(text).toContain('自动去重通过')
  })
})
