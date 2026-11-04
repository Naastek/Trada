import { rmSync } from 'node:fs'
import { mkdir,readFile,writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import sharp from 'sharp'
import type { SealAssetFolder,SealAssetVersion } from '../shared/types.js'
import { HttpError } from './httpError.js'
import type { CreateAssetFolderInput,CreateAssetInput,DeleteAssetResult,SealActor,StoredFileInput,UpdateAssetFolderInput,UpdateAssetImageSettingsInput,UpdateAssetInput } from './repository.js'
import { normalizeAssetImage } from './repositoryAssetImage.js'
import type { AssetFolderRow,AssetRow } from './repositoryAssetModel.js'
import { mapAsset,mapAssetFolder } from './repositoryAssetModel.js'

import type { SealRuntimeRepository } from './repositoryRuntime.js'
import { assertCanMaintainAsset,assertCanMaintainAssetFolder,createId,normalizeAssetDefaultRotation,normalizeAssetFolderName,normalizeAssetImageCrop,nowIso } from './repositoryRuntimeHelpers.js'

export function createAssetFolder(this: SealRuntimeRepository, db: DatabaseSync, input: CreateAssetFolderInput, actor: SealActor): SealAssetFolder {
      assertCanMaintainAssetFolder((key) => this.hasPermission(actor, key))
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

      const folder = this.getAssetFolder(id)
      if (!folder) {
        throw new HttpError(500, '印章文件夹创建失败')
      }
      this.recordAuditLog('', actor, 'asset_folder_created', { id: folder.id, name: folder.name })

      return folder
    }

export function listAssetFolders(this: SealRuntimeRepository, db: DatabaseSync): SealAssetFolder[] {
      const rows = db
        .prepare(
          `select *
           from seal_asset_folders
           where kind = 'stamp'
           order by name asc, created_at asc`,
        )
        .all() as unknown as AssetFolderRow[]

      return rows.map(mapAssetFolder)
    }

export function updateAssetFolder(this: SealRuntimeRepository, db: DatabaseSync, id: string, input: UpdateAssetFolderInput, actor: SealActor): SealAssetFolder {
      assertCanMaintainAssetFolder((key) => this.hasPermission(actor, key))
      const existing = this.requireAssetFolder(id)
      const name = normalizeAssetFolderName(input.name)
      const duplicate = db
        .prepare('select * from seal_asset_folders where kind = ? and name = ? and id <> ?')
        .get('stamp', name, existing.id) as AssetFolderRow | undefined
      if (duplicate) {
        throw new HttpError(409, '文件夹名称已存在')
      }

      db.prepare('update seal_asset_folders set name = ? where id = ?').run(name, existing.id)
      const folder = this.requireAssetFolder(existing.id)
      this.recordAuditLog('', actor, 'asset_folder_updated', { id: folder.id, name: folder.name, previousName: existing.name })

      return folder
    }

export async function createAsset(this: SealRuntimeRepository, input: CreateAssetInput, actor: SealActor): Promise<SealAssetVersion> {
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

export async function replaceAssetImage(this: SealRuntimeRepository, db: DatabaseSync, id: string, input: StoredFileInput, actor: SealActor): Promise<SealAssetVersion> {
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

export async function updateAssetImageSettings(this: SealRuntimeRepository, db: DatabaseSync, id: string, input: UpdateAssetImageSettingsInput, actor: SealActor): Promise<SealAssetVersion> {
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
      this.recordAuditLog('', actor, crop ? 'asset_image_cropped' : 'asset_default_rotation_updated', {
        assetId: existing.assetId,
        ...(crop ? { crop } : {}),
        defaultRotation,
        nextVersionId: asset.id,
        previousVersionId: existing.id,
      })

      return { ...asset, canRestoreCrop: crop ? true : existing.canRestoreCrop }
    }

export async function restoreAssetCrop(this: SealRuntimeRepository, db: DatabaseSync, id: string, actor: SealActor): Promise<SealAssetVersion> {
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
      this.recordAuditLog('', actor, 'asset_crop_restored', {
        assetId: existing.assetId,
        nextVersionId: asset.id,
        previousVersionId: existing.id,
        restoredVersionId: sourceVersion.id,
      })

      return { ...asset, canRestoreCrop: false }
    }

export function listAssets(this: SealRuntimeRepository, db: DatabaseSync, actor: SealActor, options: { sharedOnly?: boolean } = {}): SealAssetVersion[] {
      const rows = db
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

export function setAssetEnabled(this: SealRuntimeRepository, id: string, enabled: boolean, actor: SealActor): SealAssetVersion {
      return this.updateAsset(id, { enabled }, actor)
    }

export function updateAsset(this: SealRuntimeRepository, db: DatabaseSync, id: string, input: UpdateAssetInput, actor: SealActor): SealAssetVersion {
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

      db.prepare('update seal_asset_versions set name = ?, folder_id = ?, enabled = ? where id = ?').run(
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

export function deleteAsset(this: SealRuntimeRepository, db: DatabaseSync, id: string, actor: SealActor): DeleteAssetResult {
      const existing = this.listAssetVersions([id])[0]
      if (!existing) {
        throw new HttpError(404, '印章或签名不存在')
      }
      assertCanMaintainAsset(existing, actor, (key) => this.hasPermission(actor, key))

      const rows = db.prepare('select * from seal_asset_versions where asset_id = ?').all(existing.assetId) as unknown as AssetRow[]
      const deletedVersionIds = rows.map((row) => row.id)
      db.prepare('delete from seal_asset_versions where asset_id = ?').run(existing.assetId)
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

export function listAssetVersions(this: SealRuntimeRepository, db: DatabaseSync, ids: string[]): SealAssetVersion[] {
      const normalized = ids.map((id) => id.trim()).filter(Boolean)
      if (normalized.length === 0) {
        return []
      }

      const placeholders = normalized.map(() => '?').join(', ')
      const rows = db.prepare(`select * from seal_asset_versions where id in (${placeholders})`).all(...normalized) as unknown as AssetRow[]

      const assets: SealAssetVersion[] = []
      for (const row of rows) assets.push(this.withCropRestoreStatus(mapAsset(row)))
      return assets
    }

export function getAssetImageForActor(this: SealRuntimeRepository, id: string, actor: SealActor): SealAssetVersion {
      const asset = this.getAssetVersion(id)
      if (!asset) {
        throw new HttpError(404, '印章或签名不存在')
      }
      this.assertCanReadAssetImage(asset, actor)

      return asset
    }
