import { createHash, randomUUID } from 'node:crypto'
import type { QueryResultRow } from 'pg'
import { isFolioOwnEntity } from './folioFields.js'
import { type Queryable } from './sequences.js'

export type SigningAssetKind = 'stamp' | 'signature'
export type SigningDocumentSide = 'pickup' | 'delivery'
export type SigningStampType = 'shipping' | 'official' | 'contract' | 'finance' | 'other' | ''

export const SIGNING_STAMP_TYPES = ['shipping', 'official', 'contract', 'finance', 'other'] as const

export interface SigningDefaultLayer {
  x: number
  y: number
  width: number
  height?: number
  rotation?: number
}

export interface SigningDefaultLayers {
  pickup?: SigningDefaultLayer
  delivery?: SigningDefaultLayer
}

export interface FolioSigningAssetFolder {
  id: string
  kind: 'stamp'
  name: string
  entityId: string | null
  createdAt: string
  updatedAt: string
}

export interface FolioSigningAsset {
  id: string
  assetId: string
  kind: SigningAssetKind
  stampType: SigningStampType
  name: string
  folderId: string
  entityId: string
  ownerAuthUserId: string
  imageData: string
  imageHash: string
  imageSizeBytes: number
  widthPx: number
  heightPx: number
  defaultRotation: number
  documentSides: SigningDocumentSide[]
  defaultLayers: SigningDefaultLayers | null
  isDefault: boolean
  enabled: boolean
  canRestoreCrop: boolean
  cropSourceVersionId: string | null
  sourceApp: string
  createdAt: string
  updatedAt: string
}

export interface CreateFolioSigningAssetInput {
  id?: string
  assetId?: string
  kind: SigningAssetKind
  stampType?: SigningStampType
  name: string
  folderId?: string
  entityId?: string
  ownerAuthUserId?: string
  imageData: string
  imageHash?: string
  imageSizeBytes?: number
  widthPx?: number
  heightPx?: number
  defaultRotation?: number
  documentSides?: SigningDocumentSide[]
  defaultLayers?: SigningDefaultLayers | null
  isDefault?: boolean
  enabled?: boolean
  cropSourceVersionId?: string | null
  sourceApp?: string
}

export interface UpdateFolioSigningAssetInput {
  stampType?: SigningStampType
  name?: string
  folderId?: string
  entityId?: string
  ownerAuthUserId?: string
  defaultRotation?: number
  documentSides?: SigningDocumentSide[]
  defaultLayers?: SigningDefaultLayers | null
  isDefault?: boolean
  enabled?: boolean
}

export interface ReplaceFolioSigningAssetImageInput {
  imageData: string
  imageHash?: string
  imageSizeBytes?: number
  widthPx?: number
  heightPx?: number
  defaultRotation?: number
  cropSourceVersionId?: string | null
  sourceApp?: string
}

export interface ListFolioSigningAssetsOptions {
  kind?: SigningAssetKind
  enabledOnly?: boolean
  ownerAuthUserId?: string
  includeAllSignatures?: boolean
  sharedOnly?: boolean
  /** Defaults to true. Set false to avoid reading multi-MB image_data blobs on metadata/bootstrap listings. */
  includeImageData?: boolean
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string' && value.trim()) return value
  return new Date().toISOString()
}

export function inferSigningStampType(name: string): SigningStampType {
  const normalized = name.trim()
  if (!normalized) return 'other'
  if (/发货|发运|出货|业务(?:专用)?章/.test(normalized)) return 'shipping'
  if (/合同/.test(normalized)) return 'contract'
  if (/财务|发票/.test(normalized)) return 'finance'
  if (/公章/.test(normalized)) return 'official'
  return 'other'
}

export function normalizeSigningStampType(
  value: unknown,
  kind: SigningAssetKind,
  fallbackName?: string,
): SigningStampType {
  if (kind !== 'stamp') return ''
  if (typeof value === 'string' && (SIGNING_STAMP_TYPES as readonly string[]).includes(value)) {
    return value as SigningStampType
  }
  return fallbackName ? inferSigningStampType(fallbackName) : ''
}

