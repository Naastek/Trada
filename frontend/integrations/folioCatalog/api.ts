import { createBrowserTransport } from '@trada/shared/browserTransport'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import {
  refreshPassAuthSession as sharedRefreshPassAuthSession,
  revokePassAuthSession as sharedRevokePassAuthSession,
} from '../passAuthSession'
import { requestConditionalJson } from './conditionalFetch'
import { createSessionSwrCache, type SessionSwrCache } from './sessionDataCache'

export type FieldType = 'text' | 'number' | 'date' | 'select' | 'multiSelect' | 'link' | 'attachment'
export type CatalogField = { name: string; type: FieldType; required?: boolean; options?: string[]; target?: string; single?: boolean; derived?: boolean }
export type Catalog = { key: string; label: string; nameField: string; fields: CatalogField[] }
export type Attachment = { fileToken: string; name: string; size?: number; type?: string }
export type FolioRecord = { id: string; kind: string; code: string | null; fields: Record<string, unknown>; version: number; createdAt: string; updatedAt: string; syncStatus: 'pending' | 'synced' | 'conflict' | 'error' | 'missing' | 'uncertain'; availability: 'available' | 'archived' | 'deleted'; deletedAt?: string | null; purgeAt?: string | null; deletedByDisplayName?: string | null; preDeleteStatus?: 'active' | 'archived' | null; createdByAuthUserId?: string | null; createdByDisplayName?: string | null; readonlyFields: string[]; legacySkuRecordIds?: string[] }
export type ContactRolePhone = { role: string; phone: string }
export type FolioContact = { id: string; entityId: string; name: string; phone: string; rolePhones?: ContactRolePhone[]; status: '正常' | '归档'; version: number; createdAt: string; updatedAt: string }
export type ContactRevision = { contact: FolioContact; actorAuthUserId: string; actorDisplayName: string | null; recordedAt: string }
export type Actor = { authUserId: string; displayName: string; isPlatformAdmin: boolean; canEdit: boolean; permissionKeys?: string[] }
export type DeletionNotice = { id: string; recordId: string; kind: string; code: string | null; label: string; action: 'deleted' | 'restored'; actorName: string | null; occurredAt: string | null; detectedAt: string; readAt: string | null; affectedApps: string[]; impact: string[]; status: 'deleted' | 'restoring' | 'restore_failed' | 'restored'; needsRestoreBinding: boolean; version: number; error: string | null }
export type SyncConflict = { id: string; recordId: string; fieldName: string; localValue: unknown; externalValue: unknown; baselineValue: unknown; version: number; status: 'open' | 'resolved' }
export type UncertainRecord = { record: FolioRecord; candidates: Array<{ externalId: string; code: string | null; fields: Record<string, unknown> }> }
export type MissingRecord = { record: FolioRecord; references: Array<{ id: string; kind: string; code: string | null; label: string }>; sourceMappings: Array<{ sourceSystem: string; sourceTable: string; sourceRecordId: string }> }
export type DeliveryJob = { recordId: string; kind: string; version: number; target: 'backup' | 'projection'; state: 'pending' | 'succeeded' | 'failed'; error: string | null; finishedAt: string | null }
export type SyncState = { primary?: { deliveries: DeliveryJob[]; backupConfigured: boolean }; deletionEvents?: { configured: boolean; encrypted: boolean; subscribed: boolean; checkedAt: string | null; error: string | null }; configured: boolean; running: boolean; lastRun: { status: string; finishedAt: string; error?: string | null } | null; counts: { pending?: number; synced?: number; conflict?: number; error?: number; missing?: number; uncertain?: number }; conflicts: SyncConflict[]; projection?: ProjectionStatus; uncertainRecords?: UncertainRecord[]; missingRecords?: MissingRecord[] }
export type ProjectionConflict = { sourceSystem: 'formdesk' | 'stoka' | 'richer'; sourceTable: string; sourceRecordId: string; fieldName: string; expected: string | null; current: string | null; desired: string | null; reason: string; version: number; baselineVersion: number; recordId: string; recordKind: string; recordVersion: number; createdAt: string }
export type ProjectionStatus = { configured: boolean; running: boolean; lastRun: { id?: string; status: string; error?: string | null; createdAt?: string; finishedAt: string | null } | null; conflicts: ProjectionConflict[]; conflictCount?: number }
export type Bootstrap = { masterDataMode?: 'core-pg' | 'primary' | 'read-model' | 'read-model-preview'; autoNumberKinds?: string[]; actor: Actor; catalogs: Catalog[]; records: FolioRecord[]; sync: SyncState }
export type RecordRevision = { recordId: string; code?: string | null; availability?: 'available' | 'archived'; version: number; fields: Record<string, unknown>; externalId: string | null; source: string; actorAuthUserId: string; createdAt: string }
export type HistoryChange = {
  id: string
  record: { id: string; kind: string; code: string | null; label: string }
  version?: number
  action: 'created' | 'updated' | 'synced_from_feishu' | 'deleted' | 'restored' | 'conflict_resolved'
  origin: { system: 'folio' | 'feishu' | 'application' | 'system'; app?: string }
  actor: { authUserId?: string; externalUserId?: { openId?: string; userId?: string; unionId?: string }; displayName: string | null; displayNameSource?: 'directory' }
  occurredAt: string | null
  detectedAt: string
  fieldChanges: Array<{ field: string; label: string; before: unknown; after: unknown; beforeKnown: boolean; afterKnown: boolean }>
  evidence: { kind: 'event' | 'snapshot' | 'resolution' | 'local'; eventId?: string; actionIndex?: number; exactFieldEvidence: boolean; note?: string }
}
export type RecordHistory = { changes?: HistoryChange[]; revisions: RecordRevision[]; nextCursor?: string }

