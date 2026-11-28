import { randomUUID } from 'node:crypto'
import { existsSync,mkdirSync,readFileSync,readdirSync,renameSync,rmSync,writeFileSync } from 'node:fs'
import { mkdir,readFile,rm,writeFile } from 'node:fs/promises'
import { dirname,join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { FeishuBatchFinalizeFile,FeishuBatchWorkbench,ProvisionPlatformUserProfileInput,SealAssetFolder,SealAssetKind,SealAssetVersion,SealAuditLog,SealCaseInput,SealCaseRecord,SealLayer,SealProfile } from '../shared/types.js'
import { HttpError } from './httpError.js'
import { mergePermissionDebugDetail } from './permissionDebugContext.js'
import { SEAL_PERMISSION_CATALOG,SEAL_ROLE_CATALOG,effectivePermissionsForRole,normalizePermissionOverrides,permissionLabel,type SealPermissionKey,type SealPermissionOverride,type SealRole } from './permissions.js'
import type { PreviewPdfRenderer } from './previewPdf.js'
import type { CreateAssetFolderInput,CreateAssetInput,DeleteAssetResult,GetPermissionStateInput,LayerAssetValidationResult,PermissionAuditActor,Repository,SealActor,SealCaseAction,SealPermissionState,SetPermissionOverridesInput,SetProfileStatusInput,SetSealRoleInput,StoredFileInput,UpdateAssetFolderInput,UpdateAssetImageSettingsInput,UpdateAssetInput } from './repository.js'
import { normalizeAssetImage } from './repositoryAssetImage.js'
import type { AssetFolderRow,AssetRow } from './repositoryAssetModel.js'
import { mapAsset,mapAssetFolder } from './repositoryAssetModel.js'
import { CASE_BATCH_METADATA_COLUMNS,CASE_BATCH_METADATA_JOIN_C,jsonObject,mapAudit,mapCase,mapProfile,type AuditRow,type CaseRow } from './repositoryCaseModel.js'
import { assertStampCoverage } from './stampRequirements.js'
import { WORKING_PAPER_VERSION,isA4WorkingPaper,layersOnA4Paper,normalizeA4WorkingPaper } from './workingPaper.js'
export { ASSET_IMAGE_MAX_SIDE_PX,normalizeAssetImage } from './repositoryAssetImage.js'

import * as repositoryAssetOperations from './repositoryAssetOperations.js'
import * as repositoryCaseOperations from './repositoryCaseOperations.js'
import * as repositoryFileOperations from './repositoryFileOperations.js'
import { assertDraft,assertWorkingPaperPrepared,createId,nowIso } from './repositoryRuntimeHelpers.js'

interface PermissionOverrideRow {
  permission_key: string
  effect: string
}

























export const ARCHIVED_REEDIT_LIMIT = 3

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

recentEditableArchivedCaseIds(actor: SealActor): Set<string> {
    const rows = this.db
      .prepare(
        `select id
         from seal_cases
         where status = 'archived'
           and operator_auth_user_id = ?
           and normalized_pdf_path <> ''
           and archived_pdf_path <> ''
         order by archived_at desc, id desc
         limit ?`,
      )
      .all(actor.authUserId, ARCHIVED_REEDIT_LIMIT) as Array<{ id: string }>

    return new Set(rows.map((row) => row.id))
  }

canReeditArchivedCase(record: SealCaseRecord, actor: SealActor): boolean {
    if (record.status !== 'archived') return false
    if (record.operatorAuthUserId !== actor.authUserId) return false
    if (!record.normalizedPdfPath || !record.archivedPdfPath) return false
    if (!this.hasPermission(actor, 'case.layers.manage') || !this.hasPermission(actor, 'case.finalize')) {
      return false
    }

    return this.recentEditableArchivedCaseIds(actor).has(record.id)
  }

assertCanReeditArchivedCase(record: SealCaseRecord, actor: SealActor): void {
    if (record.status !== 'archived') {
      throw new HttpError(409, '仅已归档的用印记录支持重新调整盖章并导出')
    }
    if (record.operatorAuthUserId !== actor.authUserId) {
      throw new HttpError(403, '仅本人可调整自己已归档记录的盖章位置')
    }
    if (!record.normalizedPdfPath || !record.archivedPdfPath) {
      throw new HttpError(409, '原用印文件不存在，无法重新导出')
    }
    this.requirePermission(actor, 'case.layers.manage')
    this.requirePermission(actor, 'case.finalize')
    if (!this.recentEditableArchivedCaseIds(actor).has(record.id)) {
      throw new HttpError(403, `仅支持编辑本人最近 ${ARCHIVED_REEDIT_LIMIT} 条已完结的用印记录`)
    }
  }

canAccessCase(record: SealCaseRecord, actor: SealActor, action: SealCaseAction) {
    if (action === 'reedit') {
      return this.canReeditArchivedCase(record, actor)
    }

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
    return actor.isPlatformAdmin === true || this.hasPermission(actor, 'case.read_all')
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

requireLayerAssetsForActor(layers: SealLayer[], actor: SealActor, caseId?: string, action: SealCaseAction = 'edit'): LayerAssetValidationResult {
    const record = caseId ? this.requireCaseForActor(caseId, actor, action) : null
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
  return repositoryCaseOperations.provisionPlatformUserProfile.call(this, this.db, authUserId, input)
}

listProfiles(): SealProfile[] {
  return repositoryCaseOperations.listProfiles.call(this, this.db)
}

setSealRole(authUserId: string, input: SetSealRoleInput): SealPermissionState {
  return repositoryCaseOperations.setSealRole.call(this, this.db, authUserId, input)
}

setProfileStatus(authUserId: string, input: SetProfileStatusInput): SealPermissionState {
  return repositoryCaseOperations.setProfileStatus.call(this, this.db, authUserId, input)
}

setPermissionOverrides(authUserId: string, input: SetPermissionOverridesInput): SealPermissionState {
  return repositoryCaseOperations.setPermissionOverrides.call(this, this.db, authUserId, input)
}

createCase(input: SealCaseInput, actor: SealActor): SealCaseRecord {
  return repositoryCaseOperations.createCase.call(this, this.db, input, actor)
}

updateCaseInfo(caseId: string, input: SealCaseInput, actor: SealActor): SealCaseRecord {
  return repositoryCaseOperations.updateCaseInfo.call(this, this.db, caseId, input, actor)
}

transferInboxCase(caseId: string, targetAuthUserId: string, actor: SealActor): SealCaseRecord {
  return repositoryCaseOperations.transferInboxCase.call(this, this.db, caseId, targetAuthUserId, actor)
}

closeInboxCase(caseId: string, actor: SealActor, reason: string): { case: SealCaseRecord; cases: SealCaseRecord[] } {
  return repositoryCaseOperations.closeInboxCase.call(this, caseId, actor, reason)
}

dismissInboxCase(caseId: string, actor: SealActor): { case: SealCaseRecord; cases: SealCaseRecord[] } {
  return repositoryCaseOperations.dismissInboxCase.call(this, caseId, actor)
}

removeInboxTask(caseId: string, actor: SealActor, reason: string, requireCompleted: boolean): { case: SealCaseRecord; cases: SealCaseRecord[] } {
  return repositoryCaseOperations.removeInboxTask.call(this, this.db, caseId, actor, reason, requireCompleted)
}

deleteCase(caseId: string, actor: SealActor): { deletedCaseId: string } {
  return repositoryCaseOperations.deleteCase.call(this, this.db, caseId, actor)
}

listCases(input: { query?: string; status?: string } = {}, actor?: SealActor): SealCaseRecord[] {
  return repositoryCaseOperations.listCases.call(this, this.db, input, actor)
}

async writeStoredFile(scope: string, input: StoredFileInput): Promise<string> {
  return repositoryFileOperations.writeStoredFile.call(this, scope, input)
}

setApprovalProof(caseId: string, file: StoredFileInput, actor: SealActor): SealCaseRecord {
  return repositoryFileOperations.setApprovalProof.call(this, this.db, caseId, file, actor)
}

clearApprovalProof(caseId: string, actor: SealActor): SealCaseRecord {
  return repositoryFileOperations.clearApprovalProof.call(this, this.db, caseId, actor)
}

setSourceFile(caseId: string, file: StoredFileInput, normalizedPdfPath: string, pageCount: number, actor: SealActor, preparedWorkingPaper = false, expectedLayersRevision?: number, expectedNormalizedPdfPath?: string): SealCaseRecord {
  return repositoryFileOperations.setSourceFile.call(this, this.db, caseId, file, normalizedPdfPath, pageCount, actor, preparedWorkingPaper, expectedLayersRevision, expectedNormalizedPdfPath)
}

clearSourceFile(caseId: string, actor: SealActor): SealCaseRecord {
  return repositoryFileOperations.clearSourceFile.call(this, this.db, caseId, actor)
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
  return repositoryFileOperations.setLayers.call(this, this.db, caseId, layers, actor, expectedLayersRevision)
}

finalizeCase(caseId: string, archivedPdfPath: string, actor: SealActor, expectedLayersRevision?: number, expectedNormalizedPdfPath?: string): SealCaseRecord {
  return repositoryFileOperations.finalizeCase.call(this, this.db, caseId, archivedPdfPath, actor, expectedLayersRevision, expectedNormalizedPdfPath)
}

reexportArchivedCase(caseId: string, layers: SealLayer[], archivedPdfPath: string, actor: SealActor, expectedLayersRevision?: number, expectedNormalizedPdfPath?: string, prevalidatedLayers?: SealLayer[]): SealCaseRecord {
  return repositoryFileOperations.reexportArchivedCase.call(this, this.db, caseId, layers, archivedPdfPath, actor, expectedLayersRevision, expectedNormalizedPdfPath, prevalidatedLayers)
}

getFeishuBatchWorkbench(batchId: string, actor: SealActor, action: SealCaseAction = 'read'): FeishuBatchWorkbench {
  return repositoryFileOperations.getFeishuBatchWorkbench.call(this, batchId, actor, action)
}

completeFeishuBatchItem(batchId: string, caseId: string, expectedLayersRevision: number, actor: SealActor): FeishuBatchWorkbench {
  return repositoryFileOperations.completeFeishuBatchItem.call(this, this.db, batchId, caseId, expectedLayersRevision, actor)
}

claimFeishuBatchForFinalization(batchId: string, actor: SealActor): { attemptId: string; cases: Array<{ record: SealCaseRecord; attachmentIndex: number }> } {
  return repositoryFileOperations.claimFeishuBatchForFinalization.call(this, this.db, batchId, actor)
}

finalizeFeishuBatch(batchId: string, attemptId: string, files: Array<{ caseId: string; path: string; attachmentIndex: number }>, actor: SealActor): { batch: FeishuBatchWorkbench; files: FeishuBatchFinalizeFile[] } {
  return repositoryFileOperations.finalizeFeishuBatch.call(this, this.db, batchId, attemptId, files, actor)
}

releaseFeishuBatchFinalization(batchId: string, attemptId: string): void {
  return repositoryFileOperations.releaseFeishuBatchFinalization.call(this, this.db, this.removeBatchFinalizationDirectory, batchId, attemptId)
}

createAssetFolder(input: CreateAssetFolderInput, actor: SealActor): SealAssetFolder {
  return repositoryAssetOperations.createAssetFolder.call(this, this.db, input, actor)
}

listAssetFolders(): SealAssetFolder[] {
  return repositoryAssetOperations.listAssetFolders.call(this, this.db)
}

updateAssetFolder(id: string, input: UpdateAssetFolderInput, actor: SealActor): SealAssetFolder {
  return repositoryAssetOperations.updateAssetFolder.call(this, this.db, id, input, actor)
}

async createAsset(input: CreateAssetInput, actor: SealActor): Promise<SealAssetVersion> {
  return repositoryAssetOperations.createAsset.call(this, input, actor)
}

async replaceAssetImage(id: string, input: StoredFileInput, actor: SealActor): Promise<SealAssetVersion> {
  return repositoryAssetOperations.replaceAssetImage.call(this, this.db, id, input, actor)
}

async updateAssetImageSettings(id: string, input: UpdateAssetImageSettingsInput, actor: SealActor): Promise<SealAssetVersion> {
  return repositoryAssetOperations.updateAssetImageSettings.call(this, this.db, id, input, actor)
}

async restoreAssetCrop(id: string, actor: SealActor): Promise<SealAssetVersion> {
  return repositoryAssetOperations.restoreAssetCrop.call(this, this.db, id, actor)
}

listAssets(actor: SealActor, options: { sharedOnly?: boolean } = {}): SealAssetVersion[] {
  return repositoryAssetOperations.listAssets.call(this, this.db, actor, options)
}

setAssetEnabled(id: string, enabled: boolean, actor: SealActor): SealAssetVersion {
  return repositoryAssetOperations.setAssetEnabled.call(this, id, enabled, actor)
}

updateAsset(id: string, input: UpdateAssetInput, actor: SealActor): SealAssetVersion {
  return repositoryAssetOperations.updateAsset.call(this, this.db, id, input, actor)
}

deleteAsset(id: string, actor: SealActor): DeleteAssetResult {
  return repositoryAssetOperations.deleteAsset.call(this, this.db, id, actor)
}

listAssetVersions(ids: string[]): SealAssetVersion[] {
  return repositoryAssetOperations.listAssetVersions.call(this, this.db, ids)
}

getAssetImageForActor(id: string, actor: SealActor): SealAssetVersion {
  return repositoryAssetOperations.getAssetImageForActor.call(this, id, actor)
}

listAuditLogs(): SealAuditLog[] {
      return (this.db.prepare('select * from seal_audit_logs order by created_at asc, id asc').all() as unknown as AuditRow[]).map(mapAudit)
    }

async casePdfBytes(caseId: string, actor: SealActor): Promise<Buffer> {
      const record = this.requireCaseForActor(caseId, actor, 'download')
      const pdfPath = record.source === 'feishu'
        ? (record.previewPdfPath || (record.status === 'archived' ? record.normalizedPdfPath : ''))
        : record.normalizedPdfPath
      if (!pdfPath) {
        throw new HttpError(404, '合同 PDF 不存在')
      }

      return readFile(pdfPath)
    }
}