export function normalizeSigningDocumentSides(
  input: unknown,
  fallback: SigningDocumentSide[] = ['pickup', 'delivery'],
): SigningDocumentSide[] {
  const valid = new Set<SigningDocumentSide>(['pickup', 'delivery'])
  if (Array.isArray(input)) {
    return [
      ...new Set(
        input.filter((item): item is SigningDocumentSide => typeof item === 'string' && valid.has(item as SigningDocumentSide)),
      ),
    ]
  }
  return fallback
}

export function normalizeSigningRotation(value: unknown, fallback = 0): number {
  if (value === undefined || value === null || value === '') return fallback
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  const rounded = Math.round(n)
  const mod = ((rounded % 360) + 360) % 360
  return mod
}

export function parseDataUrlBytes(imageData: string): { mimeType: string; bytes: Buffer } | null {
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(imageData.trim())
  if (!match) return null
  const mimeType = match[1].toLowerCase()
  const bytes = Buffer.from(match[2], 'base64')
  if (bytes.length === 0) return null
  return { mimeType, bytes }
}

export function bufferToDataUrl(bytes: Buffer, mimeType = 'image/png'): string {
  return `data:${mimeType};base64,${bytes.toString('base64')}`
}

export function inspectImageMetadata(imageData: string): {
  imageHash: string
  imageSizeBytes: number
  widthPx: number
  heightPx: number
  mimeType: string
} {
  const parsed = parseDataUrlBytes(imageData)
  if (!parsed) {
    return {
      imageHash: createHash('sha256').update(imageData).digest('hex'),
      imageSizeBytes: Buffer.byteLength(imageData, 'utf8'),
      widthPx: 0,
      heightPx: 0,
      mimeType: 'image/png',
    }
  }
  const { bytes, mimeType } = parsed
  const imageHash = createHash('sha256').update(bytes).digest('hex')
  let widthPx = 0
  let heightPx = 0

  // PNG IHDR: bytes 16..20 width, 20..24 height
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    widthPx = bytes.readUInt32BE(16)
    heightPx = bytes.readUInt32BE(20)
  } else if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    // JPEG SOF marker scan
    let offset = 2
    while (offset + 8 < bytes.length) {
      if (bytes[offset] !== 0xff) break
      const marker = bytes[offset + 1]
      const length = bytes.readUInt16BE(offset + 2)
      if (length < 2) break
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        heightPx = bytes.readUInt16BE(offset + 5)
        widthPx = bytes.readUInt16BE(offset + 7)
        break
      }
      offset += 2 + length
    }
  }

  return {
    imageHash,
    imageSizeBytes: bytes.length,
    widthPx,
    heightPx,
    mimeType,
  }
}

function mapFolderRow(row: QueryResultRow): FolioSigningAssetFolder {
  return {
    id: String(row.id),
    kind: 'stamp',
    name: String(row.name),
    entityId: row.entity_id ? String(row.entity_id) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  }
}

function mapAssetRow(row: QueryResultRow): FolioSigningAsset {
  const cropSourceVersionId = row.crop_source_version_id ? String(row.crop_source_version_id) : null
  const kind: SigningAssetKind = row.kind === 'signature' ? 'signature' : 'stamp'
  const rawStampType = typeof row.stamp_type === 'string' ? row.stamp_type.trim() : ''
  const stampType: SigningStampType =
    kind === 'stamp' && (SIGNING_STAMP_TYPES as readonly string[]).includes(rawStampType)
      ? (rawStampType as SigningStampType)
      : ''
  return {
    id: String(row.id),
    assetId: String(row.asset_id),
    kind,
    stampType,
    name: String(row.name),
    folderId: String(row.folder_id ?? ''),
    entityId: String(row.entity_id ?? ''),
    ownerAuthUserId: String(row.owner_auth_user_id ?? ''),
    imageData: String(row.image_data ?? ''),
    imageHash: String(row.image_hash ?? ''),
    imageSizeBytes: Number(row.image_size_bytes ?? 0),
    widthPx: Number(row.width_px ?? 0),
    heightPx: Number(row.height_px ?? 0),
    defaultRotation: Number(row.default_rotation ?? 0),
    documentSides: normalizeSigningDocumentSides(row.document_sides),
    defaultLayers: (row.default_layers && typeof row.default_layers === 'object' ? row.default_layers : null) as SigningDefaultLayers | null,
    isDefault: Boolean(row.is_default),
    enabled: row.enabled !== false,
    canRestoreCrop: Boolean(cropSourceVersionId),
    cropSourceVersionId,
    sourceApp: String(row.source_app ?? 'folio'),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  }
}