export type QuotaDeductionBasis = 'auto_direction' | 'outbound' | 'received'

export type ContractProductProgress = {
  quotaId: string
  productId: string
  productCode: string | null
  productName: string
  productSpec: string
  packageUnit: string | null
  unitWeightKg: number | null
  agreedQuantity: number | null
  agreedUnit: string | null
  agreedQtyTon: number | null
  isFrameworkUnlimited: boolean
  quotaDeductionBasis: QuotaDeductionBasis
  orderedPendingPickupBoxQty: number
  orderedPendingPickupTon: number
  pickedUpInTransitBoxQty: number
  pickedUpInTransitTon: number
  inTransitPendingBoxQty: number
  inTransitPendingTon: number
  actualPickedUpBoxQty: number
  actualPickedUpTon: number
  receivedBoxQty: number
  receivedTon: number
  closedVarianceBoxQty: number
  closedVarianceTon: number
  remainingAvailableQty: number | null
  remainingAvailableTon: number | null
}

export type ContractFulfillmentOrderItem = {
  allocationId: string
  fulfillmentLineId: string
  dispatchBatchId: string
  batchCode: string
  sourceKind: 'pacta_native' | 'formdesk_sync' | 'historical_import'
  businessType: 'normal_trade' | 'stockpile' | 'transfer' | 'sample'
  fulfillmentStatus: 'draft' | 'ordered' | 'dispatched' | 'partially_received' | 'received' | 'rejected' | 'cancelled'
  attributionStatus: 'matched' | 'pending_attribution' | 'uncontracted_confirmed' | 'cancelled'
  pickupStatus: 'pending_pickup' | 'picked_up' | 'cancelled'
  receiptStatus: 'pending_receipt' | 'received' | 'partial_receipt' | 'partial_return' | 'rejected' | 'received_with_variance'
  returnDisposition?: 'reusable' | 'damaged_loss' | null
  contractDirection: 'purchase' | 'sale'
  allocationMode: 'single' | 'cross_contract_split'
  splitSequence: number
  allocationStatus: 'confirmed' | 'pending_confirm' | 'cancelled'
  productId: string
  productCode: string | null
  productName: string
  productSpec: string
  packageUnit: string
  unitWeightKg: number | null
  customerGroupName: string | null
  counterpartyName: string | null
  receivingCompanyName: string | null
  shipFromWarehouseName: string | null
  shipFromWarehouseKind: 'xsy_port_warehouse' | 'supplier_factory' | 'external_other'
  shipToLocationName: string | null
  destinationCity: string | null
  vehicleGroupCode: string | null
  vehicleNumber: string | null
  orderDate: string | null
  pickupDate: string | null
  shippingDate: string | null
  arrivalDate: string | null
  actualReceivedDate: string | null
  allocatedOrderedBoxQty: number
  allocatedOrderedQtyTon: number | null
  allocatedPickupBoxQty: number | null
  allocatedPickupQtyTon: number | null
  allocatedReceivedBoxQty: number | null
  allocatedReceivedQtyTon: number | null
  varianceBoxQty: number | null
  varianceReason: string | null
  varianceDisposition: 'keep_open' | 'close_as_fulfilled'
  documentCount: number
  notes: string | null
}

