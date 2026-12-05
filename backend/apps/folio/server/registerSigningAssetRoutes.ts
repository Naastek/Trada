import express from 'express'
import {
  createFolioSigningAsset,
  createFolioSigningAssetFolder,
  deleteFolioSigningAsset,
  getFolioSigningAssetById,
  listFolioSigningAssetFolders,
  listFolioSigningAssets,
  parseDataUrlBytes,
  replaceFolioSigningAssetImage,
  updateFolioSigningAsset,
  updateFolioSigningAssetFolder,
  type FolioSigningAsset,
  type SigningDefaultLayers,
  type SigningDocumentSide,
  type SigningStampType,
} from '@trada/core-db/signing-assets'
import { requireActor, type AuthenticatedRequest } from './auth.js'
import { sendConditionalJson } from './conditionalJson.js'
import type { FolioAccountDirectoryEntry } from './createCoreApp.js'
import { HttpError } from './httpError.js'
import type { PostgresFolioRepository } from './postgresRepository.js'

const MAX_SIGNING_JSON_LIMIT = '8mb'
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp'])

function toPublicSigningAsset(asset: FolioSigningAsset) {
  return {
    id: asset.id,
    assetId: asset.assetId,
    kind: asset.kind,
    stampType: asset.stampType,
    name: asset.name,
    folderId: asset.folderId,
    entityId: asset.entityId,
    ownerAuthUserId: asset.ownerAuthUserId,
    imageHash: asset.imageHash,
    imageSizeBytes: asset.imageSizeBytes,
    widthPx: asset.widthPx,
    heightPx: asset.heightPx,
    defaultRotation: asset.defaultRotation,
    documentSides: asset.documentSides,
    defaultLayers: asset.defaultLayers,
    isDefault: asset.isDefault,
    enabled: asset.enabled,
    canRestoreCrop: asset.canRestoreCrop,
    sourceApp: asset.sourceApp,
    createdAt: asset.createdAt,
    updatedAt: asset.updatedAt,
  }
}

function validateImageData(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new HttpError(400, '请上传有效的印章或签名图片')
  }
  const parsed = parseDataUrlBytes(raw)
  if (!parsed || !ALLOWED_IMAGE_MIMES.has(parsed.mimeType)) {
    throw new HttpError(400, '仅支持 PNG、JPG、WEBP 格式的签章图片')
  }
  if (parsed.bytes.length > 6 * 1024 * 1024) {
    throw new HttpError(400, '签章图片大小不能超过 6MB')
  }
  return raw.trim()
}

