import { authorizePassAuthPreviewRequest } from '@trada/backend-kit/passauthRequest'
import { READ_ONLY_PREVIEW_COOKIE } from '@trada/shared/moduleAccess'
import { readonlyPreviewRead } from './readonlyPreviewPolicy.js'
import type { ReadOnlyPreviewContext } from '@trada/shared/moduleAccess'
import { createHash, randomUUID } from 'node:crypto'
import express from 'express'

import { isBrowserHtmlNavigationRequest } from '@trada/shared/httpNavigation'
import {
  createPlatformModuleAccessVerifier,
  normalizePlatformModuleAccessError,
  parsePlatformAuthMode,
  permissionDebugCookieName,
  type PermissionDebugContext,
  type PlatformAuthMode,
  type VerifyPlatformModuleAccess,
} from '@trada/shared/moduleAccess'
import { TRADA_DEPLOY_BASE_PATHS, tradaAuthRecoveryPath, withoutTrailingSlash } from '@trada/shared/runtimeTopology'
import { draftRequiresContract } from '../shared/draftModel.js'
import { resolveDocument, VehicleGroupConflictError } from '../shared/documentResolver.js'
import { applyAutomaticSigningLayers } from '../shared/signingLayers.js'
import type {
  CreateRecordInputMap,
  AssignableUserAccount,
  CustomerSettingsInput,
  DraftFormValues,
  ExportDocumentInput,
  ExportDocumentSide,
  FolioDocumentSnapshotReference,
  FolioManagedMasterDataResource,
  MasterDataResourceName,
  MasterDataVisibilityResource,
  ProductSettingsInput,
  ResolvedDeliveryDocument,
  SigningPresetInput,
  UpdateRecordInputMap,
  UserRecord,
  WarehouseSettingsInput,
} from '../shared/types.js'
import { HttpError } from './httpError.js'
import { renderDocumentPdf } from './documentPdfRenderer.js'
import { requestTimingMiddleware } from './metrics.js'
import type { Repository } from './repository.js'
import { createAuthBridgeToken, verifyAuthBridgeToken } from './authBridge.js'
import { createBootstrapEtag } from './bootstrapCache.js'
import type { FormDeskPermissionKey } from './formdeskPermissions.js'
import { createModuleAdminRoutes } from './moduleAdminRoutes.js'
import { createFolioProjectionRoutes } from './folioProjectionRoutes.js'
import {
  createFolioConsumerRoutes,
  fetchFolioConsumerCatalog,
  folioCatalogForUser,
  type FolioConsumerCatalog,
} from './folioConsumerRoutes.js'
import { createDocumentFolioSnapshotResolver } from './documentFolioSnapshots.js'
import { createFolioDocumentSnapshotClient } from './folioDocumentSnapshots.js'
import { createFolioManagedSourceGuard } from './folioManagedSources.js'

type AuthenticatedRequest = express.Request & {
  currentUser?: UserRecord | null
  readonlyPreview?: ReadOnlyPreviewContext
  previewUser?: UserRecord | null
  permissionDebug?: PermissionDebugContext | null
  platformAccess?: { accountId: string; isPlatformAdmin: boolean } | null
  sessionToken?: string
}

export interface CreateAppOptions {
  authBridgeSecret?: string
  sessionCookieName?: string
  sessionCookiePath?: string
  secureSessionCookie?: boolean
  platformAuthMode?: PlatformAuthMode
  platformAuthVerifyUrl?: string
  platformSessionCookieName?: string
  internalPlatformToken?: string
  folioServiceToken?: string
  folioApiBaseUrl?: string
  folioFetch?: typeof fetch
  folioManagedSourcesPath?: string
  verifyPlatformAccess?: VerifyPlatformModuleAccess
  listAssignableUsers?: () => Promise<AssignableUserAccount[]>
  renderPdf?: (input: ReturnType<typeof resolveDocument>, side: ExportDocumentSide) => Promise<Buffer>
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) {
    return {}
  }

  return Object.fromEntries(
    cookieHeader
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [name, ...valueParts] = part.split('=')
        try {
          return [name, decodeURIComponent(valueParts.join('='))]
        } catch {
          return [name, '']
        }
      }),
  )
}

function bridgeAuthErrorStatus(error: unknown): number | null {
  const status =
    error instanceof HttpError
      ? error.status
      : typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number'
        ? error.status
        : null

  return status === 401 || status === 403 ? status : null
}

function shouldRecoverBrowserAuthNavigation(request: express.Request, status: number) {
  return (status === 401 || status === 403) && isBrowserHtmlNavigationRequest({
    method: request.method,
    accept: request.get('accept'),
    secFetchDest: request.get('sec-fetch-dest'),
    requestedWith: request.get('x-requested-with'),
  })
}

function frameworkRequestError(error: unknown): { status: 400 | 413; message: string } | null {
  if (typeof error !== 'object' || error === null || !('type' in error)) return null
  const type = error.type
  if (type === 'entity.parse.failed') return { status: 400, message: '请求内容格式无效' }
  if (type === 'entity.too.large') return { status: 413, message: '请求内容过大' }
  return null
}

function knownRequestError(error: unknown): unknown {
  return error instanceof VehicleGroupConflictError ? new HttpError(400, error.message) : error
}

function isLocalAuthCompatibilityPath(path: string): boolean {
  return path === '/auth/login' || path === '/auth/bridge-login'
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireUser(request: AuthenticatedRequest): UserRecord {
  if (!request.currentUser) {
    throw new HttpError(401, '请先登录')
  }

  return request.currentUser
}

function permissionOptions(request: AuthenticatedRequest): { locked?: boolean } {
  return request.previewUser
    ? {}
    : { locked: request.platformAccess?.isPlatformAdmin === true }
}

function effectiveUser(request: AuthenticatedRequest): UserRecord {
  return request.previewUser ?? requireUser(request)
}

function requireMutableEffectiveUser(request: AuthenticatedRequest): UserRecord {
  if (request.previewUser) {
    throw new HttpError(403, '用户预览模式下不能修改数据')
  }
  return effectiveUser(request)
}

function requirePreferenceAdministrator(repository: Repository, request: AuthenticatedRequest): UserRecord {
  const actor = requireUser(request)
  if (request.permissionDebug) {
    throw new HttpError(403, '请先退出权限调试再管理用户显示偏好')
  }
  if (!repository.hasUserPermission(
    actor.id,
    'formdesk.customerAssignments.manage',
    { locked: request.platformAccess?.isPlatformAdmin === true },
  )) {
    throw new HttpError(403, '无权管理用户显示偏好')
  }
  return actor
}

function preferenceAuditActor(request: AuthenticatedRequest, actor: UserRecord) {
  return {
    actorAuthUserId: request.platformAccess?.accountId ?? actor.id,
    actorUsername: actor.username,
    actorDisplayName: actor.name,
  }
}

function withModulePermissions(
  repository: Repository,
  user: UserRecord,
  options: { locked?: boolean } = {},
): UserRecord {
  const modulePermissions = repository.getUserModulePermissions(user.id, options)
  return {
    ...user,
    ...(options.locked ? { role: 'admin' as const } : {}),
    modulePermissions: options.locked
      ? { ...modulePermissions, role: 'admin' as const }
      : modulePermissions,
  }
}

function repositoryAccessUser(user: UserRecord): UserRecord {
  return user
}

function requirePermissions(
  repository: Repository,
  request: AuthenticatedRequest,
  keys: readonly FormDeskPermissionKey[],
  options: { mutable?: boolean } = {},
): UserRecord {
  const user = options.mutable ? requireMutableEffectiveUser(request) : effectiveUser(request)

  if (keys.some((key) => !repository.hasUserPermission(user.id, key, permissionOptions(request)))) {
    throw new HttpError(403, '无权访问该 FormDesk 功能')
  }

  return user
}

function repositoryUserForRequest(user: UserRecord): UserRecord {
  return repositoryAccessUser(user)
}

function userIdsValue(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new HttpError(400, 'userIds 必须是字符串数组')
  }

  return value.map((item) => {
    if (typeof item !== 'string') {
      throw new HttpError(400, 'userIds 必须是字符串数组')
    }

    return item.trim()
  })
}