export async function listFolioSigningAssetFolders(client: Queryable): Promise<FolioSigningAssetFolder[]> {
  const result = await client.query(
    `SELECT id, kind, name, entity_id, created_at, updated_at
     FROM folio.signing_asset_folders
     WHERE kind = 'stamp'
     ORDER BY name ASC, created_at ASC`,
  )
  return result.rows.map(mapFolderRow)
}

export async function getFolioSigningAssetFolder(client: Queryable, id: string): Promise<FolioSigningAssetFolder | null> {
  const result = await client.query(
    `SELECT id, kind, name, entity_id, created_at, updated_at
     FROM folio.signing_asset_folders
     WHERE id = $1`,
    [id],
  )
  return result.rows[0] ? mapFolderRow(result.rows[0]) : null
}

export async function createFolioSigningAssetFolder(
  client: Queryable,
  input: { id?: string; name: string; entityId?: string | null },
): Promise<FolioSigningAssetFolder> {
  const name = input.name.trim()
  if (!name) throw new Error('文件夹名称不能为空')
  const id = input.id?.trim() || `asset-folder-${randomUUID()}`
  const entityId = input.entityId?.trim() || null
  const result = await client.query(
    `INSERT INTO folio.signing_asset_folders (id, kind, name, entity_id)
     VALUES ($1, 'stamp', $2, $3)
     RETURNING id, kind, name, entity_id, created_at, updated_at`,
    [id, name, entityId],
  )
  return mapFolderRow(result.rows[0])
}

export async function updateFolioSigningAssetFolder(
  client: Queryable,
  id: string,
  input: { name?: string; entityId?: string | null },
): Promise<FolioSigningAssetFolder | null> {
  const existing = await getFolioSigningAssetFolder(client, id)
  if (!existing) return null
  const nextName = input.name !== undefined ? input.name.trim() : existing.name
  if (!nextName) throw new Error('文件夹名称不能为空')
  const nextEntityId = input.entityId !== undefined ? (input.entityId?.trim() || null) : existing.entityId
  const result = await client.query(
    `UPDATE folio.signing_asset_folders
     SET name = $2, entity_id = $3, updated_at = now()
     WHERE id = $1
     RETURNING id, kind, name, entity_id, created_at, updated_at`,
    [id, nextName, nextEntityId],
  )
  return result.rows[0] ? mapFolderRow(result.rows[0]) : null
}

