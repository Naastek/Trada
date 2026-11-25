import express from 'express'
import type {
CreateRecordInputMap,
FolioManagedMasterDataResource,
SigningPresetInput,
UpdateRecordInputMap
} from '../shared/types.js'
import {
applyCoreMasterDataOverlay,
buildFolioCatalogForUser,
fetchCoreFolioCatalog,
overlayCoreMasterData,
type CoreQueryable
} from './coreFolioReader.js'
import { extractResource,isFolioManagedMasterDataResource,masterDataPermissionKeys,repositoryUserForRequest,requirePermissions,retiredMasterDataWriteError,type AuthenticatedRequest } from './formdeskFields.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

export function registerFormdeskMasterDataRoutes(app: express.Express, ctx: {
  repository: Repository
  corePool?: CoreQueryable
}) {
  const { repository, corePool } = ctx
  app.get('/api/draft-customer-catalog', async (request, response, next) => {
    try {
      const authRequest = request as AuthenticatedRequest
      const currentUser = requirePermissions(repository, authRequest, ['formdesk.page.draft'])
      response.setHeader('Cache-Control', 'private, no-store')
      if (!corePool) {
        response.json({ records: [], boundRecordIds: [], bindings: [] })
        return
      }
      const accessUser = repositoryUserForRequest(currentUser)
      const coreCatalog = await fetchCoreFolioCatalog(corePool, repository)
      const catalog = buildFolioCatalogForUser(repository, 'customers', accessUser, coreCatalog)
      const overlaidCustomers = applyCoreMasterDataOverlay(coreCatalog, [], repository.listSharedCatalog(accessUser), {
        repository,
        user: accessUser,
      }).customers
      const visible = new Set(overlaidCustomers.map((row) => row.id))
      const bindings = catalog.bindings.filter((row) => visible.has(row.sourceRecordId))
      const ids = new Set(bindings.map((row) => row.folioRecordId))
      response.json({
        bindings,
        boundRecordIds: [...ids],
        records: catalog.records
          .filter((row) => ids.has(row.id))
          .map((row) => ({
            id: row.id,
            kind: row.kind,
            version: row.version,
            availability: row.availability,
            fields: {},
          })),
      })
    } catch (error) { next(error) }
  })

  app.get('/api/folio-catalog', async (request, response, next) => {
    try {
      const rawResource = typeof request.query.resource === 'string' ? request.query.resource : ''
      let resource: FolioManagedMasterDataResource
      try {
        const extracted = extractResource(rawResource)
        if (!isFolioManagedMasterDataResource(extracted)) throw new HttpError(404, '资料类型不存在')
        resource = extracted as FolioManagedMasterDataResource
      } catch {
        throw new HttpError(404, '资料类型不存在')
      }
      const authRequest = request as AuthenticatedRequest
      const currentUser = requirePermissions(
        repository,
        authRequest,
        [masterDataPermissionKeys[resource].page, masterDataPermissionKeys[resource].read],
      )
      response.setHeader('Cache-Control', 'private, no-store')
      if (!corePool) {
        response.json({ records: [], boundRecordIds: [], bindings: [], pendingBindings: [], unmappedSourceIds: [] })
        return
      }
      const accessUser = repositoryUserForRequest(currentUser)
      const coreCatalog = await fetchCoreFolioCatalog(corePool, repository)
      response.json(buildFolioCatalogForUser(repository, resource, accessUser, coreCatalog))
    } catch (error) { next(error) }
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
      const local = repository.listSharedCatalog(accessUser)
      const catalog = corePool ? await overlayCoreMasterData(corePool, local, { repository, user: accessUser }) : local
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

  app.post('/api/signing-presets', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const currentUser = requirePermissions(
      repository,
      authRequest,
      ['formdesk.page.signingPresets', 'formdesk.signingPresets.write'],
      { mutable: true },
    )

    response.status(201).json(
      repository.createSigningPreset(request.body as SigningPresetInput, repositoryUserForRequest(currentUser)),
    )
  })

  app.put('/api/signing-presets/:id', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const currentUser = requirePermissions(
      repository,
      authRequest,
      ['formdesk.page.signingPresets', 'formdesk.signingPresets.write'],
      { mutable: true },
    )

    response.json(
      repository.updateSigningPreset(
        request.params.id,
        request.body as SigningPresetInput,
        repositoryUserForRequest(currentUser),
      ),
    )
  })

  app.delete('/api/signing-presets/:id', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const currentUser = requirePermissions(
      repository,
      authRequest,
      ['formdesk.page.signingPresets', 'formdesk.signingPresets.write'],
      { mutable: true },
    )

    repository.deleteSigningPreset(request.params.id, repositoryUserForRequest(currentUser))
    response.status(204).send()
  })

}
