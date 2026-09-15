import type express from 'express'

import { HttpError } from './httpError.js'
import type { FolioClient } from './folioClient.js'
import type {
  FolioCatalog,
  FolioChangeNotice,
  FolioCreateOwnEntityInput,
  FolioCreatePartyInput,
  FolioCreateProductInput,
  FolioMirrorResource,
  FolioPartyRole,
} from './folioTypes.js'
import type { FormDeskPermissionKey } from './formdeskPermissions.js'
import type { Repository } from './repository.js'
import type { UserRecord } from '../shared/types.js'

type AuthenticatedRequest = express.Request & {
  currentUser?: UserRecord | null
}

const FOLIO_UNAVAILABLE = 'Folio 资料服务暂时不可用。'

const resourceWritePermissions: Record<FolioMirrorResource, FormDeskPermissionKey[]> = {
  customers: ['formdesk.page.customers', 'formdesk.masterData.customers.write'],
  upstreamCompanies: ['formdesk.page.upstreamCompanies', 'formdesk.masterData.upstreamCompanies.write'],
  serviceCompanies: ['formdesk.page.serviceCompanies', 'formdesk.masterData.serviceCompanies.write'],
  products: ['formdesk.page.products', 'formdesk.masterData.products.write'],
}

const resourceReadPermissions: Record<FolioMirrorResource, FormDeskPermissionKey[]> = {
  customers: ['formdesk.page.customers', 'formdesk.masterData.customers.read'],
  upstreamCompanies: ['formdesk.page.upstreamCompanies', 'formdesk.masterData.upstreamCompanies.read'],
  serviceCompanies: ['formdesk.page.serviceCompanies', 'formdesk.masterData.serviceCompanies.read'],
  products: ['formdesk.page.products', 'formdesk.masterData.products.read'],
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function requiredString(value: unknown, message: string): string {
  const trimmed = optionalString(value)
  if (!trimmed) {
    throw new HttpError(400, message)
  }
  return trimmed
}

function requireFolioClient(folioClient: FolioClient | undefined): FolioClient {
  if (!folioClient) {
    throw new HttpError(503, FOLIO_UNAVAILABLE)
  }
  return folioClient
}

function requestCookie(request: express.Request): string | undefined {
  const cookie = request.headers.cookie
  return typeof cookie === 'string' && cookie.trim() ? cookie : undefined
}

function canSeeNotice(notice: FolioChangeNotice, user: UserRecord, repository: Repository): boolean {
  const masterData = repository.listMasterData(user)
  switch (notice.resource) {
    case 'customers':
      return masterData.customers.some((row) => row.id === notice.recordId)
    case 'upstreamCompanies':
      return masterData.upstreamCompanies.some((row) => row.id === notice.recordId)
    case 'serviceCompanies':
      return masterData.serviceCompanies.some((row) => row.id === notice.recordId)
    case 'products':
      return masterData.products.some((row) => row.id === notice.recordId)
    default: {
      const exhaustive: never = notice.resource
      return exhaustive
    }
  }
}

function parsePartyInput(body: unknown, role: FolioPartyRole): FolioCreatePartyInput {
  const payload = isPlainObject(body) ? body : {}
  return {
    name: requiredString(payload.name, '单位名称不能为空'),
    taxId: optionalString(payload.taxId),
    customerGroupId: optionalString(payload.customerGroupId),
    roles: [role],
    contactName: optionalString(payload.contactName),
    contactPhone: optionalString(payload.contactPhone),
  }
}

function parseOwnEntityInput(body: unknown): FolioCreateOwnEntityInput {
  const payload = isPlainObject(body) ? body : {}
  return {
    name: requiredString(payload.name, '单位名称不能为空'),
    shortName: optionalString(payload.shortName),
    taxId: optionalString(payload.taxId),
  }
}

function parseProductInput(body: unknown, categoryId: string): FolioCreateProductInput {
  const payload = isPlainObject(body) ? body : {}
  return {
    name: requiredString(payload.name, '产品名称不能为空'),
    categoryId,
    specification: optionalString(payload.specification),
  }
}

async function syncCatalog(
  folioClient: FolioClient,
  repository: Repository,
  cookieHeader: string | undefined,
): Promise<FolioCatalog> {
  const catalog = await folioClient.listCatalog(cookieHeader)
  repository.applyFolioCatalog(catalog)
  return catalog
}

function findMirroredRecord<T extends { folioId?: string }>(
  records: T[],
  folioId: string,
  missingMessage: string,
): T {
  const record = records.find((row) => row.folioId === folioId)
  if (!record) {
    throw new HttpError(502, missingMessage)
  }
  return record
}

function findCustomer(repository: Repository, folioId: string) {
  return findMirroredRecord(
    repository.listMasterData().customers,
    folioId,
    'Folio 客户已保存，但 FormDesk 未能同步到该资料。',
  )
}

function findUpstream(repository: Repository, folioId: string) {
  return findMirroredRecord(
    repository.listMasterData().upstreamCompanies,
    folioId,
    'Folio 上游已保存，但 FormDesk 未能同步到该资料。',
  )
}

function findEntity(repository: Repository, folioId: string) {
  return findMirroredRecord(
    repository.listMasterData().serviceCompanies,
    folioId,
    'Folio 主体已保存，但 FormDesk 未能同步到该资料。',
  )
}

function findProduct(repository: Repository, folioId: string) {
  return findMirroredRecord(
    repository.listMasterData().products,
    folioId,
    'Folio 产品已保存，但 FormDesk 未能同步到该资料。',
  )
}

type RegisterFolioRoutesOptions = {
  folioClient?: FolioClient
  requirePermissions: (
    repository: Repository,
    request: AuthenticatedRequest,
    keys: FormDeskPermissionKey[],
    options?: { mutable?: boolean },
  ) => UserRecord
}

function requireFolioViewer(
  repository: Repository,
  request: AuthenticatedRequest,
  requirePermissions: RegisterFolioRoutesOptions['requirePermissions'],
  mutable = false,
): UserRecord {
  const resources: FolioMirrorResource[] = ['customers', 'upstreamCompanies', 'serviceCompanies', 'products']
  let denied: HttpError | null = null
  for (const resource of resources) {
    try {
      return requirePermissions(repository, request, resourceReadPermissions[resource], { mutable })
    } catch (error) {
      if (error instanceof HttpError && error.status === 403) {
        denied = error
        continue
      }
      throw error
    }
  }
  throw denied ?? new HttpError(403, '无权访问该 FormDesk 功能')
}

export function registerFolioRoutes(
  app: express.Express,
  repository: Repository,
  options: RegisterFolioRoutesOptions,
) {
  const { folioClient, requirePermissions } = options

  app.get('/api/folio/catalog', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    requireFolioViewer(repository, authRequest, requirePermissions)
    const catalog = await requireFolioClient(folioClient).listCatalog(requestCookie(request))
    response.json({
      ...catalog,
      syncedAt: repository.lastFolioSyncAt(),
    })
  })

  app.get('/api/folio/notices', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const user = requireFolioViewer(repository, authRequest, requirePermissions)
    const notices = repository
      .listFolioNotices(user.id)
      .filter((notice) => canSeeNotice(notice, user, repository))
    response.json({ notices, syncedAt: repository.lastFolioSyncAt() })
  })

  app.post('/api/folio/notices/:id/ack', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const user = requireFolioViewer(repository, authRequest, requirePermissions, true)
    const notice = repository.getFolioNotice(request.params.id)
    if (!notice || !canSeeNotice(notice, user, repository)) {
      throw new HttpError(404, '通知不存在')
    }
    repository.acknowledgeFolioNotice(user.id, notice.id)
    response.json({ ok: true })
  })

  app.post('/api/folio/sync', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    requireFolioViewer(repository, authRequest, requirePermissions, true)
    const catalog = await syncCatalog(requireFolioClient(folioClient), repository, requestCookie(request))
    response.json({
      ok: true,
      syncedAt: repository.lastFolioSyncAt(),
      counts: {
        parties: catalog.parties.length,
        ownEntities: catalog.ownEntities.length,
        products: catalog.products.length,
      },
    })
  })

  app.post('/api/folio/customer-groups', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    requirePermissions(repository, authRequest, resourceWritePermissions.customers, { mutable: true })
    const payload = isPlainObject(request.body) ? request.body : {}
    const customerGroup = await requireFolioClient(folioClient).createCustomerGroup(
      requestCookie(request),
      requiredString(payload.name, '往来集团不能为空'),
    )
    response.status(201).json({ customerGroup })
  })

  app.post('/api/folio/categories', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    requirePermissions(repository, authRequest, resourceWritePermissions.products, { mutable: true })
    const payload = isPlainObject(request.body) ? request.body : {}
    const category = await requireFolioClient(folioClient).createCategory(
      requestCookie(request),
      requiredString(payload.name, '品类不能为空'),
    )
    response.status(201).json({ category })
  })

  app.post('/api/folio/customers', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const user = requirePermissions(repository, authRequest, resourceWritePermissions.customers, { mutable: true })
    const client = requireFolioClient(folioClient)
    const cookie = requestCookie(request)
    const payload = isPlainObject(request.body) ? request.body : {}
    let customerGroupId = optionalString(payload.customerGroupId)
    const newGroupName = optionalString(payload.newCustomerGroupName)
    if (!customerGroupId && newGroupName) {
      customerGroupId = (await client.createCustomerGroup(cookie, newGroupName)).id
    }
    const party = await client.createParty(cookie, {
      ...parsePartyInput({ ...payload, customerGroupId }, 'customer'),
      customerGroupId,
    })
    await syncCatalog(client, repository, cookie)
    const record = findCustomer(repository, party.id)
    repository.grantCustomerAccess(record.id, user)
    response.status(201).json(record)
  })

  app.post('/api/folio/upstream', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    requirePermissions(repository, authRequest, resourceWritePermissions.upstreamCompanies, { mutable: true })
    const client = requireFolioClient(folioClient)
    const cookie = requestCookie(request)
    const payload = isPlainObject(request.body) ? request.body : {}
    let customerGroupId = optionalString(payload.customerGroupId)
    const newGroupName = optionalString(payload.newCustomerGroupName)
    if (!customerGroupId && newGroupName) {
      customerGroupId = (await client.createCustomerGroup(cookie, newGroupName)).id
    }
    const party = await client.createParty(cookie, {
      ...parsePartyInput({ ...payload, customerGroupId }, 'supplier'),
      customerGroupId,
    })
    await syncCatalog(client, repository, cookie)
    response.status(201).json(findUpstream(repository, party.id))
  })

  app.post('/api/folio/entities', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    requirePermissions(repository, authRequest, resourceWritePermissions.serviceCompanies, { mutable: true })
    const client = requireFolioClient(folioClient)
    const cookie = requestCookie(request)
    const entity = await client.createOwnEntity(cookie, parseOwnEntityInput(request.body))
    await syncCatalog(client, repository, cookie)
    response.status(201).json(findEntity(repository, entity.id))
  })

  app.post('/api/folio/products', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    requirePermissions(repository, authRequest, resourceWritePermissions.products, { mutable: true })
    const client = requireFolioClient(folioClient)
    const cookie = requestCookie(request)
    const payload = isPlainObject(request.body) ? request.body : {}
    let categoryId = optionalString(payload.categoryId)
    const newCategoryName = optionalString(payload.newCategoryName)
    if (!categoryId && newCategoryName) {
      categoryId = (await client.createCategory(cookie, newCategoryName)).id
    }
    if (!categoryId) {
      throw new HttpError(400, '品类不能为空')
    }
    const product = await client.createProduct(cookie, parseProductInput(payload, categoryId))
    await syncCatalog(client, repository, cookie)
    response.status(201).json(findProduct(repository, product.id))
  })

  app.post('/api/folio/notices/:id/restore', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const user = requireFolioViewer(repository, authRequest, requirePermissions, true)
    const notice = repository.getFolioNotice(request.params.id)
    if (!notice || !canSeeNotice(notice, user, repository)) {
      throw new HttpError(404, '通知不存在')
    }
    if (notice.eventType !== 'deleted' || !notice.restorePayload) {
      throw new HttpError(400, '该通知不能恢复资料。')
    }
    requirePermissions(repository, authRequest, resourceWritePermissions[notice.resource], { mutable: true })
    const client = requireFolioClient(folioClient)
    const cookie = requestCookie(request)
    const restore = notice.restorePayload
    const kind = typeof restore.kind === 'string' ? restore.kind : ''
    if (kind === 'party') {
      await client.createParty(cookie, parsePartyInput(restore, notice.resource === 'upstreamCompanies' ? 'supplier' : 'customer'))
    } else if (kind === 'ownEntity') {
      await client.createOwnEntity(cookie, parseOwnEntityInput(restore))
    } else if (kind === 'product') {
      const categoryId = optionalString(restore.categoryId)
      if (!categoryId) {
        throw new HttpError(400, 'Folio 品类已缺失，无法恢复该产品。')
      }
      await client.createProduct(cookie, parseProductInput(restore, categoryId))
    } else {
      throw new HttpError(400, '该通知不能恢复资料。')
    }
    await syncCatalog(client, repository, cookie)
    repository.acknowledgeFolioNotice(user.id, notice.id)
    response.json({ ok: true })
  })
}
