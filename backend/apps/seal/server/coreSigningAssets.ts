import {
  bufferToDataUrl,
  createFolioSigningAsset,
  createFolioSigningAssetFolder,
  deleteFolioSigningAsset,
  getFolioSigningAssetById,
  listFolioSigningAssetFolders,
  listFolioSigningAssets,
  listFolioSigningAssetsByIds,
  parseDataUrlBytes,
  replaceFolioSigningAssetImage,
  updateFolioSigningAsset,
  updateFolioSigningAssetFolder,
  type FolioSigningAsset,
  type FolioSigningAssetFolder,
  type Queryable,
} from '@trada/core-db/signing-assets'
import sharp from 'sharp'
import type { SealAssetFolder, SealAssetVersion, SealLayer } from '../shared/types.js'
import { HttpError } from './httpError.js'
import type {
  CreateAssetFolderInput,
  CreateAssetInput,
  DeleteAssetResult,
  LayerAssetValidationResult,
  Repository,
  SealActor,
  StoredFileInput,
  UpdateAssetFolderInput,
  UpdateAssetImageSettingsInput,
  UpdateAssetInput,
} from './repository.js'
import { normalizeAssetImage } from './repositoryAssetImage.js'
import {
  assertCanMaintainAsset,
  assertCanMaintainAssetFolder,
  normalizeAssetDefaultRotation,
  normalizeAssetFolderName,
  normalizeAssetImageCrop,
} from './repositoryRuntimeHelpers.js'

export function mapCoreFolderToSealFolder(folder: FolioSigningAssetFolder): SealAssetFolder {
  return {
    id: folder.id,
    kind: 'stamp',
    name: folder.name,
    createdAt: folder.createdAt,
  }
}

export function mapCoreAssetToSealAsset(asset: FolioSigningAsset): SealAssetVersion {
  return {
    id: asset.id,
    assetId: asset.assetId,
    kind: asset.kind,
    name: asset.name,
    folderId: asset.folderId,
    ownerAuthUserId: asset.ownerAuthUserId,
    imagePath: asset.imageData,
    imageHash: asset.imageHash,
    widthPx: asset.widthPx,
    heightPx: asset.heightPx,
    defaultRotation: asset.defaultRotation,
    canRestoreCrop: asset.canRestoreCrop,
    enabled: asset.enabled,
    createdAt: asset.createdAt,
  }
}

export class SealCoreSigningAssetStore {
  constructor(
    private readonly corePool: Queryable,
    private readonly repository: Repository,
  ) {}

  async listFolders(): Promise<SealAssetFolder[]> {
    const folders = await listFolioSigningAssetFolders(this.corePool)
    return folders.map(mapCoreFolderToSealFolder)
  }

  async createFolder(input: CreateAssetFolderInput, actor: SealActor): Promise<SealAssetFolder> {
    assertCanMaintainAssetFolder((key) => this.repository.hasPermission(actor, key))
    const name = normalizeAssetFolderName(input.name)
    try {
      const folder = await createFolioSigningAssetFolder(this.corePool, { name })
      return mapCoreFolderToSealFolder(folder)
    } catch (error) {
      const msg = error instanceof Error ? error.message : ''
      if (msg.includes('unique') || msg.includes('duplicate')) {
        throw new HttpError(409, '文件夹名称已存在')
      }
      throw error
    }
  }

  async updateFolder(id: string, input: UpdateAssetFolderInput, actor: SealActor): Promise<SealAssetFolder> {
    assertCanMaintainAssetFolder((key) => this.repository.hasPermission(actor, key))
    const name = normalizeAssetFolderName(input.name)
    try {
      const folder = await updateFolioSigningAssetFolder(this.corePool, id, { name })
      if (!folder) throw new HttpError(404, '印章文件夹不存在')
      return mapCoreFolderToSealFolder(folder)
    } catch (error) {
      if (error instanceof HttpError) throw error
      const msg = error instanceof Error ? error.message : ''
      if (msg.includes('unique') || msg.includes('duplicate')) {
        throw new HttpError(409, '文件夹名称已存在')
      }
      throw error
    }
  }

  async listAssets(actor: SealActor, options: { sharedOnly?: boolean } = {}): Promise<SealAssetVersion[]> {
    const assets = await listFolioSigningAssets(this.corePool, {
      ownerAuthUserId: actor.authUserId,
      sharedOnly: options.sharedOnly,
    })
    return assets.map(mapCoreAssetToSealAsset)
  }

  async getAssetById(id: string): Promise<SealAssetVersion | null> {
    const asset = await getFolioSigningAssetById(this.corePool, id)
    return asset ? mapCoreAssetToSealAsset(asset) : null
  }