function visibilityResourceValue(value: string): MasterDataVisibilityResource {
  if (value === 'serviceCompanies' || value === 'products') {
    return value
  }
  throw new HttpError(404, '资料可见范围不存在')
}

function isFolioManagedMasterDataResource(resource: MasterDataResourceName): boolean {
  return resource !== 'contracts'
}

function retiredMasterDataWriteError(): HttpError {
  return new HttpError(410, '共同资料已迁移至 Folio，请在资料中心维护')
}

function favoriteValue(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new HttpError(400, '常用产品设置无效')
  }
  return value
}

function masterDataPreferenceKeyValue(value: unknown): { key: string; kind: 'local' | 'folio'; recordId: string } {
  if (typeof value !== 'string' || value.length > 246) {
    throw new HttpError(400, '资料显示偏好无效')
  }
  const match = /^(local|folio):([A-Za-z0-9][A-Za-z0-9._-]{0,239})$/.exec(value)
  if (!match) {
    throw new HttpError(400, '资料显示偏好无效')
  }
  return { key: value, kind: match[1] as 'local' | 'folio', recordId: match[2] }
}

function masterDataPreferenceVisibleValue(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new HttpError(400, '资料显示偏好无效')
  }
  return value
}

function masterDataPreferenceKeysValue(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new HttpError(400, '资料显示偏好 keys 必须是字符串数组')
  }
  return value.map((item) => masterDataPreferenceKeyValue(item).key)
}

function buildBootstrapForUsers(
  repository: Repository,
  authenticatedUser: UserRecord,
  currentUser: UserRecord,
  permissionDebug?: PermissionDebugContext | null,
  modulePermissionOptions: { locked?: boolean } = {},
  authenticatedPermissionOptions: { locked?: boolean } = modulePermissionOptions,
  readonlyPreview = false,
) {
  const currentUserWithPermissions = withModulePermissions(repository, currentUser, modulePermissionOptions)
  const authenticatedUserWithPermissions = authenticatedUser.id === currentUser.id
    ? currentUserWithPermissions
    : withModulePermissions(repository, authenticatedUser, authenticatedPermissionOptions)
  const dataAccessUser = repositoryAccessUser(currentUser)
  const masterData = repository.listMasterData(dataAccessUser)
  const hasPermission = (key: FormDeskPermissionKey) =>
    repository.hasUserPermission(currentUser.id, key, modulePermissionOptions)
  const hasPermissions = (...keys: FormDeskPermissionKey[]) => keys.every(hasPermission)

  return {
    currentUser: readonlyPreview ? { ...currentUserWithPermissions, signatureImage: '' } : currentUserWithPermissions,
    authenticatedUser: readonlyPreview ? { ...authenticatedUserWithPermissions, signatureImage: '' } : authenticatedUserWithPermissions,
    ...(permissionDebug ? { permissionDebug } : {}),
    masterData: {
      customers: hasPermissions('formdesk.page.customers', 'formdesk.masterData.customers.read')
        ? masterData.customers
        : [],
      upstreamCompanies: hasPermissions(
        'formdesk.page.upstreamCompanies',
        'formdesk.masterData.upstreamCompanies.read',
      )
        ? masterData.upstreamCompanies
        : [],
      serviceCompanies: hasPermissions(
        'formdesk.page.serviceCompanies',
        'formdesk.masterData.serviceCompanies.read',
      )
        ? masterData.serviceCompanies
        : [],
      products: hasPermissions('formdesk.page.products', 'formdesk.masterData.products.read') ? masterData.products : [],
      contracts: hasPermissions('formdesk.page.contracts', 'formdesk.masterData.contracts.read')
        ? masterData.contracts
        : [],
      warehouses: hasPermissions('formdesk.page.warehouses', 'formdesk.masterData.warehouses.read')
        ? masterData.warehouses
        : [],
    },
    documentDefaults: {
      operatorName: currentUser.name,
      operatorPhone: currentUser.phone,
    },
    signingPresets: hasPermissions('formdesk.page.signingPresets', 'formdesk.signingPresets.read')
      ? repository.listSigningPresets(dataAccessUser, { sharedOnly: readonlyPreview })
      : [],
  }
}

function buildBootstrap(repository: Repository, request: AuthenticatedRequest) {
  const authenticatedUser = requireUser(request)
  const currentUser = effectiveUser(request)

  return {
    ...buildBootstrapForUsers(
    repository,
    authenticatedUser,
    currentUser,
    request.permissionDebug,
    permissionOptions(request),
    { locked: request.platformAccess?.isPlatformAdmin === true },
    Boolean(request.readonlyPreview),
    ),
    ...(request.previewUser
      ? { preview: { userId: request.previewUser.id, name: request.previewUser.name } }
      : {}),
  }
}

function isRetiredApiPath(path: string): boolean {
  return path === '/auth/impersonation' ||
    path === '/users' ||
    path.startsWith('/users/')
}

function extractResource(resource: string): MasterDataResourceName {
  if (
    resource === 'customers' ||
    resource === 'upstreamCompanies' ||
    resource === 'serviceCompanies' ||
    resource === 'products' ||
    resource === 'contracts' ||
    resource === 'warehouses'
  ) {
    return resource
  }

  throw new HttpError(400, '不支持的资料类型')
}

const masterDataPermissionKeys: Record<
  MasterDataResourceName,
  { page: FormDeskPermissionKey; read: FormDeskPermissionKey; write: FormDeskPermissionKey }
