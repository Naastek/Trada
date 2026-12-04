import ExcelJS from 'exceljs'
import { resolve } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { convertXlsxToPdf, XlsxConversionError } from './xlsxToPdf.js'

const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')

describe('convertXlsxToPdf', () => {
  it('automatically uses portrait A4 for narrow sheets and landscape A4 for wide sheets, fitting to 1 page wide with repeated headers', async () => {
    const narrowWb = new ExcelJS.Workbook()
    const narrowSheet = narrowWb.addWorksheet('简表')
    narrowSheet.columns = [
      { header: '序号', key: 'no', width: 8 },
      { header: '项目', key: 'name', width: 22 },
      { header: '金额', key: 'amount', width: 14, style: { numFmt: '¥#,##0.00' } },
    ]
    narrowSheet.addRow({ no: 1, name: '办公用品', amount: 128.5 })
    const narrowRes = await convertXlsxToPdf({
      buffer: Buffer.from(await narrowWb.xlsx.writeBuffer()),
      filename: '简表.xlsx',
      pdfFontPath: fontPath,
    })
    expect(narrowRes.orientations).toEqual(['portrait'])
    const narrowDoc = await PDFDocument.load(narrowRes.pdfBuffer)
    expect(narrowDoc.getPage(0).getSize().width).toBeCloseTo(595.28, 1)
    expect(narrowDoc.getPage(0).getSize().height).toBeCloseTo(841.89, 1)

    const wideWb = new ExcelJS.Workbook()
    const wideSheet = wideWb.addWorksheet('报销台账')
    wideSheet.columns = [
      { header: '序号', key: 'no', width: 10 },
      { header: '开票日期', key: 'date', width: 14, style: { numFmt: 'yyyy-mm-dd' } },
      { header: '发票名称', key: 'name', width: 42 },
      { header: '归属的报销类目', key: 'category', width: 24 },
      { header: '金额', key: 'amount', width: 16, style: { numFmt: '¥#,##0.00' } },
      { header: '发票类型', key: 'type', width: 20 },
      { header: '税额', key: 'tax', width: 16, style: { numFmt: '¥#,##0.00' } },
      { header: '备注', key: 'note', width: 42 },
      { header: '发票附件', key: 'att', width: 46 },
    ]
    wideSheet.views = [{ state: 'frozen', ySplit: 1 }]
    for (let i = 1; i <= 45; i += 1) {
      wideSheet.addRow({
        no: i,
        date: new Date('2026-11-30T00:00:00.000Z'),
        name: `第 ${i} 张电子发票-长文本测试自动折行不截断.pdf`,
        category: '业务招待费',
        amount: 1000 + i * 0.5,
        type: '增值税专用发票',
        tax: 56.6,
        note: '客户拜访餐饮与会务接待明细说明（超长列内容自动折行）',
        att: 'PDF第1页（水单.pdf）',
      })
    }
    const wideRes = await convertXlsxToPdf({
      buffer: Buffer.from(await wideWb.xlsx.writeBuffer()),
      filename: '报销明细.xlsx',
      pdfFontPath: fontPath,
    })
    expect(wideRes.orientations).toEqual(['landscape'])
    expect(wideRes.pageCount).toBeGreaterThan(1)
    const wideDoc = await PDFDocument.load(wideRes.pdfBuffer)
    expect(wideDoc.getPageCount()).toBe(wideRes.pageCount)
    for (const page of wideDoc.getPages()) {
      expect(page.getSize().width).toBeCloseTo(841.89, 1)
      expect(page.getSize().height).toBeCloseTo(595.28, 1)
    }
  })

  it('throws XlsxConversionError on corrupted or encrypted xlsx buffers', async () => {
    await expect(convertXlsxToPdf({
      buffer: Buffer.from('not a real xlsx zip file'),
      filename: '加密表格.xlsx',
      pdfFontPath: fontPath,
    })).rejects.toBeInstanceOf(XlsxConversionError)
  })
})
