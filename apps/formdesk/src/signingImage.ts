import type { SigningPresetKind } from '../shared/types'

const SIGNING_IMAGE_MAX_SIZE: Record<SigningPresetKind, { height: number; width: number }> = {
  signature: { width: 640, height: 320 },
  stamp: { width: 640, height: 400 },
}

function isSvgDataUrl(imageData: string): boolean {
  return imageData.startsWith('data:image/svg+xml')
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()

    reader.onerror = () => reject(reader.error ?? new Error('图片读取失败'))
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.readAsDataURL(file)
  })
}

function loadImage(imageData: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()

    image.onerror = () => reject(new Error('图片解析失败'))
    image.onload = () => resolve(image)
    image.src = imageData
  })
}

function containSize(
  width: number,
  height: number,
  maxWidth: number,
  maxHeight: number,
): { height: number; width: number } {
  const scale = Math.min(1, maxWidth / width, maxHeight / height)

  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

export async function optimizeSigningImageDataUrl(
  imageData: string,
  kind: SigningPresetKind,
): Promise<string> {
  if (!imageData || isSvgDataUrl(imageData)) {
    return imageData
  }

  try {
    const image = await loadImage(imageData)
    const bounds = SIGNING_IMAGE_MAX_SIZE[kind]
    const size = containSize(image.width, image.height, bounds.width, bounds.height)

    if (size.width === image.width && size.height === image.height) {
      return imageData
    }

    const canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height

    const context = canvas.getContext('2d')
    if (!context) {
      return imageData
    }

    context.drawImage(image, 0, 0, size.width, size.height)
    const optimized = canvas.toDataURL('image/webp', 0.86)

    return optimized.length < imageData.length ? optimized : imageData
  } catch {
    return imageData
  }
}

export async function readOptimizedSigningImage(file: File, kind: SigningPresetKind): Promise<string> {
  const imageData = await readFileAsDataUrl(file)
  return optimizeSigningImageDataUrl(imageData, kind)
}
