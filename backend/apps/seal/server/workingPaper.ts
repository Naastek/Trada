import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PDFDict, PDFDocument, PDFName, PDFNumber, concatTransformationMatrix, popGraphicsState, pushGraphicsState } from 'pdf-lib'
import { displayedPageFrame, pdfPageUserUnit } from './pdfPageGeometry.js'
import type { SealLayer } from '../shared/types.js'

const POINTS_PER_MM = 72 / 25.4
export const A4_POINTS = { width: 210 * POINTS_PER_MM, height: 297 * POINTS_PER_MM }
export const WORKING_PAPER_VERSION = 'Trada Seal A4 working paper v1'
const execFileAsync = promisify(execFile)

// Page embedding does not copy annotations. Poppler prints their appearances
// into the content stream (including signatures and widgets) before fitting.
async function printablePages(pdf: PDFDocument, coordinateBox: 'media' | 'crop') {
  if (!pdf.getPages().some((page) => (page.node.Annots()?.size() ?? 0) > 0)) return pdf
  const directory = await mkdtemp(join(tmpdir(), 'seal-printable-'))
  try {
    const input = join(directory, 'source.pdf'), output = join(directory, 'printable.pdf')
    // Cairo's PDF output uses print visibility. Make it match the original
    // on-screen appearances, including visible annotations with no Print flag.
    // This changes only an in-memory copy; the original attachment is untouched.
    for (const page of pdf.getPages()) {
      const annotations = page.node.Annots()
      for (let i = 0; i < (annotations?.size() ?? 0); i++) {
        const annotation = pdf.context.lookup(annotations!.get(i))
        if (!(annotation instanceof PDFDict)) continue
        const flags = annotation.lookupMaybe(PDFName.of('F'), PDFNumber)?.asNumber() ?? 0
        annotation.set(PDFName.of('F'), PDFNumber.of((flags & (1 | 2 | 32)) === 0 ? flags | 4 : flags & ~4))
      }
    }
    await writeFile(input, await pdf.save({ updateFieldAppearances: false }))
    await execFileAsync('pdftocairo', ['-pdf', '-origpagesizes', ...(coordinateBox === 'media' ? ['-nocrop'] : []), input, output], { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 })
    const printable = await PDFDocument.load(await readFile(output))
    if (printable.getPageCount() !== pdf.getPageCount()) throw new Error('合同可见内容校准失败')
    return printable
  } finally { await rm(directory, { recursive: true, force: true }) }
}

export async function isA4WorkingPaper(bytes: Buffer): Promise<boolean> {
  const pdf = await PDFDocument.load(bytes)
  return pdf.getSubject() === WORKING_PAPER_VERSION
    && pdf.getPages().every((page) => {
      const { width, height } = page.getSize()
      const media = page.getMediaBox(), crop = page.getCropBox()
      return page.getRotation().angle === 0 && pdfPageUserUnit(page) === 1 && media.x === 0 && media.y === 0
        && crop.x === 0 && crop.y === 0 && crop.width === width && crop.height === height
        && Math.abs(Math.min(width, height) - A4_POINTS.width) < 0.001
        && Math.abs(Math.max(width, height) - A4_POINTS.height) < 0.001
    })
}

/** Original files remain immutable. Only the working copy is fitted to A4;
 * page content is embedded without rasterizing or changing its aspect ratio. */
export async function normalizeA4WorkingPaper(bytes: Buffer, coordinateBox: 'media' | 'crop' = 'media') {
  const source = await PDFDocument.load(bytes)
  if (await isA4WorkingPaper(bytes)) {
    return { bytes, frames: source.getPages().map((page) => ({ sourceWidth: page.getWidth(), sourceHeight: page.getHeight(),
      width: page.getWidth(), height: page.getHeight(), contentScale: 1, offsetX: 0, offsetTop: 0 })) }
  }
  const printable = await printablePages(source, coordinateBox)
  const result = await PDFDocument.create()
  result.setSubject(WORKING_PAPER_VERSION)
  const frames = []
  for (const [index, sourcePage] of printable.getPages().entries()) {
    const originalPage = source.getPage(index)
    const originalFrame = displayedPageFrame(originalPage, coordinateBox)
    const media = sourcePage.getMediaBox()
    const crop = coordinateBox === 'crop' ? sourcePage.getCropBox() : media
    const left = Math.max(media.x, crop.x), bottom = Math.max(media.y, crop.y)
    const right = Math.min(media.x + media.width, crop.x + crop.width)
    const top = Math.min(media.y + media.height, crop.y + crop.height)
    const box = right > left && top > bottom ? { left, bottom, right, top }
      : { left: media.x, bottom: media.y, right: media.x + media.width, top: media.y + media.height }
    const frame = displayedPageFrame(sourcePage, coordinateBox)
    const unit = pdfPageUserUnit(originalPage)
    if (Math.abs(frame.width / frame.height - originalFrame.width / originalFrame.height) > 0.001) throw new Error('合同可见内容比例校准失败')
    const landscape = frame.width > frame.height
    const width = landscape ? A4_POINTS.height : A4_POINTS.width
    const height = landscape ? A4_POINTS.width : A4_POINTS.height
    const scale = Math.min(width / frame.width, height / frame.height)
    const offsetX = (width - frame.width * scale) / 2
    const offsetY = (height - frame.height * scale) / 2
    const rotation = ((sourcePage.getRotation().angle % 360) + 360) % 360
    // Inverse of the displayed-to-source frame, including nonzero box origins.
    const inverse: Record<number, [number, number, number, number, number, number]> = {
      0: [1, 0, 0, 1, -box.left, -box.bottom],
      90: [0, -1, 1, 0, -box.bottom, box.right],
      180: [-1, 0, 0, -1, box.right, box.top],
      270: [0, 1, -1, 0, box.top, -box.left],
    }
    // Blank pages need an explicit empty content stream for PDFPageEmbedder.
    sourcePage.pushOperators(pushGraphicsState(), popGraphicsState())
    const embedded = await result.embedPage(sourcePage, box, [1, 0, 0, 1, 0, 0])
    const page = result.addPage([width, height])
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(scale, 0, 0, scale, offsetX, offsetY), concatTransformationMatrix(...inverse[rotation]))
    page.drawPage(embedded, { x: 0, y: 0, xScale: 1, yScale: 1 })
    page.pushOperators(popGraphicsState())
    frames.push({ sourceWidth: originalFrame.width * unit, sourceHeight: originalFrame.height * unit, width, height,
      contentScale: Math.min(width / originalFrame.width, height / originalFrame.height) / unit,
      offsetX, offsetTop: height - offsetY - frame.height * scale })
  }
  return { bytes: Buffer.from(await result.save()), frames }
}

