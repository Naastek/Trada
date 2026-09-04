import { concatTransformationMatrix, PDFName, PDFNumber, type PDFPage } from 'pdf-lib'
import type { SealLayer } from '../shared/types.js'
import { HttpError } from './httpError.js'

export function assertSealLayerGeometry(layer: SealLayer): void {
  if (!Number.isInteger(layer.pageIndex) || layer.pageIndex < 0
    || !Number.isFinite(layer.rotation)
    || ![layer.xRatio, layer.yRatio].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)
    || ![layer.widthRatio, layer.heightRatio].every((value) => Number.isFinite(value) && value > 0 && value <= 1)) {
    throw new HttpError(400, '图层位置、尺寸或旋转角度无效')
  }
  if (layer.clip !== undefined) {
    const clip = layer.clip
    if (!clip || typeof clip !== 'object' || Array.isArray(clip)
      || !Number.isFinite(clip.xRatio) || !Number.isFinite(clip.widthRatio)
      || clip.xRatio < 0 || clip.widthRatio <= 0 || clip.widthRatio > 1
      || clip.xRatio + clip.widthRatio > 1.000001) {
      throw new HttpError(400, '图层裁切范围无效')
    }
  }
}

export function pdfPageUserUnit(page: PDFPage): number {
  const unit = page.node.lookupMaybe(PDFName.of('UserUnit'), PDFNumber)?.asNumber() ?? 1
  return Number.isFinite(unit) && unit > 0 ? unit : 1
}

/** Ratios belong to the displayed page, not the unrotated PDF user space.
 * Feishu's raster preview uses MediaBox; raw/manual PDF.js uses CropBox.
 * Keep that distinction so saved layers do not silently change frames.
 */
export function displayedPageFrame(page: PDFPage, coordinateBox: 'media' | 'crop') {
  const media = page.getMediaBox()
  const crop = coordinateBox === 'crop' ? page.getCropBox() : media
  const x = Math.max(media.x, crop.x)
  const y = Math.max(media.y, crop.y)
  const width = Math.min(media.x + media.width, crop.x + crop.width) - x
  const height = Math.min(media.y + media.height, crop.y + crop.height) - y
  // PDF.js falls back to MediaBox when its intersection with CropBox is empty.
  const box = width > 0 && height > 0 ? { x, y, width, height } : media
  const rotation = ((page.getRotation().angle % 360) + 360) % 360
  const transforms: Record<number, [number, number, number, number, number, number]> = {
    0: [1, 0, 0, 1, box.x, box.y],
    90: [0, 1, -1, 0, box.x + box.width, box.y],
    180: [-1, 0, 0, -1, box.x + box.width, box.y + box.height],
    270: [0, -1, 1, 0, box.x, box.y + box.height],
  }
  const transform = transforms[rotation]
  if (!transform) throw new Error('PDF 页面旋转角度无效，请重新导出原文件')
  return {
    width: rotation % 180 ? box.height : box.width,
    height: rotation % 180 ? box.width : box.height,
    transform: concatTransformationMatrix(...transform),
  }
}
