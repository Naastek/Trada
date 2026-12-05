import type pg from 'pg'
import type { DatabaseSync } from 'node:sqlite'
import {
  extractProductPackageUnitFromFields,
  extractProductUnitWeightKgFromFields,
  folioEntityName,
  folioEntityShortName,
  folioLinkedGroupIds,
  isFolioGoodsSupplierEntity,
} from '@trada/core-db/folio-read'
import {
  syncFormDeskExportToPacta,
  type FormDeskExportSyncLineInput,
  type FormDeskExportSyncPayload,
  type PactaAttributionStatus,
} from '@trada/core-db/pacta-fulfillment'
import type {
  DraftFormValues,
  ExportDocumentSide,
  FolioManagedMasterDataResource,
} from '../shared/types.js'
import {
  canonicalizeFolioId,
  fetchCoreFolioCatalog,
  matchCoreShipFromWarehouse,
  type CoreQueryable,
  type FolioConsumerCatalog,
} from './coreFolioReader.js'
import type {
  DocumentExportEvidence,
  PactaExportSyncRecord,
  PactaExportSyncStatus,
  Repository,
} from './repositoryContracts.js'

export type SyncExecutionStatus = PactaExportSyncStatus

export interface SyncRecordedExportInput {
  repository: Pick<
    Repository,
    | 'getPactaExportSyncRecord'
    | 'upsertPactaExportSyncRecord'
    | 'resolveLegacyFolioAlias'
    | 'listWarehouseCustomerLinks'
  >
  corePool?: CoreQueryable
  exportId: string
  side: ExportDocumentSide
  deliveryIndex: number | null
  evidence: DocumentExportEvidence
  fileName: string
  sha256: string
  actorAuthUserId?: string | null
  coreCatalog?: FolioConsumerCatalog
}

export interface SyncRecordedExportOutcome {
  status: SyncExecutionStatus
  dispatchBatchId: string | null
  batchCode: string | null
  exportRevision: number | null
  attributionStatus: PactaAttributionStatus | null
  attributionReason: string | null
  reason: string | null
}

type PoolConnectable = CoreQueryable & {
  connect?: () => Promise<pg.PoolClient>
}

export function ensurePactaExportSyncStorage(db: DatabaseSync): void {
  db.exec(`
    create table if not exists pacta_export_sync_records (
      export_id text not null,
      side text not null check(side in ('pickup', 'delivery')),
      delivery_index integer not null default -1,
      session_id text not null,
      file_name text not null,
      sha256 text,
      actor_user_id text not null,
      actor_auth_user_id text,
      status text not null check(status in ('pending', 'synced', 'skipped')),
      attempt_count integer not null default 0,
      last_attempt_at text,
      synced_at text,
      last_error text,
      dispatch_batch_id text,
      batch_code text,
      export_revision integer,
      attribution_status text,
      attribution_reason text,
      created_at text not null,
      updated_at text not null,
      primary key (export_id, side, delivery_index)
    );
    create index if not exists idx_pacta_export_sync_status
      on pacta_export_sync_records (status, last_attempt_at);
  `)
}

export function resolveSessionIdForExport(evidence: Pick<DocumentExportEvidence, 'exportId' | 'draft'>): string {
  const sessionId = evidence.draft.dispatchSessionId?.trim()
  return sessionId || `legacy-${evidence.exportId}`
}

function cleanText(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

export function sanitizeIsoDate(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed)
  return match ? match[1]! : null
}

export function parsePositiveBoxQty(text: string | null | undefined, unitWeightKg?: number | null): number | null {
  const trimmed = text?.trim()
  if (!trimmed) return null
  const numMatch = /(\d+(?:\.\d+)?)/.exec(trimmed)
  if (!numMatch) return null
  const numeric = Number(numMatch[1])
  if (!Number.isFinite(numeric) || numeric <= 0) return null
  if (/(?:吨|t|kg)/i.test(trimmed) && !/(?:箱|件|袋|桶|包|瓶|罐)/.test(trimmed)) {
    if (/(?:kg)/i.test(trimmed) && unitWeightKg && unitWeightKg > 0) {
      const boxes = Math.round(numeric / unitWeightKg)
      return boxes > 0 ? boxes : null
    }
    if (unitWeightKg && unitWeightKg > 0) {
      const boxes = Math.round((numeric * 1000) / unitWeightKg)
      return boxes > 0 ? boxes : null
    }
    return null
  }
  const boxes = Math.round(numeric)
  return boxes > 0 ? boxes : null
}

