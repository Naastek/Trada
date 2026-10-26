import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const directory = new URL('./fixtures/', import.meta.url)
await mkdir(directory, { recursive: true })
const pdf = await PDFDocument.create()
const font = await pdf.embedFont(StandardFonts.Helvetica)
for (const index of [1, 2]) {
  const page = pdf.addPage([595, 842])
  page.drawText('Synthetic evidence fixture', { x: 48, y: 780, size: 20, font, color: rgb(.1, .2, .15) })
  page.drawText(`Page ${index} / 2 - local test only`, { x: 48, y: 744, size: 12, font })
  page.drawText(index === 1 ? 'Transport' : 'Tax', { x: 48, y: 660, size: 16, font })
  page.drawText(index === 1 ? '48.00' : '3.14', { x: 370, y: 620, size: 22, font })
  page.drawText('No real invoice, person, account or business record.', { x: 48, y: 80, size: 11, font })
}
const path = fileURLToPath(new URL('evidence.pdf', directory))
await writeFile(path, await pdf.save())
execFileSync('pdftoppm', ['-png', '-r', '100', path, fileURLToPath(new URL('evidence', directory))])
console.log('Created two-page synthetic PDF and matching page images.')