> = {
  customers: {
    page: 'formdesk.page.customers',
    read: 'formdesk.masterData.customers.read',
    write: 'formdesk.masterData.customers.write',
  },
  upstreamCompanies: {
    page: 'formdesk.page.upstreamCompanies',
    read: 'formdesk.masterData.upstreamCompanies.read',
    write: 'formdesk.masterData.upstreamCompanies.write',
  },
  serviceCompanies: {
    page: 'formdesk.page.serviceCompanies',
    read: 'formdesk.masterData.serviceCompanies.read',
    write: 'formdesk.masterData.serviceCompanies.write',
  },
  products: {
    page: 'formdesk.page.products',
    read: 'formdesk.masterData.products.read',
    write: 'formdesk.masterData.products.write',
  },
  contracts: {
    page: 'formdesk.page.contracts',
    read: 'formdesk.masterData.contracts.read',
    write: 'formdesk.masterData.contracts.write',
  },
  warehouses: {
    page: 'formdesk.page.warehouses',
    read: 'formdesk.masterData.warehouses.read',
    write: 'formdesk.masterData.warehouses.write',
  },
}

const masterDataPreferenceResources = Object.keys(masterDataPermissionKeys) as MasterDataResourceName[]

function requireMasterDataPreferenceAccess(
  repository: Repository,
  request: AuthenticatedRequest,
  resource?: MasterDataResourceName,
): UserRecord {
  const user = effectiveUser(request)
  const options = permissionOptions(request)
  const hasPermission = (key: FormDeskPermissionKey) => repository.hasUserPermission(user.id, key, options)
  const canUseDraft = hasPermission('formdesk.page.draft')
  const canReadResource = (candidate: MasterDataResourceName) => {
    const keys = masterDataPermissionKeys[candidate]
    return hasPermission(keys.page) && hasPermission(keys.read)
  }

  if (canUseDraft || (resource ? canReadResource(resource) : masterDataPreferenceResources.some(canReadResource))) {
    return user
  }
  throw new HttpError(403, '无权设置资料显示偏好')
}

function folioPreferenceFieldText(record: { fields: Record<string, unknown> }, field: string): string {
  const value = record.fields[field]
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).join('、')
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return typeof value === 'string' ? value.trim() : ''
}

function folioPreferenceLabel(
  resource: FolioManagedMasterDataResource,
  record: { fields: Record<string, unknown> },
): string {
  const name = resource === 'customers'
    ? folioPreferenceFieldText(record, '集团名称') || folioPreferenceFieldText(record, '简称')
    : resource === 'products'
      ? folioPreferenceFieldText(record, '产品名称')
      : resource === 'warehouses'
        ? folioPreferenceFieldText(record, '仓库名称')
        : folioPreferenceFieldText(record, '简称') || folioPreferenceFieldText(record, '全名')
  return `${name || '未命名资料'}（共同资料）`
}

function completeUserMasterDataPreferenceOptions(
  repository: Repository,
  user: UserRecord,
  catalog?: FolioConsumerCatalog,
) {
  const options = repository.listUserMasterDataPreferenceOptions(user.id)
  const managedResources: FolioManagedMasterDataResource[] = [
    'customers', 'serviceCompanies', 'upstreamCompanies', 'products', 'warehouses',
  ]

  managedResources.forEach((resource) => {
    if (!catalog) return
    const view = folioCatalogForUser(repository, resource, user, catalog)
    const boundIds = new Set(view.boundRecordIds)
    options[resource] = options[resource].map((option) => {
      const localId = option.keys.find((key) => key.startsWith('local:'))?.slice('local:'.length)
      const folioKeys = view.bindings
        .filter((binding) => binding.sourceRecordId === localId)
        .map((binding) => `folio:${binding.folioRecordId}`)
      return { ...option, keys: [...new Set([...option.keys, ...folioKeys])] }
    })

    if (resource === 'products') {
      view.records.filter((record) => record.kind === 'products').forEach((product) => {
        const skus = view.records.filter((record) => record.kind === 'skus' &&
          Array.isArray(record.fields['所属产品']) && record.fields['所属产品'].length === 1 &&
          record.fields['所属产品'][0] === product.id)
        if (skus.length === 0 && !boundIds.has(product.id)) {
          options.products.push({ keys: [`folio:${product.id}`], label: folioPreferenceLabel('products', product) })
        } else {
          skus.filter((sku) => !boundIds.has(sku.id)).forEach((sku) => {
            const productName = folioPreferenceFieldText(product, '产品名称') || '未命名产品'
            const specification = folioPreferenceFieldText(sku, '规格名称') || '规格未填写'
            options.products.push({ keys: [`folio:${sku.id}`], label: `${productName}（${specification}，共同资料）` })
          })
        }
      })
      return
    }

    const expectedKind = resource === 'customers'
      ? 'groups'
      : resource === 'warehouses'
        ? 'locations'
        : 'entities'
    view.records
      .filter((record) => record.kind === expectedKind && !boundIds.has(record.id))
      .forEach((record) => options[resource].push({
        keys: [`folio:${record.id}`],
        label: folioPreferenceLabel(resource, record),
      }))
  })

  const hiddenKeys = repository.listUserMasterDataPreferenceHiddenKeys(user.id)
  masterDataPreferenceResources.forEach((resource) => {
    const knownKeys = new Set(options[resource].flatMap((option) => option.keys))
    hiddenKeys[resource]
      .filter((key) => key.startsWith('folio:') && !knownKeys.has(key))
      .forEach((key) => options[resource].push({
        keys: [key],
        label: `已停用或不可用资料（${key.slice('folio:'.length)}）`,
      }))
  })
  return options
}

function sideFromParam(value: string): ExportDocumentSide {
  if (value === 'pickup' || value === 'delivery') {
    return value
  }

  throw new HttpError(400, '不支持的导出单据类型')
}

