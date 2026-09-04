import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { displayedPageFrame, pdfPageUserUnit } from './pdfPageGeometry.js'

const execFileAsync = promisify(execFile)
const PREVIEW_RASTER_DPI = 200
const MAX_PREVIEW_PAGE_EDGE_PX = 4096
const PREVIEW_FORMAT_VERSION = 'Trada Seal raster preview v3'

export type PreviewPdfRenderer = (pdfBytes: Buffer) => Promise<Buffer>

export async function isCurrentRasterPreview(pdfBytes: Buffer) {
  try {
    const preview = await PDFDocument.load(pdfBytes)
    return preview.getSubject()?.startsWith(PREVIEW_FORMAT_VERSION) ?? false
  } catch {
    return false
  }
}

export function createRasterPreviewPdfRenderer(pdftoppmBin = 'pdftoppm'): PreviewPdfRenderer {
  return async (pdfBytes) => {
    const runtimeDir = await mkdtemp(join(tmpdir(), 'seal-preview-'))
    try {
      const sourcePdf = await PDFDocument.load(pdfBytes)
      const sourcePages = sourcePdf.getPages()
      const longestPageEdge = sourcePdf.getPages().reduce((longest, page) => {
        const { height, width } = page.getSize()
        return Math.max(longest, height, width)
      }, 0)
      const rasterDpi = Math.max(1, Math.min(
        PREVIEW_RASTER_DPI * Math.max(...sourcePages.map(pdfPageUserUnit)),
        Math.floor((MAX_PREVIEW_PAGE_EDGE_PX * 72) / Math.max(1, longestPageEdge)),
      ))
      const sourcePath = join(runtimeDir, 'source.pdf')
      const outputPrefix = join(runtimeDir, 'page')
      await writeFile(sourcePath, pdfBytes)
      await execFileAsync(pdftoppmBin, ['-png', '-r', String(rasterDpi), sourcePath, outputPrefix], {
        maxBuffer: 8 * 1024 * 1024,
        timeout: 60_000,
      })
      const pageFiles = (await readdir(runtimeDir))
        .filter((name) => /^page-\d+\.png$/.test(name))
        .sort((left, right) => Number(left.match(/\d+/)?.[0]) - Number(right.match(/\d+/)?.[0]))
      if (pageFiles.length === 0) throw new Error('PDF 预览页生成失败')

      const preview = await PDFDocument.create()
      preview.setSubject(`${PREVIEW_FORMAT_VERSION}; ${rasterDpi} DPI`)
      const font = await preview.embedFont(StandardFonts.Helvetica)
      for (const [index, pageFile] of pageFiles.entries()) {
        const image = await preview.embedPng(await readFile(join(runtimeDir, pageFile)))
        const sourcePage = sourcePages[index]
        const frame = displayedPageFrame(sourcePage, 'media')
        // pdftoppm renders MediaBox in raw units and ignores /UserUnit. Preserve
        // physical page dimensions and avoid rounding PNG pixels into PDF size.
        const width = frame.width * pdfPageUserUnit(sourcePage)
        const height = frame.height * pdfPageUserUnit(sourcePage)
        const page = preview.addPage([width, height])
        page.drawImage(image, { x: 0, y: 0, width, height })
        page.drawText('SEAL PREVIEW', {
          x: Math.max(12, width - 112),
          y: 12,
          size: 10,
          font,
          color: rgb(0.65, 0.15, 0.15),
          opacity: 0.65,
        })
      }
      return Buffer.from(await preview.save())
    } finally {
      await rm(runtimeDir, { force: true, recursive: true })
    }
  }
}
