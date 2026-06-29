import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import sharp from 'sharp'

import type {
  SealAssetFolder,
  ProvisionPlatformUserProfileInput,
  SealAssetKind,
  SealAssetVersion,
  SealAuditLog,
  SealCaseInput,
  SealCaseRecord,
  SealLayer,
  SealProfile,
} from '../shared/types.js'
import { HttpError } from './httpError.js'
import { readPdfPageCount } from './sealPdf.js'

export interface Repository {
  close(): void
  checkHealth(): void
  provisionPlatformUserProfile(authUserId: string, input: ProvisionPlatformUserProfileInput): SealProfile
  getProfileByAuthUserId(authUserId: string): SealProfile | null
  createCase(input: SealCaseInput, actor: SealActor): SealCaseRecord
  updateCaseInfo(caseId: string, input: SealCaseInput, actor: SealActor): SealCaseRecord
  deleteCase(caseId: string, actor: SealActor): { deletedCaseId: string }
  listCases(input?: { query?: string; status?: string }, actor?: SealActor): SealCaseRecord[]
  getCase(caseId: string): SealCaseRecord | null
  requireCaseForActor(caseId: string, actor: SealActor, action: SealCaseAction): SealCaseRecord
  setApprovalProof(caseId: string, file: StoredFileInput, actor: SealActor): SealCaseRecord
  clearApprovalProof(caseId: string, actor: SealActor): SealCaseRecord
  setSourceFile(caseId: string, file: StoredFileInput, normalizedPdfPath: string, pageCount: number, actor: SealActor): SealCaseRecord
  clearSourceFile(caseId: string, actor: SealActor): SealCaseRecord
  setLayers(caseId: string, layers: SealLayer[], actor: SealActor): SealCaseRecord
  finalizeCase(caseId: string, archivedPdfPath: string, actor: SealActor): SealCaseRecord
  createAssetFolder(input: CreateAssetFolderInput, actor: SealActor): SealAssetFolder
  listAssetFolders(actor: SealActor): SealAssetFolder[]
  updateAssetFolder(id: string, input: UpdateAssetFolderInput, actor: SealActor): SealAssetFolder
  createAsset(input: CreateAssetInput, actor: SealActor): Promise<SealAssetVersion>
  replaceAssetImage(id: string, input: StoredFileInput, actor: SealActor): Promise<SealAssetVersion>
  listAssets(actor: SealActor): SealAssetVersion[]
  setAssetEnabled(id: string, enabled: boolean, actor: SealActor): SealAssetVersion
  updateAsset(id: string, input: UpdateAssetInput, actor: SealActor): SealAssetVersion
  deleteAsset(id: string, actor: SealActor): DeleteAssetResult
  listAssetVersions(ids: string[]): SealAssetVersion[]
  getAssetImageForActor(id: string, actor: SealActor): SealAssetVersion
  requireLayerAssetsForActor(layers: SealLayer[], actor: SealActor): LayerAssetValidationResult
  listAuditLogs(): SealAuditLog[]
  casePdfBytes(caseId: string, actor: SealActor): Promise<Buffer>
  storagePath(...parts: string[]): string
  writeStoredFile(scope: string, input: StoredFileInput): Promise<string>
}

export interface CreateRepositoryOptions {
  sqlitePath: string
  storageDir: string
}

export interface SealActor {
  authUserId: string
  username: string
  displayName: string
  isPlatformAdmin?: boolean
  roleLabel?: string
}

export type SealCaseAction = 'read' | 'download' | 'edit' | 'delete' | 'finalize'

export interface LayerAssetValidationResult {
  layers: SealLayer[]
  assetVersions: SealAssetVersion[]
}

export interface StoredFileInput {
  buffer: Buffer
  originalName: string
  mimeType: string
}

export interface CreateAssetInput extends StoredFileInput {
  kind: SealAssetKind
  name: string
  folderId?: string
}

export interface CreateAssetFolderInput {
  name?: string
}

export interface UpdateAssetFolderInput {
  name?: string
}

export interface UpdateAssetInput {
  enabled?: boolean
  folderId?: string
  name?: string
}

export interface DeleteAssetResult {
  deletedAssetId: string
  deletedVersionIds: string[]
}

interface CaseRow {
  id: string
  title: string
  seal_reason: string
  status: string
  operator_auth_user_id: string
  operator_username: string
  operator_display_name: string
  approval_proof_path: string
  approval_proof_file_name: string
  source_file_path: string
  source_file_name: string
  normalized_pdf_path: string
  archived_pdf_path: string
  page_count: number
  layers_json: string
  oa_external_ref: string
  analysis_status: string
  summary_json: string
  created_at: string
  updated_at: string
  archived_at: string
}

interface AssetRow {
  id: string
  asset_id: string
  kind: string
  name: string
  folder_id: string
  owner_auth_user_id: string
  image_path: string
  image_hash: string
  width_px: number
  height_px: number
  enabled: number
  created_at: string
}

interface AssetFolderRow {
  id: string
  kind: string
  name: string
  created_at: string
}

