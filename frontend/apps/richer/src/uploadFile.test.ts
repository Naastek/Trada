import { describe, expect, it, vi } from 'vitest'
import { fileToBase64, MAX_RICHER_DOCUMENT_BYTES } from './api'

function fileOfSize(size: number, bytes = new Uint8Array([0, 127, 128, 255])) {
  return { size, arrayBuffer: vi.fn(async () => bytes.buffer) } as unknown as File
}

describe('Richer upload file limit', () => {
  it('accepts the same 10 MB boundary as the server and encodes binary bytes losslessly', async () => {
    const file = fileOfSize(MAX_RICHER_DOCUMENT_BYTES)
    expect(await fileToBase64(file)).toBe('AH+A/w==')
    expect(file.arrayBuffer).toHaveBeenCalledOnce()
  })

  it('rejects an empty or oversized file before reading its bytes', async () => {
    for (const [size, message] of [[0, '文件不能为空'], [MAX_RICHER_DOCUMENT_BYTES + 1, '文件不能超过 10 MB']] as const) {
      const file = fileOfSize(size)
      await expect(fileToBase64(file)).rejects.toThrow(message)
      expect(file.arrayBuffer).not.toHaveBeenCalled()
    }
  })

  it('preserves bytes across encoding chunks', async () => {
    const bytes = Uint8Array.from({ length: 65539 }, (_, index) => index % 256)
    const encoded = await fileToBase64(fileOfSize(bytes.length, bytes))
    const decoded = Uint8Array.from(atob(encoded), value => value.charCodeAt(0))
    expect(decoded).toEqual(bytes)
  })
})
