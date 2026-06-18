import { afterEach, describe, expect, it, vi } from 'vitest'

import { optimizeSigningImageDataUrl } from './signingImage'

describe('optimizeSigningImageDataUrl', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('downscales oversized raster signing images', async () => {
    const drawImage = vi.fn()
    const toDataURL = vi.fn(() => 'data:image/webp;base64,small')
    const canvas = {
      getContext: vi.fn(() => ({ drawImage })),
      height: 0,
      toDataURL,
      width: 0,
    } as unknown as HTMLCanvasElement

    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      if (tagName.toLowerCase() === 'canvas') {
        return canvas
      }

      return document.createElementNS('http://www.w3.org/1999/xhtml', tagName) as HTMLElement
    }) as typeof document.createElement)

    class MockImage {
      height = 1000
      onerror: (() => void) | null = null
      onload: (() => void) | null = null
      width = 2000

      set src(_: string) {
        queueMicrotask(() => this.onload?.())
      }
    }

    vi.stubGlobal('Image', MockImage)

    const optimized = await optimizeSigningImageDataUrl(
      `data:image/png;base64,${'x'.repeat(1000)}`,
      'signature',
    )

    expect(optimized).toBe('data:image/webp;base64,small')
    expect(canvas.width).toBe(640)
    expect(canvas.height).toBe(320)
    expect(drawImage).toHaveBeenCalledWith(expect.any(MockImage), 0, 0, 640, 320)
    expect(toDataURL).toHaveBeenCalledWith('image/webp', 0.86)
  })

  it('keeps svg image data unchanged', async () => {
    const imageData = 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E'

    await expect(optimizeSigningImageDataUrl(imageData, 'stamp')).resolves.toBe(imageData)
  })
})
