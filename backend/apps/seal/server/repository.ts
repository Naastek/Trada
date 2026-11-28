import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { copyFile, mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { openTradaSqlite } from '@trada/backend-kit/sqlite'
import { DatabaseSync } from 'node:sqlite'
import type { SealAssetFolder, ProvisionPlatformUserProfileInput, SealAssetKind, SealAssetVersion, SealAuditLog, SealCaseInput, SealCaseRecord, FeishuBatchFinalizeFile, FeishuBatchWorkbench, SealLayer, SealProfile } from '../shared/types.js'
import { readPdfPageCount } from './sealPdf.js'
import { isA4WorkingPaper, normalizeA4WorkingPaper } from './workingPaper.js'
import type { PreviewPdfRenderer } from './previewPdf.js'
import { SEAL_PERMISSION_CATALOG, type SealPermissionKey, type SealPermissionOverride, type SealRole } from './permissions.js'
import { SealRuntimeRepository, normalizeAssetImage, ASSET_IMAGE_MAX_SIDE_PX } from './repositoryRuntime.js'
export { normalizeAssetImage, ASSET_IMAGE_MAX_SIDE_PX }

export interface Repository {
  readonly sqliteDb?: DatabaseSync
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
  closeInboxCase(caseId: string, actor: SealActor, reason: string): { case: SealCaseRecord; cases: SealCaseRecord[] }
  dismissInboxCase(caseId: string, actor: SealActor): { case: SealCaseRecord; cases: SealCaseRecord[] }
  deleteCase(caseId: string, actor: SealActor): { deletedCaseId: string }
  listCases(input?: { query?: string; status?: string }, actor?: SealActor): SealCaseRecord[]
  getCase(caseId: string): SealCaseRecord | null
  requireCaseForActor(caseId: string, actor: SealActor, action: SealCaseAction): SealCaseRecord
  setApprovalProof(caseId: string, file: StoredFileInput, actor: SealActor): SealCaseRecord
  clearApprovalProof(caseId: string, actor: SealActor): SealCaseRecord
  setSourceFile(caseId: string, file: StoredFileInput, normalizedPdfPath: string, pageCount: number, actor: SealActor, preparedWorkingPaper?: boolean, expectedLayersRevision?: number, expectedNormalizedPdfPath?: string): SealCaseRecord
  clearSourceFile(caseId: string, actor: SealActor): SealCaseRecord
  prepareA4WorkingPaper(caseId: string, actor: SealActor, previewRenderer?: PreviewPdfRenderer): Promise<SealCaseRecord>
  setLayers(caseId: string, layers: SealLayer[], actor: SealActor, expectedLayersRevision?: number): SealCaseRecord
  finalizeCase(caseId: string, archivedPdfPath: string, actor: SealActor, expectedLayersRevision?: number, expectedNormalizedPdfPath?: string): SealCaseRecord
  canReeditArchivedCase(record: SealCaseRecord, actor: SealActor): boolean
  assertCanReeditArchivedCase(record: SealCaseRecord, actor: SealActor): void
  reexportArchivedCase(caseId: string, layers: SealLayer[], archivedPdfPath: string, actor: SealActor, expectedLayersRevision?: number, expectedNormalizedPdfPath?: string, prevalidatedLayers?: SealLayer[]): SealCaseRecord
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
  listAssets(actor: SealActor, options?: { sharedOnly?: boolean }): SealAssetVersion[]
  setAssetEnabled(id: string, enabled: boolean, actor: SealActor): SealAssetVersion
  updateAsset(id: string, input: UpdateAssetInput, actor: SealActor): SealAssetVersion
  deleteAsset(id: string, actor: SealActor): DeleteAssetResult
  listAssetVersions(ids: string[]): SealAssetVersion[]
  getAssetImageForActor(id: string, actor: SealActor): SealAssetVersion
  requireLayerAssetsForActor(layers: SealLayer[], actor: SealActor, caseId?: string, action?: SealCaseAction): LayerAssetValidationResult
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

export type SealCaseAction = 'read' | 'download' | 'edit' | 'delete' | 'finalize' | 'reedit'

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

function nowIso(): string { return new Date().toISOString() }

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

  ensureColumn(db, 'seal_feishu_events', 'outcome_code', `alter table seal_feishu_events add column outcome_code text not null default ''`)
  ensureColumn(db, 'seal_feishu_events', 'outcome_detail_json', `alter table seal_feishu_events add column outcome_detail_json text not null default '{}'`)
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


export function createRepository(options: CreateRepositoryOptions): Repository {
  const { sqlitePath, storageDir } = options
  const removeBatchFinalizationDirectory = options.batchFinalizationFileOperations?.removeDirectory
    ?? ((path: string) => rmSync(path, { recursive: true, force: true }))
  mkdirSync(dirname(sqlitePath), { recursive: true })
  mkdirSync(storageDir, { recursive: true })
  const db = openTradaSqlite(sqlitePath)
  // Schema and recovery remain on the startup path; business operations are
  // class methods whose bodies can change independently of that fingerprint.
  ensureSchema(db)
  const runtime = new SealRuntimeRepository(db, storageDir, removeBatchFinalizationDirectory)
  return {
    sqliteDb: db,
    close: runtime.close.bind(runtime),
    checkHealth: runtime.checkHealth.bind(runtime),
    provisionPlatformUserProfile: runtime.provisionPlatformUserProfile.bind(runtime),
    getProfileByAuthUserId: runtime.getProfileByAuthUserId.bind(runtime),
    listProfiles: runtime.listProfiles.bind(runtime),
    getPermissionState: runtime.permissionState.bind(runtime),
    setSealRole: runtime.setSealRole.bind(runtime),
    setProfileStatus: runtime.setProfileStatus.bind(runtime),
    setPermissionOverrides: runtime.setPermissionOverrides.bind(runtime),
    hasPermission: runtime.hasPermission.bind(runtime),
    requirePermission: runtime.requirePermission.bind(runtime),
    requireAnyPermission: runtime.requireAnyPermission.bind(runtime),
    createCase: runtime.createCase.bind(runtime),
    updateCaseInfo: runtime.updateCaseInfo.bind(runtime),
    transferInboxCase: runtime.transferInboxCase.bind(runtime),
    closeInboxCase: runtime.closeInboxCase.bind(runtime),
    dismissInboxCase: runtime.dismissInboxCase.bind(runtime),
    deleteCase: runtime.deleteCase.bind(runtime),
    listCases: runtime.listCases.bind(runtime),
    getCase: runtime.getCase.bind(runtime),
    requireCaseForActor: runtime.requireCaseForActor.bind(runtime),
    writeStoredFile: runtime.writeStoredFile.bind(runtime),
    setApprovalProof: runtime.setApprovalProof.bind(runtime),
    clearApprovalProof: runtime.clearApprovalProof.bind(runtime),
    setSourceFile: runtime.setSourceFile.bind(runtime),
    clearSourceFile: runtime.clearSourceFile.bind(runtime),
    setLayers: runtime.setLayers.bind(runtime),
    prepareA4WorkingPaper: runtime.prepareA4WorkingPaper.bind(runtime),
    finalizeCase: runtime.finalizeCase.bind(runtime),
    canReeditArchivedCase: runtime.canReeditArchivedCase.bind(runtime),
    assertCanReeditArchivedCase: runtime.assertCanReeditArchivedCase.bind(runtime),
    reexportArchivedCase: runtime.reexportArchivedCase.bind(runtime),
    getFeishuBatchWorkbench: runtime.getFeishuBatchWorkbench.bind(runtime),
    completeFeishuBatchItem: runtime.completeFeishuBatchItem.bind(runtime),
    claimFeishuBatchForFinalization: runtime.claimFeishuBatchForFinalization.bind(runtime),
    finalizeFeishuBatch: runtime.finalizeFeishuBatch.bind(runtime),
    releaseFeishuBatchFinalization: runtime.releaseFeishuBatchFinalization.bind(runtime),
    createAssetFolder: runtime.createAssetFolder.bind(runtime),
    listAssetFolders: runtime.listAssetFolders.bind(runtime),
    updateAssetFolder: runtime.updateAssetFolder.bind(runtime),
    createAsset: runtime.createAsset.bind(runtime),
    replaceAssetImage: runtime.replaceAssetImage.bind(runtime),
    updateAssetImageSettings: runtime.updateAssetImageSettings.bind(runtime),
    restoreAssetCrop: runtime.restoreAssetCrop.bind(runtime),
    listAssets: runtime.listAssets.bind(runtime),
    setAssetEnabled: runtime.setAssetEnabled.bind(runtime),
    updateAsset: runtime.updateAsset.bind(runtime),
    deleteAsset: runtime.deleteAsset.bind(runtime),
    listAssetVersions: runtime.listAssetVersions.bind(runtime),
    getAssetImageForActor: runtime.getAssetImageForActor.bind(runtime),
    requireLayerAssetsForActor: runtime.requireLayerAssetsForActor.bind(runtime),
    listAuditLogs: runtime.listAuditLogs.bind(runtime),
    casePdfBytes: runtime.casePdfBytes.bind(runtime),
    storagePath: runtime.storagePath.bind(runtime),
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
  const workingBytes = await isA4WorkingPaper(pdfBytes) ? pdfBytes : (await normalizeA4WorkingPaper(pdfBytes)).bytes
  const pageCount = await readPdfPageCount(workingBytes)
  const path = repository.storagePath('normalized', `.pending-${caseId}-${randomUUID()}.pdf`)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, workingBytes)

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