export function registerSigningAssetRoutes(
  app: express.Express,
  repository: PostgresFolioRepository,
  options: { actorDirectory?: () => Promise<FolioAccountDirectoryEntry[]> } = {},
) {
  const signingJsonParser = express.json({ limit: MAX_SIGNING_JSON_LIMIT })

  async function canEditStamps(actor: ReturnType<typeof requireActor>): Promise<boolean> {
    if (actor.isPlatformAdmin) return true
    if (!actor.canEdit) return false
    const cap = await repository.getCapabilityState(actor.authUserId, actor.isPlatformAdmin)
    return cap.effectivePermissionKeys.includes('records.edit')
  }

  async function assertCanManageAsset(
    actor: ReturnType<typeof requireActor>,
    asset: Pick<FolioSigningAsset, 'kind' | 'ownerAuthUserId'>,
  ) {
    if (asset.kind === 'stamp') {
      if (!(await canEditStamps(actor))) {
        throw new HttpError(403, '仅管理员或具备编辑权限的成员可维护公共印章')
      }
      return
    }
    if (!actor.isPlatformAdmin && asset.ownerAuthUserId !== actor.authUserId) {
      throw new HttpError(403, '只能维护自己的个人签名')
    }
  }

  app.get('/api/signing-asset-folders', async (request, response, next) => {
    try {
      const authReq = request as AuthenticatedRequest
      requireActor(authReq)
      const readonlyPreview = Boolean(authReq.readonlyPreview || request.headers.cookie?.includes('passauth_readonly_preview='))
      const folders = await listFolioSigningAssetFolders(repository.pool)
      sendConditionalJson(request, response, { folders }, { readonlyPreview })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/signing-asset-folders', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!(await canEditStamps(actor))) {
        throw new HttpError(403, '仅管理员或具备编辑权限的成员可维护印章文件夹')
      }
      const name = typeof request.body?.name === 'string' ? request.body.name.trim() : ''
      if (!name) throw new HttpError(400, '文件夹名称不能为空')
      const entityId = typeof request.body?.entityId === 'string' ? request.body.entityId.trim() || null : null
      try {
        const folder = await createFolioSigningAssetFolder(repository.pool, { name, entityId })
        response.status(201).json({ folder })
      } catch (err) {
        const msg = err instanceof Error ? err.message : ''
        if (msg.includes('unique') || msg.includes('duplicate')) {
          throw new HttpError(409, '文件夹名称已存在')
        }
        throw err
      }
    } catch (error) {
      next(error)
    }
  })

  app.patch('/api/signing-asset-folders/:id', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!(await canEditStamps(actor))) {
        throw new HttpError(403, '仅管理员或具备编辑权限的成员可维护印章文件夹')
      }
      const id = String(request.params.id)
      const name = typeof request.body?.name === 'string' ? request.body.name.trim() : undefined
      const entityId = request.body?.entityId === null
        ? null
        : typeof request.body?.entityId === 'string'
          ? request.body.entityId.trim() || null
          : undefined
      try {
        const folder = await updateFolioSigningAssetFolder(repository.pool, id, { name, entityId })
        if (!folder) throw new HttpError(404, '文件夹不存在')
        response.json({ folder })
      } catch (err) {
        if (err instanceof HttpError) throw err
        const msg = err instanceof Error ? err.message : ''
        if (msg.includes('unique') || msg.includes('duplicate')) {
          throw new HttpError(409, '文件夹名称已存在')
        }
        throw err
      }
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/signing-assets', async (request, response, next) => {
    try {
      const authReq = request as AuthenticatedRequest
      const actor = requireActor(authReq)
      const readonlyPreview = Boolean(request.headers.cookie?.includes('passauth_readonly_preview='))
      const includeDisabled = request.query.includeDisabled === 'true'
      const [assets, folders, owners, stampEditable] = await Promise.all([
        listFolioSigningAssets(repository.pool, {
          enabledOnly: !includeDisabled,
          ownerAuthUserId: actor.authUserId,
          includeAllSignatures: actor.isPlatformAdmin && !readonlyPreview,
          sharedOnly: readonlyPreview,
        }),
        listFolioSigningAssetFolders(repository.pool),
        options.actorDirectory ? options.actorDirectory().catch(() => []) : Promise.resolve([]),
        canEditStamps(actor),
      ])

      if (readonlyPreview) {
        response.set('Cache-Control', 'no-store')
      }
      sendConditionalJson(
        request,
        response,
        {
          assets: assets.map(toPublicSigningAsset),
          folders,
          owners: actor.isPlatformAdmin ? owners : owners.filter((o) => o.id === actor.authUserId),
          actor: {
            authUserId: actor.authUserId,
            displayName: actor.displayName,
            isPlatformAdmin: actor.isPlatformAdmin,
            canEditStamps: stampEditable,
            readonlyPreview,
          },
        },
        { readonlyPreview },
      )
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/signing-assets/:id/image', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const readonlyPreview = Boolean(request.headers.cookie?.includes('passauth_readonly_preview='))
      const asset = await getFolioSigningAssetById(repository.pool, String(request.params.id))
      if (!asset) throw new HttpError(404, '印章或签名不存在')
      if (asset.kind === 'signature') {
        if (readonlyPreview) throw new HttpError(403, '私人签名不可在模拟中查看')
        if (!actor.isPlatformAdmin && asset.ownerAuthUserId !== actor.authUserId) {
          throw new HttpError(403, '无权查看他人个人签名')
        }
      }
      const parsed = parseDataUrlBytes(asset.imageData)
      if (!parsed) throw new HttpError(404, '签章图片数据无效')
      const etag = `"${asset.imageHash || asset.id}"`
      response.setHeader('content-type', parsed.mimeType)
      response.setHeader('etag', etag)
      response.setHeader('cache-control', readonlyPreview ? 'private, no-store' : 'private, max-age=0, must-revalidate')
      if (!readonlyPreview && request.headers['if-none-match'] === etag) {
        response.status(304).end()
        return
      }
      response.send(parsed.bytes)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/signing-assets', signingJsonParser, async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const kind = request.body?.kind === 'signature' ? 'signature' : 'stamp'
      const name = typeof request.body?.name === 'string' ? request.body.name.trim() : ''
      if (!name) throw new HttpError(400, kind === 'signature' ? '签名名称不能为空' : '印章名称不能为空')
      const ownerAuthUserId = kind === 'signature'
        ? (actor.isPlatformAdmin && typeof request.body?.ownerAuthUserId === 'string' && request.body.ownerAuthUserId.trim()
            ? request.body.ownerAuthUserId.trim()
            : actor.authUserId)
        : ''
      await assertCanManageAsset(actor, { kind, ownerAuthUserId })
      const imageData = validateImageData(request.body?.imageData)

      const asset = await createFolioSigningAsset(repository.pool, {
        kind,
        stampType: typeof request.body?.stampType === 'string' ? (request.body.stampType as SigningStampType) : undefined,
        name,
        folderId: typeof request.body?.folderId === 'string' ? request.body.folderId : '',
        entityId: typeof request.body?.entityId === 'string' ? request.body.entityId : '',
        ownerAuthUserId,
        imageData,
        defaultRotation: request.body?.defaultRotation,
        documentSides: Array.isArray(request.body?.documentSides) ? (request.body.documentSides as SigningDocumentSide[]) : undefined,
        defaultLayers: (request.body?.defaultLayers ?? null) as SigningDefaultLayers | null,
        isDefault: Boolean(request.body?.isDefault),
        sourceApp: typeof request.body?.sourceApp === 'string' ? request.body.sourceApp : 'folio',
      })
      response.status(201).json({ asset: toPublicSigningAsset(asset) })
    } catch (error) {
      next(error)
    }
  })

  app.patch('/api/signing-assets/:id', signingJsonParser, async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const id = String(request.params.id)
      const existing = await getFolioSigningAssetById(repository.pool, id)
      if (!existing) throw new HttpError(404, '印章或签名不存在')
      await assertCanManageAsset(actor, existing)

      const updated = await updateFolioSigningAsset(repository.pool, id, {
        stampType: typeof request.body?.stampType === 'string' ? (request.body.stampType as SigningStampType) : undefined,
        name: typeof request.body?.name === 'string' ? request.body.name : undefined,
        folderId: typeof request.body?.folderId === 'string' ? request.body.folderId : undefined,
        entityId: typeof request.body?.entityId === 'string' ? request.body.entityId : undefined,
        ownerAuthUserId: actor.isPlatformAdmin && typeof request.body?.ownerAuthUserId === 'string'
          ? request.body.ownerAuthUserId
          : undefined,
        defaultRotation: request.body?.defaultRotation !== undefined ? Number(request.body.defaultRotation) : undefined,
        documentSides: Array.isArray(request.body?.documentSides) ? request.body.documentSides : undefined,
        defaultLayers: request.body?.defaultLayers !== undefined ? request.body.defaultLayers : undefined,
        isDefault: typeof request.body?.isDefault === 'boolean' ? request.body.isDefault : undefined,
        enabled: typeof request.body?.enabled === 'boolean' ? request.body.enabled : undefined,
      })
      if (!updated) throw new HttpError(404, '印章或签名不存在')
      response.json({ asset: toPublicSigningAsset(updated) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/signing-assets/:id/replacement', signingJsonParser, async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const id = String(request.params.id)
      const existing = await getFolioSigningAssetById(repository.pool, id)
      if (!existing) throw new HttpError(404, '印章或签名不存在')
      await assertCanManageAsset(actor, existing)
      if (!existing.enabled) {
        throw new HttpError(409, '该签章版本已不是当前版本，请刷新后重试')
      }
      const imageData = validateImageData(request.body?.imageData)
      const asset = await replaceFolioSigningAssetImage(repository.pool, id, {
        imageData,
        defaultRotation: request.body?.defaultRotation !== undefined ? Number(request.body.defaultRotation) : existing.defaultRotation,
        cropSourceVersionId: typeof request.body?.cropSourceVersionId === 'string' ? request.body.cropSourceVersionId : null,
      })
      if (!asset) throw new HttpError(404, '印章或签名不存在')
      response.json({ asset: toPublicSigningAsset(asset) })
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/signing-assets/:id', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const id = String(request.params.id)
      const existing = await getFolioSigningAssetById(repository.pool, id)
      if (!existing) throw new HttpError(404, '印章或签名不存在')
      await assertCanManageAsset(actor, existing)
      const deleted = await deleteFolioSigningAsset(repository.pool, id)
      if (!deleted) throw new HttpError(404, '印章或签名不存在')
      response.json(deleted)
    } catch (error) {
      next(error)
    }
  })
}
