import express from 'express'
import { readFile } from 'node:fs/promises'
import { requireActor, type AuthenticatedRequest } from './auth.js'
import { sendConditionalJson } from './conditionalJson.js'
import type { SealCoreSigningAssetStore } from './coreSigningAssets.js'
import { HttpError } from './httpError.js'
import { publicAsset } from './publicResponse.js'
import { type Repository } from './repository.js'
import { actorWithPermission, assetImageEtag, fileFromRequest, isPlainObject, requestHasMatchingEtag, stringParam, upload } from './sealFields.js'

export function registerSealAssetRoutes(app: express.Express, ctx: {
  repository: Repository
  coreSigningAssets?: SealCoreSigningAssetStore
}) {
  const { repository, coreSigningAssets } = ctx

  async function findAssetById(id: string) {
    if (coreSigningAssets) {
      return (await coreSigningAssets.getAssetById(id)) ?? repository.listAssetVersions([id])[0]
    }
    return repository.listAssetVersions([id])[0]
  }

  app.get('/api/assets', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'asset.read')
      const sharedOnly = Boolean((request as AuthenticatedRequest).readonlyPreview)
      const assets = coreSigningAssets
        ? await coreSigningAssets.listAssets(actor, { sharedOnly })
        : repository.listAssets(actor, { sharedOnly })
      sendConditionalJson(request, response, { assets: assets.map(publicAsset) }, { readonlyPreview: sharedOnly })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/asset-folders', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'asset.read')
      const folders = coreSigningAssets
        ? await coreSigningAssets.listFolders()
        : repository.listAssetFolders(actor)
      sendConditionalJson(request, response, { folders }, { readonlyPreview: Boolean((request as AuthenticatedRequest).readonlyPreview) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/asset-folders', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'asset.folder.manage')
      const body = request.body as { name?: unknown }
      const name = typeof body.name === 'string' ? body.name : ''
      const folder = coreSigningAssets
        ? await coreSigningAssets.createFolder({ name }, actor)
        : repository.createAssetFolder({ name }, actor)
      response.status(201).json({ folder })
    } catch (error) {
      next(error)
    }
  })

  app.patch('/api/asset-folders/:id', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'asset.folder.manage')
      const body = request.body as { name?: unknown }
      const name = typeof body.name === 'string' ? body.name : ''
      const folder = coreSigningAssets
        ? await coreSigningAssets.updateFolder(stringParam(request, 'id'), { name }, actor)
        : repository.updateAssetFolder(stringParam(request, 'id'), { name }, actor)
      response.json({ folder })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/assets', upload.single('file'), async (request, response, next) => {
    try {
      const kind = request.body.kind === 'signature' ? 'signature' : 'stamp'
      const actor = kind === 'stamp' ? actorWithPermission(request, repository, 'asset.stamp.manage') : requireActor(request as AuthenticatedRequest)
      const name = typeof request.body.name === 'string' ? request.body.name : ''
      const folderId = typeof request.body.folderId === 'string' ? request.body.folderId : ''
      const defaultRotation = request.body.defaultRotation === undefined || request.body.defaultRotation === ''
        ? undefined
        : Number(request.body.defaultRotation)
      const asset = coreSigningAssets
        ? await coreSigningAssets.createAsset({ ...fileFromRequest(request), defaultRotation, folderId, kind, name }, actor)
        : await repository.createAsset({ ...fileFromRequest(request), defaultRotation, folderId, kind, name }, actor)
      response.status(201).json({ asset: publicAsset(asset) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/assets/:id/replacement', upload.single('file'), async (request, response, next) => {
    try {
      const id = stringParam(request, 'id')
      const existing = await findAssetById(id)
      const actor = existing?.kind === 'stamp' ? actorWithPermission(request, repository, 'asset.stamp.manage') : requireActor(request as AuthenticatedRequest)
      const asset = coreSigningAssets
        ? await coreSigningAssets.replaceAssetImage(id, fileFromRequest(request), actor)
        : await repository.replaceAssetImage(id, fileFromRequest(request), actor)
      response.json({ asset: publicAsset(asset) })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/assets/:id/image', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'asset.read')
      const readonlyPreview = Boolean((request as AuthenticatedRequest).readonlyPreview)
      const id = stringParam(request, 'id')
      if (coreSigningAssets) {
        const result = await coreSigningAssets.getAssetImageBytesForActor(id, actor, readonlyPreview)
        const etag = assetImageEtag(result.asset)
        response.setHeader('content-type', result.mimeType)
        response.setHeader('etag', etag)
        response.setHeader('cache-control', readonlyPreview ? 'private, no-store' : 'private, max-age=0, must-revalidate')
        if (!readonlyPreview && requestHasMatchingEtag(request, etag)) {
          response.status(304).end()
          return
        }
        response.send(result.bytes)
        return
      }
      const asset = repository.getAssetImageForActor(id, actor)
      if (readonlyPreview && asset.kind !== 'stamp') throw new HttpError(403, '私人签名不可在模拟中查看')
      const etag = assetImageEtag(asset)
      response.setHeader('content-type', 'image/png')
      response.setHeader('etag', etag)
      response.setHeader('cache-control', readonlyPreview ? 'private, no-store' : 'private, max-age=0, must-revalidate')
      if (!readonlyPreview && requestHasMatchingEtag(request, etag)) {
        response.status(304).end()
        return
      }
      response.send(await readFile(asset.imagePath))
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/assets/:id/image-settings', async (request, response, next) => {
    try {
      const id = stringParam(request, 'id')
      const existing = await findAssetById(id)
      const actor = existing?.kind === 'stamp' ? actorWithPermission(request, repository, 'asset.stamp.manage') : requireActor(request as AuthenticatedRequest)
      const body = isPlainObject(request.body) ? request.body : {}
      if (body.crop !== undefined && !isPlainObject(body.crop)) {
        throw new HttpError(400, '裁剪范围无效')
      }
      const crop = isPlainObject(body.crop)
        ? {
            heightRatio: body.crop.heightRatio as number,
            widthRatio: body.crop.widthRatio as number,
            xRatio: body.crop.xRatio as number,
            yRatio: body.crop.yRatio as number,
          }
        : undefined
      const asset = coreSigningAssets
        ? await coreSigningAssets.updateAssetImageSettings(id, { crop, defaultRotation: body.defaultRotation as number | undefined }, actor)
        : await repository.updateAssetImageSettings(id, { crop, defaultRotation: body.defaultRotation as number | undefined }, actor)
      response.json({ asset: publicAsset(asset) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/assets/:id/image-settings/restore-crop', async (request, response, next) => {
    try {
      const id = stringParam(request, 'id')
      const existing = await findAssetById(id)
      const actor = existing?.kind === 'stamp' ? actorWithPermission(request, repository, 'asset.stamp.manage') : requireActor(request as AuthenticatedRequest)
      const asset = coreSigningAssets
        ? await coreSigningAssets.restoreAssetCrop(id, actor)
        : await repository.restoreAssetCrop(id, actor)
      response.json({ asset: publicAsset(asset) })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/audit-logs', (request, response) => {
    actorWithPermission(request, repository, 'audit.read')
    response.json({ auditLogs: repository.listAuditLogs() })
  })

  app.patch('/api/assets/:id', async (request, response, next) => {
    try {
      const id = stringParam(request, 'id')
      const existing = await findAssetById(id)
      const actor = existing?.kind === 'stamp' ? actorWithPermission(request, repository, 'asset.stamp.manage') : requireActor(request as AuthenticatedRequest)
      const body = request.body as { enabled?: unknown; folderId?: unknown; name?: unknown }
      const input = {
        enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
        folderId: typeof body.folderId === 'string' ? body.folderId : undefined,
        name: typeof body.name === 'string' ? body.name : undefined,
      }
      const asset = coreSigningAssets
        ? await coreSigningAssets.updateAsset(id, input, actor)
        : repository.updateAsset(id, input, actor)
      response.json({ asset: publicAsset(asset) })
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/assets/:id', async (request, response, next) => {
    try {
      const id = stringParam(request, 'id')
      const existing = await findAssetById(id)
      const actor = existing?.kind === 'stamp' ? actorWithPermission(request, repository, 'asset.stamp.manage') : requireActor(request as AuthenticatedRequest)
      const deleted = coreSigningAssets
        ? await coreSigningAssets.deleteAsset(id, actor)
        : repository.deleteAsset(id, actor)
      response.json(deleted)
    } catch (error) {
      next(error)
    }
  })
}
