import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { parseDataUrlBytes } from '@trada/core-db/signing-assets'

import {
  clip, endPath, PDFDocument, popGraphicsState,
  pushGraphicsState, rectangle, rgb, rotateDegrees, StandardFonts, translate,
  type PDFPage,
} from 'pdf-lib'
import sharp from 'sharp'

import type { ConsecutiveSealGroup, SealAssetVersion, SealLayer } from '../shared/types.js'
import { assertSealLayerGeometry, displayedPageFrame, pdfPageUserUnit } from './pdfPageGeometry.js'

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

function rotateAboutCenter(page: PDFPage, x: number, y: number, width: number, height: number, rotation: number) {
  const cx = x + width / 2
  const cy = y + height / 2
  // CSS positive angles are clockwise; PDF user space has an upward Y axis.
  page.pushOperators(translate(cx, cy), rotateDegrees(-rotation), translate(-cx, -cy))
}

export async function readPdfPageCount(pdfBytes: Buffer): Promise<number> {
  const pdf = await PDFDocument.load(pdfBytes)

  return pdf.getPageCount()
}

export async function renderSealedPdf({
  pdfBytes,
  layers,
  assetVersions,
  coordinateBox = 'crop',
}: {
  pdfBytes: Buffer
  layers: SealLayer[]
  assetVersions: SealAssetVersion[]
  coordinateBox?: 'media' | 'crop'
}): Promise<Buffer> {
  layers.forEach(assertSealLayerGeometry)
  const pdf = await PDFDocument.load(pdfBytes)
  const pages = pdf.getPages()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const assetById = new Map(assetVersions.map((asset) => [asset.id, asset]))
  const images = new Map<string, Awaited<ReturnType<typeof pdf.embedPng>>>()

  for (const layer of layers) {
    const page = pages[layer.pageIndex]
    if (!page) {
      continue
    }

    const { width: pageWidth, height: pageHeight, transform } = displayedPageFrame(page, coordinateBox)
    const layerWidth = pageWidth * layer.widthRatio
    const layerHeight = pageHeight * layer.heightRatio
    const x = pageWidth * layer.xRatio
    const y = pageHeight - pageHeight * layer.yRatio - layerHeight

    page.pushOperators(pushGraphicsState(), transform)
    if (layer.placement !== 'consecutive') {
      rotateAboutCenter(page, x, y, layerWidth, layerHeight, layer.rotation)
    }

    if (layer.type === 'date') {
      const userUnit = pdfPageUserUnit(page)
      page.drawText(layer.text ?? '', {
        x,
        y: y + layerHeight * 0.24,
        size: Math.max(8 / userUnit, layerHeight * 0.55),
        font,
        color: rgb(0.12, 0.13, 0.12),
      })
      page.pushOperators(popGraphicsState())
      continue
    }

    if (!layer.assetVersionId) {
      page.pushOperators(popGraphicsState())
      continue
    }

    const asset = assetById.get(layer.assetVersionId)
    if (!asset) {
      page.pushOperators(popGraphicsState())
      continue
    }

    let image = images.get(asset.id)
    if (!image) {
      const sourceBytes = asset.imagePath.startsWith('data:')
        ? (parseDataUrlBytes(asset.imagePath)?.bytes ?? Buffer.alloc(0))
        : await readFile(asset.imagePath)
      const imageBytes = await sharp(sourceBytes).rotate().png().toBuffer()
      image = await pdf.embedPng(imageBytes)
      images.set(asset.id, image)
    }

    const fullWidth = layer.clip ? layerWidth / layer.clip.widthRatio : layerWidth
    const fullX = layer.clip ? x - fullWidth * layer.clip.xRatio : x
    if (layer.clip) {
      page.pushOperators(rectangle(x, y, layerWidth, layerHeight), clip(), endPath())
    }
    if (layer.placement === 'consecutive') {
      // Match the workbench: rotate the complete image inside a fixed slice.
      rotateAboutCenter(page, fullX, y, fullWidth, layerHeight, layer.rotation)
    }
    // The browser uses object-fit: contain, including non-square signatures.
    const imageScale = Math.min(fullWidth / image.width, layerHeight / image.height)
    const imageWidth = image.width * imageScale
    const imageHeight = image.height * imageScale

    page.drawImage(image, {
      x: fullX + (fullWidth - imageWidth) / 2,
      y: y + (layerHeight - imageHeight) / 2,
      width: imageWidth,
      height: imageHeight,
    })
    page.pushOperators(popGraphicsState())
  }

  return Buffer.from(await pdf.save())
}

export function createLayerId(prefix: string): string {
  return `${prefix}-${randomUUID()}`
}
