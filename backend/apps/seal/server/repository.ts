import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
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
  FeishuBatchFinalizeFile,
  FeishuBatchWorkbench,
  SealLayer,
  SealProfile,
} from '../shared/types.js'
import { HttpError } from './httpError.js'
import {
  SEAL_PERMISSION_CATALOG,
  SEAL_ROLE_CATALOG,
  effectivePermissionsForRole,
  normalizePermissionOverrides,
  permissionLabel,
  roleFromDatabase,
  type SealPermissionKey,
  type SealPermissionOverride,
  type SealRole,
} from './permissions.js'
import { readPdfPageCount } from './sealPdf.js'

export interface Repository {
  close(): void
  checkHealth(): void
  provisionPlatformUserProfile(authUserId: string, input: ProvisionPlatformUserProfileInput): SealProfile
  getProfileByAuthUserId(authUserId: string): SealProfile | null
  listProfiles(): SealProfile[]
  getPermissionState(authUserId: string, input?: GetPermissionStateInput): SealPermissionState
  setSealRole(authUserId: string, input: SetSealRoleInput): SealPermissionState
  setProfileStatus(authUserId: string, input: SetProfileStatusInput): SealPermissionState
  setPermissionOverrides(authUserId: string, input: SetPermissionOverridesInput): SealPermissionState
  hasPermission(actor: SealActor, key: SealPermissionKey): boolean
  requirePermission(actor: SealActor, key: SealPermissionKey): void
  requireAnyPermission(actor: SealActor, keys: SealPermissionKey[]): void
  createCase(input: SealCaseInput, actor: SealActor): SealCaseRecord
  updateCaseInfo(caseId: string, input: SealCaseInput, actor: SealActor): SealCaseRecord
  transferInboxCase(caseId: string, targetAuthUserId: string, actor: SealActor): SealCaseRecord
  closeInboxCase(caseId: string, actor: SealActor): SealCaseRecord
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
  getFeishuBatchWorkbench(batchId: string, actor: SealActor, action?: SealCaseAction): FeishuBatchWorkbench
  completeFeishuBatchItem(batchId: string, caseId: string, expectedLayersRevision: number, actor: SealActor): FeishuBatchWorkbench
  claimFeishuBatchForFinalization(batchId: string, actor: SealActor): { attemptId: string; cases: Array<{ record: SealCaseRecord; attachmentIndex: number }> }
  finalizeFeishuBatch(batchId: string, attemptId: string, files: Array<{ caseId: string; path: string; attachmentIndex: number }>, actor: SealActor): { batch: FeishuBatchWorkbench; files: FeishuBatchFinalizeFile[] }
  releaseFeishuBatchFinalization(batchId: string, attemptId: string): void
  createAssetFolder(input: CreateAssetFolderInput, actor: SealActor): SealAssetFolder
  listAssetFolders(actor: SealActor): SealAssetFolder[]
  updateAssetFolder(id: string, input: UpdateAssetFolderInput, actor: SealActor): SealAssetFolder
  createAsset(input: CreateAssetInput, actor: SealActor): Promise<SealAssetVersion>
  replaceAssetImage(id: string, input: StoredFileInput, actor: SealActor): Promise<SealAssetVersion>
  restoreAssetCrop(id: string, actor: SealActor): Promise<SealAssetVersion>
  updateAssetImageSettings(id: string, input: UpdateAssetImageSettingsInput, actor: SealActor): Promise<SealAssetVersion>
  listAssets(actor: SealActor): SealAssetVersion[]
  setAssetEnabled(id: string, enabled: boolean, actor: SealActor): SealAssetVersion
  updateAsset(id: string, input: UpdateAssetInput, actor: SealActor): SealAssetVersion
  deleteAsset(id: string, actor: SealActor): DeleteAssetResult
  listAssetVersions(ids: string[]): SealAssetVersion[]
  getAssetImageForActor(id: string, actor: SealActor): SealAssetVersion
  requireLayerAssetsForActor(layers: SealLayer[], actor: SealActor, caseId?: string): LayerAssetValidationResult
  listAuditLogs(): SealAuditLog[]
  casePdfBytes(caseId: string, actor: SealActor): Promise<Buffer>
  storagePath(...parts: string[]): string
  writeStoredFile(scope: string, input: StoredFileInput): Promise<string>
}

export interface CreateRepositoryOptions {
  sqlitePath: string
  storageDir: string
  batchFinalizationFileOperations?: {
    removeDirectory?(path: string): void
  }
}

export interface SealActor {
  authUserId: string
  username: string
  displayName: string
  role?: SealRole
  effectivePermissionKeys?: SealPermissionKey[]
  isPlatformAdmin?: boolean
  roleLabel?: string
}

export interface PermissionAuditActor {
  authUserId: string
  username?: string
  displayName?: string
}

export interface GetPermissionStateInput {
  isPlatformAdmin?: boolean
}

export interface SetSealRoleInput extends GetPermissionStateInput {
  role: SealRole
  actor: PermissionAuditActor
}

export interface SetProfileStatusInput extends GetPermissionStateInput {
  status: SealProfile['status']
  actor: PermissionAuditActor
}

export interface SetPermissionOverridesInput extends GetPermissionStateInput {
  overrides: SealPermissionOverride[]
  actor: PermissionAuditActor
}

export interface SealPermissionState {
  profile: SealProfile
  permissionCatalog: typeof SEAL_PERMISSION_CATALOG
  roles: Array<{
    role: SealRole
    label: string
    defaultPermissions: SealPermissionKey[]
  }>
  role: SealRole
  overrides: SealPermissionOverride[]
  effectivePermissions: SealPermissionKey[]
  locked: boolean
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
  defaultRotation?: number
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

export interface AssetImageCropInput {
  xRatio: number
  yRatio: number
  widthRatio: number
  heightRatio: number
}

export interface UpdateAssetImageSettingsInput {
  crop?: AssetImageCropInput
  defaultRotation?: number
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
  preview_pdf_path: string
  archived_pdf_path: string
  page_count: number
  layers_json: string
  oa_external_ref: string
  analysis_status: string
  summary_json: string
  created_at: string
  updated_at: string
  archived_at: string
  source: string
  company_name: string
  company_folder_id: string
  feishu_connection_id: string
  feishu_instance_code: string
  feishu_batch_id: string
  allowed_stamp_asset_ids_json: string
  layers_revision: number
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
  image_size_bytes: number
  width_px: number
  height_px: number
  default_rotation: number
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

interface PermissionOverrideRow {
  permission_key: string
  effect: string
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
      role text not null default 'operator',
      status text not null default 'active',
      created_at text not null,
      updated_at text not null
    );

    create table if not exists seal_permission_overrides (
      auth_user_id text not null,
      permission_key text not null,
      effect text not null,
      created_at text not null,
      updated_at text not null,
      primary key(auth_user_id, permission_key)
    );

    create index if not exists seal_permission_overrides_permission_key_idx
      on seal_permission_overrides(permission_key);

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
      image_size_bytes integer not null default 0,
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

    create table if not exists seal_feishu_identity_links (
      id text primary key,
      connection_id text not null,
      feishu_user_id text not null,
      feishu_user_name text not null default '',
      auth_user_id text not null,
      created_at text not null,
      updated_at text not null,
      unique(connection_id, feishu_user_id),
      unique(connection_id, auth_user_id)
    );

    create index if not exists seal_feishu_identity_links_auth_user_idx
      on seal_feishu_identity_links(auth_user_id, connection_id);

    create table if not exists seal_feishu_binding_preferences (
      connection_id text not null,
      auth_user_id text not null,
      choice text not null check(choice in ('skipped')),
      updated_at text not null,
      primary key(connection_id, auth_user_id)
    );

    create index if not exists seal_feishu_binding_preferences_auth_user_idx
      on seal_feishu_binding_preferences(auth_user_id, connection_id);

    create table if not exists seal_feishu_connections (
      id text primary key,
      name text not null,
      app_id text not null,
      app_secret_ciphertext text not null,
      verification_token_ciphertext text not null,
      tenant_key text not null default '',
      approval_code text not null,
      oauth_redirect_url text not null,
      enabled integer not null default 1,
      updated_by_auth_user_id text not null,
      created_at text not null,
      updated_at text not null
    );

    create table if not exists seal_feishu_connection_drafts (
      auth_user_id text primary key,
      connection_id text not null default '',
      name text not null default '',
      app_id text not null default '',
      app_secret_ciphertext text not null default '',
      verification_token_ciphertext text not null default '',
      tenant_key text not null default '',
      approval_code text not null default '',
      oauth_redirect_url text not null default '',
      enabled integer not null default 1,
      updated_at text not null
    );

    create table if not exists seal_feishu_connection_mappings (
      connection_id text primary key,
      fields_json text not null,
      company_options_json text not null,
      stamp_mappings_json text not null,
      updated_by_auth_user_id text not null,
      updated_at text not null
    );