function filenamePart(value: string | null | undefined, fallback: string, maxLength?: number): string {
  const normalized = (value ?? '').trim().replace(/[\\/:*?"<>|]+/g, '_')

  const part = normalized || fallback

  return maxLength === undefined ? part : Array.from(part).slice(0, maxLength).join('')
}

function readDeliveryIndex(value: unknown): number | null {
  if (value === undefined || value === null || value === '') {
    return null
  }

  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : -1
}

function documentExportId(value: unknown) {
  if (value === undefined) return randomUUID()
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{16,120}$/.test(value)) throw new HttpError(400, '导出批次标识无效')
  return value
}

function documentExportFingerprint(payload: ExportDocumentInput) {
  return createHash('sha256').update(JSON.stringify({
    draft: payload.draft,
    signatureLayers: payload.signatureLayers ?? null,
    folioSnapshots: payload.folioSnapshots ?? [],
  })).digest('hex')
}

function frozenDocumentExportFilename(
  draft: ExportDocumentInput['draft'],
  resolved: ReturnType<typeof resolveDocument>,
  serviceCompanyLabels: Record<string, string>,
  side: ExportDocumentSide,
  deliveryDocument?: ResolvedDeliveryDocument,
  deliveryIndex?: number | null,
) {
  const serviceCompanyId = side === 'pickup'
    ? draft.pickupServiceCompanyId || draft.serviceCompanyId
    : draft.deliveryServiceCompanyId || draft.serviceCompanyId
  const serviceCompanyName = serviceCompanyLabels[serviceCompanyId] || (side === 'pickup'
    ? resolved.pickupDocument.serviceCompanyName
    : (deliveryDocument ?? resolved.deliveryDocument).serviceCompanyName)
  const date = side === 'pickup' ? draft.pickupDate : draft.arrivalDate
  const destinationName = side === 'delivery'
    ? deliveryDocument?.destinationName || draft.destinationName
    : draft.destinationName
  const locationName = side === 'pickup' ? draft.originName : destinationName
  const vehicleLabel = side === 'delivery' && deliveryIndex !== null && deliveryIndex !== undefined
    ? deliveryDocument?.vehicleNumber && deliveryDocument.vehicleNumber !== '/'
      ? `车${deliveryIndex + 1}-${filenamePart(deliveryDocument.vehicleNumber, `车${deliveryIndex + 1}`, 24)}`
      : `车${deliveryIndex + 1}`
    : null
  return [
    side === 'pickup' ? '提货单' : '送货单',
    filenamePart(serviceCompanyName, '未填抬头'),
    filenamePart(locationName, side === 'pickup' ? '未填起点' : '未填终点'),
    ...(vehicleLabel ? [vehicleLabel] : []),
    filenamePart(date, '未填日期'),
  ].join('-') + '.pdf'
}

export function createApp(repository: Repository, options: CreateAppOptions = {}) {
  const app = express()
  app.disable('x-powered-by')
  const authBridgeSecret = options.authBridgeSecret ?? 'dev-session-secret'
  const sessionCookieName = options.sessionCookieName ?? 'formdesk_session'
  const sessionCookiePath = options.sessionCookiePath ?? '/'
  const secureSessionCookie = options.secureSessionCookie ?? false
  const platformAuthMode = parsePlatformAuthMode(options.platformAuthMode)
  const platformSessionCookieName = options.platformSessionCookieName ?? 'passauth_session'
  const internalPlatformToken = options.internalPlatformToken ?? 'dev-internal-token'
  const verifyPlatformAccess = options.verifyPlatformAccess ?? (
    options.platformAuthVerifyUrl
      ? createPlatformModuleAccessVerifier({
          endpointBaseUrl: options.platformAuthVerifyUrl,
          sessionCookieName: platformSessionCookieName,
        })
      : undefined
  )
  const renderPdf = options.renderPdf ?? renderDocumentPdf
  const listAssignableUsers = options.listAssignableUsers
  const folioDocumentSnapshots = createDocumentFolioSnapshotResolver(
    repository,
    createFolioDocumentSnapshotClient({
      baseUrl: options.folioApiBaseUrl,
      token: options.folioServiceToken,
      fetcher: options.folioFetch,
    }),
  )
  const folioConnection = {
    baseUrl: options.folioApiBaseUrl,
    token: options.folioServiceToken,
    fetcher: options.folioFetch,
  }
  async function loadPreferenceFolioCatalog(request: AuthenticatedRequest): Promise<FolioConsumerCatalog | undefined> {
    if (!options.folioApiBaseUrl || !options.folioServiceToken) return undefined
    const platformSessionToken = parseCookies(request.headers.cookie)[platformSessionCookieName]
    if (!verifyPlatformAccess || !platformSessionToken || !request.platformAccess) {
      return undefined
    }
    let access: Awaited<ReturnType<VerifyPlatformModuleAccess>>
    try {
      access = await verifyPlatformAccess({ moduleKey: 'folio', sessionToken: platformSessionToken, previewToken: parseCookies(request.headers.cookie)[READ_ONLY_PREVIEW_COOKIE] || undefined })
    } catch (error) {
      const normalized = error instanceof HttpError ? error : normalizePlatformModuleAccessError(error)
      // A FormDesk administrator without a Folio grant can still manage local
      // choices and restore already-saved hidden keys. Connectivity and
      // service failures remain visible and must not look like a complete list.
      if (normalized.status === 403) return undefined
      throw new HttpError(normalized.status, normalized.message)
    }
    if (request.platformAccess.accountId !== access.accountId || request.readonlyPreview?.id !== access.readonlyPreview?.id) {
      throw new HttpError(403, 'Folio 登录身份不一致')
    }
    return fetchFolioConsumerCatalog(folioConnection)
  }

  app.use('/api', requestTimingMiddleware())
  app.use(express.json({ limit: '12mb' }))
  app.use('/internal/folio', createFolioProjectionRoutes(repository, options.folioServiceToken, options.folioManagedSourcesPath))
  app.use('/internal', createModuleAdminRoutes(repository, internalPlatformToken))
  app.use('/api', (request, response, next) => {
    if (isRetiredApiPath(request.path)) {
      response.status(404).json({ message: '接口不存在' })
      return
    }
    next()
  })

  app.use((request, _, next) => {
    const authRequest = request as AuthenticatedRequest
    const token = parseCookies(request.headers.cookie)[sessionCookieName] ?? ''

    authRequest.sessionToken = token
    authRequest.currentUser = repository.getUserBySessionToken(token)
    authRequest.previewUser = null
    authRequest.permissionDebug = null
    authRequest.platformAccess = null
    next()
  })

  app.use('/api', async (request, response, next) => {
    try {
      if (platformAuthMode === 'off') {
        next()
        return
      }

      if (request.method === 'POST' && request.path === '/auth/logout') {
        next()
        return
      }

      if (request.path === '/auth/permission-debug') {
        next()
        return
      }

      const cookies = parseCookies(request.headers.cookie)
      const platformSessionToken = cookies[platformSessionCookieName] ?? ''

      if (!platformSessionToken) {
        if (platformAuthMode === 'required') {
          throw new HttpError(401, '请先登录 PassAuth')
        }
        next()
        return
      }

      if (!verifyPlatformAccess) {
        if (platformAuthMode === 'required') {
          throw new HttpError(503, 'PassAuth 模块访问校验未配置')
        }
        next()
        return
      }

      const access = await verifyPlatformAccess({
        moduleKey: 'formdesk',
        sessionToken: platformSessionToken,
        debugToken: cookies[permissionDebugCookieName('formdesk')] ?? undefined,
        ...(cookies[READ_ONLY_PREVIEW_COOKIE] ? { previewToken: String(cookies[READ_ONLY_PREVIEW_COOKIE]) } : {}),
      })
      authorizePassAuthPreviewRequest({ access, moduleKey: 'formdesk', method: request.method, expectedPreviewId: request.get('x-trada-preview-id'), hasPreviewToken: Boolean(cookies[READ_ONLY_PREVIEW_COOKIE]), read: readonlyPreviewRead(request.path), createHttpError: (status, message) => new HttpError(status, message) })
      if (access.readonlyPreview && request.get('x-formdesk-preview-user')) throw new HttpError(403, '只读模拟不能叠加其他用户视图')
      if (access.readonlyPreview && !repository.getUserByAuthUserId(access.readonlyPreview.actor.accountId)) throw new HttpError(403, '当前管理员尚未开通 FormDesk，不能模拟此应用')
      const user = platformAuthMode === 'required'
        ? repository.getUserByAuthUserId(access.accountId)
        : repository.getUserByUsername(access.username)

      if (!user) {
        throw new HttpError(403, 'FormDesk 本地账号不存在')
      }

      const authRequest = request as AuthenticatedRequest
      authRequest.currentUser = {
        ...user,
        ...(access.isPlatformAdmin === true ? { role: 'admin' as const } : {}),
        ...(access.roleLabel ? { roleLabel: access.roleLabel } : {}),
      }
      authRequest.platformAccess = { accountId: access.accountId, isPlatformAdmin: access.isPlatformAdmin === true }
      authRequest.readonlyPreview = access.readonlyPreview
      if (access.readonlyPreview) response.setHeader('Cache-Control', 'no-store')
      authRequest.permissionDebug = access.permissionDebug ?? null
      next()
    } catch (error) {
      const verifierError = error instanceof HttpError ? error : normalizePlatformModuleAccessError(error)
      const bridgeStatus =
        platformAuthMode === 'bridge' && !isLocalAuthCompatibilityPath(request.path)
          ? bridgeAuthErrorStatus(verifierError)
          : null
      if (bridgeStatus) {
        next(new HttpError(bridgeStatus, verifierError.message))
        return
      }

      if (platformAuthMode !== 'required' && !parseCookies(request.headers.cookie)[READ_ONLY_PREVIEW_COOKIE]) {
        next()
        return
      }
      next(new HttpError(verifierError.status, verifierError.message))
    }
  })

  app.use('/api', async (request, _, next) => {
    try {
      const targetUserId = request.get('x-formdesk-preview-user')?.trim()
      if (!targetUserId) {
        next()
        return
      }
      if (targetUserId.length > 128) {
        throw new HttpError(400, '预览用户无效')
      }

      const authRequest = request as AuthenticatedRequest
      requirePreferenceAdministrator(repository, authRequest)
      const eligibleAccounts = await listAssignableUsers?.()
      const target = repository.listAssignableUsers(eligibleAccounts).find((user) => user.id === targetUserId)
      const previewUser = target ? repository.listUsers().find((user) => user.id === target.id) : undefined
      if (!previewUser || previewUser.role !== 'user') {
        throw new HttpError(404, '预览用户不存在或已无 FormDesk 访问权限')
      }

      authRequest.previewUser = previewUser
      if (request.path === '/auth/switch-token') {
        throw new HttpError(403, '用户预览模式下不能生成跨应用切换凭据')
      }
      const isReadRequest = request.method === 'GET' || request.method === 'HEAD'
      const isPureDocumentResolve = request.method === 'POST' && request.path === '/document/resolve'
      if (!isReadRequest && !isPureDocumentResolve) {
        throw new HttpError(403, '用户预览模式下不能修改数据')
      }
      next()
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/auth/login', (request, response) => {
    if (platformAuthMode === 'required') {
      throw new HttpError(403, 'FormDesk 已启用 PassAuth 登录')
    }

    const payload = request.body as { username?: string; password?: string }
    const user = repository.authenticateUser(payload.username ?? '', payload.password ?? '')

    if (!user) {
      throw new HttpError(401, '用户名或密码错误')
    }

    const token = repository.createSession(user.id)
    response.cookie(sessionCookieName, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: sessionCookiePath,
      maxAge: 1000 * 60 * 60 * 24 * 30,
    })
    response.json({ user: withModulePermissions(repository, user) })
  })

  app.post('/api/auth/bridge-login', (request, response) => {
    if (platformAuthMode === 'required') {
      throw new HttpError(403, 'FormDesk 已启用 PassAuth 登录')
    }

    const payload = request.body as { token?: string }
    let username = ''

    try {
      username = verifyAuthBridgeToken(payload.token ?? '', authBridgeSecret, 'formdesk').username
    } catch {
      throw new HttpError(401, '登录桥接已失效，请重新登录')
    }

    const user = repository.getUserByUsername(username)

    if (!user) {
      throw new HttpError(401, '账号不存在')
    }

    const token = repository.createSession(user.id)
    response.cookie(sessionCookieName, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: sessionCookiePath,
      maxAge: 1000 * 60 * 60 * 24 * 30,
    })
    response.json(buildBootstrapForUsers(repository, user, user))
  })

  app.post('/api/auth/logout', (request, response) => {
    const token = (request as AuthenticatedRequest).sessionToken ?? ''

    if (token) {
      repository.revokeSession(token)
    }

    response.clearCookie(sessionCookieName, { path: sessionCookiePath })
    response.status(204).send()
  })

  app.delete('/api/auth/permission-debug', (_request, response) => {
    response.clearCookie(permissionDebugCookieName('formdesk'), {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureSessionCookie,
      path: withoutTrailingSlash(TRADA_DEPLOY_BASE_PATHS.formdesk),
    })
    response.json({ ok: true })
  })

  app.use('/api', (request, _, next) => {
    if (request.path === '/auth/login' || request.path === '/auth/bridge-login') {
      next()
      return
    }

    requireUser(request as AuthenticatedRequest)
    next()
  })

  app.use('/api', createFolioConsumerRoutes(repository, {
    baseUrl: options.folioApiBaseUrl, token: options.folioServiceToken, fetcher: options.folioFetch,
    async authorize(request, resource, write) {
      const actor = request as AuthenticatedRequest
      const user = requirePermissions(repository, actor, [masterDataPermissionKeys[resource].page, write ? masterDataPermissionKeys[resource].write : masterDataPermissionKeys[resource].read], { mutable: write })
      const sessionToken = parseCookies(request.headers.cookie)[platformSessionCookieName]
      if (!verifyPlatformAccess || !sessionToken) throw new HttpError(403, '请先开通 Folio 访问权限')
      try {
        const access = await verifyPlatformAccess({ moduleKey: 'folio', sessionToken, previewToken: parseCookies(request.headers.cookie)[READ_ONLY_PREVIEW_COOKIE] || undefined })
        if (access.readonlyPreview?.id !== actor.readonlyPreview?.id) throw new HttpError(403, 'Folio 模拟身份不一致')
        if (actor.platformAccess?.accountId !== access.accountId) throw new HttpError(403, 'Folio 登录身份不一致')
      } catch (error) {
        if (error instanceof HttpError) throw error
        const normalized = normalizePlatformModuleAccessError(error)
        throw new HttpError(normalized.status, normalized.status === 403 ? '请先开通 Folio 访问权限' : normalized.message)
      }
      return repositoryUserForRequest(user)
    },
  }))

  app.get('/api/auth/switch-token', (request, response) => {
    const target = request.query.target

    if (target !== 'stoka') {
      throw new HttpError(400, '无效目标系统')
    }

    const user = requireUser(request as AuthenticatedRequest)
    response.json({ token: createAuthBridgeToken({ target, username: user.username }, authBridgeSecret) })
  })

  app.get('/api/me', (request, response) => {
    const user = effectiveUser(request as AuthenticatedRequest)

    response.json({ user: { id: user.id, username: user.username, name: user.name, role: user.role } })
  })

  app.get('/api/bootstrap', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const authenticatedUser = requireUser(authRequest)
    const currentUser = effectiveUser(authRequest)
    const etag = createBootstrapEtag({
      userId: authRequest.previewUser ? `${authenticatedUser.id}:${currentUser.id}:preview` : authenticatedUser.id,
      roleLabel: currentUser.roleLabel ?? '',
      lockedPermissions: authRequest.previewUser ? false : authRequest.platformAccess?.isPlatformAdmin === true,
      dataVersion: repository.getDataVersion(),
    })

    response.setHeader('ETag', etag)
    if (authRequest.previewUser || authRequest.readonlyPreview) {
      response.setHeader('Cache-Control', 'private, no-store')
    }

    if (!authRequest.previewUser && !authRequest.readonlyPreview && request.headers['if-none-match'] === etag) {
      response.status(304).send()
      return
    }

    response.json(buildBootstrap(repository, authRequest))
  })

  app.put('/api/account/signature', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const user = requirePermissions(repository, authRequest, ['formdesk.page.accounts', 'formdesk.account.signature.write'], {
      mutable: true,
    })

    const payload = isPlainObject(request.body) ? request.body : {}
    const signatureImage = payload.signatureImage

    if (typeof signatureImage !== 'string') {
      throw new HttpError(400, '签名图片无效')
    }

    const localUser = repository.getUserByUsername(user.username)
    if (!localUser) {
      throw new HttpError(404, 'FormDesk 本地账号不存在')
    }

    const updatedUser = repository.updateUser(localUser.id, {
      username: localUser.username,
      role: localUser.role,
      name: localUser.name,
      phone: localUser.phone,
      signatureImage: signatureImage.trim(),
      customerIds: localUser.customerIds ?? [],
    })

    authRequest.currentUser = updatedUser
    response.json(buildBootstrap(repository, authRequest))
  })

  app.get('/api/customer-assignments', async (request, response) => {
    requirePermissions(
      repository,
      request as AuthenticatedRequest,
      ['formdesk.page.customers', 'formdesk.customerAssignments.manage'],
      { mutable: true },
    )
    response.json(repository.listCustomerAssignments(await listAssignableUsers?.()))
  })

  app.put('/api/customer-assignments/:customerId', async (request, response) => {
    requirePermissions(
      repository,
      request as AuthenticatedRequest,
      ['formdesk.page.customers', 'formdesk.customerAssignments.manage'],
      { mutable: true },
    )
    const payload = isPlainObject(request.body) ? request.body : {}

    const eligibleAccounts = await listAssignableUsers?.()
    response.json(repository.setCustomerAssignedUsers(request.params.customerId, userIdsValue(payload.userIds), eligibleAccounts))
  })

  app.put('/api/product-preferences/:productId', (request, response) => {
    const user = requirePermissions(
      repository,
      request as AuthenticatedRequest,
      ['formdesk.page.products', 'formdesk.masterData.products.read'],
      { mutable: true },
    )
    const payload = isPlainObject(request.body) ? request.body : {}
    const productId = request.params.productId
    if (!repository.listRecords('products', repositoryUserForRequest(user)).some((product) => product.id === productId)) {
      throw new HttpError(404, '产品不存在')
    }
    response.json({ favoriteProductIds: repository.setUserFavoriteProduct(user.id, productId, favoriteValue(payload.favorite)) })
  })

  app.get('/api/master-data-preferences', (request, response) => {
    const user = requireMasterDataPreferenceAccess(repository, request as AuthenticatedRequest)
    response.json({ hiddenKeys: repository.listUserMasterDataPreferenceHiddenKeys(user.id) })
  })

  app.get('/api/master-data-preferences/users', async (request, response) => {
    requirePreferenceAdministrator(repository, request as AuthenticatedRequest)
    const eligibleAccounts = await listAssignableUsers?.()
    response.json({ users: repository.listAssignableUsers(eligibleAccounts) })
  })

  app.get('/api/master-data-preferences/users/:id', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    requirePreferenceAdministrator(repository, authRequest)
    const eligibleAccounts = await listAssignableUsers?.()
    const target = repository.listAssignableUsers(eligibleAccounts).find((user) => user.id === request.params.id)
    if (!target) {
      throw new HttpError(404, '用户不存在或已无 FormDesk 访问权限')
    }
    const targetUser = repository.listUsers().find((user) => user.id === target.id)
    if (!targetUser) {
      throw new HttpError(404, '用户不存在或已无 FormDesk 访问权限')
    }
    const catalog = await loadPreferenceFolioCatalog(authRequest)
    response.json({
      hiddenKeys: repository.listUserMasterDataPreferenceHiddenKeys(target.id),
      options: completeUserMasterDataPreferenceOptions(repository, targetUser, catalog),
    })
  })

  app.put('/api/master-data-preferences/batch', async (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const actor = requirePreferenceAdministrator(repository, authRequest)
    const payload = isPlainObject(request.body) ? request.body : {}
    if (Object.keys(payload).some((key) => !['userIds', 'resource', 'keys', 'visible'].includes(key))) {
      throw new HttpError(400, '批量显示偏好格式无效')
    }
    const resource = extractResource(typeof payload.resource === 'string' ? payload.resource : '')
    const eligibleAccounts = await listAssignableUsers?.()
    const requestedUserIds = userIdsValue(payload.userIds)
    const assignableUsers = repository.listAssignableUsers(eligibleAccounts)
    const targetUsers = [...new Set(requestedUserIds)].map((userId) => {
      if (!assignableUsers.some((user) => user.id === userId)) return undefined
      return repository.listUsers().find((user) => user.id === userId)
    })
    if (targetUsers.some((user) => !user)) {
      throw new HttpError(400, '只能修改当前已开通 FormDesk 的普通用户')
    }
    const catalog = await loadPreferenceFolioCatalog(authRequest)
    const allowedPreferenceKeysByUser = Object.fromEntries(targetUsers.map((user) => [
      user!.id,
      completeUserMasterDataPreferenceOptions(repository, user!, catalog)[resource].flatMap((option) => option.keys),
    ]))
    const updatedUserIds = repository.setUsersMasterDataPreferenceVisibility(
      requestedUserIds,
      resource,
      masterDataPreferenceKeysValue(payload.keys),
      masterDataPreferenceVisibleValue(payload.visible),
      preferenceAuditActor(authRequest, actor),
      eligibleAccounts,
      allowedPreferenceKeysByUser,
    )
    response.json({ updatedUserIds })
  })

  app.put('/api/master-data-preferences/:resource', (request, response) => {
    const resource = extractResource(request.params.resource)
    const authRequest = request as AuthenticatedRequest
    const user = requireMasterDataPreferenceAccess(repository, authRequest, resource)
    const payload = isPlainObject(request.body) ? request.body : {}
    if (Object.keys(payload).some((key) => key !== 'key' && key !== 'visible')) {
      throw new HttpError(400, '资料显示偏好无效')
    }
    const preference = masterDataPreferenceKeyValue(payload.key)
    const visible = masterDataPreferenceVisibleValue(payload.visible)
    if (preference.kind === 'local' && !repository.listRecords(resource, repositoryUserForRequest(user)).some((record) => record.id === preference.recordId)) {
      throw new HttpError(404, '资料不存在或无权访问')
    }
    response.json({ hiddenKeys: repository.setUserMasterDataPreferenceVisibility(user.id, resource, preference.key, visible) })
  })

  app.put('/api/customer-settings/:id', (request, response) => {
    const user = requirePermissions(
      repository,
      request as AuthenticatedRequest,
      ['formdesk.page.customers', 'formdesk.customerSettings.write'],
      { mutable: true },
    )
    response.json(repository.updateCustomerSettings(
      request.params.id,
      request.body as CustomerSettingsInput,
      repositoryUserForRequest(user),
    ))
  })

  app.put('/api/product-settings/:id', (request, response) => {
    const user = requirePermissions(
      repository,
      request as AuthenticatedRequest,
      ['formdesk.page.products', 'formdesk.productSettings.write'],
      { mutable: true },
    )
    response.json(repository.updateProductSettings(
      request.params.id,
      request.body as ProductSettingsInput,
      repositoryUserForRequest(user),
    ))
  })

  app.put('/api/warehouse-settings/:id', (request, response) => {
    const user = requirePermissions(
      repository,
      request as AuthenticatedRequest,
      ['formdesk.page.warehouses', 'formdesk.warehouseSettings.write'],
      { mutable: true },
    )
    response.json(repository.updateWarehouseSettings(
      request.params.id,
      request.body as WarehouseSettingsInput,
      repositoryUserForRequest(user),
    ))
  })

  app.get('/api/master-data-visibility/:resource', async (request, response) => {
    const resource = visibilityResourceValue(request.params.resource)
    requirePermissions(
      repository,
      request as AuthenticatedRequest,
      [masterDataPermissionKeys[resource].page, 'formdesk.customerAssignments.manage'],
      { mutable: true },
    )
    response.json(repository.listMasterDataVisibility(resource, await listAssignableUsers?.()))
  })

  app.put('/api/master-data-visibility/:resource/:recordId', async (request, response) => {
    const resource = visibilityResourceValue(request.params.resource)
    const authRequest = request as AuthenticatedRequest
    const actor = requirePermissions(
      repository,
      authRequest,
      [masterDataPermissionKeys[resource].page, 'formdesk.customerAssignments.manage'],
      { mutable: true },
    )
    const payload = isPlainObject(request.body) ? request.body : {}
    const eligibleAccounts = await listAssignableUsers?.()
    response.json(repository.setMasterDataVisibleUsers(
      resource,
      request.params.recordId,
      userIdsValue(payload.userIds),
      {
        actorAuthUserId: authRequest.permissionDebug?.actor.accountId ?? authRequest.platformAccess?.accountId ?? actor.id,
        actorUsername: authRequest.permissionDebug?.actor.username ?? actor.username,
        actorDisplayName: authRequest.permissionDebug?.actor.displayName ?? actor.name,
      },
      eligibleAccounts,
    ))
  })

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
  }, createFolioManagedSourceGuard(repository, options.folioManagedSourcesPath))

  app.get('/api/master-data/:resource', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const resource = extractResource(request.params.resource)
    const currentUser = requirePermissions(
      repository,
      authRequest,
      [masterDataPermissionKeys[resource].page, masterDataPermissionKeys[resource].read],
    )

    response.json(repository.listRecords(resource, repositoryUserForRequest(currentUser)))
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

  app.post('/api/folio-document-snapshots', async (request, response, next) => {
    try {
      const authRequest = request as AuthenticatedRequest
      const currentUser = requirePermissions(repository, authRequest, ['formdesk.page.draft', 'formdesk.document.resolve'])
      const body = request.body
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['draft', 'sources'].includes(key))) {
        throw new HttpError(400, '共同资料版本请求无效')
      }
      const value = body as { draft?: ExportDocumentInput['draft']; sources?: Array<{ sourceTable: string; sourceRecordId: string }> }
      if (!value.draft || !Array.isArray(value.sources)) throw new HttpError(400, '共同资料版本请求无效')
      const snapshots = await folioDocumentSnapshots.capture(value.draft, repositoryUserForRequest(currentUser), value.sources)
      response.json({ snapshots })
    } catch (error) { next(knownRequestError(error)) }
  })

  app.post('/api/document/resolve', async (request, response, next) => {
    try {
      const authRequest = request as AuthenticatedRequest
      const currentUser = requirePermissions(repository, authRequest, ['formdesk.page.draft', 'formdesk.document.resolve'])
      const dataAccessUser = repositoryUserForRequest(currentUser)
      const payload = request.body as ExportDocumentInput
      const snapshots = await folioDocumentSnapshots.resolve(payload.draft, dataAccessUser, payload.folioSnapshots)
      const bootstrap = {
        currentUser,
        masterData: snapshots.masterData,
        documentDefaults: {
          operatorName: currentUser.name,
          operatorPhone: currentUser.phone,
        },
        signingPresets: repository.listSigningPresets(dataAccessUser, { sharedOnly: Boolean((request as AuthenticatedRequest).readonlyPreview) }),
      }

      response.json(
        resolveDocument(
          bootstrap,
          payload.draft,
          applyAutomaticSigningLayers(bootstrap, payload.draft, payload.signatureLayers),
        ),
      )
    } catch (error) { next(knownRequestError(error)) }
  })

  app.post('/api/document-export/pdf/:side', async (request, response, next) => {
    try {
      const authRequest = request as AuthenticatedRequest
      const currentUser = requirePermissions(
        repository,
        authRequest,
        ['formdesk.page.draft', 'formdesk.document.exportPdf'],
        { mutable: true },
      )
      const dataAccessUser = repositoryUserForRequest(currentUser)
      const side = sideFromParam(request.params.side)
      const payload = request.body as ExportDocumentInput
      const exportId = documentExportId(payload.exportId)
      const fingerprint = documentExportFingerprint(payload)
      const assertEvidenceAccess = (draft: DraftFormValues) => {
        const localUser = repository.getUserById(dataAccessUser.id)
        if (!localUser) throw new HttpError(403, 'FormDesk 本地账号不存在')
        const permissions = permissionOptions(authRequest)
        if (['formdesk.page.draft', 'formdesk.document.exportPdf'].some(key => !repository.hasUserPermission(localUser.id, key, permissions))) {
          throw new HttpError(403, '无权访问该 FormDesk 功能')
        }
        // Re-read local role/customer assignments after rendering. The platform
        // administrator flag remains the identity verified for this HTTP request.
        const currentAccessUser = permissions.locked ? { ...localUser, role: 'admin' as const } : localUser
        folioDocumentSnapshots.assertCurrentAccess(draft, currentAccessUser)
      }
      let evidence = repository.getDocumentExportEvidence(exportId, {
        actorUserId: dataAccessUser.id,
        requestFingerprint: fingerprint,
        assertCurrentAccess: assertEvidenceAccess,
      })
      let exportDraft = payload.draft
      let resolved: ReturnType<typeof resolveDocument>
      let folioSnapshots: FolioDocumentSnapshotReference[]
      let signatureLayers = payload.signatureLayers ?? { pickup: [], delivery: [] }
      let serviceCompanyLabels: Record<string, string>

      if (evidence) {
        if (evidence.actorUserId !== dataAccessUser.id || evidence.requestFingerprint !== fingerprint) {
          throw new HttpError(409, '导出批次已用于其它制单内容，请重新导出')
        }
        folioDocumentSnapshots.assertCurrentAccess(evidence.draft, dataAccessUser)
        exportDraft = evidence.draft
        resolved = evidence.resolved
        folioSnapshots = evidence.folioSnapshots
        signatureLayers = evidence.signatureLayers
        serviceCompanyLabels = evidence.serviceCompanyLabels
      } else {
        const snapshots = await folioDocumentSnapshots.resolve(payload.draft, dataAccessUser, payload.folioSnapshots)
        const bootstrap = {
          currentUser,
          masterData: snapshots.masterData,
          documentDefaults: {
            operatorName: currentUser.name,
            operatorPhone: currentUser.phone,
          },
          signingPresets: repository.listSigningPresets(dataAccessUser, { sharedOnly: Boolean((request as AuthenticatedRequest).readonlyPreview) }),
        }
        if (
          draftRequiresContract(payload.draft, bootstrap.masterData.products) &&
          !payload.draft.upstreamContractNumber?.trim()
        ) {
          throw new HttpError(400, '该产品制单时必须填写合同编号')
        }
        resolved = resolveDocument(
          bootstrap,
          payload.draft,
          applyAutomaticSigningLayers(bootstrap, payload.draft, payload.signatureLayers),
        )
        folioSnapshots = snapshots.folioSnapshots
        serviceCompanyLabels = Object.fromEntries(bootstrap.masterData.serviceCompanies.map(company => [company.id, company.shortName || company.name]))
      }
      const deliveryIndex = side === 'delivery' ? readDeliveryIndex(payload.deliveryIndex) : null

      if (deliveryIndex === -1) {
        throw new HttpError(400, '送货单序号不正确')
      }

      let deliveryDocument =
        side === 'delivery' && deliveryIndex !== null
          ? resolved.deliveryDocuments[deliveryIndex]
          : resolved.deliveryDocument

      if (side === 'delivery' && deliveryIndex !== null && !deliveryDocument) {
        throw new HttpError(400, '送货单序号超出范围')
      }

      let renderInput =
        side === 'delivery' && deliveryDocument
          ? { ...resolved, deliveryDocument }
          : resolved
      let buffer = await renderPdf(renderInput, side)

      if (!evidence) {
        const stored = repository.createDocumentExportEvidence({
          exportId,
          actorUserId: dataAccessUser.id,
          requestFingerprint: fingerprint,
          draft: exportDraft,
          signatureLayers,
          resolved,
          folioSnapshots,
          serviceCompanyLabels,
          createdAt: new Date().toISOString(),
        }, assertEvidenceAccess)
        evidence = stored.evidence
        if (!stored.created) {
          if (evidence.actorUserId !== dataAccessUser.id || evidence.requestFingerprint !== fingerprint) {
            throw new HttpError(409, '导出批次已用于其它制单内容，请重新导出')
          }
          assertEvidenceAccess(evidence.draft)
          exportDraft = evidence.draft
          resolved = evidence.resolved
          serviceCompanyLabels = evidence.serviceCompanyLabels
          deliveryDocument = side === 'delivery' && deliveryIndex !== null
            ? resolved.deliveryDocuments[deliveryIndex]
            : resolved.deliveryDocument
          if (side === 'delivery' && deliveryIndex !== null && !deliveryDocument) throw new HttpError(400, '送货单序号超出范围')
          renderInput = side === 'delivery' && deliveryDocument ? { ...resolved, deliveryDocument } : resolved
          buffer = await renderPdf(renderInput, side)
        }
      }
      const filename = frozenDocumentExportFilename(
        exportDraft,
        resolved,
        serviceCompanyLabels,
        side,
        side === 'delivery' ? deliveryDocument : undefined,
        deliveryIndex,
      )
      repository.recordDocumentExportFile({
        exportId,
        side,
        deliveryIndex,
        filename,
        byteLength: buffer.length,
        sha256: createHash('sha256').update(buffer).digest('hex'),
        createdAt: new Date().toISOString(),
      })

      response.setHeader('Content-Type', 'application/pdf')
      if (deliveryIndex !== null) {
        response.setHeader('X-Formdesk-Delivery-Index', String(deliveryIndex))
      }
      response.setHeader(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      )
      response.send(buffer)
    } catch (error) {
      next(knownRequestError(error))
    }
  })

  app.use('/api', (_request, response) => {
    response.status(404).json({ message: '接口不存在' })
  })

  app.use(
    (
      error: unknown,
      request: express.Request,
      response: express.Response,
      next: express.NextFunction,
    ) => {
      void next
      const frameworkError = frameworkRequestError(error)
      const status = error instanceof HttpError ? error.status : frameworkError?.status ?? 500
      if (shouldRecoverBrowserAuthNavigation(request, status)) {
        response.redirect(tradaAuthRecoveryPath('formdesk', status))
        return
      }
      response.status(status).json({
        message: error instanceof HttpError
          ? error.message
          : frameworkError?.message ?? 'FormDesk 服务暂时不可用，请稍后重试。',
      })
    },
  )

  return app
}
