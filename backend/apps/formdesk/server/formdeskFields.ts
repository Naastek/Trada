import { isBrowserHtmlNavigationRequest } from '@trada/shared/httpNavigation'
import type { ReadOnlyPreviewContext } from '@trada/shared/moduleAccess'
import {
type PermissionDebugContext
} from '@trada/shared/moduleAccess'
import express from 'express'
import { createHash,randomUUID } from 'node:crypto'
import { resolveDocument,VehicleGroupConflictError } from '../shared/documentResolver.js'
import type {
ExportDocumentInput,
ExportDocumentSide,
FolioManagedMasterDataResource,
MasterDataResourceName,
MasterDataVisibilityResource,
ResolvedDeliveryDocument,
UserRecord
} from '../shared/types.js'
import {
folioCatalogForUser,
type FolioConsumerCatalog
} from './folioConsumerRoutes.js'
import { folioPreferenceFieldText,folioPreferenceLabel } from './folioPreferencePresentation.js'
import type { FormDeskPermissionKey } from './formdeskPermissions.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

export type AuthenticatedRequest = express.Request & {
  currentUser?: UserRecord | null
  readonlyPreview?: ReadOnlyPreviewContext
  previewUser?: UserRecord | null
  permissionDebug?: PermissionDebugContext | null
  platformAccess?: { accountId: string; isPlatformAdmin: boolean } | null
  sessionToken?: string
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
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

export function bridgeAuthErrorStatus(error: unknown): number | null {
  const status =
    error instanceof HttpError
      ? error.status
      : typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number'
        ? error.status
        : null

  return status === 401 || status === 403 ? status : null
}

export function shouldRecoverBrowserAuthNavigation(request: express.Request, status: number) {
  return (status === 401 || status === 403) && isBrowserHtmlNavigationRequest({
    method: request.method,
    accept: request.get('accept'),
    secFetchDest: request.get('sec-fetch-dest'),
    requestedWith: request.get('x-requested-with'),
  })
}

export function frameworkRequestError(error: unknown): { status: 400 | 413; message: string } | null {
  if (typeof error !== 'object' || error === null || !('type' in error)) return null
  const type = error.type
  if (type === 'entity.parse.failed') return { status: 400, message: '请求内容格式无效' }
  if (type === 'entity.too.large') return { status: 413, message: '请求内容过大' }
  return null
}

export function knownRequestError(error: unknown): unknown {
  return error instanceof VehicleGroupConflictError ? new HttpError(400, error.message) : error
}

export function isLocalAuthCompatibilityPath(path: string): boolean {
  return path === '/auth/login' || path === '/auth/bridge-login'
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function requireUser(request: AuthenticatedRequest): UserRecord {
  if (!request.currentUser) {
    throw new HttpError(401, '请先登录')
  }

  return request.currentUser
}

export function permissionOptions(request: AuthenticatedRequest): { locked?: boolean } {
  return request.previewUser
    ? {}
    : { locked: request.platformAccess?.isPlatformAdmin === true }
}

export function effectiveUser(request: AuthenticatedRequest): UserRecord {
  return request.previewUser ?? requireUser(request)
}

export function requireMutableEffectiveUser(request: AuthenticatedRequest): UserRecord {
  if (request.previewUser) {
    throw new HttpError(403, '用户预览模式下不能修改数据')
  }
  return effectiveUser(request)
}

export function requirePreferenceAdministrator(repository: Repository, request: AuthenticatedRequest): UserRecord {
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

export function preferenceAuditActor(request: AuthenticatedRequest, actor: UserRecord) {
  return {
    actorAuthUserId: request.platformAccess?.accountId ?? actor.id,
    actorUsername: actor.username,
    actorDisplayName: actor.name,
  }
}

export function withModulePermissions(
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

export function repositoryAccessUser(user: UserRecord): UserRecord {
  return user
}

export function requirePermissions(
  repository: Repository,
  request: AuthenticatedRequest,
  keys: readonly FormDeskPermissionKey[],
  options: { mutable?: boolean } = {},
): UserRecord {
  const user = options.mutable ? requireMutableEffectiveUser(request) : effectiveUser(request)

  if (keys.some((key) => options.mutable && key.startsWith('formdesk.page.') ? !repository.getUserModulePermissions(user.id, permissionOptions(request)).effectivePermissionKeys.includes(key) : !repository.hasUserPermission(user.id, key, permissionOptions(request)))) {
    throw new HttpError(403, '无权访问该 FormDesk 功能')
  }

  return user
}

export function repositoryUserForRequest(user: UserRecord): UserRecord {
  return repositoryAccessUser(user)
}

export function userIdsValue(value: unknown): string[] {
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

export function visibilityResourceValue(value: string): MasterDataVisibilityResource {
  if (value === 'serviceCompanies' || value === 'products') {
    return value
  }
  throw new HttpError(404, '资料可见范围不存在')
}

export function isFolioManagedMasterDataResource(resource: MasterDataResourceName): boolean {
  return resource !== 'contracts'
}

export function retiredMasterDataWriteError(): HttpError {
  return new HttpError(410, '共同资料已迁移至 Folio，请在资料中心维护')
}

export function favoriteValue(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new HttpError(400, '常用产品设置无效')
  }
  return value
}

export function masterDataPreferenceKeyValue(value: unknown): { key: string; kind: 'local' | 'folio'; recordId: string } {
  if (typeof value !== 'string' || value.length > 246) {
    throw new HttpError(400, '资料显示偏好无效')
  }
  const match = /^(local|folio):([A-Za-z0-9][A-Za-z0-9._-]{0,239})$/.exec(value)
  if (!match) {
    throw new HttpError(400, '资料显示偏好无效')
  }
  return { key: value, kind: match[1] as 'local' | 'folio', recordId: match[2] }
}

export function masterDataPreferenceVisibleValue(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new HttpError(400, '资料显示偏好无效')
  }
  return value
}

export function masterDataPreferenceKeysValue(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new HttpError(400, '资料显示偏好 keys 必须是字符串数组')
  }
  return value.map((item) => masterDataPreferenceKeyValue(item).key)
}

export function buildBootstrapForUsers(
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
  const masterData = repository.listSharedCatalog(dataAccessUser)
  const hiddenHeaders = repository.listUserMasterDataPreferenceHiddenKeys(currentUser.id).serviceCompanies
  const hiddenServiceCompanyIds = masterData.serviceCompanies.filter(company => {
    const binding = repository.getFolioBindingMetadata('serviceCompanies', company.id)
    return hiddenHeaders.includes(`local:${company.id}`) || Boolean(binding && hiddenHeaders.includes(`folio:${binding.folioRecordId}`))
  }).map(company => company.id)
  const hasPermission = (key: FormDeskPermissionKey) =>
    repository.hasUserPermission(currentUser.id, key, modulePermissionOptions)
  const hasPermissions = (...keys: FormDeskPermissionKey[]) => keys.every(hasPermission)

  return {
    currentUser: readonlyPreview ? { ...currentUserWithPermissions, signatureImage: '' } : currentUserWithPermissions,
    authenticatedUser: readonlyPreview ? { ...authenticatedUserWithPermissions, signatureImage: '' } : authenticatedUserWithPermissions,
    ...(permissionDebug ? { permissionDebug } : {}),
    customerHeaderDefaults: repository.listUserCustomerHeaderPreferences(currentUser.id),
    hiddenServiceCompanyIds,
    masterData: { ...masterData,
      contracts: hasPermissions('formdesk.page.contracts', 'formdesk.masterData.contracts.read') ? masterData.contracts : [],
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

export function buildBootstrap(repository: Repository, request: AuthenticatedRequest) {
  const authenticatedUser = requireUser(request)
  const currentUser = effectiveUser(request)

  return { authUserId: request.platformAccess?.accountId ?? null,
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

export function isRetiredApiPath(path: string): boolean {
  return path === '/auth/impersonation' ||
    path === '/users' ||
    path.startsWith('/users/')
}

export function extractResource(resource: string): MasterDataResourceName {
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

export const masterDataPermissionKeys: Record<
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

export const masterDataPreferenceResources = Object.keys(masterDataPermissionKeys) as MasterDataResourceName[]

export function requireMasterDataPreferenceAccess(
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

export function completeUserMasterDataPreferenceOptions(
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
        .flatMap((binding) => {
          const record = view.records.find(record => record.id === binding.folioRecordId)
          return [binding.folioRecordId, ...(record?.legacySkuRecordIds ?? [])].map(id => `folio:${id}`)
        })
      return { ...option, keys: [...new Set([...option.keys, ...folioKeys])] }
    })

    if (resource === 'products') {
      view.records.filter((record) => record.kind === 'products').forEach((product) => {
        if (typeof product.fields['产品全名'] === 'string') {
          if (!boundIds.has(product.id) && product.availability === 'available' && !['停用', '归档'].includes(String(product.fields['资料状态']))) {
            options.products.push({ keys: [product.id, ...(product.legacySkuRecordIds ?? [])].map(id => `folio:${id}`), label: folioPreferenceLabel('products', product) })
          }
          return
        }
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

    const expectedKind = resource === 'warehouses' ? 'locations' : 'entities'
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

export function sideFromParam(value: string): ExportDocumentSide {
  if (value === 'pickup' || value === 'delivery') {
    return value
  }

  throw new HttpError(400, '不支持的导出单据类型')
}

export function filenamePart(value: string | null | undefined, fallback: string, maxLength?: number): string {
  const normalized = (value ?? '').trim().replace(/[\\/:*?"<>|]+/g, '_')

  const part = normalized || fallback

  return maxLength === undefined ? part : Array.from(part).slice(0, maxLength).join('')
}

export function readDeliveryIndex(value: unknown): number | null {
  if (value === undefined || value === null || value === '') {
    return null
  }

  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : -1
}

export function documentExportId(value: unknown) {
  if (value === undefined) return randomUUID()
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{16,120}$/.test(value)) throw new HttpError(400, '导出批次标识无效')
  return value
}

export function documentExportFingerprint(payload: ExportDocumentInput) {
  return createHash('sha256').update(JSON.stringify({
    draft: payload.draft,
    signatureLayers: payload.signatureLayers ?? null,
    folioSnapshots: payload.folioSnapshots ?? [],
  })).digest('hex')
}

export function frozenDocumentExportFilename(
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
