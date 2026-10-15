import { createHash } from 'node:crypto'
import type { DocumentExportEvidence } from './repository.js'

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
type ImageReference = { path: Array<string | number>; digest: string }
export type DocumentImagePayload = Pick<DocumentExportEvidence, 'signatureLayers' | 'resolved'>

export function evidenceDigest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

// Only image-bearing rendering fields are encoded. Draft and Folio access
// metadata remain readable before authorizing any access to stored images.
export function encodeDocumentImages(payload: DocumentImagePayload) {
  const json = JSON.stringify(payload)
  const images = new Map<string, string>()
  const refs: ImageReference[] = []
  function visit(value: JsonValue, path: ImageReference['path']): JsonValue {
    if (typeof value === 'string' && value.startsWith('data:image/')) {
      const digest = evidenceDigest(value)
      images.set(digest, value)
      refs.push({ path, digest })
      return null
    }
    if (Array.isArray(value)) return value.map((child, index) => visit(child, [...path, index]))
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, visit(child, [...path, key])]))
    }
    return value
  }
  return {
    value: visit(JSON.parse(json) as JsonValue, []) as unknown as DocumentImagePayload,
    refs,
    images,
  }
}

export function decodeDocumentImages(
  stored: DocumentImagePayload,
  references: unknown,
  loadAuthorizedImage: (digest: string) => string | undefined,
): DocumentImagePayload {
  if (!Array.isArray(references)) {
    throw new Error('Invalid document evidence metadata')
  }
  const value = JSON.parse(JSON.stringify(stored)) as JsonValue
  const seen = new Set<string>()
  const images = new Map<string, string>()
  for (const reference of references as unknown[]) {
    if (!reference || typeof reference !== 'object') throw new Error('Invalid image reference')
    const { path, digest } = reference as ImageReference
    if (!Array.isArray(path) || path.length === 0 || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new Error('Invalid image reference')
    }
    const key = JSON.stringify(path)
    if (seen.has(key)) throw new Error('Duplicate image reference')
    seen.add(key)
    let parent = value
    for (const [index, part] of path.entries()) {
      if (!parent || typeof parent !== 'object'
        || (Array.isArray(parent) ? !Number.isInteger(part) || typeof part !== 'number' || part < 0 : typeof part !== 'string')
        || !Object.hasOwn(parent, part)) throw new Error('Invalid image path')
      if (index < path.length - 1) {
        parent = (parent as Record<string | number, JsonValue>)[part]
        continue
      }
      if ((parent as Record<string | number, JsonValue>)[part] !== null) throw new Error('Invalid image placeholder')
      let image = images.get(digest)
      if (image === undefined) {
        image = loadAuthorizedImage(digest)
        if (typeof image !== 'string' || !image.startsWith('data:image/') || evidenceDigest(image) !== digest) {
          throw new Error('Document image integrity failure')
        }
        images.set(digest, image)
      }
      Object.defineProperty(parent, part, { value: image, enumerable: true, writable: true, configurable: true })
    }
  }
  return value as unknown as DocumentImagePayload
}
