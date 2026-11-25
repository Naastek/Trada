import express from 'express'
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
  updateCoreFormDeskSigningPreset,
} from './coreSigningAssets.js'
import { extractResource, isFolioManagedMasterDataResource, masterDataPermissionKeys, repositoryUserForRequest, requirePermissions, retiredMasterDataWriteError, type AuthenticatedRequest } from './formdeskFields.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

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
      response.json(catalog[resource])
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

  app.post('/api/signing-presets', async (request, response, next) => {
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
        const created = await createCoreFormDeskSigningPreset(corePool, request.body as SigningPresetInput, accessUser, authRequest.platformAccess?.accountId)
        response.status(201).json(created)
        return
      }
      response.status(201).json(
        repository.createSigningPreset(request.body as SigningPresetInput, accessUser),
      )
    } catch (error) { next(error) }
  })

  app.put('/api/signing-presets/:id', async (request, response, next) => {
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
        const updated = await updateCoreFormDeskSigningPreset(corePool, request.params.id, request.body as SigningPresetInput, accessUser, authRequest.platformAccess?.accountId)
        if (updated) {
          response.json(updated)
          return
        }
      }
      response.json(
        repository.updateSigningPreset(
          request.params.id,
          request.body as SigningPresetInput,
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