    create table if not exists seal_feishu_approval_batches (
      id text primary key,
      connection_id text not null,
      approval_code text not null,
      instance_code text not null,
      applicant_feishu_user_id text not null,
      operator_auth_user_id text not null,
      company_name text not null,
      seal_reason text not null,
      status text not null,
      error_message text not null default '',
      created_at text not null,
      updated_at text not null,
      unique(connection_id, instance_code)
    );

    create table if not exists seal_feishu_batch_items (
      batch_id text not null,
      case_id text not null,
      attachment_index integer not null,
      completion_status text not null default 'pending',
      completed_layers_revision integer not null default 0,
      completed_at text not null default '',
      archived_at text not null default '',
      primary key(batch_id, case_id),
      unique(batch_id, attachment_index)
    );

    create index if not exists seal_feishu_batch_items_order_idx
      on seal_feishu_batch_items(batch_id, attachment_index);

    create table if not exists seal_feishu_events (
      id text primary key,
      connection_id text not null,
      approval_code text not null,
      instance_code text not null,
      applicant_feishu_user_id text not null default '',
      status text not null,
      attempts integer not null default 0,
      error_message text not null default '',
      created_at text not null,
      updated_at text not null,
      unique(connection_id, instance_code)
    );

    create index if not exists seal_feishu_events_retry_idx
      on seal_feishu_events(status, updated_at);

    create table if not exists seal_feishu_import_failure_acknowledgements (
      batch_id text not null,
      auth_user_id text not null,
      acknowledged_at text not null,
      primary key(batch_id, auth_user_id)
    );
  `)

  ensureColumn(db, 'seal_profiles', 'role', `alter table seal_profiles add column role text not null default 'operator'`)
  ensureColumn(db, 'seal_asset_versions', 'folder_id', `alter table seal_asset_versions add column folder_id text not null default ''`)
  ensureColumn(db, 'seal_asset_versions', 'image_size_bytes', `alter table seal_asset_versions add column image_size_bytes integer not null default 0`)
  ensureColumn(db, 'seal_asset_versions', 'default_rotation', `alter table seal_asset_versions add column default_rotation real not null default 0`)
  ensureColumn(db, 'seal_cases', 'source', `alter table seal_cases add column source text not null default 'manual'`)
  ensureColumn(db, 'seal_cases', 'company_name', `alter table seal_cases add column company_name text not null default ''`)
  ensureColumn(db, 'seal_cases', 'company_folder_id', `alter table seal_cases add column company_folder_id text not null default ''`)
  ensureColumn(db, 'seal_cases', 'feishu_connection_id', `alter table seal_cases add column feishu_connection_id text not null default ''`)
  ensureColumn(db, 'seal_cases', 'feishu_instance_code', `alter table seal_cases add column feishu_instance_code text not null default ''`)
  ensureColumn(db, 'seal_cases', 'feishu_batch_id', `alter table seal_cases add column feishu_batch_id text not null default ''`)
  ensureColumn(db, 'seal_cases', 'allowed_stamp_asset_ids_json', `alter table seal_cases add column allowed_stamp_asset_ids_json text not null default '[]'`)
  ensureColumn(db, 'seal_cases', 'preview_pdf_path', `alter table seal_cases add column preview_pdf_path text not null default ''`)
  ensureColumn(db, 'seal_cases', 'layers_revision', `alter table seal_cases add column layers_revision integer not null default 0`)
  ensureColumn(db, 'seal_feishu_approval_batches', 'archive_status', `alter table seal_feishu_approval_batches add column archive_status text not null default 'active'`)
  ensureColumn(db, 'seal_feishu_approval_batches', 'finalization_attempt_id', `alter table seal_feishu_approval_batches add column finalization_attempt_id text not null default ''`)
  ensureColumn(db, 'seal_feishu_approval_batches', 'finalized_at', `alter table seal_feishu_approval_batches add column finalized_at text not null default ''`)

  db.prepare(
    `insert or ignore into seal_feishu_batch_items(batch_id, case_id, attachment_index, completion_status, completed_layers_revision, completed_at, archived_at)
     select c.feishu_batch_id, c.id,
            (select count(*) from seal_cases earlier where earlier.feishu_batch_id = c.feishu_batch_id and earlier.rowid < c.rowid) + 1,
            case when c.status = 'archived' then 'archived' else 'pending' end,
            case when c.status = 'archived' then c.layers_revision else 0 end,
            '', c.archived_at
     from seal_cases c
     where c.source = 'feishu' and c.feishu_batch_id <> ''`,
  ).run()
  db.prepare(
    `update seal_feishu_approval_batches
     set archive_status = 'archived', finalization_attempt_id = '',
         finalized_at = case when finalized_at <> '' then finalized_at else coalesce((select max(c.archived_at) from seal_cases c where c.feishu_batch_id = seal_feishu_approval_batches.id), '') end,
         updated_at = ?
     where archive_status <> 'archived'
       and exists(select 1 from seal_cases c where c.feishu_batch_id = seal_feishu_approval_batches.id)
       and not exists(select 1 from seal_cases c where c.feishu_batch_id = seal_feishu_approval_batches.id and c.status <> 'archived')`,
  ).run(nowIso())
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

function stringArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function mapCase(row: CaseRow): SealCaseRecord {
  return {
    id: row.id,
    title: row.title,
    sealReason: row.seal_reason,
    status: row.status === 'archived' ? 'archived' : row.status === 'closed' ? 'closed' : row.status === 'ready' ? 'ready' : 'draft',
    operatorAuthUserId: row.operator_auth_user_id,
    operatorUsername: row.operator_username,
    operatorDisplayName: row.operator_display_name,
    approvalProofPath: row.approval_proof_path,
    approvalProofFileName: row.approval_proof_file_name,
    sourceFilePath: row.source_file_path,
    sourceFileName: row.source_file_name,
    normalizedPdfPath: row.normalized_pdf_path,
    previewPdfPath: row.preview_pdf_path,
    archivedPdfPath: row.archived_pdf_path,
    pageCount: row.page_count,
    layers: jsonArray(row.layers_json),
    oaExternalRef: row.oa_external_ref,
    analysisStatus: row.analysis_status,
    summaryJson: jsonObject(row.summary_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at,
    source: row.source === 'feishu' ? 'feishu' : 'manual',
    companyName: row.company_name,
    companyFolderId: row.company_folder_id,
    feishuConnectionId: row.feishu_connection_id,
    feishuInstanceCode: row.feishu_instance_code,
    feishuBatchId: row.feishu_batch_id,
    allowedStampAssetIds: stringArray(row.allowed_stamp_asset_ids_json),
    layersRevision: row.layers_revision ?? 0,
  }
}

function mapCases(rows: CaseRow[]): SealCaseRecord[] {
  const records: SealCaseRecord[] = []
  for (const row of rows) {
    records.push(mapCase(row))
  }
  return records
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
    defaultRotation: row.default_rotation,
    canRestoreCrop: false,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
  }
}

function normalizeAssetDefaultRotation(value: unknown, fallback = 0) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < -180 || value > 180) {
    throw new HttpError(400, '默认旋转角度必须在 -180 到 180 度之间')
  }

  return Math.round(value * 10) / 10
}

function normalizeAssetImageCrop(value: AssetImageCropInput) {
  const entries = [value.xRatio, value.yRatio, value.widthRatio, value.heightRatio]
  if (entries.some((entry) => typeof entry !== 'number' || !Number.isFinite(entry))) {
    throw new HttpError(400, '裁剪范围无效')
  }
  if (value.xRatio < 0 || value.yRatio < 0 || value.widthRatio <= 0 || value.heightRatio <= 0) {
    throw new HttpError(400, '裁剪范围无效')
  }
  if (value.xRatio + value.widthRatio > 1.000001 || value.yRatio + value.heightRatio > 1.000001) {
    throw new HttpError(400, '裁剪范围超出图片边界')
  }

  return value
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

function mapProfile(row: Omit<SealProfile, 'role' | 'status'> & { role: string; status: string }): SealProfile {
  return {
    ...row,
    role: roleFromDatabase(row.role),
    status: row.status === 'inactive' ? 'inactive' : 'active',
  }
}

function assertDraft(record: SealCaseRecord) {
  if (record.status === 'archived' || record.status === 'closed') {
    throw new HttpError(409, record.status === 'closed' ? '已关闭的文字记录不能修改' : '正式归档后不能修改')
  }
}

function assertManualCase(record: SealCaseRecord) {
  if (record.source === 'feishu') {
    throw new HttpError(409, '飞书审批导入的用印任务不能修改申请信息或附件')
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

function assertCanMaintainAsset(asset: SealAssetVersion, actor: SealActor, can: (key: SealPermissionKey) => boolean) {
  if (asset.kind === 'stamp' && !can('asset.stamp.manage')) {
    throw new HttpError(403, '仅管理员可维护公共印章')
  }
  if (asset.kind === 'signature' && !can('asset.signature.manage')) {
    throw new HttpError(403, 'Seal 权限不足：个人签名维护')
  }
  if (asset.kind === 'signature' && asset.ownerAuthUserId !== actor.authUserId) {
    throw new HttpError(403, '无权维护其他用户的签名')
  }
}

function assertCanMaintainAssetFolder(can: (key: SealPermissionKey) => boolean) {
  if (!can('asset.folder.manage')) {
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

export function createRepository(options: CreateRepositoryOptions): Repository {
  const { sqlitePath, storageDir } = options
  const removeBatchFinalizationDirectory = options.batchFinalizationFileOperations?.removeDirectory
    ?? ((path: string) => rmSync(path, { recursive: true, force: true }))
  mkdirSync(dirname(sqlitePath), { recursive: true })
  mkdirSync(storageDir, { recursive: true })
  const db = new DatabaseSync(sqlitePath)
  ensureSchema(db)

  function storagePath(...parts: string[]) {
    return join(storageDir, ...parts)
  }

  function getProfileByAuthUserId(authUserId: string): SealProfile | null {
    const row = db
      .prepare(
        `select auth_user_id as authUserId,
                username,
                display_name as displayName,
                role,
                status,
                created_at as createdAt,
                updated_at as updatedAt
           from seal_profiles
           where auth_user_id = ?`,
      )
      .get(authUserId.trim()) as (Omit<SealProfile, 'role' | 'status'> & { role: string; status: string }) | undefined

    return row ? mapProfile(row) : null
  }

  function findProfileByAuthUserId(authUserId: string): SealProfile {
    const profile = getProfileByAuthUserId(authUserId)
    if (!profile) {
      throw new HttpError(404, 'Seal profile 不存在')
    }

    return profile
  }

  function listPermissionOverrides(authUserId: string): SealPermissionOverride[] {
    const rows = db
      .prepare(
        `select permission_key, effect
         from seal_permission_overrides
         where auth_user_id = ?
         order by permission_key asc`,
      )
      .all(authUserId.trim()) as unknown as PermissionOverrideRow[]

    return rows
      .map((row) => {
        try {
          return normalizePermissionOverrides([{ key: row.permission_key, effect: row.effect }])[0]
        } catch {
          return null
        }
      })
      .filter((item): item is SealPermissionOverride => item !== null)
  }

  function permissionState(authUserId: string, input: GetPermissionStateInput = {}): SealPermissionState {
    const profile = findProfileByAuthUserId(authUserId)
    const overrides = listPermissionOverrides(profile.authUserId)
    const locked = input.isPlatformAdmin === true
    const effectiveRole: SealRole = locked ? 'admin' : profile.role
    const roles: SealPermissionState['roles'] = []
    for (const role of SEAL_ROLE_CATALOG) {
      roles.push({
        role: role.role,
        label: role.label,
        defaultPermissions: [...role.defaultPermissions],
      })
    }

    return {
      profile: locked ? { ...profile, role: 'admin', status: 'active' } : profile,
      permissionCatalog: SEAL_PERMISSION_CATALOG,
      roles,
      role: effectiveRole,
      overrides,
      effectivePermissions: effectivePermissionsForRole(effectiveRole, overrides, locked),
      locked,
    }
  }

  function hasPermission(actor: SealActor, key: SealPermissionKey): boolean {
    const profile = getProfileByAuthUserId(actor.authUserId)
    if (profile) {
      if (actor.isPlatformAdmin) {
        return true
      }
      if (profile.status !== 'active') {
        return false
      }
      return effectivePermissionsForRole(profile.role, listPermissionOverrides(profile.authUserId)).includes(key)
    }

    return actor.effectivePermissionKeys?.includes(key) ?? false
  }

  function requirePermission(actor: SealActor, key: SealPermissionKey): void {
    if (!hasPermission(actor, key)) {
      throw new HttpError(403, `Seal 权限不足：${permissionLabel(key)}`)
    }
  }

  function requireAnyPermission(actor: SealActor, keys: SealPermissionKey[]): void {
    if (keys.some((key) => hasPermission(actor, key))) {
      return
    }

    throw new HttpError(403, 'Seal 权限不足：模块入口')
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
    if (record.status === 'archived' || record.status === 'closed') {
      return (action === 'read' || action === 'download') && (
        hasGlobalCaseReadAccess(actor) ||
        record.operatorAuthUserId === actor.authUserId
      )
    }

    return (hasGlobalCaseReadAccess(actor) && (action === 'read' || action === 'download')) ||
      record.operatorAuthUserId === actor.authUserId ||
      hasExplicitCaseGrant(record.id, actor, action)
  }

  function hasGlobalCaseReadAccess(actor: SealActor) {
    return actor.isPlatformAdmin === true || getProfileByAuthUserId(actor.authUserId)?.role === 'admin'
  }

  function requireCaseForActor(caseId: string, actor: SealActor, action: SealCaseAction) {
    const record = requireCase(caseId)

    if (!canAccessCase(record, actor, action)) {
      throw new HttpError(403, '无权访问该用印记录')
    }

    return record
  }

  function recordAuditLog(caseId: string, actor: PermissionAuditActor, action: string, detail: Record<string, unknown> = {}) {
    const actorUsername = actor.username?.trim() ?? ''
    const actorDisplayName = actor.displayName?.trim() || actorUsername || actor.authUserId
    db.prepare(
      `insert into seal_audit_logs(
         id, case_id, actor_auth_user_id, actor_username, actor_display_name, action, detail_json, created_at
       ) values(?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      createId('audit'),
      caseId,
      actor.authUserId,
      actorUsername,
      actorDisplayName,
      action,
      JSON.stringify(detail),
      nowIso(),
    )
  }

