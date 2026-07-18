import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'

const execFileAsync = promisify(execFile)

export type PreviewPdfRenderer = (pdfBytes: Buffer) => Promise<Buffer>

export function createRasterPreviewPdfRenderer(pdftoppmBin = 'pdftoppm'): PreviewPdfRenderer {
  return async (pdfBytes) => {
    const runtimeDir = await mkdtemp(join(tmpdir(), 'seal-preview-'))
    try {
      const sourcePath = join(runtimeDir, 'source.pdf')
      const outputPrefix = join(runtimeDir, 'page')
      await writeFile(sourcePath, pdfBytes)
      await execFileAsync(pdftoppmBin, ['-png', '-r', '120', sourcePath, outputPrefix], {
        maxBuffer: 8 * 1024 * 1024,
        timeout: 60_000,
      })
      const pageFiles = (await readdir(runtimeDir))
        .filter((name) => /^page-\d+\.png$/.test(name))
        .sort((left, right) => Number(left.match(/\d+/)?.[0]) - Number(right.match(/\d+/)?.[0]))
      if (pageFiles.length === 0) throw new Error('PDF 预览页生成失败')

      const preview = await PDFDocument.create()
      const font = await preview.embedFont(StandardFonts.Helvetica)
      for (const pageFile of pageFiles) {
        const image = await preview.embedPng(await readFile(join(runtimeDir, pageFile)))
        const width = image.width * 72 / 120
        const height = image.height * 72 / 120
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