export function parsePositiveTon(text: string | null | undefined): number | null {
  const trimmed = text?.trim()
  if (!trimmed) return null
  const numMatch = /(\d+(?:\.\d+)?)/.exec(trimmed)
  if (!numMatch) return null
  const numeric = Number(numMatch[1])
  return Number.isFinite(numeric) && numeric > 0 ? Math.round(numeric * 10000) / 10000 : null
}

function normalizeCompanyName(value: string): string {
  return value.normalize('NFKC').replace(/[（）()\s·.,_-]+/g, '').toLowerCase()
}

function resolveCanonicalFolioRecord(
  catalog: FolioConsumerCatalog,
  resource: FolioManagedMasterDataResource,
  expectedKind: 'entities' | 'locations' | 'products',
  rawId: string | null | undefined,
  repository?: Pick<Repository, 'resolveLegacyFolioAlias'>,
) {
  const trimmed = rawId?.trim()
  if (!trimmed) return null
  const aliased = repository?.resolveLegacyFolioAlias?.(resource, trimmed) ?? trimmed
  const canonicalId = canonicalizeFolioId(catalog, resource, aliased)
  const rec = catalog.records.find((candidate) => candidate.id === canonicalId && candidate.kind === expectedKind)
  if (rec) return rec
  const direct = catalog.records.find((candidate) => candidate.id === trimmed && candidate.kind === expectedKind)
  return direct ?? null
}

function resolveUpstreamEntityId(
  catalog: FolioConsumerCatalog,
  rawNameOrId: string | null | undefined,
): string | null {
  const trimmed = rawNameOrId?.trim()
  if (!trimmed) return null

  const byId = catalog.records.find((rec) => rec.kind === 'entities' && rec.id === trimmed)
  if (byId) return byId.id

  const target = normalizeCompanyName(trimmed)
  const supplierMatches = catalog.records.filter((rec) => {
    if (rec.kind !== 'entities' || !isFolioGoodsSupplierEntity(rec)) return false
    const full = folioEntityName(rec.fields)
    const shortName = folioEntityShortName(rec.fields)
    return (full && normalizeCompanyName(full) === target) || (shortName && normalizeCompanyName(shortName) === target)
  })
  if (supplierMatches.length === 1) return supplierMatches[0]!.id

  const anyEntityMatches = catalog.records.filter((rec) => {
    if (rec.kind !== 'entities') return false
    const full = folioEntityName(rec.fields)
    const shortName = folioEntityShortName(rec.fields)
    return (full && normalizeCompanyName(full) === target) || (shortName && normalizeCompanyName(shortName) === target)
  })
  return anyEntityMatches.length === 1 ? anyEntityMatches[0]!.id : null
}

function hasAnyLineContent(item: DraftFormValues['lineItems'][number]): boolean {
  return Boolean(
    item.productId?.trim() ||
    item.vehicleNumber?.trim() ||
    item.pickupQuantity?.trim() ||
    item.deliveryQuantity?.trim() ||
    item.shipmentQuantity?.trim() ||
    item.pickupTonnage?.trim() ||
    item.deliveryTonnage?.trim(),
  )
}

