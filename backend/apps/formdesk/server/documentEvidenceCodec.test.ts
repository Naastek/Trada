import { describe, expect, it, vi } from 'vitest'
import { decodeDocumentImages, encodeDocumentImages, evidenceDigest, type DocumentImagePayload } from './documentEvidenceCodec'

const image = 'data:image/png;base64,aW1hZ2U='
const digest = evidenceDigest(image)
// The codec is independent of document layout. Include legitimate arbitrary
// keys to ensure reference paths never use inherited properties or sentinels.
const payload = JSON.parse('{"signatureLayers":{"pickup":[{"imageUrl":"data:image/png;base64,aW1hZ2U=","__proto__":{"image":"data:image/png;base64,aW1hZ2U="}}],"delivery":[]},"resolved":{"null":null,"empty":"","zero":0,"false":false,"constructor":"ordinary","$image":"ordinary"}}') as DocumentImagePayload

describe('document image codec', () => {
  it('round trips exact data URLs, geometry and ordinary fields with one authorized load per image', () => {
    const encoded = encodeDocumentImages(payload)
    expect(encoded.images.size).toBe(1)
    expect(encoded.refs).toHaveLength(2)
    expect(JSON.stringify(encoded.value)).not.toContain(image)
    const load = vi.fn((key: string) => encoded.images.get(key))
    expect(decodeDocumentImages(encoded.value, encoded.refs, load)).toEqual(payload)
    expect(load).toHaveBeenCalledExactlyOnceWith(digest)
    expect(JSON.stringify(payload)).toContain(image)
    expect(Object.hasOwn(Object.prototype, 'image')).toBe(false)
  })

  it.each([
    null,
    [{ path: [], digest }],
    [{ path: ['signatureLayers', 'pickup', '0', 'imageUrl'], digest }],
    [{ path: ['signatureLayers', 'pickup', -1], digest }],
    [{ path: ['signatureLayers', 'pickup', 8], digest }],
    [{ path: ['resolved', '__proto__', 'polluted'], digest }],
    [{ path: ['resolved', 'constructor', 'prototype'], digest }],
    [{ path: ['resolved', 'zero'], digest }],
    [{ path: ['resolved', 'null'], digest: 'bad' }],
    [{ path: ['resolved', 'null'], digest }, { path: ['resolved', 'null'], digest }],
  ])('rejects invalid or duplicate references %j', references => {
    expect(() => decodeDocumentImages(encodeDocumentImages(payload).value, references, () => image)).toThrow()
    expect(Object.hasOwn(Object.prototype, 'polluted')).toBe(false)
  })

  it.each([undefined, 'data:image/png;base64,changed', 'ordinary'])('rejects missing or changed image bytes %s', value => {
    const encoded = encodeDocumentImages(payload)
    expect(() => decodeDocumentImages(encoded.value, encoded.refs, () => value)).toThrow(/integrity/)
  })
})