  async getAssetImageBytesForActor(
    id: string,
    actor: SealActor,
    readonlyPreview = false,
  ): Promise<{ asset: SealAssetVersion; bytes: Buffer; mimeType: string }> {
    const raw = await getFolioSigningAssetById(this.corePool, id)
    if (!raw) throw new HttpError(404, '印章或签名不存在')
    if (raw.kind === 'signature') {
      if (readonlyPreview) throw new HttpError(403, '私人签名不可在模拟中查看')
      if (raw.ownerAuthUserId !== actor.authUserId && !actor.isPlatformAdmin) {
        throw new HttpError(403, '无权访问他人个人签名')
      }
    }
    const parsed = parseDataUrlBytes(raw.imageData)
    if (!parsed) throw new HttpError(404, '签章图片数据无效')
    return { asset: mapCoreAssetToSealAsset(raw), bytes: parsed.bytes, mimeType: parsed.mimeType }
  }

  async createAsset(input: CreateAssetInput, actor: SealActor): Promise<SealAssetVersion> {
    if (input.kind === 'stamp' && !this.repository.hasPermission(actor, 'asset.stamp.manage')) {
      throw new HttpError(403, '仅管理员可维护公共印章')
    }
    if (input.kind === 'signature' && !this.repository.hasPermission(actor, 'asset.signature.manage')) {
      throw new HttpError(403, 'Seal 权限不足：个人签名维护')
    }
    const name = input.name.trim()
    if (!name) throw new HttpError(400, input.kind === 'signature' ? '签名名称不能为空' : '印章名称不能为空')
    const defaultRotation = normalizeAssetDefaultRotation(input.defaultRotation)
    const image = await normalizeAssetImage(input)
    const created = await createFolioSigningAsset(this.corePool, {
      kind: input.kind,
      name,
      folderId: input.kind === 'stamp' ? (input.folderId?.trim() ?? '') : '',
      ownerAuthUserId: input.kind === 'signature' ? actor.authUserId : '',
      imageData: bufferToDataUrl(image.png, 'image/png'),
      imageHash: image.imageHash,
      imageSizeBytes: image.imageSizeBytes,
      widthPx: image.widthPx,
      heightPx: image.heightPx,
      defaultRotation,
      sourceApp: 'seal',
    })
    return mapCoreAssetToSealAsset(created)
  }

  async updateAsset(id: string, input: UpdateAssetInput, actor: SealActor): Promise<SealAssetVersion> {
    const existing = await this.getAssetById(id)
    if (!existing) throw new HttpError(404, '印章或签名不存在')
    assertCanMaintainAsset(existing, actor, (key) => this.repository.hasPermission(actor, key))
    const updated = await updateFolioSigningAsset(this.corePool, id, {
      name: input.name,
      folderId: input.folderId,
      enabled: input.enabled,
    })
    if (!updated) throw new HttpError(404, '印章或签名不存在')
    return mapCoreAssetToSealAsset(updated)
  }

  async replaceAssetImage(id: string, input: StoredFileInput, actor: SealActor): Promise<SealAssetVersion> {
    const existing = await this.getAssetById(id)
    if (!existing) throw new HttpError(404, '印章或签名不存在')
    assertCanMaintainAsset(existing, actor, (key) => this.repository.hasPermission(actor, key))
    if (!existing.enabled) throw new HttpError(409, '该印章图片版本已不是当前版本，请刷新后重试')
    const image = await normalizeAssetImage(input)
    const replaced = await replaceFolioSigningAssetImage(this.corePool, id, {
      imageData: bufferToDataUrl(image.png, 'image/png'),
      imageHash: image.imageHash,
      imageSizeBytes: image.imageSizeBytes,
      widthPx: image.widthPx,
      heightPx: image.heightPx,
      sourceApp: 'seal',
    })
    if (!replaced) throw new HttpError(404, '印章或签名不存在')
    return mapCoreAssetToSealAsset(replaced)
  }

  async updateAssetImageSettings(
    id: string,
    input: UpdateAssetImageSettingsInput,
    actor: SealActor,
  ): Promise<SealAssetVersion> {
    const existingRaw = await getFolioSigningAssetById(this.corePool, id)
    if (!existingRaw) throw new HttpError(404, '印章或签名不存在')
    const existing = mapCoreAssetToSealAsset(existingRaw)
    assertCanMaintainAsset(existing, actor, (key) => this.repository.hasPermission(actor, key))
    if (!existing.enabled) throw new HttpError(409, '该印章图片版本已不是当前版本，请刷新后重试')
    if (!input.crop && input.defaultRotation === undefined) {
      throw new HttpError(400, '请提供裁剪范围或默认旋转角度')
    }
    const defaultRotation = normalizeAssetDefaultRotation(input.defaultRotation, existing.defaultRotation)
    const parsed = parseDataUrlBytes(existingRaw.imageData)
    if (!parsed) throw new HttpError(404, '印章图片数据无效')
    const crop = input.crop ? normalizeAssetImageCrop(input.crop) : null
    let image: Awaited<ReturnType<typeof normalizeAssetImage>>
    if (crop) {
      const metadata = await sharp(parsed.bytes).metadata()
      const sourceWidth = metadata.width ?? existing.widthPx
      const sourceHeight = metadata.height ?? existing.heightPx
      const left = Math.min(sourceWidth - 1, Math.max(0, Math.floor(crop.xRatio * sourceWidth)))
      const top = Math.min(sourceHeight - 1, Math.max(0, Math.floor(crop.yRatio * sourceHeight)))
      const right = Math.min(sourceWidth, Math.max(left + 1, Math.ceil((crop.xRatio + crop.widthRatio) * sourceWidth)))
      const bottom = Math.min(sourceHeight, Math.max(top + 1, Math.ceil((crop.yRatio + crop.heightRatio) * sourceHeight)))
      const cropped = await sharp(parsed.bytes)
        .extract({ left, top, width: right - left, height: bottom - top })
        .png()
        .toBuffer()
      image = await normalizeAssetImage({ buffer: cropped, mimeType: 'image/png', originalName: `${existing.name}.png` })
    } else {
      image = {
        imageHash: existing.imageHash,
        imageSizeBytes: parsed.bytes.length,
        png: Buffer.from(parsed.bytes),
        widthPx: existing.widthPx,
        heightPx: existing.heightPx,
      }
    }
    const replaced = await replaceFolioSigningAssetImage(this.corePool, id, {
      imageData: bufferToDataUrl(image.png, 'image/png'),
      imageHash: image.imageHash,
      imageSizeBytes: image.imageSizeBytes,
      widthPx: image.widthPx,
      heightPx: image.heightPx,
      defaultRotation,
      cropSourceVersionId: crop ? (existingRaw.cropSourceVersionId ?? existingRaw.id) : existingRaw.cropSourceVersionId,
      sourceApp: 'seal',
    })
    if (!replaced) throw new HttpError(404, '印章或签名不存在')
    return mapCoreAssetToSealAsset(replaced)
  }