export function buildFormDeskExportSyncPayload(options: {
  catalog: FolioConsumerCatalog
  repository?: Pick<Repository, 'resolveLegacyFolioAlias' | 'listWarehouseCustomerLinks'>
  evidence: DocumentExportEvidence
  side: ExportDocumentSide
  fileName: string
  sha256?: string | null
  actorAuthUserId?: string | null
}): { payload: FormDeskExportSyncPayload | null; skipReason: string | null } {
  const { catalog, repository, evidence, side, fileName, sha256, actorAuthUserId } = options
  const draft = evidence.draft
  const resolved = evidence.resolved
  const sessionId = resolveSessionIdForExport(evidence)

  const customerEntity = resolveCanonicalFolioRecord(catalog, 'customers', 'entities', draft.customerId, repository)
  const groupIds = customerEntity ? folioLinkedGroupIds(customerEntity.fields) : []
  const validGroupId = groupIds.find((gid) => catalog.records.some((rec) => rec.id === gid && rec.kind === 'groups')) ?? null
  const pickupServiceEntity = resolveCanonicalFolioRecord(
    catalog,
    'serviceCompanies',
    'entities',
    draft.pickupServiceCompanyId || draft.serviceCompanyId,
    repository,
  )
  const deliveryServiceEntity = resolveCanonicalFolioRecord(
    catalog,
    'serviceCompanies',
    'entities',
    draft.deliveryServiceCompanyId || draft.serviceCompanyId,
    repository,
  )
  const upstreamEntityId = resolveUpstreamEntityId(
    catalog,
    draft.upstreamCompanyName || resolved.pickupDocument.upstreamCompanyName,
  )

  const shipFromRaw = cleanText(draft.pickupWarehouseName) ?? cleanText(draft.originName) ?? cleanText(resolved.pickupDocument.pickupWarehouseName)
  const shipFrom = matchCoreShipFromWarehouse(catalog, shipFromRaw, repository as Repository | undefined)

  const activeDraftLines = draft.lineItems.filter(hasAnyLineContent)
  const firstDraftLine = activeDraftLines[0]
  const rawShipToId = cleanText(draft.receiverWarehouseId) ?? cleanText(firstDraftLine?.receiverWarehouseId)
  const candidateShipTo = rawShipToId
    ? resolveCanonicalFolioRecord(catalog, 'warehouses', 'locations', rawShipToId, repository)
    : null
  const shipToLocation =
    candidateShipTo && candidateShipTo.id !== shipFrom.shipFromWarehouseId
      ? candidateShipTo
      : null

  const resolvedLines = resolved.pickupDocument.lineItems.length
    ? resolved.pickupDocument.lineItems
    : []

  const lines: FormDeskExportSyncLineInput[] = []
  const maxLines = Math.max(resolvedLines.length, activeDraftLines.length)
  for (let i = 0; i < maxLines; i++) {
    const rLine = resolvedLines[i]
    const dLine =
      rLine?.sourceLineIndex !== undefined
        ? draft.lineItems[rLine.sourceLineIndex]
        : activeDraftLines[i] ?? draft.lineItems[i]

    const rawProductId = rLine?.productId || dLine?.productId || draft.productId
    const productRec = resolveCanonicalFolioRecord(catalog, 'products', 'products', rawProductId, repository)
    if (!productRec) continue

    const unitWeightKg = extractProductUnitWeightKgFromFields(productRec.fields)
    const packageUnit = extractProductPackageUnitFromFields(productRec.fields) || cleanText(rLine?.productUnit) || '箱'

    const deliveryQtyRaw = rLine?.deliveryQuantity || dLine?.deliveryQuantity || draft.deliveryQuantity
    const shipmentQtyRaw = rLine?.shipmentQuantity || dLine?.shipmentQuantity || draft.shipmentQuantity
    const pickupQtyRaw = rLine?.pickupQuantity || dLine?.pickupQuantity || draft.pickupQuantity
    const deliveryTonRaw = rLine?.deliveryTonnage || dLine?.deliveryTonnage || draft.deliveryTonnage
    const pickupTonRaw = rLine?.pickupTonnage || dLine?.pickupTonnage || draft.pickupTonnage

    const orderedBoxQty =
      parsePositiveBoxQty(deliveryQtyRaw, unitWeightKg) ??
      parsePositiveBoxQty(shipmentQtyRaw, unitWeightKg) ??
      parsePositiveBoxQty(pickupQtyRaw, unitWeightKg) ??
      parsePositiveBoxQty(deliveryTonRaw, unitWeightKg) ??
      parsePositiveBoxQty(pickupTonRaw, unitWeightKg)

    if (!orderedBoxQty || orderedBoxQty <= 0) continue

    const pickupBoxQty = parsePositiveBoxQty(pickupQtyRaw, unitWeightKg) ?? orderedBoxQty
    const vehicleNumber = cleanText(rLine?.vehicleNumber ?? dLine?.vehicleNumber ?? draft.vehicleNumber)
    const vehicleKey = cleanText(rLine?.vehicleKey ?? dLine?.vehicleKey) ?? vehicleNumber ?? `vehicle-${i + 1}`

    lines.push({
      vehicleKey,
      vehicleNumber,
      vehicleType: cleanText(rLine?.vehicleType ?? dLine?.vehicleType ?? draft.vehicleType),
      driverName: cleanText(rLine?.driverName ?? dLine?.driverName ?? draft.driverName),
      driverPhone: cleanText(rLine?.driverPhone ?? dLine?.driverPhone ?? draft.driverPhone),
      driverIdCard: cleanText(rLine?.driverIdCard ?? dLine?.driverIdCard ?? draft.driverIdCard),
      productId: productRec.id,
      packageUnit,
      unitWeightKg,
      orderedBoxQty,
      orderedQtyTon: parsePositiveTon(deliveryTonRaw),
      pickupBoxQty,
      pickupQtyTon: parsePositiveTon(pickupTonRaw),
      batchText: cleanText(rLine?.batch ?? dLine?.batch ?? draft.batch),
      pickupNotes: cleanText(rLine?.pickupNotes ?? dLine?.pickupNotes ?? draft.pickupNotes),
      deliveryNotes: cleanText(rLine?.deliveryNotes ?? dLine?.deliveryNotes ?? draft.deliveryNotes),
    })
  }

  if (!lines.length) {
    return {
      payload: null,
      skipReason: '未能解析出已映射至 Folio 且含正整箱数的货物明细',
    }
  }

  const receivingCompanyName =
    cleanText(resolved.deliveryDocument?.customerName) ??
    (customerEntity ? cleanText(folioEntityName(customerEntity.fields)) : null)
  const shipToWarehouseRaw =
    cleanText(draft.receiverWarehouseName) ??
    cleanText(resolved.deliveryDocument?.receiverWarehouseName) ??
    cleanText(draft.destinationName) ??
    cleanText(resolved.deliveryDocument?.destinationName)

  const snapshotJson: Record<string, unknown> = {
    exportId: evidence.exportId,
    sessionId,
    side,
    fileName,
    createdAt: evidence.createdAt,
    upstreamCompanyName: cleanText(draft.upstreamCompanyName),
    pickupWarehouseName: shipFromRaw,
    customerId: customerEntity?.id ?? cleanText(draft.customerId),
    receivingCompanyName,
    receiverWarehouseName: shipToWarehouseRaw,
    rawUpstreamContractNumber: cleanText(draft.upstreamContractNumber),
    rawDownstreamContractNumber: cleanText(draft.downstreamContractNumber),
    lineCount: lines.length,
    totalOrderedBoxQty: lines.reduce((sum, l) => sum + l.orderedBoxQty, 0),
  }

  return {
    skipReason: null,
    payload: {
      sessionId,
      exportId: evidence.exportId,
      side,
      fileName,
      sha256: sha256 ?? null,
      snapshotJson,
      businessType: 'normal_trade',
      customerGroupId: validGroupId,
      customerEntityId: customerEntity?.id ?? null,
      receivingCompanyName,
      upstreamEntityId,
      pickupServiceEntityId: pickupServiceEntity?.id ?? null,
      deliveryServiceEntityId: deliveryServiceEntity?.id ?? null,
      shipFromWarehouseId: shipFrom.shipFromWarehouseId,
      shipFromWarehouseKind: shipFrom.shipFromWarehouseKind,
      shipFromWarehouseRaw: shipFrom.shipFromWarehouseRaw,
      shipToLocationId: shipToLocation?.id ?? null,
      shipToWarehouseRaw,
      destinationCity: cleanText(draft.destinationName) ?? cleanText(resolved.deliveryDocument?.destinationName),
      receiverName: cleanText(draft.receiverName) ?? cleanText(resolved.deliveryDocument?.receiverName),
      receiverPhone: cleanText(draft.receiverPhone) ?? cleanText(resolved.deliveryDocument?.receiverPhone),
      receiverAddress: cleanText(draft.receiverAddress) ?? cleanText(resolved.deliveryDocument?.receiverAddress),
      customerReceivingTime: cleanText(draft.customerReceivingTime) ?? cleanText(resolved.deliveryDocument?.customerReceivingTime),
      fillDate: sanitizeIsoDate(draft.fillDate),
      pickupDate: sanitizeIsoDate(draft.pickupDate),
      shippingDate: sanitizeIsoDate(draft.shippingDate),
      arrivalDate: sanitizeIsoDate(draft.arrivalDate),
      rawUpstreamContractNumber: cleanText(draft.upstreamContractNumber),
      rawDownstreamContractNumber: cleanText(draft.downstreamContractNumber),
      actorAuthUserId: actorAuthUserId ?? null,
      lines,
    },
  }
}