export type ContractFulfillmentProgress = {
  contractId: string
  code: string
  title: string
  contractKind: string
  documentNature: string
  status: string
  customerGroupId: string | null
  parentContractId: string | null
  effectiveDate: string | null
  expiryDate: string | null
  productProgress: ContractProductProgress[]
  orders: ContractFulfillmentOrderItem[]
  summary: {
    totalOrderLines: number
    pendingPickupLines: number
    pickedUpInTransitLines: number
    receivedLines: number
    partialReturnLines?: number
    rejectedLines?: number
  }
}

export type ContractProductQuotaPatch = {
  productId: string
  agreedQuantity: number | null
  agreedUnit?: string | null
  quotaDeductionBasis?: QuotaDeductionBasis
}

export type ContractDeleteBlocker = {
  category: string
  label: string
  count: number
  summary: string
  references: Array<{ code?: string; title?: string; status?: string }>
  redactedCount: number
}

export type ContractDeleteCheckResult = {
  deletable: boolean
  contract: { id: string; code: string; title: string; status: string }
  retentionDays: number
  blockers: ContractDeleteBlocker[]
}

export class ApiError extends Error { constructor(message: string, readonly status: number) { super(message) } }
export const FOLIO_SESSION_EXPIRED_EVENT = 'folio:session-expired'
const root = TRADA_API_BASE_PATHS.folio.replace(/\/$/, '')

function expireSession() { window.dispatchEvent(new Event(FOLIO_SESSION_EXPIRED_EVENT)) }

const transport = createBrowserTransport({
  apiBasePath: root,
  pathMode: 'relative',
  defaultErrorMessage: '请求未完成，请稍后重试。',
  onSessionExpired: expireSession,
  onErrorResponse: ({ response, message }) => new ApiError(message, response.status),
})

function request<T>(path: string, init: RequestInit = {}) {
  return transport.requestJson<T>(path, init)
}

export const folioBootstrapCache = createSessionSwrCache<Bootstrap>({
  key: 'folio.bootstrap.v3',
  maxBytes: 3_000_000,
})

/** Quietly warm Folio bootstrap cache on sidebar hover-intent or idle preload. */
export async function prefetchFolioBootstrap(
  authUserId?: string | null,
  freshWithinMs = 60_000,
): Promise<void> {
  if (folioBootstrapCache.isFresh(freshWithinMs, authUserId)) return
  try {
    await folioApi.bootstrap()
  } catch {
    // Non-blocking background warm-up.
  }
}

export const folioHistoryDefaultCache = createSessionSwrCache<{
  changes: HistoryChange[]
  nextCursor?: string
}>({
  key: 'folio.history.default.v2',
})

export const folioContactsCache = createSessionSwrCache<{ contacts: FolioContact[] }>({
  key: 'folio.contacts.all.v2',
})

export const folioCatalogGroupingCache = createSessionSwrCache<Record<string, string>>({
  key: 'folio.catalog-grouping.v2',
})

export function readCachedCatalogGrouping(kind: string): string | null {
  const cached = folioCatalogGroupingCache.read()
  if (!cached || !Object.hasOwn(cached, kind)) return null
  return typeof cached[kind] === 'string' ? cached[kind] : ''
}