  function insertAssetVersion(input: {
    assetId: string
    createdAt: string
    defaultRotation: number
    folderId: string
    id: string
    image: Awaited<ReturnType<typeof normalizeAssetImage>>
    imagePath: string
    kind: SealAssetKind
    name: string
    ownerAuthUserId: string
  }) {
    db.prepare(
      `insert into seal_asset_versions(
         id, asset_id, kind, name, folder_id, owner_auth_user_id, image_path, image_hash, image_size_bytes, width_px, height_px, default_rotation, enabled, created_at
       ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    ).run(
      input.id,
      input.assetId,
      input.kind,
      input.name,
      input.folderId,
      input.ownerAuthUserId,
      input.imagePath,
      input.image.imageHash,
      input.image.imageSizeBytes,
      input.image.widthPx,
      input.image.heightPx,
      input.defaultRotation,
      input.createdAt,
    )
  }

  function disableAssetVersion(id: string) {
    db.prepare('update seal_asset_versions set enabled = 0 where id = ?').run(id)
  }

  function findCropRestoreSource(existing: SealAssetVersion) {
    const rows = db.prepare(
      `select action, detail_json
       from seal_audit_logs
       where action in ('asset_image_cropped', 'asset_default_rotation_updated', 'asset_image_replaced', 'asset_crop_restored')
       order by created_at desc, id desc`,
    ).all() as Array<{ action: string; detail_json: string }>
    const transitions = new Map<string, { action: string; previousVersionId: string }>()

    for (const row of rows) {
      const detail = jsonObject(row.detail_json)
      const assetId = typeof detail.assetId === 'string' ? detail.assetId : ''
      const nextVersionId = typeof detail.nextVersionId === 'string' ? detail.nextVersionId : ''
      const previousVersionId = typeof detail.previousVersionId === 'string' ? detail.previousVersionId : ''
      if (assetId === existing.assetId && nextVersionId && previousVersionId) {
        transitions.set(nextVersionId, { action: row.action, previousVersionId })
      }
    }

    let cursor = existing.id
    for (let step = 0; step < transitions.size; step += 1) {
      const transition = transitions.get(cursor)
      if (!transition) return null
      if (transition.action === 'asset_image_cropped') {
        const source = getAssetVersion(transition.previousVersionId)
        return source?.assetId === existing.assetId ? source : null
      }
      if (transition.action !== 'asset_default_rotation_updated') return null
      cursor = transition.previousVersionId
    }

    return null
  }

  function withCropRestoreStatus(asset: SealAssetVersion) {
    return { ...asset, canRestoreCrop: Boolean(findCropRestoreSource(asset)) }
  }

  function updateCaseStatus(record: SealCaseRecord) {
    const nextStatus = record.source === 'feishu'
      ? record.sourceFilePath ? 'ready' : 'draft'
      : record.sourceFilePath && record.approvalProofPath ? 'ready' : 'draft'
    db.prepare('update seal_cases set status = ?, updated_at = ? where id = ?').run(nextStatus, nowIso(), record.id)

    return requireCase(record.id)
  }

  function removeStoredPath(path: string) {
    if (!path || !path.startsWith(storageDir)) {
      return
    }

    rmSync(path, { force: true })
  }

  function quarantineStoredPaths(paths: string[], caseId: string, committedStatus = '') {
    const quarantineRoot = join(storageDir, '.deletion-quarantine')
    const quarantineDir = join(quarantineRoot, `${caseId}-${randomUUID()}`)
    const moved = Array.from(new Set(paths))
      .filter((source) => source && source.startsWith(storageDir) && existsSync(source))
      .map((source, index) => ({ source, target: join(quarantineDir, String(index)) }))
    if (moved.length === 0) {
      return { purge() {}, restore() {} }
    }
    mkdirSync(quarantineDir, { recursive: true })
    writeFileSync(join(quarantineDir, 'manifest.json'), JSON.stringify({ caseId, committedStatus, moved }))

    try {
      for (const item of moved) renameSync(item.source, item.target)
    } catch (error) {
      for (const item of [...moved].reverse()) if (existsSync(item.target)) renameSync(item.target, item.source)
      rmSync(quarantineDir, { recursive: true, force: true })
      throw error
    }

    return {
      purge() {
        rmSync(quarantineDir, { recursive: true, force: true })
      },
      restore() {
        for (const item of [...moved].reverse()) if (existsSync(item.target)) renameSync(item.target, item.source)
        rmSync(quarantineDir, { recursive: true, force: true })
      },
    }
  }

  function processDeletionQuarantine() {
    const quarantineRoot = join(storageDir, '.deletion-quarantine')
    if (!existsSync(quarantineRoot)) return
    for (const entry of readdirSync(quarantineRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const quarantineDir = join(quarantineRoot, entry.name)
      try {
        const manifest = JSON.parse(readFileSync(join(quarantineDir, 'manifest.json'), 'utf8')) as {
          caseId?: string
          committedStatus?: string
          moved?: Array<{ source?: string; target?: string }>
        }
        const moved = Array.isArray(manifest.moved) ? manifest.moved : []
        if (!manifest.caseId || moved.length === 0) continue
        const record = getCase(manifest.caseId)
        const committed = Boolean(manifest.committedStatus && record?.status === manifest.committedStatus)
        if (record && !committed) {
          for (const item of [...moved].reverse()) {
            if (!item.source?.startsWith(storageDir) || !item.target?.startsWith(quarantineDir) || !existsSync(item.target)) continue
            mkdirSync(dirname(item.source), { recursive: true })
            renameSync(item.target, item.source)
          }
        }
        rmSync(quarantineDir, { recursive: true, force: true })
      } catch {
        // Keep the manifest directory so the next repository startup can retry.
      }
    }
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

  function requireLayerAssetsForActor(layers: SealLayer[], actor: SealActor, caseId?: string): LayerAssetValidationResult {
    const record = caseId ? requireCaseForActor(caseId, actor, 'edit') : null
    const allowedAssetIds = new Set(record?.allowedStampAssetIds ?? [])
    const assetsById = new Map<string, SealAssetVersion>()
    const assetVersions: SealAssetVersion[] = []
    const normalizedLayers: SealLayer[] = layers.map((layer): SealLayer => {
      if (layer.type === 'date') {
        if (record?.source === 'feishu') {
          throw new HttpError(400, '飞书审批任务只能使用流程指定的印章')
        }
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
      if (asset.kind === 'stamp' && !hasPermission(actor, 'asset.stamp.use')) {
        throw new HttpError(403, `Seal 权限不足：${permissionLabel('asset.stamp.use')}`)
      }
      if (asset.kind === 'signature' && !hasPermission(actor, 'asset.signature.use')) {
        throw new HttpError(403, `Seal 权限不足：${permissionLabel('asset.signature.use')}`)
      }
      if (asset.kind === 'signature' && asset.ownerAuthUserId !== actor.authUserId) {
        throw new HttpError(403, '无权使用其他用户的签名')
      }
      if (record?.source === 'feishu' && (asset.kind !== 'stamp' || !allowedAssetIds.has(asset.assetId))) {
        throw new HttpError(403, '只能使用飞书审批流程指定的印章')
      }
      if (record?.source === 'feishu' && asset.folderId !== record.companyFolderId) {
        throw new HttpError(409, '流程指定的印章已不在对应公司文件夹，请联系管理员检查映射')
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

  function recoverInterruptedFeishuBatchFinalizations() {
    const interrupted = db.prepare(
      `select id, finalization_attempt_id from seal_feishu_approval_batches
       where archive_status = 'finalizing' and finalization_attempt_id <> ''`,
    ).all() as unknown as Array<{ id: string; finalization_attempt_id: string }>
    for (const item of interrupted) {
      const pending = storagePath('archive', '.pending', item.id, item.finalization_attempt_id)
      const published = storagePath('archive', 'batches', item.id, item.finalization_attempt_id)
      removeBatchFinalizationDirectory(pending)
      removeBatchFinalizationDirectory(published)
      db.prepare(
        `update seal_feishu_approval_batches
         set archive_status = 'active', finalization_attempt_id = '', updated_at = ?
         where id = ? and archive_status = 'finalizing'`,
      ).run(nowIso(), item.id)
    }
  }

  recoverInterruptedFeishuBatchFinalizations()
  processDeletionQuarantine()

  function batchRows(batchId: string) {
    return db.prepare(
      `select c.*, i.attachment_index, i.completion_status, i.completed_layers_revision, i.completed_at, i.archived_at as item_archived_at,
              b.archive_status, b.finalization_attempt_id, b.finalized_at
       from seal_feishu_approval_batches b
       join seal_feishu_batch_items i on i.batch_id = b.id
       join seal_cases c on c.id = i.case_id
       where b.id = ?
       order by i.attachment_index asc`,
    ).all(batchId) as unknown as Array<CaseRow & { attachment_index: number; completion_status: string; completed_layers_revision: number; completed_at: string; item_archived_at: string; archive_status: string; finalization_attempt_id: string; finalized_at: string }>
  }

  function requireBatchRecords(batchId: string, actor: SealActor, action: SealCaseAction) {
    const rows = batchRows(batchId)
    if (rows.length === 0) throw new HttpError(404, '飞书用印批次不存在')
    const records = rows.map((row) => ({ row, record: mapCase(row) }))
    for (const item of records) {
      const requiredAction = action === 'finalize' && item.record.status === 'archived' ? 'download' : action
      if (!canAccessCase(item.record, actor, requiredAction)) throw new HttpError(403, '无权访问该飞书用印批次')
    }
    return records
  }

  function workbenchFromRecords(batchId: string, records: ReturnType<typeof requireBatchRecords>, actor: SealActor): FeishuBatchWorkbench {
    const archiveStatus = records[0]?.row.archive_status === 'archived' ? 'archived' : records[0]?.row.archive_status === 'finalizing' ? 'finalizing' : 'active'
    const attachments: FeishuBatchWorkbench['attachments'] = records.map(({ row, record }) => ({
      case: record,
      attachmentIndex: row.attachment_index,
      completionStatus: (record.status === 'archived' || row.completion_status === 'archived' ? 'archived' : row.completion_status === 'completed' ? 'completed' : 'pending') as 'pending' | 'completed' | 'archived',
      completedAt: row.completed_at,
      completedLayersRevision: row.completed_layers_revision,
    }))
    const completedCount = attachments.filter((item) => item.completionStatus !== 'pending').length
    const allCompleted = attachments.length > 0 && completedCount === attachments.length
    const canFinalize = archiveStatus === 'active' && allCompleted && records.every(({ record }) => (
      record.status === 'archived' ? canAccessCase(record, actor, 'download') : canAccessCase(record, actor, 'finalize')
    ))
    return { batchId, archiveStatus, totalCount: attachments.length, completedCount, allCompleted, canFinalize, attachments }
  }

  function assertBatchFinalizable(records: ReturnType<typeof requireBatchRecords>, actor: SealActor) {
    for (const { row, record } of records) {
      if (record.status === 'archived') continue
      assertDraft(record)
      if (row.completion_status !== 'completed' || row.completed_layers_revision !== record.layersRevision) {
        throw new HttpError(409, '请先完成全部附件后再批量归档')
      }
      if (!record.normalizedPdfPath || record.layers.length === 0) {
        throw new HttpError(409, '请先完成全部附件后再批量归档')
      }
      requireLayerAssetsForActor(record.layers, actor, record.id)
    }
    if (!records.some(({ record }) => record.status !== 'archived')) {
      throw new HttpError(409, '飞书批次没有可归档附件')
    }
  }

  const repositoryApi: Repository = {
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
    getProfileByAuthUserId,
    listProfiles() {
      const rows = db.prepare(
        `select auth_user_id as authUserId,
                username,
                display_name as displayName,
                role,
                status,
                created_at as createdAt,
                updated_at as updatedAt
           from seal_profiles
           order by status asc, display_name asc, username asc`,
      ).all() as unknown as Array<Omit<SealProfile, 'role' | 'status'> & { role: string; status: string }>
      const profiles: SealProfile[] = []
      for (const row of rows) profiles.push(mapProfile(row))
      return profiles
    },
    getPermissionState: permissionState,
    setSealRole(authUserId, input) {
      if (input.isPlatformAdmin) {
        throw new HttpError(409, '平台管理员在 Seal 中始终是管理员')
      }
      const profile = findProfileByAuthUserId(authUserId)
      const timestamp = nowIso()
      db.prepare('update seal_profiles set role = ?, updated_at = ? where auth_user_id = ?').run(
        input.role,
        timestamp,
        profile.authUserId,
      )
      recordAuditLog('', input.actor, 'platform_role_updated', {
        targetAuthUserId: profile.authUserId,
        previousRole: profile.role,
        nextRole: input.role,
      })

      return permissionState(profile.authUserId)
    },
    setProfileStatus(authUserId, input) {
      if (input.isPlatformAdmin) {
        throw new HttpError(409, '平台管理员在 Seal 中始终启用')
      }
      const profile = findProfileByAuthUserId(authUserId)
      const timestamp = nowIso()

      db.exec('begin')
      try {
        db.prepare('update seal_profiles set status = ?, updated_at = ? where auth_user_id = ?').run(
          input.status,
          timestamp,
          profile.authUserId,
        )
        recordAuditLog('', input.actor, 'platform_profile_status_updated', {
          targetAuthUserId: profile.authUserId,
          previousStatus: profile.status,
          nextStatus: input.status,
        })
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }

      return permissionState(profile.authUserId)
    },
    setPermissionOverrides(authUserId, input) {
      if (input.isPlatformAdmin) {
        throw new HttpError(409, '平台管理员始终拥有 Seal 全部权限')
      }
      const profile = findProfileByAuthUserId(authUserId)
      const nextOverrides = normalizePermissionOverrides(input.overrides)
      const previousOverrides = listPermissionOverrides(profile.authUserId)
      const timestamp = nowIso()

      db.exec('begin')
      try {
        db.prepare('delete from seal_permission_overrides where auth_user_id = ?').run(profile.authUserId)
        const insert = db.prepare(
          `insert into seal_permission_overrides(auth_user_id, permission_key, effect, created_at, updated_at)
           values(?, ?, ?, ?, ?)`,
        )
        for (const override of nextOverrides) {
          insert.run(profile.authUserId, override.key, override.effect, timestamp, timestamp)
        }
        db.prepare('update seal_profiles set updated_at = ? where auth_user_id = ?').run(timestamp, profile.authUserId)
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }

      recordAuditLog('', input.actor, 'platform_permission_overrides_updated', {
        targetAuthUserId: profile.authUserId,
        previousOverrides,
        nextOverrides,
      })

      return permissionState(profile.authUserId)
    },
    hasPermission,
    requirePermission,
    requireAnyPermission,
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
      assertManualCase(record)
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
    transferInboxCase(caseId, targetAuthUserId, actor) {
      const record = requireCase(caseId)
      const isAdmin = hasGlobalCaseReadAccess(actor)
      const canTransfer = record.operatorAuthUserId === actor.authUserId || isAdmin
      if (!canTransfer) {
        throw new HttpError(403, '只有待办当前负责人或 Seal 管理员可以转交')
      }
      if (record.source !== 'feishu' || record.status === 'archived' || record.status === 'closed') {
        throw new HttpError(409, '只有收件箱内未归档的飞书待办可以转交')
      }
      const timestamp = nowIso()
      db.exec('begin immediate')
      try {
        const current = requireCase(record.id)
        const canStillTransfer = current.operatorAuthUserId === actor.authUserId || isAdmin
        if (!canStillTransfer) {
          throw new HttpError(409, '待办负责人已变更，请刷新收件箱后重试')
        }
        if (current.source !== 'feishu' || current.status === 'archived' || current.status === 'closed') {
          throw new HttpError(409, '待办状态已变更，请刷新收件箱后重试')
        }
        if (current.feishuBatchId) {
          const batch = db.prepare('select archive_status from seal_feishu_approval_batches where id = ?').get(current.feishuBatchId) as { archive_status: string } | undefined
          if (batch?.archive_status === 'finalizing') throw new HttpError(409, '该飞书批次正在批量归档，暂不能转交')
        }
        const target = findProfileByAuthUserId(targetAuthUserId)
        if (target.status !== 'active') {
          throw new HttpError(409, '目标用户未开通或已停用 Seal')
        }
        if (target.authUserId === current.operatorAuthUserId && !current.feishuBatchId) {
          throw new HttpError(409, '待办已在该用户的收件箱内')
        }
        const batchCases = current.feishuBatchId
          ? db.prepare(
              `select * from seal_cases
               where feishu_batch_id = ?
               order by rowid asc`,
            ).all(current.feishuBatchId) as unknown as CaseRow[]
          : [current as unknown as CaseRow]
        const batchRecords = batchCases.map(mapCase)
        const activeRecords = batchRecords.filter((item) => item.status !== 'archived' && item.status !== 'closed')
        if (current.feishuBatchId && activeRecords.length !== batchRecords.length) {
          throw new HttpError(409, '该飞书批次包含已归档或已关闭附件，不能只转交剩余待办')
        }
        if (activeRecords.length === 0 || activeRecords.some((item) => item.source !== 'feishu' || item.status === 'archived' || item.status === 'closed')) {
          throw new HttpError(409, '待办状态已变更，请刷新收件箱后重试')
        }
        if (!isAdmin && activeRecords.some((item) => item.operatorAuthUserId !== actor.authUserId)) {
          throw new HttpError(409, '该批次待办已被拆分，请联系 Seal 管理员统一转交')
        }
        const update = db.prepare(
          `update seal_cases
           set operator_auth_user_id = ?,
               operator_username = ?,
               operator_display_name = ?,
               updated_at = ?
           where id = ?`,
        )
        for (const item of activeRecords) {
          update.run(target.authUserId, target.username, target.displayName, timestamp, item.id)
          const updatedItem = requireCase(item.id)
          indexCase(db, updatedItem)
          recordAuditLog(item.id, actor, 'case_transferred', {
            previousAuthUserId: item.operatorAuthUserId,
            targetAuthUserId: target.authUserId,
            batchId: current.feishuBatchId,
          })
        }
        const updated = requireCase(current.id)
        db.exec('commit')
        return updated
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    },
    closeInboxCase(caseId, actor) {
      const record = requireCase(caseId)
      const canClose = record.operatorAuthUserId === actor.authUserId || hasGlobalCaseReadAccess(actor)
      if (!canClose) {
        throw new HttpError(403, '只有待办当前负责人或 Seal 管理员可以关闭该用印任务')
      }
      if (record.source !== 'feishu' || record.status === 'archived' || record.status === 'closed') {
        throw new HttpError(409, '只有收件箱内未归档的飞书待办可以关闭')
      }
      if (record.feishuBatchId) {
        const batchSize = db.prepare('select count(*) as count from seal_feishu_batch_items where batch_id = ?').get(record.feishuBatchId) as { count: number }
        if (batchSize.count > 1) throw new HttpError(409, '多附件飞书批次不能单独关闭，请先完成并批量归档')
        const batch = db.prepare('select archive_status from seal_feishu_approval_batches where id = ?').get(record.feishuBatchId) as { archive_status: string } | undefined
        if (batch?.archive_status === 'finalizing') throw new HttpError(409, '该飞书批次正在批量归档，暂不能关闭')
      }
      let quarantined: ReturnType<typeof quarantineStoredPaths> | null = null
      let transactionStarted = false
      try {
        db.exec('begin immediate')
        transactionStarted = true
        const current = requireCase(record.id)
        const canStillClose = current.operatorAuthUserId === actor.authUserId || hasGlobalCaseReadAccess(actor)
        if (!canStillClose) {
          throw new HttpError(409, '待办负责人已变更，请刷新收件箱后重试')
        }
        if (current.source !== 'feishu' || current.status === 'archived' || current.status === 'closed') {
          throw new HttpError(409, '待办状态已变更，请刷新收件箱后重试')
        }
        if (current.feishuBatchId) {
          const batchSize = db.prepare('select count(*) as count from seal_feishu_batch_items where batch_id = ?').get(current.feishuBatchId) as { count: number }
          if (batchSize.count > 1) throw new HttpError(409, '多附件飞书批次不能单独关闭，请先完成并批量归档')
          const batch = db.prepare('select archive_status from seal_feishu_approval_batches where id = ?').get(current.feishuBatchId) as { archive_status: string } | undefined
          if (batch?.archive_status === 'finalizing') throw new HttpError(409, '该飞书批次正在批量归档，暂不能关闭')
        }
        quarantined = quarantineStoredPaths([
          current.approvalProofPath,
          current.sourceFilePath,
          current.normalizedPdfPath,
          current.previewPdfPath,
          current.archivedPdfPath,
        ], current.id, 'closed')
        db.prepare(
          `update seal_cases
           set status = 'closed',
               approval_proof_path = '',
               approval_proof_file_name = '',
               source_file_path = '',
               source_file_name = '',
               normalized_pdf_path = '',
               preview_pdf_path = '',
               archived_pdf_path = '',
               page_count = 0,
               layers_json = '[]',
               allowed_stamp_asset_ids_json = '[]',
               updated_at = ?
           where id = ?`,
        ).run(nowIso(), record.id)
        const updated = requireCase(record.id)
        indexCase(db, updated)
        recordAuditLog(record.id, actor, 'case_closed_text_only', {
          feishuInstanceCode: record.feishuInstanceCode,
          previousStatus: record.status,
        })
        db.exec('commit')
      } catch (error) {
        if (transactionStarted) db.exec('rollback')
        quarantined?.restore()
        throw error
      }
      try {
        quarantined?.purge()
      } catch {
        // The manifest remains on disk and startup cleanup will retry.
      }

      return requireCase(record.id)
    },
    deleteCase(caseId, actor) {
      const record = requireCaseForActor(caseId, actor, 'delete')
      if (record.source === 'feishu') {
        throw new HttpError(409, '飞书待办不能彻底删除，请使用关闭并保留文字记录')
      }
      if (record.status === 'archived') {
        throw new HttpError(409, '正式归档记录不能删除')
      }

      const quarantined = quarantineStoredPaths([
        record.approvalProofPath,
        record.sourceFilePath,
        record.normalizedPdfPath,
        record.previewPdfPath,
        record.archivedPdfPath,
      ], record.id)
      let transactionStarted = false
      try {
        db.exec('begin immediate')
        transactionStarted = true
        db.prepare('delete from seal_cases_fts where case_id = ?').run(record.id)
        db.prepare('delete from seal_cases where id = ?').run(record.id)
        recordAuditLog(record.id, actor, 'case_deleted', {
          sourceFileName: record.sourceFileName,
          status: record.status,
          title: record.title,
        })
        db.exec('commit')
      } catch (error) {
        if (transactionStarted) db.exec('rollback')
        quarantined.restore()
        throw error
      }
      try {
        quarantined.purge()
      } catch {
        // The manifest remains on disk and startup cleanup will retry.
      }

      return { deletedCaseId: record.id }
    },
    listCases(input = {}, actor) {
      const status = input.status?.trim()
      const query = input.query?.trim()
      const unrestricted = !actor || hasGlobalCaseReadAccess(actor)
      if (query) {
        const ftsQuery = `${query.replaceAll('"', '""')}*`
        if (unrestricted) {
          const rows = db
            .prepare(
              `select seal_cases.*
               from seal_cases_fts
               join seal_cases on seal_cases.id = seal_cases_fts.case_id
               where seal_cases_fts match ?
                 and (? = '' or seal_cases.status = ?)
               order by seal_cases.updated_at desc`,
            )
            .all(ftsQuery, status ?? '', status ?? '') as unknown as CaseRow[]

          return mapCases(rows)
        }

        const rows = db
          .prepare(
            `select seal_cases.*
             from seal_cases_fts
             join seal_cases on seal_cases.id = seal_cases_fts.case_id
             where seal_cases_fts match ?
               and (? = '' or seal_cases.status = ?)
               and (
                 seal_cases.operator_auth_user_id = ?
                 or (seal_cases.status not in ('archived', 'closed') and exists (
                   select 1
                   from seal_case_grants
                   where seal_case_grants.case_id = seal_cases.id
                     and seal_case_grants.grantee_auth_user_id = ?
                     and (seal_case_grants.can_read = 1 or seal_case_grants.can_write = 1)
                 ))
               )
             order by seal_cases.updated_at desc`,
          )
          .all(ftsQuery, status ?? '', status ?? '', actor.authUserId, actor.authUserId) as unknown as CaseRow[]

        return mapCases(rows)
      }

      if (unrestricted) {
        const rows = db
          .prepare(
            `select *
             from seal_cases
             where (? = '' or status = ?)
             order by updated_at desc`,
          )
          .all(status ?? '', status ?? '') as unknown as CaseRow[]

        return mapCases(rows)
      }

      const rows = db
        .prepare(
          `select *
           from seal_cases
           where (? = '' or status = ?)
             and (
               operator_auth_user_id = ?
               or (status not in ('archived', 'closed') and exists (
                 select 1
                 from seal_case_grants
                 where seal_case_grants.case_id = seal_cases.id
                   and seal_case_grants.grantee_auth_user_id = ?
                   and (seal_case_grants.can_read = 1 or seal_case_grants.can_write = 1)
               ))
             )
           order by updated_at desc`,
        )
        .all(status ?? '', status ?? '', actor.authUserId, actor.authUserId) as unknown as CaseRow[]

      return mapCases(rows)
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
      assertManualCase(record)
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
      assertManualCase(record)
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
      assertManualCase(record)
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
      assertManualCase(record)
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
      const validated = requireLayerAssetsForActor(layers, actor, record.id)
      const nextLayersJson = JSON.stringify(validated.layers)
      if (nextLayersJson === JSON.stringify(record.layers)) return record
      if (record.source === 'feishu' && record.feishuBatchId) {
        const batch = db.prepare('select archive_status from seal_feishu_approval_batches where id = ?').get(record.feishuBatchId) as { archive_status: string } | undefined
        if (batch?.archive_status === 'finalizing') throw new HttpError(409, '该飞书批次正在批量归档，暂不能修改附件')
      }
      const timestamp = nowIso()
      db.exec('begin immediate')
      try {
        if (record.source === 'feishu' && record.feishuBatchId) {
          const batch = db.prepare('select archive_status from seal_feishu_approval_batches where id = ?').get(record.feishuBatchId) as { archive_status: string } | undefined
          if (batch?.archive_status === 'finalizing') throw new HttpError(409, '该飞书批次正在批量归档，暂不能修改附件')
        }
        db.prepare('update seal_cases set layers_json = ?, layers_revision = layers_revision + 1, updated_at = ? where id = ?').run(nextLayersJson, timestamp, record.id)
        if (record.source === 'feishu' && record.feishuBatchId) {
          db.prepare(
            `update seal_feishu_batch_items
             set completion_status = 'pending', completed_layers_revision = 0, completed_at = ''
             where batch_id = ? and case_id = ?`,
          ).run(record.feishuBatchId, record.id)
        }
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }
      const updated = requireCase(record.id)
      indexCase(db, updated)
      recordAuditLog(record.id, actor, 'layers_updated', { layerCount: layers.length })

      return updated
    },
    finalizeCase(caseId, archivedPdfPath, actor) {
      const record = requireCaseForActor(caseId, actor, 'finalize')
      assertDraft(record)

      if (record.source === 'manual' && !record.approvalProofPath) {
        throw new HttpError(400, '请先上传 OA 审批截图')
      }
      if (!record.normalizedPdfPath) {
        throw new HttpError(400, '请先上传合同文件')
      }
      if (record.layers.length === 0) {
        throw new HttpError(400, '请先放置至少一个印章、签名或日期')
      }
      const validated = requireLayerAssetsForActor(record.layers, actor, record.id)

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
    getFeishuBatchWorkbench(batchId, actor, action = 'read') {
      const records = requireBatchRecords(batchId, actor, action)
      return workbenchFromRecords(batchId, records, actor)
    },
    completeFeishuBatchItem(batchId, caseId, expectedLayersRevision, actor) {
      if (!Number.isInteger(expectedLayersRevision) || expectedLayersRevision < 0) throw new HttpError(400, '图层版本无效')
      const initial = requireBatchRecords(batchId, actor, 'finalize')
      const target = initial.find((item) => item.record.id === caseId)
      if (!target || target.record.source !== 'feishu' || target.record.feishuBatchId !== batchId) throw new HttpError(404, '飞书批次附件不存在')
      if (target.row.archive_status === 'finalizing') throw new HttpError(409, '该飞书批次正在批量归档')
      assertDraft(target.record)
      if (!target.record.normalizedPdfPath || target.record.layers.length === 0) throw new HttpError(409, '请先放置至少一个印章、签名或日期')
      if (target.record.layersRevision !== expectedLayersRevision) throw new HttpError(409, '附件图层已变更，请保存后重新完成')
      requireLayerAssetsForActor(target.record.layers, actor, target.record.id)
      const timestamp = nowIso()
      db.exec('begin immediate')
      try {
        const current = requireCase(caseId)
        if (current.layersRevision !== expectedLayersRevision) throw new HttpError(409, '附件图层已变更，请保存后重新完成')
        db.prepare(
          `update seal_feishu_batch_items
           set completion_status = 'completed', completed_layers_revision = ?, completed_at = ?
           where batch_id = ? and case_id = ?`,
        ).run(expectedLayersRevision, timestamp, batchId, caseId)
        recordAuditLog(caseId, actor, 'feishu_batch_item_completed', { batchId, layersRevision: expectedLayersRevision })
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }
      return workbenchFromRecords(batchId, requireBatchRecords(batchId, actor, 'finalize'), actor)
    },
    claimFeishuBatchForFinalization(batchId, actor) {
      const initial = requireBatchRecords(batchId, actor, 'finalize')
      const workbench = workbenchFromRecords(batchId, initial, actor)
      if (workbench.archiveStatus === 'archived') return { attemptId: '', cases: initial.map(({ row, record }) => ({ record, attachmentIndex: row.attachment_index })) }
      if (workbench.archiveStatus === 'finalizing') throw new HttpError(409, '该飞书批次正在批量归档')
      if (!workbench.allCompleted) throw new HttpError(409, '请先完成全部附件后再批量归档')
      assertBatchFinalizable(initial, actor)
      const attemptId = createId('feishu-finalize')
      db.exec('begin immediate')
      try {
        const active = requireBatchRecords(batchId, actor, 'finalize')
        const current = workbenchFromRecords(batchId, active, actor)
        if (current.archiveStatus !== 'active') throw new HttpError(409, '该飞书批次状态已变更，请刷新后重试')
        if (!current.allCompleted) throw new HttpError(409, '请先完成全部附件后再批量归档')
        assertBatchFinalizable(active, actor)
        db.prepare(
          `update seal_feishu_approval_batches
           set archive_status = 'finalizing', finalization_attempt_id = ?, updated_at = ?
           where id = ?`,
        ).run(attemptId, nowIso(), batchId)
        db.exec('commit')
        return { attemptId, cases: active.map(({ row, record }) => ({ record, attachmentIndex: row.attachment_index })) }
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    },
    finalizeFeishuBatch(batchId, attemptId, files, actor) {
      const fileByCaseId = new Map(files.map((file) => [file.caseId, file]))
      let publishedDirectory = ''
      let pendingDirectory = ''
      db.exec('begin immediate')
      try {
        const records = requireBatchRecords(batchId, actor, 'finalize')
        const batch = records[0]?.row
        if (!batch) throw new HttpError(404, '飞书用印批次不存在')
        if (batch.archive_status === 'archived') {
          db.exec('commit')
          return {
            batch: workbenchFromRecords(batchId, records, actor),
            files: records.map(({ row, record }) => ({ caseId: record.id, attachmentIndex: row.attachment_index, fileName: safeFileName(record.sourceFileName.replace(/\.[^.]+$/, '') + '-已盖章.pdf') })),
          }
        }
        if (batch.archive_status !== 'finalizing' || batch.finalization_attempt_id !== attemptId) throw new HttpError(409, '批量归档任务已失效，请刷新后重试')
        assertBatchFinalizable(records, actor)
        const timestamp = nowIso()
        for (const { record } of records) {
          if (record.status !== 'archived') {
            const file = fileByCaseId.get(record.id)
            if (!file || !existsSync(file.path)) throw new HttpError(409, '批量归档输出不完整')
          }
        }
        const firstPending = files[0]
        if (!firstPending) throw new HttpError(409, '批量归档输出不完整')
        pendingDirectory = dirname(firstPending.path)
        const expectedPendingDirectory = storagePath('archive', '.pending', batchId, attemptId)
        if (pendingDirectory !== expectedPendingDirectory || files.some((file) => dirname(file.path) !== pendingDirectory)) {
          throw new HttpError(409, '批量归档输出位置无效')
        }
        publishedDirectory = storagePath('archive', 'batches', batchId, attemptId)
        mkdirSync(dirname(publishedDirectory), { recursive: true })
        if (existsSync(publishedDirectory)) throw new HttpError(409, '批量归档输出目录已存在')
        renameSync(pendingDirectory, publishedDirectory)
        for (const { row, record } of records) {
          if (record.status === 'archived') continue
          const finalPath = join(publishedDirectory, `${record.id}.pdf`)
          if (!existsSync(finalPath)) throw new HttpError(409, '批量归档文件不存在')
          db.prepare(`update seal_cases set archived_pdf_path = ?, status = 'archived', archived_at = ?, updated_at = ? where id = ?`).run(finalPath, timestamp, timestamp, record.id)
          db.prepare(`update seal_feishu_batch_items set completion_status = 'archived', archived_at = ? where batch_id = ? and case_id = ?`).run(timestamp, batchId, record.id)
          indexCase(db, requireCase(record.id))
          recordAuditLog(record.id, actor, 'feishu_batch_item_archived', { batchId, attachmentIndex: row.attachment_index })
        }
        db.prepare(`update seal_feishu_approval_batches set archive_status = 'archived', finalization_attempt_id = '', finalized_at = ?, updated_at = ? where id = ?`).run(timestamp, timestamp, batchId)
        db.exec('commit')
        const refreshed = requireBatchRecords(batchId, actor, 'download')
        return {
          batch: workbenchFromRecords(batchId, refreshed, actor),
          files: refreshed.map(({ row, record }) => ({ caseId: record.id, attachmentIndex: row.attachment_index, fileName: safeFileName(record.sourceFileName.replace(/\.[^.]+$/, '') + '-已盖章.pdf') })),
        }
      } catch (error) {
        db.exec('rollback')
        try {
          if (publishedDirectory && pendingDirectory && existsSync(publishedDirectory) && !existsSync(pendingDirectory)) {
            mkdirSync(dirname(pendingDirectory), { recursive: true })
            renameSync(publishedDirectory, pendingDirectory)
          }
        } catch {
          // The database remains unarchived; recovery on restart clears a stranded attempt.
        }
        throw error
      }
    },
    releaseFeishuBatchFinalization(batchId, attemptId) {
      const claimed = db.prepare(
        `select id from seal_feishu_approval_batches
         where id = ? and archive_status = 'finalizing' and finalization_attempt_id = ?`,
      ).get(batchId, attemptId)
      if (!claimed) return
      removeBatchFinalizationDirectory(storagePath('archive', '.pending', batchId, attemptId))
      removeBatchFinalizationDirectory(storagePath('archive', 'batches', batchId, attemptId))
      db.prepare(`update seal_feishu_approval_batches set archive_status = 'active', finalization_attempt_id = '', updated_at = ? where id = ? and archive_status = 'finalizing' and finalization_attempt_id = ?`).run(nowIso(), batchId, attemptId)
    },
    createAssetFolder(input, actor) {
      assertCanMaintainAssetFolder((key) => hasPermission(actor, key))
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
      assertCanMaintainAssetFolder((key) => hasPermission(actor, key))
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
      if (input.kind === 'stamp' && !hasPermission(actor, 'asset.stamp.manage')) {
        throw new HttpError(403, '仅管理员可维护公共印章')
      }
      if (input.kind === 'signature' && !hasPermission(actor, 'asset.signature.manage')) {
        throw new HttpError(403, 'Seal 权限不足：个人签名维护')
      }
      if (input.kind === 'signature' && !input.name.trim()) {
        throw new HttpError(400, '签名名称不能为空')
      }

      const folderId = normalizedAssetFolderId(input.kind, input.folderId)
      const defaultRotation = normalizeAssetDefaultRotation(input.defaultRotation)
      const image = await normalizeAssetImage(input)
      const id = createId('asset-version')
      const assetId = createId('asset')
      const path = storagePath('assets', `${id}.png`)
      const timestamp = nowIso()

      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, image.png)
      insertAssetVersion({
        assetId,
        createdAt: timestamp,
        defaultRotation,
        folderId,
        id,
        image,
        imagePath: path,
        kind: input.kind,
        name: input.name.trim(),
        ownerAuthUserId: input.kind === 'signature' ? actor.authUserId : '',
      })

      const asset = this.listAssetVersions([id])[0]
      recordAuditLog('', actor, 'asset_created', { folderId: asset.folderId, kind: asset.kind, name: asset.name })

      return asset
    },
    async replaceAssetImage(id, input, actor) {
      const existing = this.listAssetVersions([id])[0]
      if (!existing) {
        throw new HttpError(404, '印章或签名不存在')
      }
      assertCanMaintainAsset(existing, actor, (key) => hasPermission(actor, key))
      if (!existing.enabled) {
        throw new HttpError(409, '该印章图片版本已不是当前版本，请刷新后重试')
      }

      const image = await normalizeAssetImage(input)
      const nextId = createId('asset-version')
      const path = storagePath('assets', `${nextId}.png`)
      const timestamp = nowIso()

      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, image.png)
      try {
        db.exec('begin immediate')
        const currentRow = db.prepare('select enabled, folder_id, name from seal_asset_versions where id = ?').get(id) as {
          enabled: number
          folder_id: string
          name: string
        } | undefined
        if (
          currentRow?.enabled !== 1 ||
          currentRow.folder_id !== existing.folderId ||
          currentRow.name !== existing.name
        ) {
          throw new HttpError(409, '该印章图片版本已不是当前版本，请刷新后重试')
        }
        disableAssetVersion(id)
        insertAssetVersion({
          assetId: existing.assetId,
          createdAt: timestamp,
          defaultRotation: existing.defaultRotation,
          folderId: existing.folderId,
          id: nextId,
          image,
          imagePath: path,
          kind: existing.kind,
          name: existing.name,
          ownerAuthUserId: existing.ownerAuthUserId,
        })
        db.exec('commit')
      } catch (error) {
        try {
          db.exec('rollback')
        } catch {
          // Preserve the original database error.
        }
        rmSync(path, { force: true })
        throw error
      }

      const asset = this.listAssetVersions([nextId])[0]
      recordAuditLog('', actor, 'asset_image_replaced', {
        assetId: existing.assetId,
        folderId: existing.folderId,
        kind: existing.kind,
        name: existing.name,
        nextVersionId: asset.id,
        previousVersionId: existing.id,
      })

      return { ...asset, canRestoreCrop: false }
    },
    async updateAssetImageSettings(id, input, actor) {
      const existing = this.listAssetVersions([id])[0]
      if (!existing) {
        throw new HttpError(404, '印章或签名不存在')
      }
      assertCanMaintainAsset(existing, actor, (key) => hasPermission(actor, key))
      if (!existing.enabled) {
        throw new HttpError(409, '该印章图片版本已不是当前版本，请刷新后重试')
      }

      if (!input.crop && input.defaultRotation === undefined) {
        throw new HttpError(400, '请提供裁剪范围或默认旋转角度')
      }

      const defaultRotation = normalizeAssetDefaultRotation(input.defaultRotation, existing.defaultRotation)
      const source = await readFile(existing.imagePath)
      const crop = input.crop ? normalizeAssetImageCrop(input.crop) : null
      let image: Awaited<ReturnType<typeof normalizeAssetImage>>
      if (crop) {
        const metadata = await sharp(source).metadata()
        const sourceWidth = metadata.width ?? existing.widthPx
        const sourceHeight = metadata.height ?? existing.heightPx
        if (sourceWidth < 1 || sourceHeight < 1) {
          throw new HttpError(400, '印章图片尺寸无效')
        }
        const left = Math.min(sourceWidth - 1, Math.max(0, Math.floor(crop.xRatio * sourceWidth)))
        const top = Math.min(sourceHeight - 1, Math.max(0, Math.floor(crop.yRatio * sourceHeight)))
        const right = Math.min(sourceWidth, Math.max(left + 1, Math.ceil((crop.xRatio + crop.widthRatio) * sourceWidth)))
        const bottom = Math.min(sourceHeight, Math.max(top + 1, Math.ceil((crop.yRatio + crop.heightRatio) * sourceHeight)))
        const cropped = await sharp(source)
          .extract({ left, top, width: right - left, height: bottom - top })
          .png()
          .toBuffer()
        image = await normalizeAssetImage({ buffer: cropped, mimeType: 'image/png', originalName: `${existing.name}.png` })
      } else {
        image = {
          imageHash: existing.imageHash,
          imageSizeBytes: source.length,
          png: source,
          widthPx: existing.widthPx,
          heightPx: existing.heightPx,
        }
      }
      const nextId = createId('asset-version')
      const path = storagePath('assets', `${nextId}.png`)
      const timestamp = nowIso()

      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, image.png)
      try {
        db.exec('begin immediate')
        const currentRow = db.prepare('select enabled, folder_id, name from seal_asset_versions where id = ?').get(id) as {
          enabled: number
          folder_id: string
          name: string
        } | undefined
        if (
          currentRow?.enabled !== 1 ||
          currentRow.folder_id !== existing.folderId ||
          currentRow.name !== existing.name
        ) {
          throw new HttpError(409, '该印章图片版本已不是当前版本，请刷新后重试')
        }
        disableAssetVersion(id)
        insertAssetVersion({
          assetId: existing.assetId,
          createdAt: timestamp,
          defaultRotation,
          folderId: existing.folderId,
          id: nextId,
          image,
          imagePath: path,
          kind: existing.kind,
          name: existing.name,
          ownerAuthUserId: existing.ownerAuthUserId,
        })
        db.exec('commit')
      } catch (error) {
        try {
          db.exec('rollback')
        } catch {
          // Preserve the original database error.
        }
        rmSync(path, { force: true })
        throw error
      }

      const asset = this.listAssetVersions([nextId])[0]
      recordAuditLog('', actor, crop ? 'asset_image_cropped' : 'asset_default_rotation_updated', {
        assetId: existing.assetId,
        ...(crop ? { crop } : {}),
        defaultRotation,
        nextVersionId: asset.id,
        previousVersionId: existing.id,
      })

      return { ...asset, canRestoreCrop: crop ? true : existing.canRestoreCrop }
    },
    async restoreAssetCrop(id, actor) {
      const existing = this.listAssetVersions([id])[0]
      if (!existing) {
        throw new HttpError(404, '印章或签名不存在')
      }
      assertCanMaintainAsset(existing, actor, (key) => hasPermission(actor, key))
      if (!existing.enabled) {
        throw new HttpError(409, '该印章图片版本已不是当前版本，请刷新后重试')
      }

      const sourceVersion = findCropRestoreSource(existing)
      if (!sourceVersion) {
        throw new HttpError(409, '当前图片没有可恢复的裁切版本')
      }
      const source = await readFile(sourceVersion.imagePath)
      const image = {
        imageHash: sourceVersion.imageHash,
        imageSizeBytes: source.length,
        png: source,
        widthPx: sourceVersion.widthPx,
        heightPx: sourceVersion.heightPx,
      }
      const nextId = createId('asset-version')
      const path = storagePath('assets', `${nextId}.png`)
      const timestamp = nowIso()

      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, image.png)
      try {
        db.exec('begin immediate')
        const currentRow = db.prepare('select enabled, folder_id, name from seal_asset_versions where id = ?').get(id) as {
          enabled: number
          folder_id: string
          name: string
        } | undefined
        if (
          currentRow?.enabled !== 1 ||
          currentRow.folder_id !== existing.folderId ||
          currentRow.name !== existing.name
        ) {
          throw new HttpError(409, '该印章图片版本已不是当前版本，请刷新后重试')
        }
        disableAssetVersion(id)
        insertAssetVersion({
          assetId: existing.assetId,
          createdAt: timestamp,
          defaultRotation: existing.defaultRotation,
          folderId: existing.folderId,
          id: nextId,
          image,
          imagePath: path,
          kind: existing.kind,
          name: existing.name,
          ownerAuthUserId: existing.ownerAuthUserId,
        })
        db.exec('commit')
      } catch (error) {
        try {
          db.exec('rollback')
        } catch {
          // Preserve the original database error.
        }
        rmSync(path, { force: true })
        throw error
      }

      const asset = this.listAssetVersions([nextId])[0]
      recordAuditLog('', actor, 'asset_crop_restored', {
        assetId: existing.assetId,
        nextVersionId: asset.id,
        previousVersionId: existing.id,
        restoredVersionId: sourceVersion.id,
      })

      return { ...asset, canRestoreCrop: false }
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

      const assets: SealAssetVersion[] = []
      for (const row of rows) assets.push(withCropRestoreStatus(mapAsset(row)))
      return assets
    },
    setAssetEnabled(id, enabled, actor) {
      return this.updateAsset(id, { enabled }, actor)
    },
    updateAsset(id, input, actor) {
      const existing = this.listAssetVersions([id])[0]
      if (!existing) {
        throw new HttpError(404, '印章或签名不存在')
      }
      assertCanMaintainAsset(existing, actor, (key) => hasPermission(actor, key))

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
      assertCanMaintainAsset(existing, actor, (key) => hasPermission(actor, key))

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

      const assets: SealAssetVersion[] = []
      for (const row of rows) assets.push(withCropRestoreStatus(mapAsset(row)))
      return assets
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
      const pdfPath = record.source === 'feishu' ? record.previewPdfPath : record.normalizedPdfPath
      if (!pdfPath) {
        throw new HttpError(404, '合同 PDF 不存在')
      }

      return readFile(pdfPath)
    },
    storagePath,
  }

  return repositoryApi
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