export async function runInCoreTransaction<T>(
  corePool: CoreQueryable,
  fn: (client: CoreQueryable) => Promise<T>,
): Promise<T> {
  const poolWithConnect = corePool as PoolConnectable
  if (typeof poolWithConnect.connect !== 'function') {
    return fn(corePool)
  }
  const client = await poolWithConnect.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

function summarizeSyncError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? 'UNKNOWN_ERROR')
  return message.slice(0, 500)
}

export async function syncRecordedExportFileToPacta(
  input: SyncRecordedExportInput,
): Promise<SyncRecordedExportOutcome> {
  const { repository, corePool, exportId, side, deliveryIndex, evidence, fileName, sha256, actorAuthUserId } = input
  const existing = repository.getPactaExportSyncRecord(exportId, side, deliveryIndex)
  if (existing && existing.status === 'synced' && (!sha256 || existing.sha256 === sha256)) {
    return {
      status: 'synced',
      dispatchBatchId: existing.dispatchBatchId,
      batchCode: existing.batchCode,
      exportRevision: existing.exportRevision,
      attributionStatus: existing.attributionStatus,
      attributionReason: existing.attributionReason,
      reason: null,
    }
  }

  const sessionId = resolveSessionIdForExport(evidence)
  const attemptAt = new Date().toISOString()

  if (!corePool) {
    repository.upsertPactaExportSyncRecord({
      exportId,
      side,
      deliveryIndex,
      sessionId,
      fileName,
      sha256,
      actorUserId: evidence.actorUserId,
      actorAuthUserId: actorAuthUserId ?? null,
      status: 'pending',
      attemptIncrement: 1,
      lastAttemptAt: attemptAt,
      syncedAt: null,
      lastError: 'CORE_DATABASE_UNCONFIGURED',
    })
    return {
      status: 'pending',
      dispatchBatchId: null,
      batchCode: null,
      exportRevision: null,
      attributionStatus: null,
      attributionReason: null,
      reason: 'CORE_DATABASE_UNCONFIGURED',
    }
  }

  try {
    const catalog = input.coreCatalog ?? (await fetchCoreFolioCatalog(corePool, repository as Repository))
    const built = buildFormDeskExportSyncPayload({
      catalog,
      repository,
      evidence,
      side,
      fileName,
      sha256,
      actorAuthUserId: actorAuthUserId ?? null,
    })

    if (!built.payload) {
      const reason = built.skipReason ?? '未能构建 Pacta 同步载荷'
      repository.upsertPactaExportSyncRecord({
        exportId,
        side,
        deliveryIndex,
        sessionId,
        fileName,
        sha256,
        actorUserId: evidence.actorUserId,
        actorAuthUserId: actorAuthUserId ?? null,
        status: 'skipped',
        attemptIncrement: 1,
        lastAttemptAt: attemptAt,
        syncedAt: null,
        lastError: reason,
      })
      return {
        status: 'skipped',
        dispatchBatchId: null,
        batchCode: null,
        exportRevision: null,
        attributionStatus: null,
        attributionReason: null,
        reason,
      }
    }

    const result = await runInCoreTransaction(corePool, (client) =>
      syncFormDeskExportToPacta(client, built.payload!),
    )

    repository.upsertPactaExportSyncRecord({
      exportId,
      side,
      deliveryIndex,
      sessionId,
      fileName,
      sha256,
      actorUserId: evidence.actorUserId,
      actorAuthUserId: actorAuthUserId ?? null,
      status: 'synced',
      attemptIncrement: 1,
      lastAttemptAt: attemptAt,
      syncedAt: attemptAt,
      lastError: null,
      dispatchBatchId: result.dispatchBatchId,
      batchCode: result.batchCode,
      exportRevision: result.exportRevision,
      attributionStatus: result.attributionStatus,
      attributionReason: result.attributionReason,
    })

    return {
      status: 'synced',
      dispatchBatchId: result.dispatchBatchId,
      batchCode: result.batchCode,
      exportRevision: result.exportRevision,
      attributionStatus: result.attributionStatus,
      attributionReason: result.attributionReason,
      reason: null,
    }
  } catch (error) {
    const reason = summarizeSyncError(error)
    repository.upsertPactaExportSyncRecord({
      exportId,
      side,
      deliveryIndex,
      sessionId,
      fileName,
      sha256,
      actorUserId: evidence.actorUserId,
      actorAuthUserId: actorAuthUserId ?? null,
      status: 'pending',
      attemptIncrement: 1,
      lastAttemptAt: attemptAt,
      syncedAt: null,
      lastError: reason,
    })
    return {
      status: 'pending',
      dispatchBatchId: null,
      batchCode: null,
      exportRevision: null,
      attributionStatus: null,
      attributionReason: null,
      reason,
    }
  }
}

