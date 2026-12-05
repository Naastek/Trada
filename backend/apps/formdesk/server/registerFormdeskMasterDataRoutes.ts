import { createHash } from 'node:crypto'
import express from 'express'
import { sendConditionalJson } from './conditionalJson.js'
import { parseDataUrlBytes } from '@trada/core-db/signing-assets'
import type {
CreateRecordInputMap,
SigningPresetInput,
UpdateRecordInputMap
} from '../shared/types.js'
import {
  overlayCoreMasterData,
  type CoreQueryable,
} from './coreFolioReader.js'
import {
  createCoreFormDeskSigningPreset,
  deleteCoreFormDeskSigningPreset,
  getCoreFormDeskSigningAssetImage,
  updateCoreFormDeskSigningPreset,
} from './coreSigningAssets.js'
import { effectiveUser, extractResource, isFolioManagedMasterDataResource, masterDataPermissionKeys, permissionOptions, repositoryUserForRequest, requirePermissions, retiredMasterDataWriteError, type AuthenticatedRequest } from './formdeskFields.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

function decodeSigningImageDataUrl(imageData: string): { mimeType: string; bytes: Buffer } | null {
  const parsed = parseDataUrlBytes(imageData)
  if (parsed) return parsed
  const trimmed = imageData.trim()
  const match = /^data:([^;,]+)(?:;charset=[^;,]+)?;utf8,(.+)$/s.exec(trimmed)
    ?? /^data:([^;,]+),(.+)$/s.exec(trimmed)
  if (!match) return null
  const mimeType = match[1].toLowerCase()
  try {
    const bytes = Buffer.from(decodeURIComponent(match[2]), 'utf8')
    return bytes.length > 0 ? { mimeType, bytes } : null
  } catch {
    const bytes = Buffer.from(match[2], 'utf8')
    return bytes.length > 0 ? { mimeType, bytes } : null
  }
}

const EMPTY_MASTER_DATA = {
  customers: [],
  serviceCompanies: [],
  upstreamCompanies: [],
  products: [],
  contracts: [],
  warehouses: [],
}

const RETIRED_FOLIO_MAPPING_ERROR = '旧本地映射接口已退役，FormDesk 已直融 Folio 原生资料视图'