interface AuditRow {
  id: string
  case_id: string
  actor_auth_user_id: string
  actor_username: string
  actor_display_name: string
  action: string
  detail_json: string
  created_at: string
}

function nowIso(): string {
  return new Date().toISOString()
}

function createId(prefix: string): string {
  return `${prefix}-${randomUUID()}`
}

function ensureSchema(db: DatabaseSync) {
  db.exec(`
    pragma foreign_keys = on;

    create table if not exists seal_profiles (
      auth_user_id text primary key,
      username text not null,
      display_name text not null,
      status text not null default 'active',
      created_at text not null,
      updated_at text not null
    );

    create table if not exists seal_cases (
      id text primary key,
      title text not null,
      seal_reason text not null,
      status text not null,
      operator_auth_user_id text not null,
      operator_username text not null,
      operator_display_name text not null,
      approval_proof_path text not null default '',
      approval_proof_file_name text not null default '',
      source_file_path text not null default '',
      source_file_name text not null default '',
      normalized_pdf_path text not null default '',
      archived_pdf_path text not null default '',
      page_count integer not null default 0,
      layers_json text not null default '[]',
      oa_external_ref text not null default '',
      analysis_status text not null default 'pending',
      summary_json text not null default '{}',
      created_at text not null,
      updated_at text not null,
      archived_at text not null default ''
    );

    create table if not exists seal_case_grants (
      id text primary key,
      case_id text not null,
      grantee_auth_user_id text not null,
      can_read integer not null default 1,
      can_write integer not null default 0,
      created_at text not null,
      unique(case_id, grantee_auth_user_id)
    );

    create index if not exists seal_case_grants_grantee_case_idx
      on seal_case_grants(grantee_auth_user_id, case_id);

    create virtual table if not exists seal_cases_fts using fts5(
      case_id unindexed,
      title,
      seal_reason,
      operator,
      source_file_name,
      asset_names,
      content
    );

    create table if not exists seal_asset_versions (
      id text primary key,
      asset_id text not null,
      kind text not null,
      name text not null,
      folder_id text not null default '',
      owner_auth_user_id text not null,
      image_path text not null,
      image_hash text not null,
      width_px integer not null,
      height_px integer not null,
      enabled integer not null default 1,
      created_at text not null
    );

    create table if not exists seal_asset_folders (
      id text primary key,
      kind text not null,
      name text not null,
      created_at text not null
    );

    create unique index if not exists seal_asset_folders_kind_name_unique
      on seal_asset_folders(kind, name);

    create table if not exists seal_audit_logs (
      id text primary key,
      case_id text not null default '',
      actor_auth_user_id text not null,
      actor_username text not null,
      actor_display_name text not null,
      action text not null,
      detail_json text not null default '{}',
      created_at text not null
    );
  `)

  ensureColumn(db, 'seal_asset_versions', 'folder_id', `alter table seal_asset_versions add column folder_id text not null default ''`)
}

function ensureColumn(db: DatabaseSync, table: string, column: string, statement: string) {
  const rows = db.prepare(`pragma table_info(${table})`).all() as Array<{ name: string }>
  if (!rows.some((row) => row.name === column)) {
    db.exec(statement)
  }
}