  async restoreAssetCrop(id: string, actor: SealActor): Promise<SealAssetVersion> {
    const existingRaw = await getFolioSigningAssetById(this.corePool, id)
    if (!existingRaw) throw new HttpError(404, '印章或签名不存在')
    const existing = mapCoreAssetToSealAsset(existingRaw)
    assertCanMaintainAsset(existing, actor, (key) => this.repository.hasPermission(actor, key))
    if (!existing.enabled) throw new HttpError(409, '该印章图片版本已不是当前版本，请刷新后重试')
    if (!existingRaw.cropSourceVersionId) throw new HttpError(409, '当前图片没有可恢复的裁切版本')
    const sourceRaw = await getFolioSigningAssetById(this.corePool, existingRaw.cropSourceVersionId)
    if (!sourceRaw) throw new HttpError(409, '当前图片没有可恢复的裁切版本')
    const replaced = await replaceFolioSigningAssetImage(this.corePool, id, {
      imageData: sourceRaw.imageData,
      imageHash: sourceRaw.imageHash,
      imageSizeBytes: sourceRaw.imageSizeBytes,
      widthPx: sourceRaw.widthPx,
      heightPx: sourceRaw.heightPx,
      defaultRotation: existing.defaultRotation,
      cropSourceVersionId: null,
      sourceApp: 'seal',
    })
    if (!replaced) throw new HttpError(404, '印章或签名不存在')
    return mapCoreAssetToSealAsset(replaced)
  }

  async deleteAsset(id: string, actor: SealActor): Promise<DeleteAssetResult> {
    const existing = await this.getAssetById(id)
    if (!existing) throw new HttpError(404, '印章或签名不存在')
    assertCanMaintainAsset(existing, actor, (key) => this.repository.hasPermission(actor, key))
    const deleted = await deleteFolioSigningAsset(this.corePool, id)
    if (!deleted) throw new HttpError(404, '印章或签名不存在')
    return deleted
  }

  async requireLayerAssetsForActor(layers: SealLayer[], actor: SealActor): Promise<LayerAssetValidationResult> {
    const versionIds = [...new Set(layers.map((layer) => layer.assetVersionId).filter((v): v is string => Boolean(v)))]
    const coreAssets = await listFolioSigningAssetsByIds(this.corePool, versionIds)
    const byId = new Map(coreAssets.map((a) => [a.id, mapCoreAssetToSealAsset(a)]))

    // Fallback to local repository for any pre-migration version ID not yet in Core PG
    const missingIds = versionIds.filter((id) => !byId.has(id))
    if (missingIds.length > 0) {
      for (const local of this.repository.listAssetVersions(missingIds)) {
        byId.set(local.id, local)
      }
    }

    const validatedLayers: SealLayer[] = []
    for (const layer of layers) {
      if (layer.type === 'date') {
        validatedLayers.push(layer)
        continue
      }
      if (!layer.assetVersionId) {
        throw new HttpError(400, '图层缺少签章版本')
      }
      const asset = byId.get(layer.assetVersionId)
      if (!asset) {
        throw new HttpError(404, '印章或签名不存在')
      }
      if (asset.kind === 'signature' && asset.ownerAuthUserId !== actor.authUserId && !actor.isPlatformAdmin) {
        throw new HttpError(403, '不能使用他人的个人签名')
      }
      validatedLayers.push({
        ...layer,
        assetId: asset.assetId,
        assetName: asset.name,
      })
    }

    return {
      layers: validatedLayers,
      assetVersions: [...byId.values()],
    }
  }
}
