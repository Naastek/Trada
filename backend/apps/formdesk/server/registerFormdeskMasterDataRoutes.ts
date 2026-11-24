import express from 'express'
import type {
CreateRecordInputMap,
SigningPresetInput,
UpdateRecordInputMap
} from '../shared/types.js'
import { overlayCoreMasterData, type CoreQueryable } from './coreFolioReader.js'
import { extractResource,isFolioManagedMasterDataResource,masterDataPermissionKeys,repositoryUserForRequest,requirePermissions,retiredMasterDataWriteError,type AuthenticatedRequest } from './formdeskFields.js'
import type { Repository } from './repository.js'

export function registerFormdeskMasterDataRoutes(app: express.Express, ctx: {
  repository: Repository
  corePool?: CoreQueryable
}) {
  const { repository, corePool } = ctx
  app.use('/api/master-data/:resource/:id', (request, _response, next) => {
    try {
      if (request.method === 'PUT' || request.method === 'DELETE') {
        const resource = extractResource(String(request.params.resource))
        if (isFolioManagedMasterDataResource(resource)) {
          throw retiredMasterDataWriteError()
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
