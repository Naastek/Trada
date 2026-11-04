import { createHash } from 'node:crypto'
import { extname } from 'node:path'
import sharp from 'sharp'
import { HttpError } from './httpError.js'
import type { StoredFileInput } from './repository.js'

function assertSupportedAssetImage(input: StoredFileInput) {
  const extension = extname(input.originalName).toLowerCase()
  const mimeType = input.mimeType.toLowerCase()
  const isSupportedMime = mimeType === 'image/png' || mimeType === 'image/jpeg'
  const isSupportedExtension = extension === '.png' || extension === '.jpg' || extension === '.jpeg'

  if (!isSupportedMime && !isSupportedExtension) {
    throw new HttpError(400, '素材图片仅支持 PNG 或 JPEG')
  }
}

export const ASSET_IMAGE_MAX_SIDE_PX = 1600

async function imageHasTransparentPixels(buffer: Buffer) {
  const stats = await sharp(buffer).ensureAlpha().stats()
  const alpha = stats.channels[3]

  return Boolean(alpha && alpha.min < 255)
}

function assetImagePipeline(buffer: Buffer) {
  return sharp(buffer)
    .rotate()
    .resize({
      fit: 'inside',
      height: ASSET_IMAGE_MAX_SIDE_PX,
      width: ASSET_IMAGE_MAX_SIDE_PX,
      withoutEnlargement: true,
    })
}

async function palettePngIsEffectivelyLossless(fullColorPng: Buffer, palettePng: Buffer) {
  const full = await sharp(fullColorPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const palette = await sharp(palettePng).ensureAlpha().raw().toBuffer({ resolveWithObject: true })

  if (full.info.width !== palette.info.width || full.info.height !== palette.info.height || full.data.length !== palette.data.length) {
    return false
  }

  let comparedChannels = 0
  let totalSquaredDelta = 0
  let maxDelta = 0
  for (let index = 0; index < full.data.length; index += 4) {
    const fullAlpha = full.data[index + 3]
    const paletteAlpha = palette.data[index + 3]
    const alphaDelta = Math.abs(fullAlpha - paletteAlpha)
    maxDelta = Math.max(maxDelta, alphaDelta)
    totalSquaredDelta += alphaDelta * alphaDelta
    comparedChannels += 1
    if (maxDelta > 1) {
      return false
    }

    if (fullAlpha === 0 && paletteAlpha === 0) {
      continue
    }

    for (let channel = 0; channel < 3; channel += 1) {
      const delta = Math.abs(full.data[index + channel] - palette.data[index + channel])
      maxDelta = Math.max(maxDelta, delta)
      totalSquaredDelta += delta * delta
      comparedChannels += 1
      if (maxDelta > 1) {
        return false
      }
    }
  }

  return totalSquaredDelta / comparedChannels <= 0.1
}

async function encodeOptimizedAssetPng(buffer: Buffer) {
  const pipeline = assetImagePipeline(buffer)
  const fullColorPng = await pipeline
    .clone()
    .png({
      adaptiveFiltering: true,
      compressionLevel: 9,
      effort: 10,
      palette: false,
    })
    .toBuffer()
  const stats = await pipeline.clone().ensureAlpha().stats()

  if (stats.entropy > 4.2) {
    return fullColorPng
  }

  const palettePng = await pipeline
    .clone()
    .png({
      adaptiveFiltering: true,
      colors: 256,
      compressionLevel: 9,
      effort: 10,
      palette: true,
      quality: 100,
    })
    .toBuffer()

  if (palettePng.length < fullColorPng.length && await palettePngIsEffectivelyLossless(fullColorPng, palettePng)) {
    return palettePng
  }

  return fullColorPng
}

export async function normalizeAssetImage(input: StoredFileInput) {
  assertSupportedAssetImage(input)

  const inputMetadata = await sharp(input.buffer).metadata()
  const inputHasTransparency = inputMetadata.hasAlpha ? await imageHasTransparentPixels(input.buffer) : false
  let png = await encodeOptimizedAssetPng(input.buffer)
  for (let pass = 0; pass < 3; pass += 1) {
    const next = await encodeOptimizedAssetPng(png)
    if (next.length >= png.length) {
      break
    }
    png = next
  }
  const metadata = await sharp(png).metadata()
  if (metadata.format !== 'png') {
    throw new HttpError(400, '素材图片转换失败')
  }
  if (inputHasTransparency && !metadata.hasAlpha) {
    throw new HttpError(400, '素材图片透明通道转换失败')
  }

  return {
    imageHash: createHash('sha256').update(png).digest('hex'),
    imageSizeBytes: png.length,
    png,
    widthPx: metadata.width ?? 0,
    heightPx: metadata.height ?? 0,
  }
}