/** Legacy layers keep their physical size and center relative to the content.
 * Linked slices share millimetres and remain attached to the page edge. */
export function layersOnA4Paper(layers: SealLayer[], frames: Awaited<ReturnType<typeof normalizeA4WorkingPaper>>['frames']): SealLayer[] {
  const groups = new Map<string, SealLayer[]>()
  const groupScales = new Map<string, number>()
  for (const layer of layers) {
    if (layer.placement !== 'consecutive') continue
    if (!layer.groupId || !layer.clip) throw new Error('已有骑缝章分组无效，请先检查印章')
    groups.set(layer.groupId, [...(groups.get(layer.groupId) ?? []), layer])
  }
  for (const [id, group] of groups) {
    const first = group[0], firstFrame = frames[first.pageIndex]
    if (!firstFrame || group.some((layer) => !frames[layer.pageIndex])) throw new Error('印章所在页面不存在')
    const fullWidth = first.widthRatio * firstFrame.sourceWidth / first.clip!.widthRatio
    const height = first.heightRatio * firstFrame.sourceHeight
    for (const layer of group) {
      const frame = frames[layer.pageIndex]
      if (Math.abs(layer.widthRatio * frame.sourceWidth / layer.clip!.widthRatio - fullWidth) > 0.01
        || Math.abs(layer.heightRatio * frame.sourceHeight - height) > 0.01) throw new Error('已有骑缝章各页尺寸不一致，请先检查印章')
    }
    groupScales.set(id, Math.min(1, ...group.map((layer) => Math.min(frames[layer.pageIndex].width / fullWidth, frames[layer.pageIndex].height / height))))
  }
  const converted = layers.map((layer) => {
    const frame = frames[layer.pageIndex]
    if (!frame) throw new Error('印章所在页面不存在')
    const originalWidth = layer.widthRatio * frame.sourceWidth
    const originalHeight = layer.heightRatio * frame.sourceHeight
    const radians = layer.rotation * Math.PI / 180
    const originalOutlineWidth = Math.abs(Math.cos(radians)) * originalWidth + Math.abs(Math.sin(radians)) * originalHeight
    const originalOutlineHeight = Math.abs(Math.sin(radians)) * originalWidth + Math.abs(Math.cos(radians)) * originalHeight
    const fit = layer.placement === 'consecutive' ? groupScales.get(layer.groupId!)!
      : Math.min(1, frame.width / Math.max(originalWidth, originalOutlineWidth), frame.height / Math.max(originalHeight, originalOutlineHeight))
    const width = originalWidth * fit, height = originalHeight * fit
    const outlineWidth = Math.abs(Math.cos(radians)) * width + Math.abs(Math.sin(radians)) * height
    const outlineHeight = Math.abs(Math.sin(radians)) * width + Math.abs(Math.cos(radians)) * height
    const centerX = frame.offsetX + (layer.xRatio + layer.widthRatio / 2) * frame.sourceWidth * frame.contentScale
    const centerY = frame.offsetTop + (layer.yRatio + layer.heightRatio / 2) * frame.sourceHeight * frame.contentScale
    const halfWidth = Math.max(width, outlineWidth) / 2, halfHeight = Math.max(height, outlineHeight) / 2
    const x = layer.placement === 'consecutive' ? frame.width - width : Math.max(halfWidth, Math.min(frame.width - halfWidth, centerX)) - width / 2
    const y = layer.placement === 'consecutive' ? Math.max(0, Math.min(frame.height - height, centerY - height / 2))
      : Math.max(halfHeight, Math.min(frame.height - halfHeight, centerY)) - height / 2
    return { ...layer, xRatio: x / frame.width, yRatio: y / frame.height, widthRatio: width / frame.width, heightRatio: height / frame.height }
  })
  for (const group of groups.values()) {
    const first = group[0], firstFrame = frames[first.pageIndex]
    const height = first.heightRatio * firstFrame.sourceHeight * groupScales.get(first.groupId!)!
    const reference = converted.find((layer) => layer.id === first.id)!
    const maxY = Math.min(...group.map((layer) => frames[layer.pageIndex].height - height))
    const y = Math.min(reference.yRatio * firstFrame.height, maxY)
    for (const original of group) {
      const layer = converted.find((item) => item.id === original.id)!
      layer.yRatio = y / frames[layer.pageIndex].height
    }
  }
  return converted
}