export async function retryPendingPactaExports(options: {
  repository: Repository
  corePool?: CoreQueryable
  limit?: number
}): Promise<{
  attempted: number
  synced: number
  skipped: number
  pending: number
  records: PactaExportSyncRecord[]
}> {
  const { repository, corePool, limit = 50 } = options
  const pendingRows = repository.listPendingPactaExportSyncRecords(limit)
  if (!pendingRows.length || !corePool) {
    return {
      attempted: 0,
      synced: 0,
      skipped: 0,
      pending: pendingRows.length,
      records: [],
    }
  }

  let coreCatalog: FolioConsumerCatalog | undefined
  try {
    coreCatalog = await fetchCoreFolioCatalog(corePool, repository)
  } catch {
    coreCatalog = undefined
  }

  let synced = 0
  let skipped = 0
  let pending = 0
  const updatedRecords: PactaExportSyncRecord[] = []

  for (const row of pendingRows) {
    const evidence = repository.getDocumentExportEvidenceForSync(row.exportId)
    if (!evidence) {
      const attemptAt = new Date().toISOString()
      const saved = repository.upsertPactaExportSyncRecord({
        exportId: row.exportId,
        side: row.side,
        deliveryIndex: row.deliveryIndex,
        sessionId: row.sessionId,
        fileName: row.fileName,
        sha256: row.sha256,
        actorUserId: row.actorUserId,
        actorAuthUserId: row.actorAuthUserId,
        status: 'skipped',
        attemptIncrement: 1,
        lastAttemptAt: attemptAt,
        syncedAt: null,
        lastError: 'EXPORT_EVIDENCE_UNAVAILABLE',
      })
      skipped++
      updatedRecords.push(saved)
      continue
    }

    const outcome = await syncRecordedExportFileToPacta({
      repository,
      corePool,
      exportId: row.exportId,
      side: row.side,
      deliveryIndex: row.deliveryIndex,
      evidence,
      fileName: row.fileName,
      sha256: row.sha256 ?? '',
      actorAuthUserId: row.actorAuthUserId,
      coreCatalog,
    })

    if (outcome.status === 'synced') synced++
    else if (outcome.status === 'skipped') skipped++
    else pending++

    const refreshed = repository.getPactaExportSyncRecord(row.exportId, row.side, row.deliveryIndex)
    if (refreshed) updatedRecords.push(refreshed)
  }

  return {
    attempted: pendingRows.length,
    synced,
    skipped,
    pending,
    records: updatedRecords,
  }
}

export function startPactaExportSyncWorker(options: {
  repository: Repository
  corePool?: CoreQueryable
  intervalMs?: number
}) {
  const { repository, corePool, intervalMs = 60_000 } = options
  if (!corePool) {
    return {
      stop() {},
      async triggerOnce() {},
    }
  }

  let running = false
  let stopped = false

  async function triggerOnce() {
    if (running || stopped) return
    running = true
    try {
      await retryPendingPactaExports({ repository, corePool, limit: 50 })
    } catch {
      // Never crash the server process due to transient Core DB outages.
    } finally {
      running = false
    }
  }

  const initialTimer = setTimeout(() => {
    void triggerOnce()
  }, 5_000)
  initialTimer.unref()

  const intervalTimer = setInterval(() => {
    void triggerOnce()
  }, intervalMs)
  intervalTimer.unref()

  return {
    stop() {
      stopped = true
      clearTimeout(initialTimer)
      clearInterval(intervalTimer)
    },
    triggerOnce,
  }
}