export function writeCachedCatalogGrouping(kind: string, field: string): void {
  const current = folioCatalogGroupingCache.read() ?? {}
  folioCatalogGroupingCache.write({ ...current, [kind]: field })
}

export function folioConditionalGet<T>(
  path: string,
  cache: SessionSwrCache<T>,
  options: {
    authUserId?: string | null
    signal?: AbortSignal
    resolveAuthUserId?: (data: T) => string | null | undefined
  } = {},
): Promise<T> {
  return requestConditionalJson<T>({
    url: transport.apiUrl(path),
    cache,
    authUserId: options.authUserId,
    signal: options.signal,
    defaultErrorMessage: '请求未完成，请稍后重试。',
    onSessionExpired: expireSession,
    onErrorResponse: ({ response, message }) => new ApiError(message, response.status),
    resolveAuthUserId: options.resolveAuthUserId,
  })
}

export { request as folioRequest }

const createRequests = new Map<string, { payload: string; key: string }>()
async function createOnce<T>(path: string, input: unknown): Promise<T & { recovered?: boolean }> {
  const payload = JSON.stringify(input)
  const previous = createRequests.get(path)
  const param = `folioRequest-${path.split('/').at(-1)}`
  const params = new URLSearchParams(window.location.search)
  const persistedKey = params.get(param)
  const clearKey = () => { const current = new URLSearchParams(window.location.search); current.delete(param); window.history.replaceState(window.history.state, '', `${window.location.pathname}?${current}${window.location.hash}`) }
  if (!previous && persistedKey) {
    try {
      const saved = await request<{ result: T }>(`/requests/${encodeURIComponent(persistedKey)}`)
      clearKey()
      return { ...saved.result, recovered: true }
    } catch (error) { if (!(error instanceof ApiError && error.status === 404)) throw error }
  }
  // An unknown outcome remains the same logical create, even if the draft changed.
  // Recover the original receipt first; the editor then saves changes as an update.
  const recovering = Boolean(previous && previous.payload !== payload)
  const body = previous?.payload ?? payload
  const key = previous?.key ?? persistedKey ?? crypto.randomUUID()
  params.set(param, key)
  window.history.replaceState(window.history.state, '', `${window.location.pathname}?${params}${window.location.hash}`)
  createRequests.set(path, { payload: body, key })
  try {
    const result = await request<T>(path, { method: 'POST', body, headers: { 'x-folio-request-id': key } })
    createRequests.delete(path); clearKey()
    return { ...result, ...(recovering ? { recovered: true } : {}) }
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) { createRequests.delete(path); clearKey() }
    throw error
  }
}
export const folioApi = {
  bootstrap: () =>
    folioConditionalGet<Bootstrap>('/bootstrap', folioBootstrapCache, {
      resolveAuthUserId: (data) => data?.actor?.authUserId,
    }),
  catalogGrouping: (kind: string) => request<{ field: string }>(`/catalog-grouping/${encodeURIComponent(kind)}`),
  saveCatalogGrouping: (kind: string, field: string) => request<{ field: string }>(`/catalog-grouping/${encodeURIComponent(kind)}`, { method: 'PUT', body: JSON.stringify({ field }) }),
  listSupplierSubtypes: () => request<{ options: string[] }>('/supplier-subtypes'),
  addSupplierSubtype: async (value: string) => {
    const res = await request<{ option: string; options: string[]; created: boolean }>('/supplier-subtypes', {
      method: 'POST',
      body: JSON.stringify({ value }),
    })
    folioBootstrapCache.clear()
    return res
  },
  contacts: (entityId?: string) =>
    entityId
      ? request<{ contacts: FolioContact[] }>(`/contacts?entityId=${encodeURIComponent(entityId)}`)
      : folioConditionalGet<{ contacts: FolioContact[] }>('/contacts', folioContactsCache),
  contactRevisions: (id: string) => request<{ revisions: ContactRevision[] }>(`/contacts/${encodeURIComponent(id)}/revisions`),
  createContact: async (input: Pick<FolioContact, 'entityId' | 'name' | 'phone' | 'rolePhones' | 'status'>) => {
    const res = await createOnce<{ contact: FolioContact }>('/contacts', input)
    folioContactsCache.clear()
    folioHistoryDefaultCache.clear()
    return res
  },
  updateContact: async (id: string, version: number, input: Pick<FolioContact, 'entityId' | 'name' | 'phone' | 'rolePhones' | 'status'>, confirmDeactivate = false) => {
    const res = await request<{ contact: FolioContact }>(`/contacts/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ ...input, version, ...(confirmDeactivate ? { confirmDeactivate: true } : {}) }) })
    folioContactsCache.clear()
    folioHistoryDefaultCache.clear()
    return res
  },
  source: (app: string, table: string, id: string, kind?: string | null) => request<{ record: FolioRecord; managedFields: string[] }>(`/source?${new URLSearchParams({ app, table, id, ...(kind ? { kind } : {}) })}`),
  create: async (kind: string, fields: Record<string, unknown>) => {
    const res = await createOnce<{ record: FolioRecord; projection?: { status: string; errors: number; conflicts: number } }>(`/records/${encodeURIComponent(kind)}`, { fields })
    folioHistoryDefaultCache.clear()
    return res
  },
  assignCode: async (kind: string, id: string, version: number) => {
    const res = await request<{ record: FolioRecord }>(`/records/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/assign-code`, { method: 'POST', body: JSON.stringify({ version }) })
    folioHistoryDefaultCache.clear()
    return res
  },
  update: async (kind: string, id: string, fields: Record<string, unknown>, version: number, confirmDeactivate = false) => {
    const res = await request<{ record: FolioRecord; projection?: { status: string; errors: number; conflicts: number } }>(`/records/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ fields, version, ...(confirmDeactivate ? { confirmDeactivate: true } : {}) }) })
    folioHistoryDefaultCache.clear()
    return res
  },
  record: (kind: string, id: string) => request<{ record: FolioRecord }>(`/records/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`),
  contractFulfillment: (id: string) => request<{ fulfillment: ContractFulfillmentProgress }>(`/contracts/${encodeURIComponent(id)}/fulfillment`),
  updateContractQuotas: (id: string, quotas: ContractProductQuotaPatch[]) =>
    request<{ fulfillment: ContractFulfillmentProgress }>(`/contracts/${encodeURIComponent(id)}/quotas`, {
      method: 'PUT',
      body: JSON.stringify({ quotas }),
    }),
  checkContractDelete: (id: string) =>
    request<ContractDeleteCheckResult>(`/contracts/${encodeURIComponent(id)}/delete-check`),
  deleteContract: async (id: string, expectedVersion?: number) => {
    const res = await request<{ record: FolioRecord; deletedAt: string; purgeAt: string; alreadyDeleted: boolean }>(
      `/contracts/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
        body: JSON.stringify(expectedVersion != null ? { expectedVersion } : {}),
      },
    )
    folioHistoryDefaultCache.clear()
    return res
  },
  restoreContract: async (id: string) => {
    const res = await request<{ record: FolioRecord; alreadyRestored: boolean }>(
      `/contracts/${encodeURIComponent(id)}/restore`,
      { method: 'POST', body: JSON.stringify({}) },
    )
    folioHistoryDefaultCache.clear()
    return res
  },
  purgeContract: async (id: string) => {
    const res = await request<{ purged: boolean; enqueuedFiles: number }>(
      `/contracts/${encodeURIComponent(id)}/purge`,
      { method: 'POST', body: JSON.stringify({}) },
    )
    folioHistoryDefaultCache.clear()
    return res
  },
  purgeContractRecycleBin: async () => {
    const res = await request<{
      requested: number
      purged: number
      skippedBlocked: number
      skippedChanged: number
      enqueuedFiles: number
    }>(`/contracts/recycle-bin/purge`, {
      method: 'POST',
      body: JSON.stringify({}),
    })
    folioHistoryDefaultCache.clear()
    return res
  },
  impact: (kind: string, id: string) => request<{ references: Array<{ id: string; kind: string; code: string | null; label: string }> }>(`/records/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/impact`),
  sync: () => request<SyncState>('/sync'),
  projection: () => request<ProjectionStatus>('/projection'),
  projectionConflicts: () => request<{ conflicts: ProjectionConflict[] }>('/projection/conflicts'),
  resolveProjectionConflict: (conflict: ProjectionConflict, choice: 'folio' | 'source') => request<{ result: { recordId: string; recordVersion: number; choice: 'folio' | 'source' } }>('/projection/conflicts/resolve', { method: 'POST', body: JSON.stringify({ sourceSystem: conflict.sourceSystem, sourceTable: conflict.sourceTable, sourceRecordId: conflict.sourceRecordId, fieldName: conflict.fieldName, version: conflict.version, baselineVersion: conflict.baselineVersion, recordVersion: conflict.recordVersion, choice }) }),
  runReadModel: () => request<SyncState>('/read-model/run', { method: 'POST' }),
  retryReadModelProjection: () => request<unknown>('/read-model/projection/retry', { method: 'POST' }),
  runSync: () => request<SyncState>('/sync/run', { method: 'POST' }),
  archiveMissing: (id: string, version: number) => request<{ record: FolioRecord; projection?: { status: string; errors: number; conflicts: number } }>(`/sync/missing/${encodeURIComponent(id)}/archive`, { method: 'POST', body: JSON.stringify({ version }) }),
  taskCounts: () => request<{ counts: { pending: number; unread: number } }>('/tasks/counts'),
  allHistory: (filters: Record<string, string>) => {
    const activeEntries = Object.entries(filters).filter(([, value]) => value)
    if (activeEntries.length === 0) {
      return folioConditionalGet<{ changes: HistoryChange[]; nextCursor?: string }>('/history', folioHistoryDefaultCache)
    }
    return request<{ changes: HistoryChange[]; nextCursor?: string }>(`/history?${new URLSearchParams(activeEntries)}`)
  },
  history: (kind: string, id: string, cursor?: string) => request<RecordHistory>(`/records/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/history${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`),
  deletionNotices: (signal?: AbortSignal) => request<{ notices: DeletionNotice[]; canRestore: boolean }>('/deletion-notices?app=folio', { signal }),
  acknowledgeDeletionNotice: (id: string) => request<void>(`/deletion-notices/${encodeURIComponent(id)}/read?app=folio`, { method: 'POST', body: JSON.stringify({}) }),
  restoreDeletion: (id: string, version: number) => request<void>(`/deletions/${encodeURIComponent(id)}/restore`, { method: 'POST', body: JSON.stringify({ version }) }),
  restoreDeletionBinding: (id: string, version: number, externalId: string) => request<void>(`/deletions/${encodeURIComponent(id)}/restore-binding`, { method: 'POST', body: JSON.stringify({ version, externalId, confirmed: true }) }),
  resolveConflict: (id: string, version: number, choice: 'local' | 'external') => request<{ sync?: SyncState }>(`/sync/conflicts/${encodeURIComponent(id)}/resolve`, { method: 'POST', body: JSON.stringify({ version, choice }) }),
  resolveUncertain: (id: string, version: number, externalId: string) => request<{ record: FolioRecord; projection?: { status: string; errors: number; conflicts: number } }>(`/sync/uncertain/${encodeURIComponent(id)}/resolve`, { method: 'POST', body: JSON.stringify({ version, externalId }) }),
  async upload(file: File) {
    return request<{ attachment: Attachment }>('/attachments', { method: 'POST', body: file, headers: { 'x-file-name': encodeURIComponent(file.name), 'content-type': file.type || 'application/octet-stream' } })
  },
  download: (fileToken: string) => transport.requestBlob(
    `/attachments/${encodeURIComponent(fileToken)}`,
    undefined,
    '附件下载失败，请重试。',
  ),
  refreshPassAuthSession: (signal: AbortSignal) => sharedRefreshPassAuthSession({
    signal,
    onExpired: expireSession,
    throwOnError: true,
    errorMessage: '登录状态检查失败。',
    createError: (message, status) => new ApiError(message, status),
  }),
  logout: () => sharedRevokePassAuthSession({
    fallbackMessage: '退出失败，请重试。',
    createError: (message, status) => new ApiError(message, status),
  }),
}
