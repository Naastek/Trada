import ExcelJS from 'exceljs'
import { resolve } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { PDFParse } from 'pdf-parse'
import { describe, expect, it } from 'vitest'
import {
  convertXlsxToPdf,
  XLSX_LANDSCAPE_MARGIN_X_PT,
  XLSX_PORTRAIT_MARGIN_X_PT,
  XlsxConversionError,
} from './xlsxToPdf.js'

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

  it('preserves source currencies such as Euro ([$€-407]#,##0.00), Pound, and Yen without converting to dollar, and rejects ambiguous locale currencies', async () => {
    const wb = new ExcelJS.Workbook()
    const sheet = wb.addWorksheet('多币种')
    sheet.columns = [
      { header: '币种说明', key: 'label', width: 20 },
      { header: '金额', key: 'amt', width: 18 },
    ]
    const euroRow = sheet.addRow({ label: '欧元正数', amt: 12.34 })
    euroRow.getCell('amt').numFmt = '[$€-407]#,##0.00'
    const euroNegRow = sheet.addRow({ label: '欧元负数', amt: -12.34 })
    euroNegRow.getCell('amt').numFmt = '[$€-407]#,##0.00'
    const gbpRow = sheet.addRow({ label: '英镑', amt: 56.78 })
    gbpRow.getCell('amt').numFmt = '[$£-809]#,##0.00'
    const usdRow = sheet.addRow({ label: '美元', amt: 9.1 })
    usdRow.getCell('amt').numFmt = '[$$-409]#,##0.00'

    const res = await convertXlsxToPdf({
      buffer: Buffer.from(await wb.xlsx.writeBuffer()),
      filename: '多币种报销.xlsx',
      pdfFontPath: fontPath,
    })
    const parser = new PDFParse({ data: res.pdfBuffer })
    const extracted = await parser.getText()
    await parser.destroy()
    expect(extracted.text).toContain('€12.34')
    expect(extracted.text).toContain('-€12.34')
    expect(extracted.text).toContain('£56.78')
    expect(extracted.text).toContain('$9.10')
    expect(extracted.text).not.toContain('$12.34')

    const ambiguousWb = new ExcelJS.Workbook()
    const ambiguousSheet = ambiguousWb.addWorksheet('未知地区币种')
    const r = ambiguousSheet.addRow(['金额', 100])
    r.getCell(2).numFmt = '[$-409]#,##0.00'
    await expect(convertXlsxToPdf({
      buffer: Buffer.from(await ambiguousWb.xlsx.writeBuffer()),
      filename: '未知地区币种.xlsx',
      pdfFontPath: fontPath,
    })).rejects.toBeInstanceOf(XlsxConversionError)
  })

  it('preserves exact glyph metrics without GSUB overflow for mixed digits, underscores, and CJK invoice filenames', async () => {
    const wb = new ExcelJS.Workbook()
    const sheet = wb.addWorksheet('报销台账')
    sheet.columns = [
      { header: '序号', key: 'no', width: 8 },
      { header: '开票日期', key: 'date', width: 14 },
      { header: '发票名称', key: 'name', width: 42 },
      { header: '归属的报销类目', key: 'category', width: 22 },
      { header: '金额', key: 'amount', width: 14, style: { numFmt: '¥#,##0.00' } },
    ]
    sheet.addRow({
      no: 1,
      date: '2026-10-12',
      name: '26447000002017040242.pdf',
      category: '采购费',
      amount: 320.5,
    })
    sheet.addRow({
      no: 2,
      date: '2026-10-15',
      name: 'DeepSeek_2633200000911-恒伟实创（上海）食品科技有限公司.pdf',
      category: '办公费',
      amount: 199,
    })
    const res = await convertXlsxToPdf({
      buffer: Buffer.from(await wb.xlsx.writeBuffer()),
      filename: '报销明细.xlsx',
      pdfFontPath: fontPath,
    })
    const parser = new PDFParse({ data: res.pdfBuffer })
    const text = (await parser.getText()).text.replace(/\s+/gu, '')
    await parser.destroy()
    expect(text).toContain('26447000002017040242.pdf')
    expect(text).toContain('DeepSeek_2633200000911-恒伟实创（上海）食品科技有限公司.pdf')
    expect(text).toContain('采购费')
    expect(text).toContain('办公费')
  })

  it('keeps 9-column landscape detail tables within symmetric standard A4 margins with full right-column breathing room', async () => {
    expect(XLSX_PORTRAIT_MARGIN_X_PT).toBeGreaterThanOrEqual(32)
    expect(XLSX_LANDSCAPE_MARGIN_X_PT).toBe(36)

    const wb = new ExcelJS.Workbook()
    const sheet = wb.addWorksheet('报销台账')
    sheet.columns = [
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
    for (let i = 1; i <= 12; i += 1) {
      sheet.addRow({
        no: i,
        date: new Date('2026-10-15T00:00:00.000Z'),
        name: `2644700000201704024${i}.pdf`,
        category: '办公费',
        amount: 248,
        type: '增值税专用发票',
        tax: 14.04,
        note: 'Google AI Ultra',
        att: `PDF第${i}页（电子回单_${i}.pdf）`,
      })
    }

    const res = await convertXlsxToPdf({
      buffer: Buffer.from(await wb.xlsx.writeBuffer()),
      filename: '报销明细.xlsx',
      pdfFontPath: fontPath,
    })
    expect(res.orientations).toEqual(['landscape'])
    const doc = await PDFDocument.load(res.pdfBuffer)
    const page = doc.getPage(0)
    const { width, height } = page.getSize()
    expect(width).toBeCloseTo(841.89, 1)
    expect(height).toBeCloseTo(595.28, 1)

    // Decompress content stream(s) and verify every drawn rectangle stays strictly symmetric inside standard A4 [marginX, pageWidth - marginX]
    const { inflateSync } = await import('node:zlib')
    const { PDFArray, PDFRawStream } = await import('pdf-lib')
    const contents = page.node.Contents()
    expect(contents).toBeDefined()
    const streamObj = doc.context.lookup(contents!)
    const rawStreams: InstanceType<typeof PDFRawStream>[] = []
    if (streamObj instanceof PDFRawStream) {
      rawStreams.push(streamObj)
    } else if (streamObj instanceof PDFArray) {
      for (let i = 0; i < streamObj.size(); i += 1) {
        const entry = doc.context.lookup(streamObj.get(i))
        if (entry instanceof PDFRawStream) rawStreams.push(entry)
      }
    }
    expect(rawStreams.length).toBeGreaterThan(0)
    const decoded = rawStreams
      .map((s) => {
        try {
          return inflateSync(s.contents).toString('latin1')
        } catch {
          return Buffer.from(s.contents).toString('latin1')
        }
      })
      .join('\n')
    const rectMatches = [...decoded.matchAll(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+re\b/gu)]
    expect(rectMatches.length).toBeGreaterThan(5)
    let minX = Number.POSITIVE_INFINITY
    let maxRight = 0
    for (const match of rectMatches) {
      const x = Number(match[1])
      const w = Number(match[3])
      minX = Math.min(minX, x)
      maxRight = Math.max(maxRight, x + w)
    }
    expect(minX).toBeGreaterThanOrEqual(XLSX_LANDSCAPE_MARGIN_X_PT - 0.1)
    expect(maxRight).toBeLessThanOrEqual(width - XLSX_LANDSCAPE_MARGIN_X_PT + 0.1)
    const leftMargin = minX
    const rightMargin = width - maxRight
    expect(Math.abs(leftMargin - rightMargin)).toBeLessThan(0.2)
  })
})
