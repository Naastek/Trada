import { createHash, randomUUID } from 'node:crypto'
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import sharp from 'sharp'
import type { SealAssetFolder, ProvisionPlatformUserProfileInput, SealAssetKind, SealAssetVersion, SealAuditLog, SealCaseInput, SealCaseRecord, FeishuBatchFinalizeFile, FeishuBatchWorkbench, SealLayer, SealProfile } from '../shared/types.js'
import { HttpError } from './httpError.js'
import { mergePermissionDebugDetail } from './permissionDebugContext.js'
import { assertStampCoverage, stampRequirements } from './stampRequirements.js'
import { isA4WorkingPaper, normalizeA4WorkingPaper, layersOnA4Paper, WORKING_PAPER_VERSION } from './workingPaper.js'
import type { PreviewPdfRenderer } from './previewPdf.js'
import { SEAL_PERMISSION_CATALOG, SEAL_ROLE_CATALOG, effectivePermissionsForRole, normalizePermissionOverrides, permissionLabel, roleFromDatabase, type SealPermissionKey, type SealPermissionOverride, type SealRole } from './permissions.js'
import type { Repository, SealActor, PermissionAuditActor, GetPermissionStateInput, SetSealRoleInput, SetProfileStatusInput, SetPermissionOverridesInput, SealPermissionState, SealCaseAction, LayerAssetValidationResult, StoredFileInput, CreateAssetInput, CreateAssetFolderInput, UpdateAssetFolderInput, UpdateAssetInput, AssetImageCropInput, UpdateAssetImageSettingsInput, DeleteAssetResult } from './repository.js'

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
  attachment_index?: number
  completion_status?: string
  completed_layers_revision?: number
  batch_attachment_count?: number
  batch_has_split_owners?: number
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

const CASE_BATCH_METADATA_COLUMNS = 'batch_summary.batch_attachment_count, batch_summary.batch_has_split_owners'

const CASE_BATCH_METADATA_JOIN = `left join (
            select feishu_batch_id, count(*) as batch_attachment_count,
                   count(distinct operator_auth_user_id) > 1 as batch_has_split_owners
            from seal_cases batch_case
            where feishu_batch_id <> ''
            group by feishu_batch_id
          ) batch_summary on batch_summary.feishu_batch_id = `
const CASE_BATCH_METADATA_JOIN_C = `${CASE_BATCH_METADATA_JOIN}c.feishu_batch_id`
const CASE_BATCH_METADATA_JOIN_CASES = `${CASE_BATCH_METADATA_JOIN}seal_cases.feishu_batch_id`

function mapCase(row: CaseRow): SealCaseRecord {
  const record: SealCaseRecord = {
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
    ...(row.source === 'feishu' && row.feishu_batch_id && row.batch_attachment_count !== undefined ? {
      feishuBatchAttachmentCount: row.batch_attachment_count,
      feishuBatchHasSplitOwners: row.batch_has_split_owners === 1,
    } : {}),
    ...(row.source === 'feishu' && row.attachment_index !== undefined ? {
      feishuAttachmentIndex: row.attachment_index,
      feishuCompletionStatus: row.status === 'archived' || row.completion_status === 'archived' ? 'archived' as const
        : row.completion_status === 'completed' && row.completed_layers_revision === (row.layers_revision ?? 0) ? 'completed' as const : 'pending' as const,
    } : {}),
    allowedStampAssetIds: stringArray(row.allowed_stamp_asset_ids_json),
    ...(row.source === 'feishu' ? stampRequirements(jsonObject(row.summary_json), stringArray(row.allowed_stamp_asset_ids_json)) : {}),
    layersRevision: row.layers_revision ?? 0,
  }
  if (record.feishuCompletionStatus === 'completed') {
    try {
      assertStampCoverage(record, record.layers)
    } catch {
      record.feishuCompletionStatus = 'pending'
    }
  }
  return record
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
    throw new HttpError(409, record.status === 'closed' ? '已关闭的任务不能修改' : '正式归档后不能修改')
  }
}