function safeFileName(value: string): string {
  const normalized = value.trim().replace(/[\\/:*?"<>|]+/g, '_')

  return normalized || 'file'
}

function jsonArray(value: string): SealLayer[] {
  try {
    const parsed = JSON.parse(value) as unknown

    return Array.isArray(parsed) ? parsed as SealLayer[] : []
  } catch {
    return []
  }
}

function jsonObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown

    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function mapCase(row: CaseRow): SealCaseRecord {
  return {
    id: row.id,
    title: row.title,
    sealReason: row.seal_reason,
    status: row.status === 'archived' ? 'archived' : row.status === 'ready' ? 'ready' : 'draft',
    operatorAuthUserId: row.operator_auth_user_id,
    operatorUsername: row.operator_username,
    operatorDisplayName: row.operator_display_name,
    approvalProofPath: row.approval_proof_path,
    approvalProofFileName: row.approval_proof_file_name,
    sourceFilePath: row.source_file_path,
    sourceFileName: row.source_file_name,
    normalizedPdfPath: row.normalized_pdf_path,
    archivedPdfPath: row.archived_pdf_path,
    pageCount: row.page_count,
    layers: jsonArray(row.layers_json),
    oaExternalRef: row.oa_external_ref,
    analysisStatus: row.analysis_status,
    summaryJson: jsonObject(row.summary_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
  }
}

function mapAsset(row: AssetRow): SealAssetVersion {
  return {
    id: row.id,
    assetId: row.asset_id,
    kind: row.kind === 'signature' ? 'signature' : 'stamp',
    name: row.name,
    folderId: row.folder_id,
    ownerAuthUserId: row.owner_auth_user_id,
    imagePath: row.image_path,
    imageHash: row.image_hash,
    widthPx: row.width_px,
    heightPx: row.height_px,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
  }
}

function mapAssetFolder(row: AssetFolderRow): SealAssetFolder {
  return {
    id: row.id,
    kind: 'stamp',
    name: row.name,
    createdAt: row.created_at,
  }
}

function mapAudit(row: AuditRow): SealAuditLog {
  return {
    id: row.id,
    caseId: row.case_id,
    actorAuthUserId: row.actor_auth_user_id,
    actorUsername: row.actor_username,
    actorDisplayName: row.actor_display_name,
    action: row.action,
    detail: jsonObject(row.detail_json),
    createdAt: row.created_at,
  }
}

function assertDraft(record: SealCaseRecord) {
  if (record.status === 'archived') {
    throw new HttpError(409, '正式归档后不能修改')
  }
}

function normalizeCaseInput(input: SealCaseInput) {
  const title = input.title?.trim()
  const sealReason = input.sealReason?.trim()

  if (!title) {
    throw new HttpError(400, '用印标题不能为空')
  }

  if (!sealReason) {
    throw new HttpError(400, '用印事由不能为空')
  }

  return { title, sealReason, oaExternalRef: input.oaExternalRef?.trim() ?? '' }
}

function assertCanMaintainAsset(asset: SealAssetVersion, actor: SealActor) {
  if (asset.kind === 'stamp' && !actor.isPlatformAdmin) {
    throw new HttpError(403, '仅管理员可维护公共印章')
  }
  if (asset.kind === 'signature' && asset.ownerAuthUserId !== actor.authUserId) {
    throw new HttpError(403, '无权维护其他用户的签名')
  }
}

function assertCanMaintainAssetFolder(actor: SealActor) {
  if (!actor.isPlatformAdmin) {
    throw new HttpError(403, '仅管理员可维护印章文件夹')
  }
}

function normalizeAssetFolderName(value: unknown) {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name) {
    throw new HttpError(400, '文件夹名称不能为空')
  }

  return name.slice(0, 80)
}

function assertSupportedAssetImage(input: StoredFileInput) {
  const extension = extname(input.originalName).toLowerCase()
  const mimeType = input.mimeType.toLowerCase()
  const isSupportedMime = mimeType === 'image/png' || mimeType === 'image/jpeg'
  const isSupportedExtension = extension === '.png' || extension === '.jpg' || extension === '.jpeg'

  if (!isSupportedMime && !isSupportedExtension) {
    throw new HttpError(400, '素材图片仅支持 PNG 或 JPEG')
  }
}

async function normalizeAssetImage(input: StoredFileInput) {
  assertSupportedAssetImage(input)

  const png = await sharp(input.buffer).rotate().png().toBuffer()
  const metadata = await sharp(png).metadata()

  return {
    imageHash: createHash('sha256').update(png).digest('hex'),
    png,
    widthPx: metadata.width ?? 0,
    heightPx: metadata.height ?? 0,
  }
}

function usedAssetDetails(layers: SealLayer[]) {
  return layers
    .filter((layer) => layer.assetVersionId)
    .map((layer) => ({
      assetId: layer.assetId ?? '',
      assetName: layer.assetName ?? '',
      assetVersionId: layer.assetVersionId ?? '',
      pageIndex: layer.pageIndex,
      placement: layer.placement ?? 'normal',
      type: layer.type,
    }))
}

function indexCase(db: DatabaseSync, record: SealCaseRecord) {
  const assetNames = record.layers
    .map((layer) => layer.assetName ?? '')
    .filter(Boolean)
    .join(' ')
  db.prepare('delete from seal_cases_fts where case_id = ?').run(record.id)
  db.prepare(
    `insert into seal_cases_fts(case_id, title, seal_reason, operator, source_file_name, asset_names, content)
     values(?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    record.id,
    record.title,
    record.sealReason,
    `${record.operatorUsername} ${record.operatorDisplayName}`,
    record.sourceFileName,
    assetNames,
    '',
  )
}

export function createRepository({ sqlitePath, storageDir }: CreateRepositoryOptions): Repository {
  mkdirSync(dirname(sqlitePath), { recursive: true })
  mkdirSync(storageDir, { recursive: true })
  const db = new DatabaseSync(sqlitePath)
  ensureSchema(db)

  function storagePath(...parts: string[]) {
    return join(storageDir, ...parts)
  }

  function getCase(caseId: string): SealCaseRecord | null {
    const row = db.prepare('select * from seal_cases where id = ?').get(caseId) as CaseRow | undefined

    return row ? mapCase(row) : null
  }

  function requireCase(caseId: string) {
    const record = getCase(caseId)

    if (!record) {
      throw new HttpError(404, '用印记录不存在')
    }

    return record
  }

  function caseGrantAllowsAction(action: SealCaseAction) {
    return action === 'read' || action === 'download'
      ? '(can_read = 1 or can_write = 1)'
      : 'can_write = 1'
  }

  function hasExplicitCaseGrant(caseId: string, actor: SealActor, action: SealCaseAction) {
    const row = db
      .prepare(
        `select 1
         from seal_case_grants
         where case_id = ?
           and grantee_auth_user_id = ?
           and ${caseGrantAllowsAction(action)}
         limit 1`,
      )
      .get(caseId, actor.authUserId)

    return Boolean(row)
  }

  function canAccessCase(record: SealCaseRecord, actor: SealActor, action: SealCaseAction) {
    return actor.isPlatformAdmin === true ||
      record.operatorAuthUserId === actor.authUserId ||
      hasExplicitCaseGrant(record.id, actor, action)
  }

  function requireCaseForActor(caseId: string, actor: SealActor, action: SealCaseAction) {
    const record = requireCase(caseId)

    if (!canAccessCase(record, actor, action)) {
      throw new HttpError(403, '无权访问该用印记录')
    }

    return record
  }

  function caseListAccessSql(tableName: string, actor?: SealActor) {
    if (!actor || actor.isPlatformAdmin) {
      return { params: [] as string[], sql: '' }
    }

    return {
      params: [actor.authUserId, actor.authUserId],
      sql: `and (
        ${tableName}.operator_auth_user_id = ?
        or exists (
          select 1
          from seal_case_grants
          where seal_case_grants.case_id = ${tableName}.id
            and seal_case_grants.grantee_auth_user_id = ?
            and (seal_case_grants.can_read = 1 or seal_case_grants.can_write = 1)
        )
      )`,
    }
  }

  function recordAuditLog(caseId: string, actor: SealActor, action: string, detail: Record<string, unknown> = {}) {
    db.prepare(
      `insert into seal_audit_logs(
         id, case_id, actor_auth_user_id, actor_username, actor_display_name, action, detail_json, created_at
       ) values(?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      createId('audit'),
      caseId,
      actor.authUserId,
      actor.username,
      actor.displayName.trim() || actor.username,
      action,
      JSON.stringify(detail),
      nowIso(),
    )
  }

  function updateCaseStatus(record: SealCaseRecord) {
    const nextStatus = record.sourceFilePath && record.approvalProofPath ? 'ready' : 'draft'
    db.prepare('update seal_cases set status = ?, updated_at = ? where id = ?').run(nextStatus, nowIso(), record.id)

    return requireCase(record.id)
  }

  function removeStoredPath(path: string) {
    if (!path || !path.startsWith(storageDir)) {
      return
    }

    rmSync(path, { force: true })
  }

  function getAssetFolder(folderId: string): SealAssetFolder | null {
    const id = folderId.trim()
    if (!id) return null
    const row = db.prepare('select * from seal_asset_folders where id = ?').get(id) as AssetFolderRow | undefined

    return row ? mapAssetFolder(row) : null
  }

  function normalizedAssetFolderId(kind: SealAssetKind, folderId: string | undefined) {
    if (kind !== 'stamp') return ''

    const id = folderId?.trim() ?? ''
    if (!id) return ''
    const folder = getAssetFolder(id)
    if (!folder) {
      throw new HttpError(400, '印章文件夹不存在')
    }

    return folder.id
  }

  function requireAssetFolder(folderId: string) {
    const folder = getAssetFolder(folderId)
    if (!folder) {
      throw new HttpError(404, '印章文件夹不存在')
    }

    return folder
  }

  function getAssetVersion(id: string): SealAssetVersion | null {
    const assetId = id.trim()
    if (!assetId) return null
    const row = db.prepare('select * from seal_asset_versions where id = ?').get(assetId) as AssetRow | undefined

    return row ? mapAsset(row) : null
  }

  function assertCanReadAssetImage(asset: SealAssetVersion, actor: SealActor) {
    if (asset.kind === 'signature' && asset.ownerAuthUserId !== actor.authUserId) {
      throw new HttpError(404, '印章或签名不存在')
    }
  }

  function requireLayerAssetsForActor(layers: SealLayer[], actor: SealActor): LayerAssetValidationResult {
    const assetsById = new Map<string, SealAssetVersion>()
    const assetVersions: SealAssetVersion[] = []
    const normalizedLayers: SealLayer[] = layers.map((layer): SealLayer => {
      if (layer.type === 'date') {
        return {
          id: layer.id,
          type: layer.type,
          placement: layer.placement,
          groupId: layer.groupId,
          pageIndex: layer.pageIndex,
          text: layer.text,
          xRatio: layer.xRatio,
          yRatio: layer.yRatio,
          widthRatio: layer.widthRatio,
          heightRatio: layer.heightRatio,
          rotation: layer.rotation,
          clip: layer.clip,
        }
      }

      const assetVersionId = layer.assetVersionId?.trim() ?? ''
      if (!assetVersionId) {
        throw new HttpError(400, '请先选择印章或签名')
      }

      let asset = assetsById.get(assetVersionId)
      if (!asset) {
        const existing = getAssetVersion(assetVersionId)
        if (!existing) {
          throw new HttpError(400, '图层引用的印章或签名不存在')
        }
        asset = existing
        assetsById.set(asset.id, asset)
        assetVersions.push(asset)
      }

      if (!asset.enabled) {
        throw new HttpError(400, '图层引用的印章或签名已停用')
      }
      if (asset.kind !== layer.type) {
        throw new HttpError(400, '图层类型与素材类型不匹配')
      }
      if (asset.kind === 'signature' && asset.ownerAuthUserId !== actor.authUserId) {
        throw new HttpError(403, '无权使用其他用户的签名')
      }

      return {
        ...layer,
        assetId: asset.assetId,
        assetName: asset.name,
        assetVersionId: asset.id,
      }
    })

    return { assetVersions, layers: normalizedLayers }
  }

  return {
    close() {
      db.close()
    },
    checkHealth() {
      db.prepare('select 1').get()
    },
    provisionPlatformUserProfile(authUserId, input) {
      const normalizedAuthUserId = authUserId.trim()
      const username = input.username.trim()
      const displayName = input.displayName.trim() || username
      const timestamp = nowIso()

      if (!normalizedAuthUserId || !username) {
        throw new HttpError(400, 'Seal profile 初始化参数无效')
      }

      db.prepare(
        `insert into seal_profiles(auth_user_id, username, display_name, status, created_at, updated_at)
         values(?, ?, ?, 'active', ?, ?)
         on conflict(auth_user_id) do update set
           username = excluded.username,
           display_name = excluded.display_name,
           updated_at = excluded.updated_at`,
      ).run(normalizedAuthUserId, username, displayName, timestamp, timestamp)

      const profile = this.getProfileByAuthUserId(normalizedAuthUserId)
      if (!profile) {
        throw new HttpError(500, 'Seal profile 初始化失败')
      }

      return profile
    },
    getProfileByAuthUserId(authUserId) {
      const row = db
        .prepare(
          `select auth_user_id as authUserId, username, display_name as displayName, status, created_at as createdAt, updated_at as updatedAt
           from seal_profiles
           where auth_user_id = ?`,
        )
        .get(authUserId.trim()) as SealProfile | undefined

      if (!row) {
        return null
      }

      return {
        ...row,
        status: row.status === 'inactive' ? 'inactive' : 'active',
      }
    },
    createCase(input, actor) {
      const normalized = normalizeCaseInput(input)
      const timestamp = nowIso()
      const id = createId('seal-case')

      db.prepare(
        `insert into seal_cases(
           id, title, seal_reason, status, operator_auth_user_id, operator_username, operator_display_name,
           oa_external_ref, created_at, updated_at
         ) values(?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        normalized.title,
        normalized.sealReason,
        actor.authUserId,
        actor.username,
        actor.displayName.trim() || actor.username,
        normalized.oaExternalRef,
        timestamp,
        timestamp,
      )

      const record = requireCase(id)
      indexCase(db, record)
      recordAuditLog(id, actor, 'case_created', { title: record.title })

      return record
    },
    updateCaseInfo(caseId, input, actor) {
      const record = requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      const normalized = normalizeCaseInput(input)
      db.prepare(
        `update seal_cases
         set title = ?,
             seal_reason = ?,
             oa_external_ref = ?,
             updated_at = ?
         where id = ?`,
      ).run(normalized.title, normalized.sealReason, normalized.oaExternalRef, nowIso(), record.id)

      const updated = requireCase(record.id)
      indexCase(db, updated)
      recordAuditLog(record.id, actor, 'case_info_updated', { title: updated.title })

      return updated
    },
    deleteCase(caseId, actor) {
      const record = requireCaseForActor(caseId, actor, 'delete')
      if (record.status === 'archived') {
        throw new HttpError(409, '正式归档记录不能删除')
      }

      removeStoredPath(record.approvalProofPath)
      removeStoredPath(record.sourceFilePath)
      removeStoredPath(record.normalizedPdfPath)
      removeStoredPath(record.archivedPdfPath)
      db.prepare('delete from seal_cases_fts where case_id = ?').run(record.id)
      db.prepare('delete from seal_cases where id = ?').run(record.id)
      recordAuditLog(record.id, actor, 'case_deleted', {
        sourceFileName: record.sourceFileName,
        status: record.status,
        title: record.title,
      })

      return { deletedCaseId: record.id }
    },
    listCases(input = {}, actor) {
      const status = input.status?.trim()
      const query = input.query?.trim()
      const access = caseListAccessSql('seal_cases', actor)
      if (query) {
        const rows = db
          .prepare(
            `select seal_cases.*
             from seal_cases_fts
             join seal_cases on seal_cases.id = seal_cases_fts.case_id
             where seal_cases_fts match ?
               and (? = '' or seal_cases.status = ?)
               ${access.sql}
             order by seal_cases.updated_at desc`,
          )
          .all(`${query.replaceAll('"', '""')}*`, status ?? '', status ?? '', ...access.params) as unknown as CaseRow[]

        return rows.map(mapCase)
      }

      const rows = db
        .prepare(
          `select *
           from seal_cases
           where (? = '' or status = ?)
           ${access.sql}
           order by updated_at desc`,
        )
        .all(status ?? '', status ?? '', ...access.params) as unknown as CaseRow[]

      return rows.map(mapCase)
    },
    getCase,
    requireCaseForActor,
    async writeStoredFile(scope, input) {
      const id = createId(scope)
      const extension = extname(input.originalName) || ''
      const target = storagePath(scope, `${id}${extension}`)

      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, input.buffer)

      return target
    },
    setApprovalProof(caseId, file, actor) {
      const record = requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      if (!file.mimeType.startsWith('image/')) {
        throw new HttpError(400, 'OA 审批截图必须是图片')
      }

      const path = storagePath('approval', `${record.id}-${safeFileName(file.originalName)}`)
      mkdirSync(dirname(path), { recursive: true })
      if (record.approvalProofPath !== path) {
        removeStoredPath(record.approvalProofPath)
      }
      writeFileSync(path, file.buffer)
      db.prepare(
        `update seal_cases
         set approval_proof_path = ?, approval_proof_file_name = ?, updated_at = ?
         where id = ?`,
      ).run(path, safeFileName(file.originalName), nowIso(), record.id)

      const updated = updateCaseStatus(requireCase(record.id))
      indexCase(db, updated)
      recordAuditLog(record.id, actor, 'approval_proof_uploaded', { fileName: file.originalName })

      return updated
    },
    clearApprovalProof(caseId, actor) {
      const record = requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      removeStoredPath(record.approvalProofPath)
      db.prepare(
        `update seal_cases
         set approval_proof_path = '',
             approval_proof_file_name = '',
             updated_at = ?
         where id = ?`,
      ).run(nowIso(), record.id)

      const updated = updateCaseStatus(requireCase(record.id))
      indexCase(db, updated)
      recordAuditLog(record.id, actor, 'approval_proof_cleared')

      return updated
    },
    setSourceFile(caseId, file, normalizedPdfPath, pageCount, actor) {
      const record = requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      const sourcePath = storagePath('source', `${record.id}-${safeFileName(file.originalName)}`)
      const sourceTempPath = storagePath('source', `.pending-${record.id}-${randomUUID()}${extname(file.originalName) || ''}`)
      const normalizedTargetPath = storagePath('normalized', `${record.id}.pdf`)
      let committedNormalizedPath = ''
      let committedSourcePath = ''

      try {
        mkdirSync(dirname(sourcePath), { recursive: true })
        mkdirSync(dirname(normalizedTargetPath), { recursive: true })
        if (normalizedPdfPath !== normalizedTargetPath) {
          renameSync(normalizedPdfPath, normalizedTargetPath)
          committedNormalizedPath = normalizedTargetPath
        }
        writeFileSync(sourceTempPath, file.buffer)
        renameSync(sourceTempPath, sourcePath)
        committedSourcePath = sourcePath
        db.prepare(
          `update seal_cases
           set source_file_path = ?,
               source_file_name = ?,
               normalized_pdf_path = ?,
               page_count = ?,
               updated_at = ?
           where id = ?`,
        ).run(sourcePath, safeFileName(file.originalName), normalizedTargetPath, Math.max(1, pageCount), nowIso(), record.id)
      } catch (error) {
        removeStoredPath(sourceTempPath)
        if (committedSourcePath && committedSourcePath !== record.sourceFilePath) {
          removeStoredPath(committedSourcePath)
        }
        if (committedNormalizedPath && committedNormalizedPath !== record.normalizedPdfPath) {
          removeStoredPath(committedNormalizedPath)
        }
        throw error
      }

      if (record.sourceFilePath !== sourcePath) {
        removeStoredPath(record.sourceFilePath)
      }
      if (record.normalizedPdfPath && record.normalizedPdfPath !== normalizedTargetPath) {
        removeStoredPath(record.normalizedPdfPath)
      }

      const updated = updateCaseStatus(requireCase(record.id))
      indexCase(db, updated)
      recordAuditLog(record.id, actor, 'source_file_uploaded', { fileName: file.originalName, pageCount })

      return updated
    },
    clearSourceFile(caseId, actor) {
      const record = requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      removeStoredPath(record.sourceFilePath)
      removeStoredPath(record.normalizedPdfPath)
      db.prepare(
        `update seal_cases
         set source_file_path = '',
             source_file_name = '',
             normalized_pdf_path = '',
             page_count = 0,
             layers_json = '[]',
             updated_at = ?
         where id = ?`,
      ).run(nowIso(), record.id)

      const updated = updateCaseStatus(requireCase(record.id))
      indexCase(db, updated)
      recordAuditLog(record.id, actor, 'source_file_cleared')

      return updated
    },
    setLayers(caseId, layers, actor) {
      const record = requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      const validated = requireLayerAssetsForActor(layers, actor)
      db.prepare('update seal_cases set layers_json = ?, updated_at = ? where id = ?').run(
        JSON.stringify(validated.layers),
        nowIso(),
        record.id,
      )
      const updated = requireCase(record.id)
      indexCase(db, updated)
      recordAuditLog(record.id, actor, 'layers_updated', { layerCount: layers.length })

      return updated
    },
    finalizeCase(caseId, archivedPdfPath, actor) {
      const record = requireCaseForActor(caseId, actor, 'finalize')
      assertDraft(record)

      if (!record.approvalProofPath) {
        throw new HttpError(400, '请先上传 OA 审批截图')
      }
      if (!record.normalizedPdfPath) {
        throw new HttpError(400, '请先上传合同文件')
      }
      if (record.layers.length === 0) {
        throw new HttpError(400, '请先放置至少一个印章、签名或日期')
      }
      const validated = requireLayerAssetsForActor(record.layers, actor)

      const timestamp = nowIso()
      db.prepare(
        `update seal_cases
         set archived_pdf_path = ?, status = 'archived', archived_at = ?, updated_at = ?
         where id = ?`,
      ).run(archivedPdfPath, timestamp, timestamp, record.id)

      const updated = requireCase(record.id)
      indexCase(db, updated)
      recordAuditLog(record.id, actor, 'case_finalized', {
        archivedPdfPath,
        usedAssets: usedAssetDetails(validated.layers),
      })

      return updated
    },
    createAssetFolder(input, actor) {
      assertCanMaintainAssetFolder(actor)
      const name = normalizeAssetFolderName(input.name)
      const existing = db.prepare('select * from seal_asset_folders where kind = ? and name = ?').get('stamp', name) as AssetFolderRow | undefined
      if (existing) {
        throw new HttpError(409, '文件夹名称已存在')
      }

      const id = createId('asset-folder')
      const timestamp = nowIso()
      db.prepare(
        `insert into seal_asset_folders(id, kind, name, created_at)
         values(?, 'stamp', ?, ?)`,
      ).run(id, name, timestamp)

      const folder = getAssetFolder(id)
      if (!folder) {
        throw new HttpError(500, '印章文件夹创建失败')
      }
      recordAuditLog('', actor, 'asset_folder_created', { id: folder.id, name: folder.name })

      return folder
    },
    listAssetFolders() {
      const rows = db
        .prepare(
          `select *
           from seal_asset_folders
           where kind = 'stamp'
           order by name asc, created_at asc`,
        )
        .all() as unknown as AssetFolderRow[]

      return rows.map(mapAssetFolder)
    },
    updateAssetFolder(id, input, actor) {
      assertCanMaintainAssetFolder(actor)
      const existing = requireAssetFolder(id)
      const name = normalizeAssetFolderName(input.name)
      const duplicate = db
        .prepare('select * from seal_asset_folders where kind = ? and name = ? and id <> ?')
        .get('stamp', name, existing.id) as AssetFolderRow | undefined
      if (duplicate) {
        throw new HttpError(409, '文件夹名称已存在')
      }

      db.prepare('update seal_asset_folders set name = ? where id = ?').run(name, existing.id)
      const folder = requireAssetFolder(existing.id)
      recordAuditLog('', actor, 'asset_folder_updated', { id: folder.id, name: folder.name, previousName: existing.name })

      return folder
    },
    async createAsset(input, actor) {
      if (input.kind === 'stamp' && !actor.isPlatformAdmin) {
        throw new HttpError(403, '仅管理员可维护公共印章')
      }
      if (input.kind === 'signature' && !input.name.trim()) {
        throw new HttpError(400, '签名名称不能为空')
      }

      const folderId = normalizedAssetFolderId(input.kind, input.folderId)
      const image = await normalizeAssetImage(input)
      const id = createId('asset-version')
      const assetId = createId('asset')
      const path = storagePath('assets', `${id}.png`)
      const timestamp = nowIso()

      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, image.png)
      db.prepare(
        `insert into seal_asset_versions(
           id, asset_id, kind, name, folder_id, owner_auth_user_id, image_path, image_hash, width_px, height_px, enabled, created_at
         ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      ).run(
        id,
        assetId,
        input.kind,
        input.name.trim(),
        folderId,
        input.kind === 'signature' ? actor.authUserId : '',
        path,
        image.imageHash,
        image.widthPx,
        image.heightPx,
        timestamp,
      )

      const asset = this.listAssetVersions([id])[0]
      recordAuditLog('', actor, 'asset_created', { folderId: asset.folderId, kind: asset.kind, name: asset.name })

      return asset
    },
    async replaceAssetImage(id, input, actor) {
      const existing = this.listAssetVersions([id])[0]
      if (!existing) {
        throw new HttpError(404, '印章或签名不存在')
      }
      assertCanMaintainAsset(existing, actor)

      const image = await normalizeAssetImage(input)
      const nextId = createId('asset-version')
      const path = storagePath('assets', `${nextId}.png`)
      const timestamp = nowIso()

      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, image.png)
      db.prepare('update seal_asset_versions set enabled = 0 where id = ?').run(id)
      db.prepare(
        `insert into seal_asset_versions(
           id, asset_id, kind, name, folder_id, owner_auth_user_id, image_path, image_hash, width_px, height_px, enabled, created_at
         ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      ).run(
        nextId,
        existing.assetId,
        existing.kind,
        existing.name,
        existing.folderId,
        existing.ownerAuthUserId,
        path,
        image.imageHash,
        image.widthPx,
        image.heightPx,
        timestamp,
      )

      const asset = this.listAssetVersions([nextId])[0]
      recordAuditLog('', actor, 'asset_image_replaced', {
        assetId: existing.assetId,
        folderId: existing.folderId,
        kind: existing.kind,
        name: existing.name,
        nextVersionId: asset.id,
        previousVersionId: existing.id,
      })

      return asset
    },
    listAssets(actor) {
      const rows = db
        .prepare(
          `select *
           from seal_asset_versions
           where kind = 'stamp'
              or owner_auth_user_id = ?
           order by kind asc, enabled desc, name asc, created_at desc`,
        )
        .all(actor.authUserId) as unknown as AssetRow[]

      return rows.map(mapAsset)
    },
    setAssetEnabled(id, enabled, actor) {
      return this.updateAsset(id, { enabled }, actor)
    },
    updateAsset(id, input, actor) {
      const existing = this.listAssetVersions([id])[0]
      if (!existing) {
        throw new HttpError(404, '印章或签名不存在')
      }
      assertCanMaintainAsset(existing, actor)

      const nextName = input.name === undefined ? existing.name : input.name.trim()
      if (!nextName) {
        throw new HttpError(400, existing.kind === 'stamp' ? '印章名称不能为空' : '签名名称不能为空')
      }
      const nextEnabled = input.enabled ?? existing.enabled
      const nextFolderId = input.folderId === undefined ? existing.folderId : normalizedAssetFolderId(existing.kind, input.folderId)

      db.prepare('update seal_asset_versions set name = ?, folder_id = ?, enabled = ? where id = ?').run(
        nextName,
        nextFolderId,
        nextEnabled ? 1 : 0,
        id,
      )
      const updated = this.listAssetVersions([id])[0]
      recordAuditLog('', actor, 'asset_updated', {
        id,
        assetId: updated.assetId,
        enabled: updated.enabled,
        folderId: updated.folderId,
        kind: updated.kind,
        name: updated.name,
        previousFolderId: existing.folderId,
        previousName: existing.name,
      })

      return updated
    },
    deleteAsset(id, actor) {
      const existing = this.listAssetVersions([id])[0]
      if (!existing) {
        throw new HttpError(404, '印章或签名不存在')
      }
      assertCanMaintainAsset(existing, actor)

      const rows = db.prepare('select * from seal_asset_versions where asset_id = ?').all(existing.assetId) as unknown as AssetRow[]
      const deletedVersionIds = rows.map((row) => row.id)
      db.prepare('delete from seal_asset_versions where asset_id = ?').run(existing.assetId)
      for (const row of rows) {
        removeStoredPath(row.image_path)
      }

      recordAuditLog('', actor, 'asset_permanently_deleted', {
        assetId: existing.assetId,
        deletedVersionIds,
        folderId: existing.folderId,
        kind: existing.kind,
        name: existing.name,
      })

      return {
        deletedAssetId: existing.assetId,
        deletedVersionIds,
      }
    },
    listAssetVersions(ids) {
      const normalized = ids.map((id) => id.trim()).filter(Boolean)
      if (normalized.length === 0) {
        return []
      }

      const placeholders = normalized.map(() => '?').join(', ')
      const rows = db.prepare(`select * from seal_asset_versions where id in (${placeholders})`).all(...normalized) as unknown as AssetRow[]

      return rows.map(mapAsset)
    },
    getAssetImageForActor(id, actor) {
      const asset = getAssetVersion(id)
      if (!asset) {
        throw new HttpError(404, '印章或签名不存在')
      }
      assertCanReadAssetImage(asset, actor)

      return asset
    },
    requireLayerAssetsForActor,
    listAuditLogs() {
      return (db.prepare('select * from seal_audit_logs order by created_at asc, id asc').all() as unknown as AuditRow[]).map(mapAudit)
    },
    async casePdfBytes(caseId, actor) {
      const record = requireCaseForActor(caseId, actor, 'download')
      if (!record.normalizedPdfPath) {
        throw new HttpError(404, '合同 PDF 不存在')
      }

      return readFile(record.normalizedPdfPath)
    },
    storagePath,
  }
}

export async function saveNormalizedPdf({
  repository,
  caseId,
  pdfBytes,
}: {
  repository: Repository
  caseId: string
  pdfBytes: Buffer
}): Promise<{ pageCount: number; path: string }> {
  const pageCount = await readPdfPageCount(pdfBytes)
  const path = repository.storagePath('normalized', `.pending-${caseId}-${randomUUID()}.pdf`)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, pdfBytes)

  return { pageCount, path }
}

export async function copyArchivedPdf(repository: Repository, caseId: string, sourcePath: string): Promise<string> {
  const target = repository.storagePath('archive', `${caseId}.pdf`)
  await mkdir(dirname(target), { recursive: true })
  await copyFile(sourcePath, target)

  return target
}

export async function moveArchivedPdf(repository: Repository, caseId: string, tempPath: string): Promise<string> {
  const target = repository.storagePath('archive', `${caseId}.pdf`)
  await mkdir(dirname(target), { recursive: true })
  await rename(tempPath, target)

  return target
}
