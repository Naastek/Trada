import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Pool, QueryResultRow } from 'pg'
import { ensureCoreSchema, type Queryable } from './sequences.js'

export type SigningAssetKind = 'stamp' | 'signature'
export type SigningDocumentSide = 'pickup' | 'delivery'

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

export interface SigningAssetsMigrationOptions {
  pool: Pool
  formdeskSqlitePath?: string
  sealSqlitePath?: string
  sealStorageDir?: string
  dryRun?: boolean
}

export interface SigningAssetsMigrationReport {
  dryRun: boolean
  foldersInserted: number
  foldersSkipped: number
  sealAssetsInserted: number
  sealAssetsSkipped: number
  sealMissingImageFiles: string[]
  formdeskPresetsInserted: number
  formdeskPresetsSkipped: number
  formdeskUserSignaturesInserted: number
  formdeskUserSignaturesSkipped: number
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string' && value.trim()) return value
  return new Date().toISOString()
}

export function normalizeSigningDocumentSides(input: unknown): SigningDocumentSide[] {
  const valid = new Set<SigningDocumentSide>(['pickup', 'delivery'])
  if (Array.isArray(input)) {
    const list = [...new Set(input.filter((item): item is SigningDocumentSide => typeof item === 'string' && valid.has(item as SigningDocumentSide)))]
    if (list.length > 0) return list
  }
  return ['pickup', 'delivery']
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
  return {
    id: String(row.id),
    assetId: String(row.asset_id),
    kind: row.kind === 'signature' ? 'signature' : 'stamp',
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
    ? `id, asset_id, kind, name, folder_id, entity_id, owner_auth_user_id,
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
  const folderId = kind === 'stamp' ? (input.folderId?.trim() ?? '') : ''
  const entityId = kind === 'stamp' ? (input.entityId?.trim() ?? '') : ''
  const ownerAuthUserId = kind === 'signature' ? (input.ownerAuthUserId?.trim() ?? '') : ''
  const defaultRotation = normalizeSigningRotation(input.defaultRotation, 0)
  const documentSides = normalizeSigningDocumentSides(input.documentSides)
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
         WHERE kind = 'stamp' AND entity_id = $1 AND is_default = true`,
        [entityId],
      )
    }
  }

  const result = await client.query(
    `INSERT INTO folio.signing_assets (
       id, asset_id, kind, name, folder_id, entity_id, owner_auth_user_id,
       image_data, image_hash, image_size_bytes, width_px, height_px,
       default_rotation, document_sides, default_layers, is_default, enabled,
       crop_source_version_id, source_app
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7,
       $8, $9, $10, $11, $12,
       $13, $14::jsonb, $15::jsonb, $16, $17,
       $18, $19
     )
     RETURNING *`,
    [
      id,
      assetId,
      kind,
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
  const nextFolderId = existing.kind === 'stamp'
    ? (input.folderId !== undefined ? input.folderId.trim() : existing.folderId)
    : ''
  const nextEntityId = existing.kind === 'stamp'
    ? (input.entityId !== undefined ? input.entityId.trim() : existing.entityId)
    : ''
  const nextOwnerAuthUserId = existing.kind === 'signature'
    ? (input.ownerAuthUserId !== undefined ? input.ownerAuthUserId.trim() : existing.ownerAuthUserId)
    : ''
  const nextRotation = input.defaultRotation !== undefined
    ? normalizeSigningRotation(input.defaultRotation, existing.defaultRotation)
    : existing.defaultRotation
  const nextDocumentSides = input.documentSides !== undefined
    ? normalizeSigningDocumentSides(input.documentSides)
    : existing.documentSides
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
         WHERE kind = 'stamp' AND entity_id = $1 AND id <> $2 AND is_default = true`,
        [nextEntityId, id],
      )
    }
  }

  const result = await client.query(
    `UPDATE folio.signing_assets
     SET name = $2,
         folder_id = $3,
         entity_id = $4,
         owner_auth_user_id = $5,
         default_rotation = $6,
         document_sides = $7::jsonb,
         default_layers = $8::jsonb,
         is_default = $9,
         enabled = $10,
         updated_at = now()
     WHERE id = $1
     RETURNING *`,
    [
      id,
      nextName,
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

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return (raw as T) ?? fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function resolveSealImageFile(imagePath: string, sealStorageDir?: string): Buffer | null {
  const candidates = [imagePath]
  if (sealStorageDir) {
    const baseName = path.basename(imagePath)
    candidates.push(path.join(sealStorageDir, 'assets', baseName))
    candidates.push(path.join(sealStorageDir, baseName))
  }
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      return readFileSync(candidate)
    }
  }
  return null
}

/**
 * Lossless, idempotent migration of Seal SQLite assets & FormDesk SQLite signing presets / user signatures
 * into Core PostgreSQL `folio.signing_asset_folders` and `folio.signing_assets`.
 * Never drops or modifies SQLite tables, and never overwrites existing Core PG rows.
 */
export async function migrateSigningAssetsToCorePg(
  options: SigningAssetsMigrationOptions,
): Promise<SigningAssetsMigrationReport> {
  const { pool, formdeskSqlitePath, sealSqlitePath, sealStorageDir, dryRun = false } = options
  const report: SigningAssetsMigrationReport = {
    dryRun,
    foldersInserted: 0,
    foldersSkipped: 0,
    sealAssetsInserted: 0,
    sealAssetsSkipped: 0,
    sealMissingImageFiles: [],
    formdeskPresetsInserted: 0,
    formdeskPresetsSkipped: 0,
    formdeskUserSignaturesInserted: 0,
    formdeskUserSignaturesSkipped: 0,
  }

  const client = await pool.connect()
  try {
    await ensureCoreSchema(client)
    await client.query('BEGIN')

    // 1. Migrate Seal SQLite folders & asset versions (preserving exact folderId, assetId, and version id)
    if (sealSqlitePath && existsSync(sealSqlitePath)) {
      const sealDb = new DatabaseSync(sealSqlitePath, { readOnly: true })
      try {
        const tables = new Set(
          (sealDb.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map(
            (r) => r.name,
          ),
        )

        if (tables.has('seal_asset_folders')) {
          const folders = sealDb
            .prepare(`SELECT id, kind, name, created_at FROM seal_asset_folders`)
            .all() as Array<{ id: string; kind: string; name: string; created_at: string }>

          for (const folder of folders) {
            const exists = await client.query(`SELECT 1 FROM folio.signing_asset_folders WHERE id = $1`, [folder.id])
            if (exists.rows.length > 0) {
              report.foldersSkipped++
              continue
            }
            await client.query(
              `INSERT INTO folio.signing_asset_folders (id, kind, name, created_at, updated_at)
               VALUES ($1, 'stamp', $2, $3::timestamptz, $3::timestamptz)
               ON CONFLICT (id) DO NOTHING`,
              [folder.id, folder.name, folder.created_at || new Date().toISOString()],
            )
            report.foldersInserted++
          }
        }

        if (tables.has('seal_asset_versions')) {
          const versions = sealDb
            .prepare(
              `SELECT id, asset_id, kind, name, folder_id, owner_auth_user_id, image_path, image_hash,
                      image_size_bytes, width_px, height_px, default_rotation, enabled, created_at
               FROM seal_asset_versions`,
            )
            .all() as Array<{
            id: string
            asset_id: string
            kind: string
            name: string
            folder_id: string
            owner_auth_user_id: string
            image_path: string
            image_hash: string
            image_size_bytes: number
            width_px: number
            height_px: number
            default_rotation: number
            enabled: number
            created_at: string
          }>

          for (const row of versions) {
            const exists = await client.query(`SELECT 1 FROM folio.signing_assets WHERE id = $1`, [row.id])
            if (exists.rows.length > 0) {
              report.sealAssetsSkipped++
              continue
            }
            const bytes = resolveSealImageFile(row.image_path, sealStorageDir)
            if (!bytes) {
              report.sealMissingImageFiles.push(`${row.id}:${row.image_path}`)
              report.sealAssetsSkipped++
              continue
            }
            const imageData = bufferToDataUrl(bytes, 'image/png')
            const meta = inspectImageMetadata(imageData)
            await client.query(
              `INSERT INTO folio.signing_assets (
                 id, asset_id, kind, name, folder_id, entity_id, owner_auth_user_id,
                 image_data, image_hash, image_size_bytes, width_px, height_px,
                 default_rotation, document_sides, default_layers, is_default, enabled,
                 source_app, created_at, updated_at
               ) VALUES (
                 $1, $2, $3, $4, $5, '', $6,
                 $7, $8, $9, $10, $11,
                 $12, '["pickup","delivery"]'::jsonb, null, false, $13,
                 'seal', $14::timestamptz, $14::timestamptz
               )
               ON CONFLICT (id) DO NOTHING`,
              [
                row.id,
                row.asset_id,
                row.kind === 'signature' ? 'signature' : 'stamp',
                row.name,
                row.folder_id || '',
                row.kind === 'signature' ? (row.owner_auth_user_id || '') : '',
                imageData,
                row.image_hash || meta.imageHash,
                row.image_size_bytes || meta.imageSizeBytes,
                row.width_px || meta.widthPx,
                row.height_px || meta.heightPx,
                normalizeSigningRotation(row.default_rotation, 0),
                row.enabled === 1,
                row.created_at || new Date().toISOString(),
              ],
            )
            report.sealAssetsInserted++
          }
        }
      } finally {
        sealDb.close()
      }
    }

    // 2. Migrate FormDesk SQLite signing_presets & users.signature_image
    if (formdeskSqlitePath && existsSync(formdeskSqlitePath)) {
      const fdDb = new DatabaseSync(formdeskSqlitePath, { readOnly: true })
      try {
        const tables = new Set(
          (fdDb.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map(
            (r) => r.name,
          ),
        )

        const userAuthMap = new Map<string, { authUserId: string; name: string; signatureImage: string }>()
        if (tables.has('users')) {
          const userCols = (fdDb.prepare(`PRAGMA table_info(users)`).all() as Array<{ name: string }>).map((c) => c.name)
          const hasAuthUserId = userCols.includes('auth_user_id')
          const hasSigImage = userCols.includes('signature_image')
          const users = fdDb
            .prepare(
              `SELECT id, name, ${hasAuthUserId ? 'auth_user_id' : "'' as auth_user_id"}, ${hasSigImage ? 'signature_image' : "'' as signature_image"} FROM users`,
            )
            .all() as Array<{ id: string; name: string; auth_user_id: string | null; signature_image: string | null }>
          for (const u of users) {
            userAuthMap.set(u.id, {
              authUserId: u.auth_user_id?.trim() || u.id,
              name: u.name?.trim() || u.id,
              signatureImage: u.signature_image?.trim() || '',
            })
          }
        }

        const serviceCompanyToFolio = new Map<string, string>()
        if (tables.has('legacy_folio_id_aliases')) {
          const aliases = fdDb
            .prepare(
              `SELECT legacy_source_id, folio_record_id FROM legacy_folio_id_aliases WHERE resource_type = 'serviceCompanies'`,
            )
            .all() as Array<{ legacy_source_id: string; folio_record_id: string }>
          for (const a of aliases) {
            serviceCompanyToFolio.set(a.legacy_source_id, a.folio_record_id)
          }
        }
        if (tables.has('folio_source_bindings')) {
          const bindings = fdDb
            .prepare(
              `SELECT source_id, folio_record_id FROM folio_source_bindings WHERE resource_type = 'serviceCompanies'`,
            )
            .all() as Array<{ source_id: string; folio_record_id: string }>
          for (const b of bindings) {
            if (!serviceCompanyToFolio.has(b.source_id)) {
              serviceCompanyToFolio.set(b.source_id, b.folio_record_id)
            }
          }
        }

        if (tables.has('signing_presets')) {
          const presetCols = (fdDb.prepare(`PRAGMA table_info(signing_presets)`).all() as Array<{ name: string }>).map(
            (c) => c.name,
          )
          const hasDocSides = presetCols.includes('document_sides')
          const hasDefaultLayers = presetCols.includes('default_layers')
          const presets = fdDb
            .prepare(
              `SELECT id, kind, name, image_data, user_id, service_company_id,
                      ${hasDocSides ? 'document_sides' : `'["pickup","delivery"]' as document_sides`},
                      ${hasDefaultLayers ? 'default_layers' : "'' as default_layers"},
                      is_default, created_at, updated_at
               FROM signing_presets`,
            )
            .all() as Array<{
            id: string
            kind: string
            name: string
            image_data: string
            user_id: string
            service_company_id: string
            document_sides: string
            default_layers: string
            is_default: number
            created_at: string
            updated_at: string
          }>

          for (const preset of presets) {
            const exists = await client.query(`SELECT 1 FROM folio.signing_assets WHERE id = $1`, [preset.id])
            if (exists.rows.length > 0) {
              report.formdeskPresetsSkipped++
              continue
            }
            const kind: SigningAssetKind = preset.kind === 'signature' ? 'signature' : 'stamp'
            const ownerAuthUserId = kind === 'signature'
              ? (userAuthMap.get(preset.user_id)?.authUserId ?? preset.user_id ?? '')
              : ''
            const entityId = kind === 'stamp'
              ? (serviceCompanyToFolio.get(preset.service_company_id) ?? preset.service_company_id ?? '')
              : ''
            const documentSides = normalizeSigningDocumentSides(parseJsonSafe(preset.document_sides, ['pickup', 'delivery']))
            const defaultLayers = preset.default_layers ? parseJsonSafe<SigningDefaultLayers | null>(preset.default_layers, null) : null
            const meta = inspectImageMetadata(preset.image_data)
            const createdAt = preset.created_at || new Date().toISOString()
            const updatedAt = preset.updated_at || createdAt

            await client.query(
              `INSERT INTO folio.signing_assets (
                 id, asset_id, kind, name, folder_id, entity_id, owner_auth_user_id,
                 image_data, image_hash, image_size_bytes, width_px, height_px,
                 default_rotation, document_sides, default_layers, is_default, enabled,
                 source_app, created_at, updated_at
               ) VALUES (
                 $1, $1, $2, $3, '', $4, $5,
                 $6, $7, $8, $9, $10,
                 0, $11::jsonb, $12::jsonb, $13, true,
                 'formdesk', $14::timestamptz, $15::timestamptz
               )
               ON CONFLICT (id) DO NOTHING`,
              [
                preset.id,
                kind,
                preset.name,
                entityId,
                ownerAuthUserId,
                preset.image_data,
                meta.imageHash,
                meta.imageSizeBytes,
                meta.widthPx,
                meta.heightPx,
                JSON.stringify(documentSides),
                defaultLayers ? JSON.stringify(defaultLayers) : null,
                Boolean(preset.is_default),
                createdAt,
                updatedAt,
              ],
            )
            report.formdeskPresetsInserted++
          }
        }

        // Migrate users.signature_image when not already present for that owner
        for (const [userId, info] of userAuthMap.entries()) {
          if (!info.signatureImage) continue
          const meta = inspectImageMetadata(info.signatureImage)
          const existing = await client.query(
            `SELECT 1 FROM folio.signing_assets
             WHERE kind = 'signature' AND owner_auth_user_id = $1 AND image_hash = $2 LIMIT 1`,
            [info.authUserId, meta.imageHash],
          )
          if ((existing.rowCount ?? 0) > 0) {
            report.formdeskUserSignaturesSkipped++
            continue
          }
          const sigId = `formdesk-user-sig-${userId}`
          const idExists = await client.query(`SELECT 1 FROM folio.signing_assets WHERE id = $1`, [sigId])
          if (idExists.rows.length > 0) {
            report.formdeskUserSignaturesSkipped++
            continue
          }
          await client.query(
            `INSERT INTO folio.signing_assets (
               id, asset_id, kind, name, folder_id, entity_id, owner_auth_user_id,
               image_data, image_hash, image_size_bytes, width_px, height_px,
               default_rotation, document_sides, default_layers, is_default, enabled,
               source_app
             ) VALUES (
               $1, $1, 'signature', $2, '', '', $3,
               $4, $5, $6, $7, $8,
               0, '["pickup","delivery"]'::jsonb, null, true, true,
               'formdesk'
             )
             ON CONFLICT (id) DO NOTHING`,
            [
              sigId,
              `${info.name}签名`,
              info.authUserId,
              info.signatureImage,
              meta.imageHash,
              meta.imageSizeBytes,
              meta.widthPx,
              meta.heightPx,
            ],
          )
          report.formdeskUserSignaturesInserted++
        }
      } finally {
        fdDb.close()
      }
    }

    if (dryRun) {
      await client.query('ROLLBACK')
    } else {
      await client.query('COMMIT')
    }
    return report
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}
