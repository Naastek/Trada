import express from 'express'
import { readFile } from 'node:fs/promises'
import { requireActor,type AuthenticatedRequest } from './auth.js'
import { HttpError } from './httpError.js'
import { publicAsset } from './publicResponse.js'
import { type Repository } from './repository.js'
import { actorWithAdminRole,actorWithPermission,assetImageEtag,fileFromRequest,isPlainObject,requestHasMatchingEtag,stringParam,upload } from './sealFields.js'

export function registerSealAssetRoutes(app: express.Express, ctx: {
  repository: Repository
}) {
  const { repository } = ctx
  app.get('/api/assets', (request, response) => {
    const actor = actorWithPermission(request, repository, 'asset.read')
    response.json({ assets: repository.listAssets(actor, { sharedOnly: Boolean((request as AuthenticatedRequest).readonlyPreview) }).map(publicAsset) })
  })

  app.get('/api/asset-folders', (request, response) => {
    const actor = actorWithPermission(request, repository, 'asset.read')
    response.json({ folders: repository.listAssetFolders(actor) })
  })

  app.post('/api/asset-folders', (request, response) => {
    const actor = actorWithAdminRole(request, repository)
    const body = request.body as { name?: unknown }
    response.status(201).json({ folder: repository.createAssetFolder({ name: typeof body.name === 'string' ? body.name : '' }, actor) })
  })

  app.patch('/api/asset-folders/:id', (request, response) => {
    const actor = actorWithAdminRole(request, repository)
    const body = request.body as { name?: unknown }
    response.json({
      folder: repository.updateAssetFolder(stringParam(request, 'id'), { name: typeof body.name === 'string' ? body.name : '' }, actor),
    })
  })

  app.post('/api/assets', upload.single('file'), async (request, response, next) => {
    try {
      const kind = request.body.kind === 'signature' ? 'signature' : 'stamp'
      const actor = kind === 'stamp' ? actorWithAdminRole(request, repository) : requireActor(request as AuthenticatedRequest)
      const name = typeof request.body.name === 'string' ? request.body.name : ''
      const folderId = typeof request.body.folderId === 'string' ? request.body.folderId : ''
      const defaultRotation = request.body.defaultRotation === undefined || request.body.defaultRotation === ''
        ? undefined
        : Number(request.body.defaultRotation)
      const asset = await repository.createAsset({ ...fileFromRequest(request), defaultRotation, folderId, kind, name }, actor)
      response.status(201).json({ asset: publicAsset(asset) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/assets/:id/replacement', upload.single('file'), async (request, response, next) => {
    try {
      const existing = repository.listAssetVersions([stringParam(request, 'id')])[0]
      const actor = existing?.kind === 'stamp' ? actorWithAdminRole(request, repository) : requireActor(request as AuthenticatedRequest)
      const asset = await repository.replaceAssetImage(stringParam(request, 'id'), fileFromRequest(request), actor)
      response.json({ asset: publicAsset(asset) })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/assets/:id/image', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'asset.read')
      const asset = repository.getAssetImageForActor(stringParam(request, 'id'), actor)
      if ((request as AuthenticatedRequest).readonlyPreview && asset.kind !== 'stamp') throw new HttpError(403, '私人签名不可在模拟中查看')
      const etag = assetImageEtag(asset)
      response.setHeader('content-type', 'image/png')
      response.setHeader('etag', etag)
      response.setHeader('cache-control', (request as AuthenticatedRequest).readonlyPreview ? 'private, no-store' : 'private, max-age=0, must-revalidate')
      if (!(request as AuthenticatedRequest).readonlyPreview && requestHasMatchingEtag(request, etag)) {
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
      const existing = repository.listAssetVersions([stringParam(request, 'id')])[0]
      const actor = existing?.kind === 'stamp' ? actorWithAdminRole(request, repository) : requireActor(request as AuthenticatedRequest)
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
      const asset = await repository.updateAssetImageSettings(
        stringParam(request, 'id'),
        { crop, defaultRotation: body.defaultRotation as number | undefined },
        actor,
      )
      response.json({ asset: publicAsset(asset) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/assets/:id/image-settings/restore-crop', async (request, response, next) => {
    try {
      const existing = repository.listAssetVersions([stringParam(request, 'id')])[0]
      const actor = existing?.kind === 'stamp' ? actorWithAdminRole(request, repository) : requireActor(request as AuthenticatedRequest)
      const asset = await repository.restoreAssetCrop(stringParam(request, 'id'), actor)
      response.json({ asset: publicAsset(asset) })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/audit-logs', (request, response) => {
    actorWithPermission(request, repository, 'audit.read')
    response.json({ auditLogs: repository.listAuditLogs() })
  })

  app.patch('/api/assets/:id', (request, response) => {
    const existing = repository.listAssetVersions([stringParam(request, 'id')])[0]
    const actor = existing?.kind === 'stamp' ? actorWithAdminRole(request, repository) : requireActor(request as AuthenticatedRequest)
    const body = request.body as { enabled?: unknown; folderId?: unknown; name?: unknown }
    response.json({
      asset: publicAsset(
        repository.updateAsset(
          stringParam(request, 'id'),
          {
            enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
            folderId: typeof body.folderId === 'string' ? body.folderId : undefined,
            name: typeof body.name === 'string' ? body.name : undefined,
          },
          actor,
        ),
      ),
    })
  })

  app.delete('/api/assets/:id', (request, response) => {
    const existing = repository.listAssetVersions([stringParam(request, 'id')])[0]
    const actor = existing?.kind === 'stamp' ? actorWithAdminRole(request, repository) : requireActor(request as AuthenticatedRequest)
    response.json(repository.deleteAsset(stringParam(request, 'id'), actor))
  })

}
