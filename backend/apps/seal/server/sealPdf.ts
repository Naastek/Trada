import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import { degrees, PDFDocument, rgb, StandardFonts } from 'pdf-lib'
import sharp from 'sharp'

import type { ConsecutiveSealGroup, SealAssetVersion, SealLayer } from '../shared/types.js'

const PDF_POINTS_PER_INCH = 72
const MILLIMETERS_PER_INCH = 25.4

export function millimetersToPdfPoints(value: number): number {
  return (value * PDF_POINTS_PER_INCH) / MILLIMETERS_PER_INCH
}

export function pagePointsToMillimeters(value: number): number {
  return (value * MILLIMETERS_PER_INCH) / PDF_POINTS_PER_INCH
}

export function referenceFrame40mm() {
  const points = millimetersToPdfPoints(40)

  return {
    heightMm: 40,
    heightPoints: points,
    widthMm: 40,
    widthPoints: points,
  }
}

export function createConsecutiveSealGroup({
  assetId,
  assetVersionId,
  assetName,
  pageCount,
  yRatio,
}: {
  assetId: string
  assetVersionId: string
  assetName: string
  pageCount: number
  yRatio: number
}): ConsecutiveSealGroup {
  const normalizedPageCount = Math.max(1, Math.floor(pageCount))
  const groupId = `consecutive-${createHash('sha256')
    .update(`${assetVersionId}:${normalizedPageCount}:${yRatio}`)
    .digest('hex')
    .slice(0, 12)}`
  const segmentWidth = 1 / normalizedPageCount

  return {
    id: groupId,
    kind: 'consecutive',
    assetId,
    assetVersionId,
    assetName,
    yRatio,
    layers: Array.from({ length: normalizedPageCount }, (_, pageIndex) => ({
      id: `${groupId}-${pageIndex + 1}`,
      type: 'stamp' as const,
      placement: 'consecutive' as const,
      groupId,
      pageIndex,
      assetId,
      assetVersionId,
      assetName,
      xRatio: 0.955,
      yRatio,
      widthRatio: 0.055,
      heightRatio: 0.18,
      rotation: 0,
      clip: {
        xRatio: Number((segmentWidth * pageIndex).toFixed(6)),
        widthRatio: Number(segmentWidth.toFixed(6)),
      },
    })),
  }
}

async function normalizeImageForPdf(layer: SealLayer, asset: SealAssetVersion): Promise<Buffer> {
  const source = await readFile(asset.imagePath)
  const pipeline = sharp(source).rotate()

  if (layer.clip) {
    const metadata = await sharp(source).metadata()
    const width = metadata.width ?? asset.widthPx
    const height = metadata.height ?? asset.heightPx
    const left = Math.max(0, Math.floor(width * layer.clip.xRatio))
    const clipWidth = Math.max(1, Math.min(width - left, Math.ceil(width * layer.clip.widthRatio)))

    return sharp(source)
      .rotate()
      .extract({ height, left, top: 0, width: clipWidth })
      .png()
      .toBuffer()
  }

  return pipeline.png().toBuffer()
}

export async function readPdfPageCount(pdfBytes: Buffer): Promise<number> {
  const pdf = await PDFDocument.load(pdfBytes)

  return pdf.getPageCount()
}

export async function renderSealedPdf({
  pdfBytes,
  layers,
  assetVersions,
}: {
  pdfBytes: Buffer
  layers: SealLayer[]
  assetVersions: SealAssetVersion[]
}): Promise<Buffer> {
  const pdf = await PDFDocument.load(pdfBytes)
  const pages = pdf.getPages()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const assetById = new Map(assetVersions.map((asset) => [asset.id, asset]))

  for (const layer of layers) {
    const page = pages[layer.pageIndex]
    if (!page) {
      continue
    }

    const { width: pageWidth, height: pageHeight } = page.getSize()
    const layerWidth = pageWidth * layer.widthRatio
    const layerHeight = pageHeight * layer.heightRatio
    const x = pageWidth * layer.xRatio
    const y = pageHeight - pageHeight * layer.yRatio - layerHeight

    if (layer.type === 'date') {
      page.drawText(layer.text ?? '', {
        x,
        y: y + layerHeight * 0.24,
        size: Math.max(8, layerHeight * 0.55),
        font,
        color: rgb(0.12, 0.13, 0.12),
        rotate: degrees(layer.rotation),
      })
      continue
    }

    if (!layer.assetVersionId) {
      continue
    }

    const asset = assetById.get(layer.assetVersionId)
    if (!asset) {
      continue
    }

    const imageBytes = await normalizeImageForPdf(layer, asset)
    const image = await pdf.embedPng(imageBytes)

    page.drawImage(image, {
      x,
      y,
      width: layerWidth,
      height: layerHeight,
      rotate: degrees(layer.rotation),
    })
  }

  return Buffer.from(await pdf.save())
}

export function createLayerId(prefix: string): string {
  return `${prefix}-${randomUUID()}`
}