export async function listFolioSigningAssets(
  client: Queryable,
  options: ListFolioSigningAssetsOptions = {},
): Promise<FolioSigningAsset[]> {
  const clauses: string[] = []
  const params: unknown[] = []

  if (options.enabledOnly) {
    clauses.push('enabled = true')
  }
  if (options.kind) {
    params.push(options.kind)
    clauses.push(`kind = $${params.length}`)
  }
  if (options.sharedOnly) {
    clauses.push(`kind = 'stamp'`)
  } else if (!options.includeAllSignatures) {
    if (options.ownerAuthUserId) {
      params.push(options.ownerAuthUserId)
      clauses.push(`(kind = 'stamp' OR owner_auth_user_id = $${params.length})`)
    }
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const selectColumns = options.includeImageData === false
    ? `id, asset_id, kind, stamp_type, name, folder_id, entity_id, owner_auth_user_id,
       '' AS image_data, image_hash, image_size_bytes, width_px, height_px,
       default_rotation, document_sides, default_layers, is_default, enabled,
       crop_source_version_id, source_app, created_at, updated_at`
    : '*'
  const result = await client.query(
    `SELECT ${selectColumns}
     FROM folio.signing_assets
     ${where}
     ORDER BY kind ASC, enabled DESC, is_default DESC, name ASC, created_at DESC`,
    params,
  )
  return result.rows
    .filter((row) => typeof row.asset_id === 'string' && (options.includeImageData === false || typeof row.image_data === 'string'))
    .map(mapAssetRow)
}

export async function getFolioSigningAssetById(client: Queryable, id: string): Promise<FolioSigningAsset | null> {
  const result = await client.query(`SELECT * FROM folio.signing_assets WHERE id = $1`, [id])
  return result.rows[0] ? mapAssetRow(result.rows[0]) : null
}

export async function listFolioSigningAssetsByIds(client: Queryable, ids: string[]): Promise<FolioSigningAsset[]> {
  const normalized = [...new Set(ids.map((id) => id.trim()).filter(Boolean))]
  if (normalized.length === 0) return []
  const placeholders = normalized.map((_, idx) => `$${idx + 1}`).join(', ')
  const result = await client.query(
    `SELECT * FROM folio.signing_assets WHERE id IN (${placeholders})`,
    normalized,
  )
  return result.rows.map(mapAssetRow)
}

export async function ensureFolderForEntity(client: Queryable, entityId: string): Promise<string> {
  const normalizedEntityId = entityId.trim()
  if (!normalizedEntityId) return ''

  const existingByEntity = await client.query<{ id: string }>(
    `SELECT id FROM folio.signing_asset_folders WHERE kind = 'stamp' AND entity_id = $1 ORDER BY created_at ASC LIMIT 1`,
    [normalizedEntityId],
  )
  if (existingByEntity.rows[0]?.id) {
    return String(existingByEntity.rows[0].id)
  }

  let entityShortName = ''
  let entityFullName = ''
  let entityExists = false
  try {
    const recordRes = await client.query<{ fields: Record<string, unknown> | null; code: string | null }>(
      `SELECT fields, code FROM folio.records WHERE id = $1 AND kind = 'entities' LIMIT 1`,
      [normalizedEntityId],
    )
    if (recordRes.rows[0]) {
      entityExists = true
      const fields = recordRes.rows[0].fields ?? {}
      entityShortName = typeof fields['简称'] === 'string' ? fields['简称'].trim() : ''
      entityFullName = typeof fields['全名'] === 'string' ? fields['全名'].trim() : ''
    }
  } catch {
    return ''
  }

  if (!entityExists) return ''

  const preferredName = entityShortName || entityFullName || normalizedEntityId
  const candidateNames = [...new Set([entityShortName, entityFullName].filter(Boolean))]
  for (const candidateName of candidateNames) {
    const byName = await client.query<{ id: string; entity_id: string | null }>(
      `SELECT id, entity_id FROM folio.signing_asset_folders WHERE kind = 'stamp' AND name = $1 LIMIT 1`,
      [candidateName],
    )
    if (byName.rows[0]) {
      const folderId = String(byName.rows[0].id)
      const boundEntity = byName.rows[0].entity_id ? String(byName.rows[0].entity_id) : ''
      if (!boundEntity || boundEntity === normalizedEntityId) {
        if (!boundEntity) {
          await client.query(
            `UPDATE folio.signing_asset_folders SET entity_id = $2, updated_at = now() WHERE id = $1`,
            [folderId, normalizedEntityId],
          )
        }
        return folderId
      }
    }
  }

  try {
    const created = await createFolioSigningAssetFolder(client, {
      name: preferredName,
      entityId: normalizedEntityId,
    })
    return created.id
  } catch {
    const fallbackName = `${preferredName} (${normalizedEntityId.slice(0, 8)})`
    const created = await createFolioSigningAssetFolder(client, {
      name: fallbackName,
      entityId: normalizedEntityId,
    })
    return created.id
  }
}

export async function createFolioSigningAsset(
  client: Queryable,
  input: CreateFolioSigningAssetInput,
): Promise<FolioSigningAsset> {
  const kind: SigningAssetKind = input.kind === 'signature' ? 'signature' : 'stamp'
  const name = input.name.trim()
  if (!name) throw new Error(kind === 'signature' ? '签名名称不能为空' : '印章名称不能为空')
  const imageData = input.imageData.trim()
  if (!imageData) throw new Error('签章图片不能为空')

  const meta = inspectImageMetadata(imageData)
  const id = input.id?.trim() || `asset-version-${randomUUID()}`
  const assetId = input.assetId?.trim() || `asset-${randomUUID()}`
  const stampType = normalizeSigningStampType(input.stampType, kind, name)
  let folderId = kind === 'stamp' ? (input.folderId?.trim() ?? '') : ''
  let entityId = kind === 'stamp' ? (input.entityId?.trim() ?? '') : ''
  if (kind === 'stamp') {
    if (entityId && !folderId) {
      folderId = await ensureFolderForEntity(client, entityId)
    } else if (folderId && !entityId) {
      const folder = await getFolioSigningAssetFolder(client, folderId)
      if (folder?.entityId) {
        entityId = folder.entityId
      }
    }
  }
  const ownerAuthUserId = kind === 'signature' ? (input.ownerAuthUserId?.trim() ?? '') : ''
  const defaultRotation = normalizeSigningRotation(input.defaultRotation, 0)
  const defaultSidesFallback: SigningDocumentSide[] =
    kind === 'stamp' && stampType && stampType !== 'shipping' ? [] : ['pickup', 'delivery']
  const documentSides =
    input.documentSides !== undefined
      ? normalizeSigningDocumentSides(input.documentSides, defaultSidesFallback)
      : defaultSidesFallback
  const defaultLayers = input.defaultLayers ?? null
  const isDefault = Boolean(input.isDefault)
  const enabled = input.enabled !== false

  if (isDefault) {
    if (kind === 'signature' && ownerAuthUserId) {
      await client.query(
        `UPDATE folio.signing_assets SET is_default = false, updated_at = now()
         WHERE kind = 'signature' AND owner_auth_user_id = $1 AND is_default = true`,
        [ownerAuthUserId],
      )
    } else if (kind === 'stamp' && entityId) {
      await client.query(
        `UPDATE folio.signing_assets SET is_default = false, updated_at = now()
         WHERE kind = 'stamp' AND entity_id = $1 AND stamp_type = $2 AND is_default = true`,
        [entityId, stampType],
      )
    }
  }

  const result = await client.query(
    `INSERT INTO folio.signing_assets (
       id, asset_id, kind, stamp_type, name, folder_id, entity_id, owner_auth_user_id,
       image_data, image_hash, image_size_bytes, width_px, height_px,
       default_rotation, document_sides, default_layers, is_default, enabled,
       crop_source_version_id, source_app
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8,
       $9, $10, $11, $12, $13,
       $14, $15::jsonb, $16::jsonb, $17, $18,
       $19, $20
     )
     RETURNING *`,
    [
      id,
      assetId,
      kind,
      stampType,
      name,
      folderId,
      entityId,
      ownerAuthUserId,
      imageData,
      input.imageHash ?? meta.imageHash,
      input.imageSizeBytes ?? meta.imageSizeBytes,
      input.widthPx ?? meta.widthPx,
      input.heightPx ?? meta.heightPx,
      defaultRotation,
      JSON.stringify(documentSides),
      defaultLayers ? JSON.stringify(defaultLayers) : null,
      isDefault,
      enabled,
      input.cropSourceVersionId ?? null,
      input.sourceApp ?? 'folio',
    ],
  )
  return mapAssetRow(result.rows[0])
}

export async function updateFolioSigningAsset(
  client: Queryable,
  id: string,
  input: UpdateFolioSigningAssetInput,
): Promise<FolioSigningAsset | null> {
  const existing = await getFolioSigningAssetById(client, id)
  if (!existing) return null

  const nextName = input.name !== undefined ? input.name.trim() : existing.name
  if (!nextName) throw new Error(existing.kind === 'signature' ? '签名名称不能为空' : '印章名称不能为空')
  const nextStampType: SigningStampType =
    existing.kind === 'stamp'
      ? (input.stampType !== undefined
          ? normalizeSigningStampType(input.stampType, 'stamp', nextName)
          : existing.stampType)
      : ''
  let nextFolderId = existing.kind === 'stamp'
    ? (input.folderId !== undefined ? input.folderId.trim() : existing.folderId)
    : ''
  let nextEntityId = existing.kind === 'stamp'
    ? (input.entityId !== undefined ? input.entityId.trim() : existing.entityId)
    : ''
  if (existing.kind === 'stamp') {
    const entityChanged = input.entityId !== undefined && nextEntityId !== existing.entityId
    if (nextEntityId && (entityChanged || !nextFolderId) && input.folderId === undefined) {
      const syncedFolderId = await ensureFolderForEntity(client, nextEntityId)
      if (syncedFolderId) nextFolderId = syncedFolderId
    } else if (input.folderId !== undefined && nextFolderId && input.entityId === undefined && !nextEntityId) {
      const folder = await getFolioSigningAssetFolder(client, nextFolderId)
      if (folder?.entityId) {
        nextEntityId = folder.entityId
      }
    }
  }
  const nextOwnerAuthUserId = existing.kind === 'signature'
    ? (input.ownerAuthUserId !== undefined ? input.ownerAuthUserId.trim() : existing.ownerAuthUserId)
    : ''
  const nextRotation = input.defaultRotation !== undefined
    ? normalizeSigningRotation(input.defaultRotation, existing.defaultRotation)
    : existing.defaultRotation
  let nextDocumentSides: SigningDocumentSide[]
  if (input.documentSides !== undefined) {
    nextDocumentSides = normalizeSigningDocumentSides(input.documentSides, existing.documentSides)
  } else if (existing.kind === 'stamp' && nextStampType && nextStampType !== 'shipping') {
    nextDocumentSides = []
  } else if (existing.kind === 'stamp' && nextStampType === 'shipping' && existing.documentSides.length === 0) {
    nextDocumentSides = ['pickup', 'delivery']
  } else {
    nextDocumentSides = existing.documentSides
  }
  const nextDefaultLayers = input.defaultLayers !== undefined ? input.defaultLayers : existing.defaultLayers
  const nextIsDefault = input.isDefault !== undefined ? Boolean(input.isDefault) : existing.isDefault
  const nextEnabled = input.enabled !== undefined ? Boolean(input.enabled) : existing.enabled

  if (nextIsDefault) {
    if (existing.kind === 'signature' && nextOwnerAuthUserId) {
      await client.query(
        `UPDATE folio.signing_assets SET is_default = false, updated_at = now()
         WHERE kind = 'signature' AND owner_auth_user_id = $1 AND id <> $2 AND is_default = true`,
        [nextOwnerAuthUserId, id],
      )
    } else if (existing.kind === 'stamp' && nextEntityId) {
      await client.query(
        `UPDATE folio.signing_assets SET is_default = false, updated_at = now()
         WHERE kind = 'stamp' AND entity_id = $1 AND stamp_type = $2 AND id <> $3 AND is_default = true`,
        [nextEntityId, nextStampType, id],
      )
    }
  }

  const result = await client.query(
    `UPDATE folio.signing_assets
     SET name = $2,
         stamp_type = $3,
         folder_id = $4,
         entity_id = $5,
         owner_auth_user_id = $6,
         default_rotation = $7,
         document_sides = $8::jsonb,
         default_layers = $9::jsonb,
         is_default = $10,
         enabled = $11,
         updated_at = now()
     WHERE id = $1
     RETURNING *`,
    [
      id,
      nextName,
      nextStampType,
      nextFolderId,
      nextEntityId,
      nextOwnerAuthUserId,
      nextRotation,
      JSON.stringify(nextDocumentSides),
      nextDefaultLayers ? JSON.stringify(nextDefaultLayers) : null,
      nextIsDefault,
      nextEnabled,
    ],
  )
  return result.rows[0] ? mapAssetRow(result.rows[0]) : null
}

export async function replaceFolioSigningAssetImage(
  client: Queryable,
  id: string,
  input: ReplaceFolioSigningAssetImageInput,
): Promise<FolioSigningAsset | null> {
  const existing = await getFolioSigningAssetById(client, id)
  if (!existing) return null

  await client.query(
    `UPDATE folio.signing_assets SET enabled = false, is_default = false, updated_at = now() WHERE id = $1`,
    [id],
  )

  return createFolioSigningAsset(client, {
    assetId: existing.assetId,
    kind: existing.kind,
    stampType: existing.stampType,
    name: existing.name,
    folderId: existing.folderId,
    entityId: existing.entityId,
    ownerAuthUserId: existing.ownerAuthUserId,
    imageData: input.imageData,
    imageHash: input.imageHash,
    imageSizeBytes: input.imageSizeBytes,
    widthPx: input.widthPx,
    heightPx: input.heightPx,
    defaultRotation: input.defaultRotation ?? existing.defaultRotation,
    documentSides: existing.documentSides,
    defaultLayers: existing.defaultLayers,
    isDefault: existing.isDefault,
    enabled: true,
    cropSourceVersionId: input.cropSourceVersionId ?? null,
    sourceApp: input.sourceApp ?? existing.sourceApp,
  })
}

export interface SigningAssetAlignmentReport {
  dryRun: boolean
  foldersLinked: number
  assetsUpdated: number
  details: Array<{
    assetId: string
    name: string
    entityId: string
    stampType: SigningStampType
    documentSides: SigningDocumentSide[]
    folderId: string
  }>
}

function normalizeCompanyMatchKey(value: string): string {
  return value
    .replace(/\s+/g, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/有限公司|有限责任公司|股份有限公司|贸易|食品科技|科技/g, '')
    .toLowerCase()
}

/**
 * Lossless, idempotent alignment of existing stamps in `folio.signing_assets` & `folio.signing_asset_folders`:
 * - Infers `stamp_type` when blank
 * - Binds `entity_id` to matching active 我方主体 without deleting any stamp (including duplicate names)
 * - Syncs `folder.entity_id` and `asset.folder_id` while preserving existing folder IDs for Seal/Feishu
 * - Sets `document_sides = []` for non-shipping stamps and `['pickup','delivery']` for shipping stamps with empty sides
 */
export async function alignFolioSigningAssetsToEntities(
  client: Queryable,
  options: { dryRun?: boolean } = {},
): Promise<SigningAssetAlignmentReport> {
  const dryRun = Boolean(options.dryRun)
  const report: SigningAssetAlignmentReport = {
    dryRun,
    foldersLinked: 0,
    assetsUpdated: 0,
    details: [],
  }

  const entitiesRes = await client.query<{ id: string; fields: Record<string, unknown> }>(
    `SELECT id, fields FROM folio.records WHERE kind = 'entities' AND availability <> 'archived'`,
  )
  const ownEntities = entitiesRes.rows
    .filter((row) => isFolioOwnEntity({ kind: 'entities', fields: row.fields ?? {} }))
    .map((row) => {
      const shortName = typeof row.fields?.['简称'] === 'string' ? row.fields['简称'].trim() : ''
      const fullName = typeof row.fields?.['全名'] === 'string' ? row.fields['全名'].trim() : ''
      const tokens = [...new Set([shortName, fullName, normalizeCompanyMatchKey(shortName), normalizeCompanyMatchKey(fullName)].filter((t) => t.length >= 2))]
      return { id: String(row.id), shortName, fullName, tokens }
    })

  const matchEntityByText = (text: string): string => {
    const raw = text.trim()
    if (!raw) return ''
    const rawLower = raw.toLowerCase()
    const rawKey = normalizeCompanyMatchKey(raw)
    let best: { id: string; score: number } | null = null
    for (const entity of ownEntities) {
      for (const token of entity.tokens) {
        const tokenLower = token.toLowerCase()
        if (rawLower === tokenLower || (rawKey && rawKey === tokenLower)) {
          const score = 1000 + token.length
          if (!best || score > best.score) best = { id: entity.id, score }
        } else if (rawLower.startsWith(tokenLower) || rawLower.includes(tokenLower)) {
          const score = 100 + token.length
          if (!best || score > best.score) best = { id: entity.id, score }
        } else if (rawKey && rawKey.length >= 2 && tokenLower.includes(rawKey)) {
          const score = 50 + rawKey.length
          if (!best || score > best.score) best = { id: entity.id, score }
        }
      }
    }
    return best?.id ?? ''
  }

  const folders = await listFolioSigningAssetFolders(client)
  const folderById = new Map(folders.map((f) => [f.id, f]))
  for (const folder of folders) {
    if (!folder.entityId) {
      const matched = matchEntityByText(folder.name)
      if (matched) {
        if (!dryRun) {
          await client.query(
            `UPDATE folio.signing_asset_folders SET entity_id = $2, updated_at = now() WHERE id = $1`,
            [folder.id, matched],
          )
        }
        folder.entityId = matched
        report.foldersLinked++
      }
    }
  }

  const stamps = await listFolioSigningAssets(client, { kind: 'stamp', includeImageData: false })
  for (const stamp of stamps) {
    const nextStampType: SigningStampType = stamp.stampType || inferSigningStampType(stamp.name)
    let nextEntityId = stamp.entityId
    if (!nextEntityId && stamp.folderId) {
      const folder = folderById.get(stamp.folderId)
      if (folder?.entityId) nextEntityId = folder.entityId
      else if (folder?.name) nextEntityId = matchEntityByText(folder.name)
    }
    if (!nextEntityId) {
      nextEntityId = matchEntityByText(stamp.name)
    }

    let nextFolderId = stamp.folderId
    if (!nextFolderId && nextEntityId && !dryRun) {
      nextFolderId = await ensureFolderForEntity(client, nextEntityId)
    }
    if (nextFolderId && nextEntityId) {
      const folder = folderById.get(nextFolderId)
      if (folder && !folder.entityId) {
        if (!dryRun) {
          await client.query(
            `UPDATE folio.signing_asset_folders SET entity_id = $2, updated_at = now() WHERE id = $1`,
            [folder.id, nextEntityId],
          )
        }
        folder.entityId = nextEntityId
        report.foldersLinked++
      }
    }

    const nextDocumentSides: SigningDocumentSide[] =
      nextStampType === 'shipping'
        ? (stamp.documentSides.length > 0 ? stamp.documentSides : ['pickup', 'delivery'])
        : []

    const changed =
      nextStampType !== stamp.stampType ||
      nextEntityId !== stamp.entityId ||
      nextFolderId !== stamp.folderId ||
      JSON.stringify(nextDocumentSides) !== JSON.stringify(stamp.documentSides)

    if (changed) {
      if (!dryRun) {
        await client.query(
          `UPDATE folio.signing_assets
           SET stamp_type = $2, entity_id = $3, folder_id = $4, document_sides = $5::jsonb, updated_at = now()
           WHERE id = $1`,
          [stamp.id, nextStampType, nextEntityId, nextFolderId, JSON.stringify(nextDocumentSides)],
        )
      }
      report.assetsUpdated++
      report.details.push({
        assetId: stamp.id,
        name: stamp.name,
        entityId: nextEntityId,
        stampType: nextStampType,
        documentSides: nextDocumentSides,
        folderId: nextFolderId,
      })
    }
  }

  return report
}

export async function deleteFolioSigningAsset(
  client: Queryable,
  id: string,
): Promise<{ deletedAssetId: string; deletedVersionIds: string[] } | null> {
  const existing = await getFolioSigningAssetById(client, id)
  if (!existing) return null

  const versions = await client.query<{ id: string }>(
    `SELECT id FROM folio.signing_assets WHERE asset_id = $1`,
    [existing.assetId],
  )
  const deletedVersionIds = versions.rows.map((row) => String(row.id))
  await client.query(`DELETE FROM folio.signing_assets WHERE asset_id = $1`, [existing.assetId])
  return {
    deletedAssetId: existing.assetId,
    deletedVersionIds,
  }
}