function assertWorkingPaperPrepared(record: SealCaseRecord) {
  if (record.summaryJson.workingPaperVersion !== WORKING_PAPER_VERSION) {
    throw new HttpError(409, '请重新打开工作台，完成 A4 工作文档准备后再继续')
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


export class SealRuntimeRepository implements Repository {
private readonly workingPaperPreparations = new Map<string, Promise<SealCaseRecord>>()
getPermissionState(authUserId: string, input?: GetPermissionStateInput): SealPermissionState {
  return this.permissionState(authUserId, input)
}

constructor(private readonly db: DatabaseSync, private readonly storageDir: string, private readonly removeBatchFinalizationDirectory: (path: string) => void) {
  this.processDeletionQuarantine()
  this.recoverInterruptedFeishuBatchFinalizations()
}

storagePath(...parts: string[]) {
    return join(this.storageDir, ...parts)
  }

getProfileByAuthUserId(authUserId: string): SealProfile | null {
    const row = this.db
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

findProfileByAuthUserId(authUserId: string): SealProfile {
    const profile = this.getProfileByAuthUserId(authUserId)
    if (!profile) {
      throw new HttpError(404, 'Seal profile 不存在')
    }

    return profile
  }

listPermissionOverrides(authUserId: string): SealPermissionOverride[] {
    const rows = this.db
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

permissionState(authUserId: string, input: GetPermissionStateInput = {}): SealPermissionState {
    const profile = this.findProfileByAuthUserId(authUserId)
    const overrides = this.listPermissionOverrides(profile.authUserId)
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

hasPermission(actor: SealActor, key: SealPermissionKey): boolean {
    const profile = this.getProfileByAuthUserId(actor.authUserId)
    if (profile) {
      if (actor.isPlatformAdmin) {
        return true
      }
      if (profile.status !== 'active') {
        return false
      }
      return effectivePermissionsForRole(profile.role, this.listPermissionOverrides(profile.authUserId)).includes(key)
    }

    return actor.effectivePermissionKeys?.includes(key) ?? false
  }

requirePermission(actor: SealActor, key: SealPermissionKey): void {
    if (!this.hasPermission(actor, key)) {
      throw new HttpError(403, `Seal 权限不足：${permissionLabel(key)}`)
    }
  }

requireAnyPermission(actor: SealActor, keys: SealPermissionKey[]): void {
    if (keys.some((key) => this.hasPermission(actor, key))) {
      return
    }

    throw new HttpError(403, 'Seal 权限不足：模块入口')
  }

getCase(caseId: string): SealCaseRecord | null {
    const row = this.db.prepare(`select c.*, ${CASE_BATCH_METADATA_COLUMNS}, i.attachment_index, i.completion_status, i.completed_layers_revision
      from seal_cases c left join seal_feishu_batch_items i on i.case_id = c.id and i.batch_id = c.feishu_batch_id
      ${CASE_BATCH_METADATA_JOIN_C}
      where c.id = ?`).get(caseId) as CaseRow | undefined

    return row ? mapCase(row) : null
  }

requireCase(caseId: string) {
    const record = this.getCase(caseId)

    if (!record) {
      throw new HttpError(404, '用印记录不存在')
    }

    return record
  }

caseGrantAllowsAction(action: SealCaseAction) {
    return action === 'read' || action === 'download'
      ? '(can_read = 1 or can_write = 1)'
      : 'can_write = 1'
  }

hasExplicitCaseGrant(caseId: string, actor: SealActor, action: SealCaseAction) {
    const row = this.db
      .prepare(
        `select 1
         from seal_case_grants
         where case_id = ?
           and grantee_auth_user_id = ?
           and ${this.caseGrantAllowsAction(action)}
         limit 1`,
      )
      .get(caseId, actor.authUserId)

    return Boolean(row)
  }

canAccessCase(record: SealCaseRecord, actor: SealActor, action: SealCaseAction) {
    if (record.status === 'archived' || record.status === 'closed') {
      return (action === 'read' || action === 'download') && (
        this.hasGlobalCaseReadAccess(actor) ||
        record.operatorAuthUserId === actor.authUserId
      )
    }

    return (this.hasGlobalCaseReadAccess(actor) && (action === 'read' || action === 'download')) ||
      record.operatorAuthUserId === actor.authUserId ||
      this.hasExplicitCaseGrant(record.id, actor, action)
  }

hasGlobalCaseReadAccess(actor: SealActor) {
    return actor.isPlatformAdmin === true || this.getProfileByAuthUserId(actor.authUserId)?.role === 'admin'
  }

requireCaseForActor(caseId: string, actor: SealActor, action: SealCaseAction) {
    const record = this.requireCase(caseId)

    if (!this.canAccessCase(record, actor, action)) {
      throw new HttpError(403, '无权访问该用印记录')
    }

    return record
  }

recordAuditLog(caseId: string, actor: PermissionAuditActor, action: string, detail: Record<string, unknown> = {}) {
    const actorUsername = actor.username?.trim() ?? ''
    const actorDisplayName = actor.displayName?.trim() || actorUsername || actor.authUserId
    this.db.prepare(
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
      JSON.stringify(mergePermissionDebugDetail(detail)),
      nowIso(),
    )
  }

insertAssetVersion(input: {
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
    this.db.prepare(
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

disableAssetVersion(id: string) {
    this.db.prepare('update seal_asset_versions set enabled = 0 where id = ?').run(id)
  }

findCropRestoreSource(existing: SealAssetVersion) {
    const rows = this.db.prepare(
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
        const source = this.getAssetVersion(transition.previousVersionId)
        return source?.assetId === existing.assetId ? source : null
      }
      if (transition.action !== 'asset_default_rotation_updated') return null
      cursor = transition.previousVersionId
    }

    return null
  }

withCropRestoreStatus(asset: SealAssetVersion) {
    return { ...asset, canRestoreCrop: Boolean(this.findCropRestoreSource(asset)) }
  }

updateCaseStatus(record: SealCaseRecord) {
    const nextStatus = record.source === 'feishu'
      ? record.sourceFilePath ? 'ready' : 'draft'
      : record.sourceFilePath && record.approvalProofPath ? 'ready' : 'draft'
    this.db.prepare('update seal_cases set status = ?, updated_at = ? where id = ?').run(nextStatus, nowIso(), record.id)

    return this.requireCase(record.id)
  }

removeStoredPath(path: string) {
    if (!path || !path.startsWith(this.storageDir)) {
      return
    }

    rmSync(path, { force: true })
  }

quarantineStoredPaths(paths: string[], caseId: string, committedStatus = '') {
    const quarantineRoot = join(this.storageDir, '.deletion-quarantine')
    const quarantineDir = join(quarantineRoot, `${caseId}-${randomUUID()}`)
    const moved = Array.from(new Set(paths))
      .filter((source) => source && source.startsWith(this.storageDir) && existsSync(source))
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

processDeletionQuarantine() {
    const quarantineRoot = join(this.storageDir, '.deletion-quarantine')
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
        const record = this.getCase(manifest.caseId)
        const committed = Boolean(manifest.committedStatus && record?.status === manifest.committedStatus)
        if (record && !committed) {
          for (const item of [...moved].reverse()) {
            if (!item.source?.startsWith(this.storageDir) || !item.target?.startsWith(quarantineDir) || !existsSync(item.target)) continue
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

getAssetFolder(folderId: string): SealAssetFolder | null {
    const id = folderId.trim()
    if (!id) return null
    const row = this.db.prepare('select * from seal_asset_folders where id = ?').get(id) as AssetFolderRow | undefined

    return row ? mapAssetFolder(row) : null
  }

normalizedAssetFolderId(kind: SealAssetKind, folderId: string | undefined) {
    if (kind !== 'stamp') return ''

    const id = folderId?.trim() ?? ''
    if (!id) return ''
    const folder = this.getAssetFolder(id)
    if (!folder) {
      throw new HttpError(400, '印章文件夹不存在')
    }

    return folder.id
  }

requireAssetFolder(folderId: string) {
    const folder = this.getAssetFolder(folderId)
    if (!folder) {
      throw new HttpError(404, '印章文件夹不存在')
    }

    return folder
  }

getAssetVersion(id: string): SealAssetVersion | null {
    const assetId = id.trim()
    if (!assetId) return null
    const row = this.db.prepare('select * from seal_asset_versions where id = ?').get(assetId) as AssetRow | undefined

    return row ? mapAsset(row) : null
  }

assertCanReadAssetImage(asset: SealAssetVersion, actor: SealActor) {
    if (asset.kind === 'signature' && asset.ownerAuthUserId !== actor.authUserId) {
      throw new HttpError(404, '印章或签名不存在')
    }
  }

requireLayerAssetsForActor(layers: SealLayer[], actor: SealActor, caseId?: string): LayerAssetValidationResult {
    const record = caseId ? this.requireCaseForActor(caseId, actor, 'edit') : null
    const allowedAssetIds = new Set(record?.allowedStampAssetIds ?? [])
    if (record?.source === 'feishu' && (!record.companyFolderId || allowedAssetIds.size === 0)) {
      throw new HttpError(409, '无法核验该任务获批的电子印章，请联系管理员检查历史映射')
    }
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
        const existing = this.getAssetVersion(assetVersionId)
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
      if (asset.kind === 'stamp' && !this.hasPermission(actor, 'asset.stamp.use')) {
        throw new HttpError(403, `Seal 权限不足：${permissionLabel('asset.stamp.use')}`)
      }
      if (asset.kind === 'signature' && !this.hasPermission(actor, 'asset.signature.use')) {
        throw new HttpError(403, `Seal 权限不足：${permissionLabel('asset.signature.use')}`)
      }
      if (asset.kind === 'signature' && asset.ownerAuthUserId !== actor.authUserId) {
        throw new HttpError(403, '无权使用其他用户的签名')
      }
      if (record?.source === 'feishu' && (asset.kind !== 'stamp' || !allowedAssetIds.has(asset.assetId))) {
        throw new HttpError(403, '只能使用飞书审批流程指定的印章')
      }
      if (record?.source === 'feishu') {
        const latest = this.db.prepare('select id, enabled, folder_id from seal_asset_versions where asset_id = ? order by rowid desc limit 1').get(asset.assetId) as { id: string; enabled: number; folder_id: string } | undefined
        if (!latest || latest.id !== asset.id || latest.enabled !== 1) throw new HttpError(409, '流程指定的印章版本已失效，请重新选择有效印章')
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

recoverInterruptedFeishuBatchFinalizations() {
    const interrupted = this.db.prepare(
      `select id, finalization_attempt_id from seal_feishu_approval_batches
       where archive_status = 'finalizing' and finalization_attempt_id <> ''`,
    ).all() as unknown as Array<{ id: string; finalization_attempt_id: string }>
    for (const item of interrupted) {
      const pending = this.storagePath('archive', '.pending', item.id, item.finalization_attempt_id)
      const published = this.storagePath('archive', 'batches', item.id, item.finalization_attempt_id)
      this.removeBatchFinalizationDirectory(pending)
      this.removeBatchFinalizationDirectory(published)
      this.db.prepare(
        `update seal_feishu_approval_batches
         set archive_status = 'active', finalization_attempt_id = '', updated_at = ?
         where id = ? and archive_status = 'finalizing'`,
      ).run(nowIso(), item.id)
    }
  }

batchRows(batchId: string) {
    return this.db.prepare(
      `select c.*, ${CASE_BATCH_METADATA_COLUMNS}, i.attachment_index, i.completion_status, i.completed_layers_revision, i.completed_at, i.archived_at as item_archived_at,
              b.archive_status, b.finalization_attempt_id, b.finalized_at
       from seal_feishu_approval_batches b
       join seal_feishu_batch_items i on i.batch_id = b.id
       join seal_cases c on c.id = i.case_id
       ${CASE_BATCH_METADATA_JOIN_C}
       where b.id = ?
       order by i.attachment_index asc`,
    ).all(batchId) as unknown as Array<CaseRow & { attachment_index: number; completion_status: string; completed_layers_revision: number; completed_at: string; item_archived_at: string; archive_status: string; finalization_attempt_id: string; finalized_at: string }>
  }

requireBatchRecords(batchId: string, actor: SealActor, action: SealCaseAction) {
    const rows = this.batchRows(batchId)
    if (rows.length === 0) throw new HttpError(404, '飞书用印批次不存在')
    const records = rows.map((row) => ({ row, record: mapCase(row) }))
    for (const item of records) {
      const requiredAction = action === 'finalize' && item.record.status === 'archived' ? 'download' : action
      if (!this.canAccessCase(item.record, actor, requiredAction)) throw new HttpError(403, '无权访问该飞书用印批次')
    }
    return records
  }

workbenchFromRecords(batchId: string, records: ReturnType<typeof this.requireBatchRecords>, actor: SealActor): FeishuBatchWorkbench {
    const archiveStatus = records[0]?.row.archive_status === 'archived' ? 'archived' : records[0]?.row.archive_status === 'finalizing' ? 'finalizing' : 'active'
    const attachments: FeishuBatchWorkbench['attachments'] = records.map(({ row, record }) => ({
      case: record,
      attachmentIndex: row.attachment_index,
      completionStatus: record.feishuCompletionStatus ?? 'pending',
      completedAt: row.completed_at,
      completedLayersRevision: row.completed_layers_revision,
    }))
    const completedCount = attachments.filter((item) => item.completionStatus !== 'pending').length
    const allCompleted = attachments.length > 0 && completedCount === attachments.length
    const canFinalize = archiveStatus === 'active' && allCompleted && records.every(({ record }) => record.status !== 'closed') && records.every(({ record }) => (
      record.status === 'archived' ? this.canAccessCase(record, actor, 'download') : this.canAccessCase(record, actor, 'finalize')
    ))
    return { batchId, archiveStatus, totalCount: attachments.length, completedCount, allCompleted, canFinalize, attachments }
  }

assertBatchFinalizable(records: ReturnType<typeof this.requireBatchRecords>, actor: SealActor) {
    for (const { row, record } of records) {
      if (record.status === 'archived') continue
      assertDraft(record)
      assertWorkingPaperPrepared(record)
      if (row.completion_status !== 'completed' || row.completed_layers_revision !== record.layersRevision) {
        throw new HttpError(409, '请先完成全部附件后再批量归档')
      }
      if (!record.normalizedPdfPath || record.layers.length === 0) {
        throw new HttpError(409, '请先完成全部附件后再批量归档')
      }
      const validated = this.requireLayerAssetsForActor(record.layers, actor, record.id)
      assertStampCoverage(record, validated.layers)
    }
    if (!records.some(({ record }) => record.status !== 'archived')) {
      throw new HttpError(409, '飞书批次没有可归档附件')
    }
  }

close(): void {
      this.db.close()
    }

checkHealth(): void {
      this.db.prepare('select 1').get()
    }

provisionPlatformUserProfile(authUserId: string, input: ProvisionPlatformUserProfileInput): SealProfile {
      const normalizedAuthUserId = authUserId.trim()
      const username = input.username.trim()
      const displayName = input.displayName.trim() || username
      const timestamp = nowIso()

      if (!normalizedAuthUserId || !username) {
        throw new HttpError(400, 'Seal profile 初始化参数无效')
      }

      this.db.prepare(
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
    }

listProfiles(): SealProfile[] {
      const rows = this.db.prepare(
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
    }

setSealRole(authUserId: string, input: SetSealRoleInput): SealPermissionState {
      if (input.isPlatformAdmin) {
        throw new HttpError(409, '平台管理员在 Seal 中始终是管理员')
      }
      const profile = this.findProfileByAuthUserId(authUserId)
      const timestamp = nowIso()
      this.db.prepare('update seal_profiles set role = ?, updated_at = ? where auth_user_id = ?').run(
        input.role,
        timestamp,
        profile.authUserId,
      )
      this.recordAuditLog('', input.actor, 'platform_role_updated', {
        targetAuthUserId: profile.authUserId,
        previousRole: profile.role,
        nextRole: input.role,
      })

      return this.permissionState(profile.authUserId)
    }

setProfileStatus(authUserId: string, input: SetProfileStatusInput): SealPermissionState {
      if (input.isPlatformAdmin) {
        throw new HttpError(409, '平台管理员在 Seal 中始终启用')
      }
      const profile = this.findProfileByAuthUserId(authUserId)
      const timestamp = nowIso()

      this.db.exec('begin')
      try {
        this.db.prepare('update seal_profiles set status = ?, updated_at = ? where auth_user_id = ?').run(
          input.status,
          timestamp,
          profile.authUserId,
        )
        this.recordAuditLog('', input.actor, 'platform_profile_status_updated', {
          targetAuthUserId: profile.authUserId,
          previousStatus: profile.status,
          nextStatus: input.status,
        })
        this.db.exec('commit')
      } catch (error) {
        this.db.exec('rollback')
        throw error
      }

      return this.permissionState(profile.authUserId)
    }

setPermissionOverrides(authUserId: string, input: SetPermissionOverridesInput): SealPermissionState {
      if (input.isPlatformAdmin) {
        throw new HttpError(409, '平台管理员始终拥有 Seal 全部权限')
      }
      const profile = this.findProfileByAuthUserId(authUserId)
      const nextOverrides = normalizePermissionOverrides(input.overrides)
      const previousOverrides = this.listPermissionOverrides(profile.authUserId)
      const timestamp = nowIso()

      this.db.exec('begin')
      try {
        this.db.prepare('delete from seal_permission_overrides where auth_user_id = ?').run(profile.authUserId)
        const insert = this.db.prepare(
          `insert into seal_permission_overrides(auth_user_id, permission_key, effect, created_at, updated_at)
           values(?, ?, ?, ?, ?)`,
        )
        for (const override of nextOverrides) {
          insert.run(profile.authUserId, override.key, override.effect, timestamp, timestamp)
        }
        this.db.prepare('update seal_profiles set updated_at = ? where auth_user_id = ?').run(timestamp, profile.authUserId)
        this.db.exec('commit')
      } catch (error) {
        this.db.exec('rollback')
        throw error
      }

      this.recordAuditLog('', input.actor, 'platform_permission_overrides_updated', {
        targetAuthUserId: profile.authUserId,
        previousOverrides,
        nextOverrides,
      })

      return this.permissionState(profile.authUserId)
    }

createCase(input: SealCaseInput, actor: SealActor): SealCaseRecord {
      const normalized = normalizeCaseInput(input)
      const timestamp = nowIso()
      const id = createId('seal-case')

      this.db.prepare(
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

      const record = this.requireCase(id)
      indexCase(this.db, record)
      this.recordAuditLog(id, actor, 'case_created', { title: record.title })

      return record
    }

updateCaseInfo(caseId: string, input: SealCaseInput, actor: SealActor): SealCaseRecord {
      const record = this.requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      assertManualCase(record)
      const normalized = normalizeCaseInput(input)
      this.db.prepare(
        `update seal_cases
         set title = ?,
             seal_reason = ?,
             oa_external_ref = ?,
             updated_at = ?
         where id = ?`,
      ).run(normalized.title, normalized.sealReason, normalized.oaExternalRef, nowIso(), record.id)

      const updated = this.requireCase(record.id)
      indexCase(this.db, updated)
      this.recordAuditLog(record.id, actor, 'case_info_updated', { title: updated.title })

      return updated
    }

transferInboxCase(caseId: string, targetAuthUserId: string, actor: SealActor): SealCaseRecord {
      const record = this.requireCase(caseId)
      const isAdmin = this.hasGlobalCaseReadAccess(actor)
      const canTransfer = record.operatorAuthUserId === actor.authUserId || isAdmin
      if (!canTransfer) {
        throw new HttpError(403, '只有待办当前负责人或 Seal 管理员可以转交')
      }
      if (record.source !== 'feishu' || record.status === 'archived' || record.status === 'closed') {
        throw new HttpError(409, '只有收件箱内未归档的飞书待办可以转交')
      }
      const timestamp = nowIso()
      this.db.exec('begin immediate')
      try {
        const current = this.requireCase(record.id)
        const canStillTransfer = current.operatorAuthUserId === actor.authUserId || isAdmin
        if (!canStillTransfer) {
          throw new HttpError(409, '待办负责人已变更，请刷新收件箱后重试')
        }
        if (current.source !== 'feishu' || current.status === 'archived' || current.status === 'closed') {
          throw new HttpError(409, '待办状态已变更，请刷新收件箱后重试')
        }
        if (current.feishuBatchId) {
          const batch = this.db.prepare('select archive_status from seal_feishu_approval_batches where id = ?').get(current.feishuBatchId) as { archive_status: string } | undefined
          if (batch?.archive_status === 'finalizing') throw new HttpError(409, '该飞书批次正在批量归档，暂不能转交')
        }
        const target = this.findProfileByAuthUserId(targetAuthUserId)
        if (target.status !== 'active') {
          throw new HttpError(409, '目标用户未开通或已停用 Seal')
        }
        if (target.authUserId === current.operatorAuthUserId && !current.feishuBatchId) {
          throw new HttpError(409, '待办已在该用户的收件箱内')
        }
        const batchCases = current.feishuBatchId
          ? this.db.prepare(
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
        const update = this.db.prepare(
          `update seal_cases
           set operator_auth_user_id = ?,
               operator_username = ?,
               operator_display_name = ?,
               updated_at = ?
           where id = ?`,
        )
        for (const item of activeRecords) {
          update.run(target.authUserId, target.username, target.displayName, timestamp, item.id)
          const updatedItem = this.requireCase(item.id)
          indexCase(this.db, updatedItem)
          this.recordAuditLog(item.id, actor, 'case_transferred', {
            previousAuthUserId: item.operatorAuthUserId,
            targetAuthUserId: target.authUserId,
            batchId: current.feishuBatchId,
          })
        }
        const updated = this.requireCase(current.id)
        this.db.exec('commit')
        return updated
      } catch (error) {
        this.db.exec('rollback')
        throw error
      }
    }

closeInboxCase(caseId: string, actor: SealActor, reason: string): { case: SealCaseRecord; cases: SealCaseRecord[] } {
      return this.removeInboxTask(caseId, actor, reason, false)
    }

dismissInboxCase(caseId: string, actor: SealActor): { case: SealCaseRecord; cases: SealCaseRecord[] } {
      return this.removeInboxTask(caseId, actor, '已完成，移出收件箱', true)
    }

removeInboxTask(caseId: string, actor: SealActor, reason: string, requireCompleted: boolean): { case: SealCaseRecord; cases: SealCaseRecord[] } {
      this.requirePermission(actor, 'case.delete_draft')
      this.requirePermission(actor, 'page.drafts')
      const record = this.requireCase(caseId)
      const isAdmin = this.hasGlobalCaseReadAccess(actor)
      if (record.operatorAuthUserId !== actor.authUserId && !isAdmin) {
        throw new HttpError(403, '只有待办当前负责人或 Seal 管理员可以关闭该用印任务')
      }
      if (typeof reason !== 'string' || !reason.trim()) throw new HttpError(400, '请填写关闭原因')
      this.db.exec('begin immediate')
      try {
        this.requirePermission(actor, 'case.delete_draft')
        this.requirePermission(actor, 'page.drafts')
        const current = this.requireCase(caseId)
        if (current.operatorAuthUserId !== actor.authUserId && !this.hasGlobalCaseReadAccess(actor)) {
          throw new HttpError(409, '待办负责人已变更，请刷新收件箱后重试')
        }
        if (current.source !== 'feishu' || current.status === 'archived' || current.status === 'closed') {
          throw new HttpError(409, '只有收件箱内未归档的飞书待办可以关闭')
        }
        const rows = current.feishuBatchId ? this.batchRows(current.feishuBatchId) : []
        if (current.feishuBatchId) {
          const caseCount = this.db.prepare('select count(*) as count from seal_cases where feishu_batch_id = ?').get(current.feishuBatchId) as { count: number }
          if (rows.length !== caseCount.count || !rows.some((row) => row.id === current.id)) throw new HttpError(409, '待办附件已变更，请刷新收件箱后重试')
        }
        if (rows.some((row) => row.archive_status === 'finalizing')) throw new HttpError(409, '该飞书批次正在批量归档，暂不能关闭')
        const records = current.feishuBatchId ? rows.map(mapCase) : [current]
        if (rows.some((row) => row.archive_status === 'archived' || row.completion_status === 'archived') || records.some((item) => item.status === 'archived' || item.status === 'closed' || item.source !== 'feishu')) {
          throw new HttpError(409, '该飞书批次包含已归档或已关闭附件，不能关闭剩余待办')
        }
        if (!this.hasGlobalCaseReadAccess(actor) && records.some((item) => item.operatorAuthUserId !== actor.authUserId)) {
          throw new HttpError(403, '该批次待办已被拆分，请联系 Seal 管理员统一关闭')
        }
        if (requireCompleted && (!current.feishuBatchId || records.some((item) => item.feishuCompletionStatus !== 'completed'))) {
          throw new HttpError(409, '请先完成全部附件后再移出收件箱')
        }
        const timestamp = nowIso()
        for (const item of records) {
          const summary = { ...item.summaryJson, closeReason: reason.trim(), closedAt: timestamp, closedBy: actor.authUserId }
          this.db.prepare(`update seal_cases set status = 'closed', summary_json = ?, updated_at = ? where id = ?`)
            .run(JSON.stringify(summary), timestamp, item.id)
          const updated = this.requireCase(item.id)
          indexCase(this.db, updated)
          this.recordAuditLog(item.id, actor, requireCompleted ? 'case_dismissed' : 'case_closed', {
            batchId: current.feishuBatchId, feishuInstanceCode: item.feishuInstanceCode, previousStatus: item.status, closeReason: reason.trim(),
          })
        }
        const cases = records.map((item) => this.requireCase(item.id))
        const updated = cases.find((item) => item.id === caseId)!
        this.db.exec('commit')
        return { case: updated, cases }
      } catch (error) {
        this.db.exec('rollback')
        throw error
      }
    }

deleteCase(caseId: string, actor: SealActor): { deletedCaseId: string } {
      const record = this.requireCaseForActor(caseId, actor, 'delete')
      if (record.source === 'feishu') {
        throw new HttpError(409, '飞书待办不能彻底删除，请关闭任务或将已完成任务移出收件箱')
      }
      if (record.status === 'archived') {
        throw new HttpError(409, '正式归档记录不能删除')
      }

      const quarantined = this.quarantineStoredPaths([
        record.approvalProofPath,
        record.sourceFilePath,
        record.normalizedPdfPath,
        record.previewPdfPath,
        record.archivedPdfPath,
      ], record.id)
      let transactionStarted = false
      try {
        this.db.exec('begin immediate')
        transactionStarted = true
        this.db.prepare('delete from seal_cases_fts where case_id = ?').run(record.id)
        this.db.prepare('delete from seal_cases where id = ?').run(record.id)
        this.recordAuditLog(record.id, actor, 'case_deleted', {
          sourceFileName: record.sourceFileName,
          status: record.status,
          title: record.title,
        })
        this.db.exec('commit')
      } catch (error) {
        if (transactionStarted) this.db.exec('rollback')
        quarantined.restore()
        throw error
      }
      try {
        quarantined.purge()
      } catch {
        // The manifest remains on disk and startup cleanup will retry.
      }

      return { deletedCaseId: record.id }
    }

listCases(input: { query?: string; status?: string } = {}, actor?: SealActor): SealCaseRecord[] {
      const status = input.status?.trim()
      const query = input.query?.trim()
      const unrestricted = !actor || this.hasGlobalCaseReadAccess(actor)
      if (query) {
        const ftsQuery = `${query.replaceAll('"', '""')}*`
        if (unrestricted) {
          const rows = this.db
            .prepare(
              `select seal_cases.*, ${CASE_BATCH_METADATA_COLUMNS}, i.attachment_index, i.completion_status, i.completed_layers_revision
               from seal_cases_fts
               join seal_cases on seal_cases.id = seal_cases_fts.case_id
               left join seal_feishu_batch_items i on i.case_id = seal_cases.id and i.batch_id = seal_cases.feishu_batch_id
               ${CASE_BATCH_METADATA_JOIN_CASES}
               where seal_cases_fts match ?
                 and (? = '' or seal_cases.status = ?)
               order by seal_cases.updated_at desc`,
            )
            .all(ftsQuery, status ?? '', status ?? '') as unknown as CaseRow[]

          return mapCases(rows)
        }

        const rows = this.db
          .prepare(
            `select seal_cases.*, ${CASE_BATCH_METADATA_COLUMNS}, i.attachment_index, i.completion_status, i.completed_layers_revision
             from seal_cases_fts
             join seal_cases on seal_cases.id = seal_cases_fts.case_id
             left join seal_feishu_batch_items i on i.case_id = seal_cases.id and i.batch_id = seal_cases.feishu_batch_id
             ${CASE_BATCH_METADATA_JOIN_CASES}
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
        const rows = this.db
          .prepare(
            `select seal_cases.*, ${CASE_BATCH_METADATA_COLUMNS}, i.attachment_index, i.completion_status, i.completed_layers_revision
             from seal_cases
             left join seal_feishu_batch_items i on i.case_id = seal_cases.id and i.batch_id = seal_cases.feishu_batch_id
             ${CASE_BATCH_METADATA_JOIN_CASES}
             where (? = '' or status = ?)
             order by updated_at desc`,
          )
          .all(status ?? '', status ?? '') as unknown as CaseRow[]

        return mapCases(rows)
      }

      const rows = this.db
        .prepare(
          `select seal_cases.*, ${CASE_BATCH_METADATA_COLUMNS}, i.attachment_index, i.completion_status, i.completed_layers_revision
           from seal_cases
           left join seal_feishu_batch_items i on i.case_id = seal_cases.id and i.batch_id = seal_cases.feishu_batch_id
           ${CASE_BATCH_METADATA_JOIN_CASES}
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
    }

async writeStoredFile(scope: string, input: StoredFileInput): Promise<string> {
      const id = createId(scope)
      const extension = extname(input.originalName) || ''
      const target = this.storagePath(scope, `${id}${extension}`)

      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, input.buffer)

      return target
    }

setApprovalProof(caseId: string, file: StoredFileInput, actor: SealActor): SealCaseRecord {
      const record = this.requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      assertManualCase(record)
      if (!file.mimeType.startsWith('image/')) {
        throw new HttpError(400, 'OA 审批截图必须是图片')
      }

      const path = this.storagePath('approval', `${record.id}-${safeFileName(file.originalName)}`)
      mkdirSync(dirname(path), { recursive: true })
      if (record.approvalProofPath !== path) {
        this.removeStoredPath(record.approvalProofPath)
      }
      writeFileSync(path, file.buffer)
      this.db.prepare(
        `update seal_cases
         set approval_proof_path = ?, approval_proof_file_name = ?, updated_at = ?
         where id = ?`,
      ).run(path, safeFileName(file.originalName), nowIso(), record.id)

      const updated = this.updateCaseStatus(this.requireCase(record.id))
      indexCase(this.db, updated)
      this.recordAuditLog(record.id, actor, 'approval_proof_uploaded', { fileName: file.originalName })

      return updated
    }

clearApprovalProof(caseId: string, actor: SealActor): SealCaseRecord {
      const record = this.requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      assertManualCase(record)
      this.removeStoredPath(record.approvalProofPath)
      this.db.prepare(
        `update seal_cases
         set approval_proof_path = '',
             approval_proof_file_name = '',
             updated_at = ?
         where id = ?`,
      ).run(nowIso(), record.id)

      const updated = this.updateCaseStatus(this.requireCase(record.id))
      indexCase(this.db, updated)
      this.recordAuditLog(record.id, actor, 'approval_proof_cleared')

      return updated
    }

setSourceFile(caseId: string, file: StoredFileInput, normalizedPdfPath: string, pageCount: number, actor: SealActor, preparedWorkingPaper = false, expectedLayersRevision?: number, expectedNormalizedPdfPath?: string): SealCaseRecord {
      const record = this.requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      assertManualCase(record)
      const identifier = randomUUID()
      const sourcePath = this.storagePath('source', `${record.id}-${identifier}-${safeFileName(file.originalName)}`)
      const normalizedTargetPath = this.storagePath('normalized', `${record.id}-${identifier}.pdf`)
      let sourceCreated = false
      let normalizedCreated = false
      let committed = false
      try {
        mkdirSync(dirname(sourcePath), { recursive: true })
        mkdirSync(dirname(normalizedTargetPath), { recursive: true })
        copyFileSync(normalizedPdfPath, normalizedTargetPath, constants.COPYFILE_EXCL)
        normalizedCreated = true
        writeFileSync(sourcePath, file.buffer, { flag: 'wx' })
        sourceCreated = true
        this.db.exec('begin immediate')
        try {
          const current = this.requireCaseForActor(caseId, actor, 'edit')
          assertDraft(current)
          assertManualCase(current)
          if ((expectedLayersRevision !== undefined && current.layersRevision !== expectedLayersRevision) || (expectedNormalizedPdfPath !== undefined && current.normalizedPdfPath !== expectedNormalizedPdfPath) || current.layersRevision !== record.layersRevision || current.normalizedPdfPath !== record.normalizedPdfPath) throw new HttpError(409, '工作文档或图层已变更，请刷新后重新上传')
          if (current.feishuBatchId) {
            const batch = this.db.prepare('select archive_status from seal_feishu_approval_batches where id = ?').get(current.feishuBatchId) as { archive_status: string } | undefined
            if (batch?.archive_status === 'finalizing' || batch?.archive_status === 'archived') throw new HttpError(409, '该批次正在归档或已归档，不能替换附件')
          }
          const replacing = Boolean(current.sourceFilePath || current.normalizedPdfPath)
          const summary = { ...current.summaryJson, workingPaperVersion: preparedWorkingPaper ? WORKING_PAPER_VERSION : undefined, workingPaperResizedLayerIds: [] }
          const result = this.db.prepare(
            `update seal_cases set source_file_path = ?, source_file_name = ?, normalized_pdf_path = ?, preview_pdf_path = '', page_count = ?, layers_json = ?, layers_revision = layers_revision + 1, summary_json = ?, updated_at = ? where id = ? and layers_revision = ? and normalized_pdf_path = ? and status = ?`,
          ).run(sourcePath, safeFileName(file.originalName), normalizedTargetPath, Math.max(1, pageCount), JSON.stringify(replacing ? [] : current.layers), JSON.stringify(summary), nowIso(), current.id, current.layersRevision, current.normalizedPdfPath, current.status)
          if (result.changes !== 1) throw new HttpError(409, '工作文档已变更，请刷新后重新上传')
          if (current.feishuBatchId) this.db.prepare(`update seal_feishu_batch_items set completion_status = 'pending', completed_layers_revision = 0, completed_at = '' where batch_id = ? and case_id = ?`).run(current.feishuBatchId, current.id)
          const updated = this.updateCaseStatus(this.requireCase(current.id))
          indexCase(this.db, updated)
          this.recordAuditLog(current.id, actor, 'source_file_uploaded', { fileName: file.originalName, pageCount, replaced: replacing })
          this.db.exec('commit')
          committed = true
        } catch (error) {
          this.db.exec('rollback')
          throw error
        }
      } finally {
        if (!committed) {
          if (sourceCreated) this.removeStoredPath(sourcePath)
          if (normalizedCreated) this.removeStoredPath(normalizedTargetPath)
        }
      }
      // Only consume a task-created pending input; historical files remain immutable.
      if (normalizedPdfPath !== record.normalizedPdfPath && normalizedPdfPath.startsWith(this.storagePath('normalized', '.pending-'))) this.removeStoredPath(normalizedPdfPath)
      return this.requireCase(record.id)
    }

clearSourceFile(caseId: string, actor: SealActor): SealCaseRecord {
      const record = this.requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      assertManualCase(record)
      this.removeStoredPath(record.sourceFilePath)
      this.removeStoredPath(record.normalizedPdfPath)
      this.db.prepare(
        `update seal_cases
         set source_file_path = '',
             source_file_name = '',
             normalized_pdf_path = '',
             page_count = 0,
             layers_json = '[]',
             updated_at = ?
         where id = ?`,
      ).run(nowIso(), record.id)

      const updated = this.updateCaseStatus(this.requireCase(record.id))
      indexCase(this.db, updated)
      this.recordAuditLog(record.id, actor, 'source_file_cleared')

      return updated
    }

prepareA4WorkingPaper(caseId: string, actor: SealActor, previewRenderer?: PreviewPdfRenderer): Promise<SealCaseRecord> {
      this.requirePermission(actor, 'case.layers.manage')
      this.requireCaseForActor(caseId, actor, 'edit')
      const previous = this.workingPaperPreparations.get(caseId)
      const queued = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(() => this.prepareA4WorkingPaperOnce(caseId, actor, previewRenderer)).finally(() => {
        if (this.workingPaperPreparations.get(caseId) === queued) this.workingPaperPreparations.delete(caseId)
      })
      this.workingPaperPreparations.set(caseId, queued)
      return queued
    }

private async prepareA4WorkingPaperOnce(caseId: string, actor: SealActor, previewRenderer?: PreviewPdfRenderer): Promise<SealCaseRecord> {
      const record = this.requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      if (!record.normalizedPdfPath) throw new HttpError(409, '请先上传合同文件')
      const assertBatchActive = (current: SealCaseRecord) => {
        if (!current.feishuBatchId) return
        const batch = this.db.prepare('select archive_status from seal_feishu_approval_batches where id = ?').get(current.feishuBatchId) as { archive_status: string } | undefined
        if (batch?.archive_status === 'finalizing' || batch?.archive_status === 'archived') throw new HttpError(409, '该飞书批次正在归档或已归档，不能修改工作文档')
      }
      assertBatchActive(record)
      const sourceBytes = await readFile(record.normalizedPdfPath)
      const prepared = await isA4WorkingPaper(sourceBytes)
      if (prepared && record.summaryJson.workingPaperVersion === WORKING_PAPER_VERSION) {
        const current = this.requireCaseForActor(caseId, actor, 'edit')
        assertDraft(current)
        assertBatchActive(current)
        if (current.normalizedPdfPath !== record.normalizedPdfPath || current.previewPdfPath !== record.previewPdfPath) throw new HttpError(409, '工作文档已变更，请刷新后重新打开')
        return current
      }
      if (record.source === 'feishu' && !previewRenderer) throw new HttpError(503, 'A4 工作文档预览服务未配置')
      const converted = prepared ? null : await normalizeA4WorkingPaper(sourceBytes, record.source === 'feishu' ? 'media' : 'crop')
      const workingBytes = converted?.bytes ?? sourceBytes
      let layers: SealLayer[]
      try {
        layers = converted ? layersOnA4Paper(record.layers, converted.frames) : record.layers
      } catch (error) {
        throw new HttpError(409, error instanceof Error ? error.message : '已有图层无法换算到 A4 页面')
      }
      const workingPaperResizedLayerIds = converted ? layers.filter((layer, index) => {
        const frame = converted.frames[layer.pageIndex]
        const previous = record.layers[index]
        return Math.abs(previous.widthRatio * frame.sourceWidth - layer.widthRatio * frame.width) > 0.01
          || Math.abs(previous.heightRatio * frame.sourceHeight - layer.heightRatio * frame.height) > 0.01
      }).map((layer) => layer.id) : []
      const identifier = randomUUID()
      const normalizedPath = this.storagePath('normalized', `${caseId}-a4-${identifier}.pdf`)
      const previewPath = record.source === 'feishu' ? this.storagePath('preview', `${caseId}-a4-${identifier}.pdf`) : ''
      let committed = false
      try {
        await mkdir(dirname(normalizedPath), { recursive: true })
        await writeFile(normalizedPath, workingBytes, { flag: 'wx' })
        if (previewPath) {
          const preview = await previewRenderer!(workingBytes)
          await mkdir(dirname(previewPath), { recursive: true })
          await writeFile(previewPath, preview, { flag: 'wx' })
        }
        this.db.exec('begin immediate')
        try {
          const current = this.requireCaseForActor(caseId, actor, 'edit')
          assertDraft(current)
          assertBatchActive(current)
          if (current.layersRevision !== record.layersRevision || current.normalizedPdfPath !== record.normalizedPdfPath || current.previewPdfPath !== record.previewPdfPath || current.status !== record.status) {
            throw new HttpError(409, '工作文档或图层已变更，请刷新后重新打开')
          }
          const timestamp = nowIso()
          const summary = { ...current.summaryJson, workingPaperVersion: WORKING_PAPER_VERSION, workingPaperResizedLayerIds }
          const result = this.db.prepare(`update seal_cases set normalized_pdf_path = ?, preview_pdf_path = ?, layers_json = ?, layers_revision = layers_revision + 1, summary_json = ?, updated_at = ? where id = ? and normalized_pdf_path = ? and layers_revision = ? and status = ?`).run(normalizedPath, previewPath, JSON.stringify(layers), JSON.stringify(summary), timestamp, caseId, record.normalizedPdfPath, record.layersRevision, record.status)
          if (result.changes !== 1) throw new HttpError(409, '工作文档已变更，请刷新后重新打开')
          if (current.feishuBatchId) {
            this.db.prepare(`update seal_feishu_batch_items set completion_status = 'pending', completed_layers_revision = 0, completed_at = '' where batch_id = ? and case_id = ?`).run(current.feishuBatchId, caseId)
          }
          this.recordAuditLog(caseId, actor, 'a4_working_paper_prepared', { previousLayersRevision: record.layersRevision, layerCount: layers.length, workingPaperResizedLayerIds })
          this.db.exec('commit')
          committed = true
        } catch (error) {
          this.db.exec('rollback')
          throw error
        }
        return this.requireCase(caseId)
      } finally {
        if (!committed) {
          await rm(normalizedPath, { force: true })
          if (previewPath) await rm(previewPath, { force: true })
        }
      }
    }

setLayers(caseId: string, layers: SealLayer[], actor: SealActor, expectedLayersRevision?: number): SealCaseRecord {
      const record = this.requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      const checkRevision = (current: SealCaseRecord) => {
        if (current.summaryJson.workingPaperVersion === WORKING_PAPER_VERSION && expectedLayersRevision === undefined) throw new HttpError(409, '工作文档版本已更新，请刷新工作台后再保存')
        if (expectedLayersRevision !== undefined && (!Number.isInteger(expectedLayersRevision) || expectedLayersRevision < 0)) throw new HttpError(400, '图层版本无效')
        if (expectedLayersRevision !== undefined && current.layersRevision !== expectedLayersRevision) throw new HttpError(409, '图层已变更，请刷新工作台后再保存')
      }
      checkRevision(record)
      const validated = this.requireLayerAssetsForActor(layers, actor, record.id)
      const nextLayersJson = JSON.stringify(validated.layers)
      if (nextLayersJson === JSON.stringify(record.layers)) return record
      if (record.source === 'feishu' && record.feishuBatchId) {
        const batch = this.db.prepare('select archive_status from seal_feishu_approval_batches where id = ?').get(record.feishuBatchId) as { archive_status: string } | undefined
        if (batch?.archive_status === 'finalizing') throw new HttpError(409, '该飞书批次正在批量归档，暂不能修改附件')
      }
      const timestamp = nowIso()
      this.db.exec('begin immediate')
      try {
        const current = this.requireCaseForActor(caseId, actor, 'edit')
        assertDraft(current)
        checkRevision(current)
        this.requireLayerAssetsForActor(layers, actor, current.id)
        if (record.source === 'feishu' && record.feishuBatchId) {
          const batch = this.db.prepare('select archive_status from seal_feishu_approval_batches where id = ?').get(record.feishuBatchId) as { archive_status: string } | undefined
          if (batch?.archive_status === 'finalizing') throw new HttpError(409, '该飞书批次正在批量归档，暂不能修改附件')
        }
        this.db.prepare('update seal_cases set layers_json = ?, layers_revision = layers_revision + 1, updated_at = ? where id = ?').run(nextLayersJson, timestamp, record.id)
        if (record.source === 'feishu' && record.feishuBatchId) {
          this.db.prepare(
            `update seal_feishu_batch_items
             set completion_status = 'pending', completed_layers_revision = 0, completed_at = ''
             where batch_id = ? and case_id = ?`,
          ).run(record.feishuBatchId, record.id)
        }
        this.db.exec('commit')
      } catch (error) {
        this.db.exec('rollback')
        throw error
      }
      const updated = this.requireCase(record.id)
      indexCase(this.db, updated)
      this.recordAuditLog(record.id, actor, 'layers_updated', { layerCount: layers.length })

      return updated
    }

finalizeCase(caseId: string, archivedPdfPath: string, actor: SealActor, expectedLayersRevision?: number, expectedNormalizedPdfPath?: string): SealCaseRecord {
      const record = this.requireCaseForActor(caseId, actor, 'finalize')
      this.db.exec('begin immediate')
      try {
        this.requirePermission(actor, 'case.finalize')
        const current = this.requireCaseForActor(caseId, actor, 'finalize')
        assertDraft(current)
        assertWorkingPaperPrepared(current)
        if (current.status !== record.status || current.sourceFilePath !== record.sourceFilePath || current.source !== record.source || current.layersRevision !== record.layersRevision || current.normalizedPdfPath !== record.normalizedPdfPath
          || (expectedLayersRevision !== undefined && expectedLayersRevision !== current.layersRevision) || (expectedNormalizedPdfPath !== undefined && expectedNormalizedPdfPath !== current.normalizedPdfPath)) throw new HttpError(409, '工作文档或图层已变更，请保存后重新归档')
        if (current.source === 'manual' && !current.approvalProofPath) throw new HttpError(400, '请先上传 OA 审批截图')
        if (!current.normalizedPdfPath) throw new HttpError(400, '请先上传合同文件')
        if (current.layers.length === 0) throw new HttpError(400, '请先放置至少一个印章、签名或日期')
        const validated = this.requireLayerAssetsForActor(current.layers, actor, current.id)
        assertStampCoverage(current, validated.layers)
        const timestamp = nowIso()
        const result = this.db.prepare(
          `update seal_cases set archived_pdf_path = ?, status = 'archived', archived_at = ?, updated_at = ? where id = ? and status = ? and layers_revision = ? and normalized_pdf_path = ? and source_file_path = ?`,
        ).run(archivedPdfPath, timestamp, timestamp, current.id, current.status, current.layersRevision, current.normalizedPdfPath, current.sourceFilePath)
        if (result.changes !== 1) throw new HttpError(409, '工作文档或图层已变更，请保存后重新归档')
        const updated = this.requireCase(current.id)
        indexCase(this.db, updated)
        this.recordAuditLog(current.id, actor, 'case_finalized', { archivedPdfPath, usedAssets: usedAssetDetails(validated.layers) })
        this.db.exec('commit')
        return updated
      } catch (error) {
        this.db.exec('rollback')
        throw error
      }
    }

getFeishuBatchWorkbench(batchId: string, actor: SealActor, action: SealCaseAction = 'read'): FeishuBatchWorkbench {
      const records = this.requireBatchRecords(batchId, actor, action)
      return this.workbenchFromRecords(batchId, records, actor)
    }

completeFeishuBatchItem(batchId: string, caseId: string, expectedLayersRevision: number, actor: SealActor): FeishuBatchWorkbench {
      if (!Number.isInteger(expectedLayersRevision) || expectedLayersRevision < 0) throw new HttpError(400, '图层版本无效')
      const initial = this.requireBatchRecords(batchId, actor, 'finalize')
      const target = initial.find((item) => item.record.id === caseId)
      if (!target || target.record.source !== 'feishu' || target.record.feishuBatchId !== batchId) throw new HttpError(404, '飞书批次附件不存在')
      if (target.row.archive_status === 'finalizing') throw new HttpError(409, '该飞书批次正在批量归档')
      assertDraft(target.record)
      assertWorkingPaperPrepared(target.record)
      if (!target.record.normalizedPdfPath || target.record.layers.length === 0) throw new HttpError(409, '请先放置至少一个印章、签名或日期')
      if (target.record.layersRevision !== expectedLayersRevision) throw new HttpError(409, '附件图层已变更，请保存后重新完成')
      const validated = this.requireLayerAssetsForActor(target.record.layers, actor, target.record.id)
      assertStampCoverage(target.record, validated.layers)
      const timestamp = nowIso()
      this.db.exec('begin immediate')
      try {
        const currentRecords = this.requireBatchRecords(batchId, actor, 'finalize')
        const currentItem = currentRecords.find((item) => item.record.id === caseId)
        if (!currentItem) throw new HttpError(404, '飞书批次附件不存在')
        if (currentItem.row.archive_status !== 'active') throw new HttpError(409, '该飞书批次正在归档或已归档，不能完成附件')
        const current = currentItem.record
        assertDraft(current)
        assertWorkingPaperPrepared(current)
        if (!current.normalizedPdfPath || current.layers.length === 0) throw new HttpError(409, '请先放置至少一个印章、签名或日期')
        if (current.layersRevision !== expectedLayersRevision) throw new HttpError(409, '附件图层已变更，请保存后重新完成')
        const currentValidated = this.requireLayerAssetsForActor(current.layers, actor, current.id)
        assertStampCoverage(current, currentValidated.layers)
        this.db.prepare(
          `update seal_feishu_batch_items
           set completion_status = 'completed', completed_layers_revision = ?, completed_at = ?
           where batch_id = ? and case_id = ?`,
        ).run(expectedLayersRevision, timestamp, batchId, caseId)
        this.recordAuditLog(caseId, actor, 'feishu_batch_item_completed', { batchId, layersRevision: expectedLayersRevision })
        this.db.exec('commit')
      } catch (error) {
        this.db.exec('rollback')
        throw error
      }
      return this.workbenchFromRecords(batchId, this.requireBatchRecords(batchId, actor, 'finalize'), actor)
    }

claimFeishuBatchForFinalization(batchId: string, actor: SealActor): { attemptId: string; cases: Array<{ record: SealCaseRecord; attachmentIndex: number }> } {
      const initial = this.requireBatchRecords(batchId, actor, 'finalize')
      const workbench = this.workbenchFromRecords(batchId, initial, actor)
      if (workbench.archiveStatus === 'archived') return { attemptId: '', cases: initial.map(({ row, record }) => ({ record, attachmentIndex: row.attachment_index })) }
      if (workbench.archiveStatus === 'finalizing') throw new HttpError(409, '该飞书批次正在批量归档')
      this.assertBatchFinalizable(initial, actor)
      const attemptId = createId('feishu-finalize')
      this.db.exec('begin immediate')
      try {
        const active = this.requireBatchRecords(batchId, actor, 'finalize')
        const current = this.workbenchFromRecords(batchId, active, actor)
        if (current.archiveStatus !== 'active') throw new HttpError(409, '该飞书批次状态已变更，请刷新后重试')
        this.assertBatchFinalizable(active, actor)
        this.db.prepare(
          `update seal_feishu_approval_batches
           set archive_status = 'finalizing', finalization_attempt_id = ?, updated_at = ?
           where id = ?`,
        ).run(attemptId, nowIso(), batchId)
        this.db.exec('commit')
        return { attemptId, cases: active.map(({ row, record }) => ({ record, attachmentIndex: row.attachment_index })) }
      } catch (error) {
        this.db.exec('rollback')
        throw error
      }
    }

finalizeFeishuBatch(batchId: string, attemptId: string, files: Array<{ caseId: string; path: string; attachmentIndex: number }>, actor: SealActor): { batch: FeishuBatchWorkbench; files: FeishuBatchFinalizeFile[] } {
      const fileByCaseId = new Map(files.map((file) => [file.caseId, file]))
      let publishedDirectory = ''
      let pendingDirectory = ''
      this.db.exec('begin immediate')
      try {
        const records = this.requireBatchRecords(batchId, actor, 'finalize')
        const batch = records[0]?.row
        if (!batch) throw new HttpError(404, '飞书用印批次不存在')
        if (batch.archive_status === 'archived') {
          this.db.exec('commit')
          return {
            batch: this.workbenchFromRecords(batchId, records, actor),
            files: records.map(({ row, record }) => ({ caseId: record.id, attachmentIndex: row.attachment_index, fileName: safeFileName(record.sourceFileName.replace(/\.[^.]+$/, '') + '-已盖章.pdf') })),
          }
        }
        if (batch.archive_status !== 'finalizing' || batch.finalization_attempt_id !== attemptId) throw new HttpError(409, '批量归档任务已失效，请刷新后重试')
        this.assertBatchFinalizable(records, actor)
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
        const expectedPendingDirectory = this.storagePath('archive', '.pending', batchId, attemptId)
        if (pendingDirectory !== expectedPendingDirectory || files.some((file) => dirname(file.path) !== pendingDirectory)) {
          throw new HttpError(409, '批量归档输出位置无效')
        }
        publishedDirectory = this.storagePath('archive', 'batches', batchId, attemptId)
        mkdirSync(dirname(publishedDirectory), { recursive: true })
        if (existsSync(publishedDirectory)) throw new HttpError(409, '批量归档输出目录已存在')
        renameSync(pendingDirectory, publishedDirectory)
        for (const { row, record } of records) {
          if (record.status === 'archived') continue
          const finalPath = join(publishedDirectory, `${record.id}.pdf`)
          if (!existsSync(finalPath)) throw new HttpError(409, '批量归档文件不存在')
          this.db.prepare(`update seal_cases set archived_pdf_path = ?, status = 'archived', archived_at = ?, updated_at = ? where id = ?`).run(finalPath, timestamp, timestamp, record.id)
          this.db.prepare(`update seal_feishu_batch_items set completion_status = 'archived', archived_at = ? where batch_id = ? and case_id = ?`).run(timestamp, batchId, record.id)
          indexCase(this.db, this.requireCase(record.id))
          this.recordAuditLog(record.id, actor, 'feishu_batch_item_archived', { batchId, attachmentIndex: row.attachment_index })
        }
        this.db.prepare(`update seal_feishu_approval_batches set archive_status = 'archived', finalization_attempt_id = '', finalized_at = ?, updated_at = ? where id = ?`).run(timestamp, timestamp, batchId)
        this.db.exec('commit')
        const refreshed = this.requireBatchRecords(batchId, actor, 'download')
        return {
          batch: this.workbenchFromRecords(batchId, refreshed, actor),
          files: refreshed.map(({ row, record }) => ({ caseId: record.id, attachmentIndex: row.attachment_index, fileName: safeFileName(record.sourceFileName.replace(/\.[^.]+$/, '') + '-已盖章.pdf') })),
        }
      } catch (error) {
        this.db.exec('rollback')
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
    }

releaseFeishuBatchFinalization(batchId: string, attemptId: string): void {
      const claimed = this.db.prepare(
        `select id from seal_feishu_approval_batches
         where id = ? and archive_status = 'finalizing' and finalization_attempt_id = ?`,
      ).get(batchId, attemptId)
      if (!claimed) return
      this.removeBatchFinalizationDirectory(this.storagePath('archive', '.pending', batchId, attemptId))
      this.removeBatchFinalizationDirectory(this.storagePath('archive', 'batches', batchId, attemptId))
      this.db.prepare(`update seal_feishu_approval_batches set archive_status = 'active', finalization_attempt_id = '', updated_at = ? where id = ? and archive_status = 'finalizing' and finalization_attempt_id = ?`).run(nowIso(), batchId, attemptId)
    }

createAssetFolder(input: CreateAssetFolderInput, actor: SealActor): SealAssetFolder {
      assertCanMaintainAssetFolder((key) => this.hasPermission(actor, key))
      const name = normalizeAssetFolderName(input.name)
      const existing = this.db.prepare('select * from seal_asset_folders where kind = ? and name = ?').get('stamp', name) as AssetFolderRow | undefined
      if (existing) {
        throw new HttpError(409, '文件夹名称已存在')
      }

      const id = createId('asset-folder')
      const timestamp = nowIso()
      this.db.prepare(
        `insert into seal_asset_folders(id, kind, name, created_at)
         values(?, 'stamp', ?, ?)`,
      ).run(id, name, timestamp)

      const folder = this.getAssetFolder(id)
      if (!folder) {
        throw new HttpError(500, '印章文件夹创建失败')
      }
      this.recordAuditLog('', actor, 'asset_folder_created', { id: folder.id, name: folder.name })

      return folder
    }

listAssetFolders(): SealAssetFolder[] {
      const rows = this.db
        .prepare(
          `select *
           from seal_asset_folders
           where kind = 'stamp'
           order by name asc, created_at asc`,
        )
        .all() as unknown as AssetFolderRow[]

      return rows.map(mapAssetFolder)
    }

updateAssetFolder(id: string, input: UpdateAssetFolderInput, actor: SealActor): SealAssetFolder {
      assertCanMaintainAssetFolder((key) => this.hasPermission(actor, key))
      const existing = this.requireAssetFolder(id)
      const name = normalizeAssetFolderName(input.name)
      const duplicate = this.db
        .prepare('select * from seal_asset_folders where kind = ? and name = ? and id <> ?')
        .get('stamp', name, existing.id) as AssetFolderRow | undefined
      if (duplicate) {
        throw new HttpError(409, '文件夹名称已存在')
      }

      this.db.prepare('update seal_asset_folders set name = ? where id = ?').run(name, existing.id)
      const folder = this.requireAssetFolder(existing.id)
      this.recordAuditLog('', actor, 'asset_folder_updated', { id: folder.id, name: folder.name, previousName: existing.name })

      return folder
    }

async createAsset(input: CreateAssetInput, actor: SealActor): Promise<SealAssetVersion> {
      if (input.kind === 'stamp' && !this.hasPermission(actor, 'asset.stamp.manage')) {
        throw new HttpError(403, '仅管理员可维护公共印章')
      }
      if (input.kind === 'signature' && !this.hasPermission(actor, 'asset.signature.manage')) {
        throw new HttpError(403, 'Seal 权限不足：个人签名维护')
      }
      if (input.kind === 'signature' && !input.name.trim()) {
        throw new HttpError(400, '签名名称不能为空')
      }

      const folderId = this.normalizedAssetFolderId(input.kind, input.folderId)
      const defaultRotation = normalizeAssetDefaultRotation(input.defaultRotation)
      const image = await normalizeAssetImage(input)
      const id = createId('asset-version')
      const assetId = createId('asset')
      const path = this.storagePath('assets', `${id}.png`)
      const timestamp = nowIso()

      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, image.png)
      this.insertAssetVersion({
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
      this.recordAuditLog('', actor, 'asset_created', { folderId: asset.folderId, kind: asset.kind, name: asset.name })

      return asset
    }

async replaceAssetImage(id: string, input: StoredFileInput, actor: SealActor): Promise<SealAssetVersion> {
      const existing = this.listAssetVersions([id])[0]
      if (!existing) {
        throw new HttpError(404, '印章或签名不存在')
      }
      assertCanMaintainAsset(existing, actor, (key) => this.hasPermission(actor, key))
      if (!existing.enabled) {
        throw new HttpError(409, '该印章图片版本已不是当前版本，请刷新后重试')
      }

      const image = await normalizeAssetImage(input)
      const nextId = createId('asset-version')
      const path = this.storagePath('assets', `${nextId}.png`)
      const timestamp = nowIso()

      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, image.png)
      try {
        this.db.exec('begin immediate')
        const currentRow = this.db.prepare('select enabled, folder_id, name from seal_asset_versions where id = ?').get(id) as {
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
        this.disableAssetVersion(id)
        this.insertAssetVersion({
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
        this.db.exec('commit')
      } catch (error) {
        try {
          this.db.exec('rollback')
        } catch {
          // Preserve the original database error.
        }
        rmSync(path, { force: true })
        throw error
      }

      const asset = this.listAssetVersions([nextId])[0]
      this.recordAuditLog('', actor, 'asset_image_replaced', {
        assetId: existing.assetId,
        folderId: existing.folderId,
        kind: existing.kind,
        name: existing.name,
        nextVersionId: asset.id,
        previousVersionId: existing.id,
      })

      return { ...asset, canRestoreCrop: false }
    }

async updateAssetImageSettings(id: string, input: UpdateAssetImageSettingsInput, actor: SealActor): Promise<SealAssetVersion> {
      const existing = this.listAssetVersions([id])[0]
      if (!existing) {
        throw new HttpError(404, '印章或签名不存在')
      }
      assertCanMaintainAsset(existing, actor, (key) => this.hasPermission(actor, key))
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
      const path = this.storagePath('assets', `${nextId}.png`)
      const timestamp = nowIso()

      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, image.png)
      try {
        this.db.exec('begin immediate')
        const currentRow = this.db.prepare('select enabled, folder_id, name from seal_asset_versions where id = ?').get(id) as {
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
        this.disableAssetVersion(id)
        this.insertAssetVersion({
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
        this.db.exec('commit')
      } catch (error) {
        try {
          this.db.exec('rollback')
        } catch {
          // Preserve the original database error.
        }
        rmSync(path, { force: true })
        throw error
      }

      const asset = this.listAssetVersions([nextId])[0]
      this.recordAuditLog('', actor, crop ? 'asset_image_cropped' : 'asset_default_rotation_updated', {
        assetId: existing.assetId,
        ...(crop ? { crop } : {}),
        defaultRotation,
        nextVersionId: asset.id,
        previousVersionId: existing.id,
      })

      return { ...asset, canRestoreCrop: crop ? true : existing.canRestoreCrop }
    }

async restoreAssetCrop(id: string, actor: SealActor): Promise<SealAssetVersion> {
      const existing = this.listAssetVersions([id])[0]
      if (!existing) {
        throw new HttpError(404, '印章或签名不存在')
      }
      assertCanMaintainAsset(existing, actor, (key) => this.hasPermission(actor, key))
      if (!existing.enabled) {
        throw new HttpError(409, '该印章图片版本已不是当前版本，请刷新后重试')
      }

      const sourceVersion = this.findCropRestoreSource(existing)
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
      const path = this.storagePath('assets', `${nextId}.png`)
      const timestamp = nowIso()

      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, image.png)
      try {
        this.db.exec('begin immediate')
        const currentRow = this.db.prepare('select enabled, folder_id, name from seal_asset_versions where id = ?').get(id) as {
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
        this.disableAssetVersion(id)
        this.insertAssetVersion({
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
        this.db.exec('commit')
      } catch (error) {
        try {
          this.db.exec('rollback')
        } catch {
          // Preserve the original database error.
        }
        rmSync(path, { force: true })
        throw error
      }

      const asset = this.listAssetVersions([nextId])[0]
      this.recordAuditLog('', actor, 'asset_crop_restored', {
        assetId: existing.assetId,
        nextVersionId: asset.id,
        previousVersionId: existing.id,
        restoredVersionId: sourceVersion.id,
      })

      return { ...asset, canRestoreCrop: false }
    }

listAssets(actor: SealActor, options: { sharedOnly?: boolean } = {}): SealAssetVersion[] {
      const rows = this.db
        .prepare(
          `select *
           from seal_asset_versions
           where kind = 'stamp'
              or (? = 0 and owner_auth_user_id = ?)
           order by kind asc, enabled desc, name asc, created_at desc`,
        )
        .all(options.sharedOnly ? 1 : 0, actor.authUserId) as unknown as AssetRow[]

      const assets: SealAssetVersion[] = []
      for (const row of rows) assets.push(this.withCropRestoreStatus(mapAsset(row)))
      return assets
    }

setAssetEnabled(id: string, enabled: boolean, actor: SealActor): SealAssetVersion {
      return this.updateAsset(id, { enabled }, actor)
    }

updateAsset(id: string, input: UpdateAssetInput, actor: SealActor): SealAssetVersion {
      const existing = this.listAssetVersions([id])[0]
      if (!existing) {
        throw new HttpError(404, '印章或签名不存在')
      }
      assertCanMaintainAsset(existing, actor, (key) => this.hasPermission(actor, key))

      const nextName = input.name === undefined ? existing.name : input.name.trim()
      if (!nextName) {
        throw new HttpError(400, existing.kind === 'stamp' ? '印章名称不能为空' : '签名名称不能为空')
      }
      const nextEnabled = input.enabled ?? existing.enabled
      const nextFolderId = input.folderId === undefined ? existing.folderId : this.normalizedAssetFolderId(existing.kind, input.folderId)

      this.db.prepare('update seal_asset_versions set name = ?, folder_id = ?, enabled = ? where id = ?').run(
        nextName,
        nextFolderId,
        nextEnabled ? 1 : 0,
        id,
      )
      const updated = this.listAssetVersions([id])[0]
      this.recordAuditLog('', actor, 'asset_updated', {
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
    }

deleteAsset(id: string, actor: SealActor): DeleteAssetResult {
      const existing = this.listAssetVersions([id])[0]
      if (!existing) {
        throw new HttpError(404, '印章或签名不存在')
      }
      assertCanMaintainAsset(existing, actor, (key) => this.hasPermission(actor, key))

      const rows = this.db.prepare('select * from seal_asset_versions where asset_id = ?').all(existing.assetId) as unknown as AssetRow[]
      const deletedVersionIds = rows.map((row) => row.id)
      this.db.prepare('delete from seal_asset_versions where asset_id = ?').run(existing.assetId)
      for (const row of rows) {
        this.removeStoredPath(row.image_path)
      }

      this.recordAuditLog('', actor, 'asset_permanently_deleted', {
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
    }

listAssetVersions(ids: string[]): SealAssetVersion[] {
      const normalized = ids.map((id) => id.trim()).filter(Boolean)
      if (normalized.length === 0) {
        return []
      }

      const placeholders = normalized.map(() => '?').join(', ')
      const rows = this.db.prepare(`select * from seal_asset_versions where id in (${placeholders})`).all(...normalized) as unknown as AssetRow[]

      const assets: SealAssetVersion[] = []
      for (const row of rows) assets.push(this.withCropRestoreStatus(mapAsset(row)))
      return assets
    }

getAssetImageForActor(id: string, actor: SealActor): SealAssetVersion {
      const asset = this.getAssetVersion(id)
      if (!asset) {
        throw new HttpError(404, '印章或签名不存在')
      }
      this.assertCanReadAssetImage(asset, actor)

      return asset
    }

listAuditLogs(): SealAuditLog[] {
      return (this.db.prepare('select * from seal_audit_logs order by created_at asc, id asc').all() as unknown as AuditRow[]).map(mapAudit)
    }

async casePdfBytes(caseId: string, actor: SealActor): Promise<Buffer> {
      const record = this.requireCaseForActor(caseId, actor, 'download')
      const pdfPath = record.source === 'feishu' ? record.previewPdfPath : record.normalizedPdfPath
      if (!pdfPath) {
        throw new HttpError(404, '合同 PDF 不存在')
      }

      return readFile(pdfPath)
    }
}