export function registerFormdeskMasterDataRoutes(app: express.Express, ctx: {
  repository: Repository
  corePool?: CoreQueryable
}) {
  const { repository, corePool } = ctx
  app.get('/api/draft-customer-catalog', (request) => {
    requirePermissions(repository, request as AuthenticatedRequest, ['formdesk.page.draft'])
    throw new HttpError(410, RETIRED_FOLIO_MAPPING_ERROR)
  })

  app.get('/api/folio-catalog', (request) => {
    requirePermissions(repository, request as AuthenticatedRequest, ['formdesk.page.draft'])
    throw new HttpError(410, RETIRED_FOLIO_MAPPING_ERROR)
  })
  app.use('/api/master-data/:resource/:id', (request, _response, next) => {
    try {
      if (request.method === 'PUT' || request.method === 'DELETE') {
        const resource = extractResource(String(request.params.resource))
        if (isFolioManagedMasterDataResource(resource)) {
          throw retiredMasterDataWriteError()
        }
        if (resource === 'contracts' && corePool) {
          throw new HttpError(410, '合同已统一归口至 Folio 核心库维护，请前往 Folio 管理合同')
        }
        requirePermissions(repository, request as AuthenticatedRequest, [masterDataPermissionKeys[resource].page, masterDataPermissionKeys[resource].write], { mutable: true })
      }
      next()
    } catch (error) { next(error) }
  })

  app.get('/api/master-data/:resource', async (request, response, next) => {
    try {
      const authRequest = request as AuthenticatedRequest
      const resource = extractResource(request.params.resource)
      const currentUser = requirePermissions(
        repository,
        authRequest,
        [masterDataPermissionKeys[resource].page, masterDataPermissionKeys[resource].read],
      )

      const accessUser = repositoryUserForRequest(currentUser)
      const catalog = corePool
        ? await overlayCoreMasterData(corePool, EMPTY_MASTER_DATA, { repository, user: accessUser })
        : repository.listSharedCatalog(accessUser)
      sendConditionalJson(request, response, catalog[resource], {
        readonlyPreview: Boolean(authRequest.readonlyPreview || authRequest.previewUser),
      })
    } catch (error) { next(error) }
  })

  app.post('/api/master-data/:resource', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const resource = extractResource(request.params.resource)
    if (isFolioManagedMasterDataResource(resource)) {
      throw retiredMasterDataWriteError()
    }
    if (resource === 'contracts' && corePool) {
      throw new HttpError(410, '合同已统一归口至 Folio 核心库维护，请前往 Folio 管理合同')
    }
    const currentUser = requirePermissions(
      repository,
      authRequest,
      [masterDataPermissionKeys[resource].page, masterDataPermissionKeys[resource].write],
      { mutable: true },
    )
    const payload = request.body as CreateRecordInputMap[typeof resource]

    response.status(201).json(repository.createRecord(resource, payload, repositoryUserForRequest(currentUser)))
  })

  app.put('/api/master-data/:resource/:id', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const resource = extractResource(request.params.resource)
    if (isFolioManagedMasterDataResource(resource)) {
      throw retiredMasterDataWriteError()
    }
    if (resource === 'contracts' && corePool) {
      throw new HttpError(410, '合同已统一归口至 Folio 核心库维护，请前往 Folio 管理合同')
    }
    const currentUser = requirePermissions(
      repository,
      authRequest,
      [masterDataPermissionKeys[resource].page, masterDataPermissionKeys[resource].write],
      { mutable: true },
    )
    const payload = request.body as UpdateRecordInputMap[typeof resource]

    response.json(
      repository.updateRecord(resource, request.params.id, payload, repositoryUserForRequest(currentUser)),
    )
  })

  app.delete('/api/master-data/:resource/:id', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const resource = extractResource(request.params.resource)
    if (isFolioManagedMasterDataResource(resource)) {
      throw retiredMasterDataWriteError()
    }
    if (resource === 'contracts' && corePool) {
      throw new HttpError(410, '合同已统一归口至 Folio 核心库维护，请前往 Folio 管理合同')
    }
    const currentUser = requirePermissions(
      repository,
      authRequest,
      [masterDataPermissionKeys[resource].page, masterDataPermissionKeys[resource].write],
      { mutable: true },
    )

    repository.deleteRecord(resource, request.params.id, repositoryUserForRequest(currentUser))
    response.status(204).send()
  })

  app.get('/api/signing-presets/:id/image', async (request, response, next) => {
    try {
      const authRequest = request as AuthenticatedRequest
      const currentUser = effectiveUser(authRequest)
      const permOpts = permissionOptions(authRequest)
      const canRead =
        repository.hasUserPermission(currentUser.id, 'formdesk.page.draft', permOpts) ||
        repository.hasUserPermission(currentUser.id, 'formdesk.signingPresets.read', permOpts)
      if (!canRead) {
        throw new HttpError(403, '无权访问该 FormDesk 功能')
      }

      const accessUser = repositoryUserForRequest(currentUser)
      const sharedOnly = Boolean(authRequest.readonlyPreview)
      let imagePayload: { imageData: string; imageHash: string } | null = null

      if (corePool) {
        imagePayload = await getCoreFormDeskSigningAssetImage(corePool, request.params.id, accessUser, {
          authUserId: authRequest.previewUser ? undefined : authRequest.platformAccess?.accountId,
          sharedOnly,
        })
      }

      if (!imagePayload) {
        const localPreset = repository
          .listSigningPresets(accessUser, { sharedOnly })
          .find((item) => item.id === request.params.id)
        if (localPreset) {
          imagePayload = { imageData: localPreset.imageData, imageHash: '' }
        }
      }

      if (!imagePayload) {
        throw new HttpError(404, '印章或签名不存在')
      }

      const decoded = decodeSigningImageDataUrl(imagePayload.imageData)
      if (!decoded) {
        throw new HttpError(404, '签章图片数据无效')
      }

      const etag = `"${imagePayload.imageHash || createHash('sha256').update(decoded.bytes).digest('hex')}"`
      const isPreview = Boolean(authRequest.readonlyPreview || authRequest.previewUser)
      const hasVersionQuery = typeof request.query.v === 'string' && request.query.v.trim().length > 0

      response.setHeader('Content-Type', decoded.mimeType)
      response.setHeader('ETag', etag)
      response.setHeader(
        'Cache-Control',
        isPreview
          ? 'private, no-store'
          : hasVersionQuery
            ? 'private, max-age=31536000, immutable'
            : 'private, max-age=0, must-revalidate',
      )

      if (!isPreview && request.headers['if-none-match'] === etag) {
        response.status(304).end()
        return
      }

      response.send(decoded.bytes)
    } catch (error) { next(error) }
  })

  app.post('/api/signing-presets', async (request, response, next) => {
    try {
      const authRequest = request as AuthenticatedRequest
      const body = request.body as SigningPresetInput
      const isOwnSignature = body?.kind === 'signature'
      const currentUser = requirePermissions(
        repository,
        authRequest,
        isOwnSignature
          ? ['formdesk.page.draft']
          : ['formdesk.page.signingPresets', 'formdesk.signingPresets.write'],
        { mutable: true },
      )
      const accessUser = repositoryUserForRequest(currentUser)
      if (corePool) {
        const created = await createCoreFormDeskSigningPreset(corePool, body, accessUser, authRequest.platformAccess?.accountId)
        response.status(201).json(created)
        return
      }
      response.status(201).json(
        repository.createSigningPreset(body, accessUser),
      )
    } catch (error) { next(error) }
  })

  app.put('/api/signing-presets/:id', async (request, response, next) => {
    try {
      const authRequest = request as AuthenticatedRequest
      const body = request.body as SigningPresetInput
      const isOwnSignature = body?.kind === 'signature'
      const currentUser = requirePermissions(
        repository,
        authRequest,
        isOwnSignature
          ? ['formdesk.page.draft']
          : ['formdesk.page.signingPresets', 'formdesk.signingPresets.write'],
        { mutable: true },
      )
      const accessUser = repositoryUserForRequest(currentUser)
      if (corePool) {
        const updated = await updateCoreFormDeskSigningPreset(corePool, request.params.id, body, accessUser, authRequest.platformAccess?.accountId)
        if (updated) {
          response.json(updated)
          return
        }
      }
      response.json(
        repository.updateSigningPreset(
          request.params.id,
          body,
          accessUser,
        ),
      )
    } catch (error) { next(error) }
  })

  app.delete('/api/signing-presets/:id', async (request, response, next) => {
    try {
      const authRequest = request as AuthenticatedRequest
      const currentUser = requirePermissions(
        repository,
        authRequest,
        ['formdesk.page.signingPresets', 'formdesk.signingPresets.write'],
        { mutable: true },
      )
      const accessUser = repositoryUserForRequest(currentUser)
      if (corePool) {
        const deleted = await deleteCoreFormDeskSigningPreset(corePool, request.params.id, accessUser, authRequest.platformAccess?.accountId)
        if (deleted) {
          response.status(204).send()
          return
        }
      }
      repository.deleteSigningPreset(request.params.id, accessUser)
      response.status(204).send()
    } catch (error) { next(error) }
  })

}
