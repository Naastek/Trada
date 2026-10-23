import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import fontkit from '@pdf-lib/fontkit'
import { PDFDict, PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib'
import { createApp } from '../../server/createApp.js'
import type { Repository } from '../../server/repository.js'
import { createTestServerRegistry } from '../../server/testServer.js'

export function createExpensesApiTestFixture(getState: () => { directory: string; repository: Repository }) {
const testServers = createTestServerRegistry()

const app = (authUserId = 'a-1', isPlatformAdmin = true) => {
  const { directory, repository } = getState()
  return createApp(repository, { storageDir: join(directory, 'uploads'), authOverride: { authUserId, username: 'operator', displayName: 'Operator', isPlatformAdmin }, ocrPage: async () => '', now: () => new Date('2026-07-16T16:30:00.000Z') })
}

async function pdf(text = '', pages = 1) {
    const document = await PDFDocument.create()
    const font = text ? await document.embedFont(StandardFonts.Helvetica) : undefined
    for (let index = 0; index < pages; index += 1) {
      const page = document.addPage()
      if (text) page.drawText(text, { x: 30, y: 700, font })
    }
    return Buffer.from(await document.save())
  }

async function pdfPages(texts: string[]) {
    const document = await PDFDocument.create()
    const font = await document.embedFont(StandardFonts.Helvetica)
    for (const text of texts) {
      const page = document.addPage()
      page.drawText(text, { x: 30, y: 700, font })
    }
    return Buffer.from(await document.save())
  }

async function chinesePdf(text: string) {
    const document = await PDFDocument.create()
    document.registerFontkit(fontkit)
    const font = await document.embedFont(await readFile(join(import.meta.dirname, '../../server/assets/NotoSansCJKsc-Regular.otf')), { subset: true })
    document.addPage().drawText(text, { x: 30, y: 700, font })
    return Buffer.from(await document.save())
  }

async function directOverlayPdf(text: string) {
    const source = await PDFDocument.create()
    source.registerFontkit(fontkit)
    const sourcePage = source.addPage()
    const font = await source.embedFont(await readFile(join(import.meta.dirname, '../../server/assets/NotoSansCJKsc-Regular.otf')), { subset: true })
    sourcePage.drawText('电子发票 项目名称 规格型号 单位 数量 单价 金额 税率/征收率 税额', { x: 30, y: 700, font })
    const document = await PDFDocument.load(await source.save())
    const page = document.getPages()[0]!
    const fonts = document.context.lookup(page.node.Resources().get(PDFName.of('Font')), PDFDict)
    const fontName = fonts.keys()[0]!.decodeText()
    const utf16 = Buffer.alloc(text.length * 2)
    Array.from(text).forEach((character, index) => utf16.writeUInt16BE(character.charCodeAt(0), index * 2))
    const stream = document.context.flateStream(Buffer.concat([Buffer.from(`BT /${fontName} 10 Tf (`), utf16, Buffer.from(') Tj ET')]))
    page.node.addContentStream(document.context.register(stream))
    return Buffer.from(await document.save())
  }

async function gbkRailwayOverlayPdf() {
    const document = await PDFDocument.create()
    const page = document.addPage([595, 397])
    const descriptor = document.context.register(document.context.obj({ Type: PDFName.of('FontDescriptor'), FontName: PDFName.of('SimSun'), Flags: 4, FontBBox: [0, -200, 1000, 900], ItalicAngle: 0, Ascent: 859, Descent: -141, CapHeight: 859, StemV: 80 }))
    const cidSystemInfo = document.context.obj({ Registry: PDFString.of('Adobe'), Ordering: PDFString.of('GB1'), Supplement: 5 })
    const descendant = document.context.register(document.context.obj({ Type: PDFName.of('Font'), Subtype: PDFName.of('CIDFontType2'), BaseFont: PDFName.of('SimSun'), CIDSystemInfo: cidSystemInfo, FontDescriptor: descriptor, DW: 1000 }))
    const font = document.context.register(document.context.obj({ Type: PDFName.of('Font'), Subtype: PDFName.of('Type0'), BaseFont: PDFName.of('SimSun'), Encoding: PDFName.of('GBK-EUC-H'), DescendantFonts: [descendant] }))
    page.node.set(PDFName.of('Resources'), document.context.obj({ Font: document.context.obj({ FoxitGbk: font }) }))
    const lines = [
      [350, 'b5e7d7d3b7a2c6b1a3a8ccfac2b7b5e7d7d3bfcdc6b1a3a9'],
      [320, 'b7a2c6b1bac5c2eb3a3236343239313231303530303033343532333735'],
      [280, 'bababfda20473130343220b3a4c9b3c4cf203036b3b5313643bac520b6feb5c8d7f9'],
      [240, 'c6b1bcdb3a3231322e3030'],
      [180, 'b5e7d7d3bfcdc6b1bac53a32313035303734303836303732343932343735303932303236'],
      [120, 'c2f2c6b1c7ebb5bd313233303620b7a2bbf5c7ebb5bd3935333036'],
    ] as const
    const stream = document.context.flateStream(Buffer.concat(lines.flatMap(([y, hex]) => [Buffer.from(`BT /FoxitGbk 14 Tf 0 Tr 1 0 0 1 30 ${y} Tm [`), Buffer.from('('), Buffer.from(hex, 'hex'), Buffer.from(')] TJ ET\n')])) )
    page.node.addContentStream(document.context.register(stream))
    return Buffer.from(await document.save())
  }

  return { testServers, app, pdf, pdfPages, chinesePdf, directOverlayPdf, gbkRailwayOverlayPdf }
}
