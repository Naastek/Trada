import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import {
  allocateByRatios,
  assertExecutableContractsByIds,
  assignPactaDispatchAndPickup,
  buildPriceFreeAllocationMatrix,
  createPactaOrderBatch,
  getContractFulfillmentProgress,
  hideRicherDerivedRowsForCancelledBatch,
  listContractFulfillmentSummaries,
  listStockpileFifoSources,
  loadPactaReceiptFilesByLineIds,
  normalizeContractNumberForMatch,
  PACTA_ORDER_RETENTION_DAYS,
  previewCrossContractSplit,
  purgeDeletedDispatchBatchById,
  purgeDeletedDispatchBatchesBatch,
  rebalanceOverflowQuantities,
  recordPactaReceipt,
  restorePactaDispatchBatch,
  softDeletePactaDispatchBatch,
  loadPactaFinanceStatusProjections,
  type AllocationMatrixPerspective,
  type AssignPactaDispatchInput,
  type PactaTargetFinanceStatusBundle,
  type CreatePactaOrderBatchInput,
  type CrossContractSplitPreview,
  type PactaAllocationMode,
  type PactaAllocationStatus,
  type PactaAttributionStatus,
  type PactaBatchRestoreMode,
  type PactaBusinessType,
  type PactaContractDirection,
  type PactaContractFulfillmentProgress,
  type PactaFulfillmentStatus,
  type PactaPickupStatus,
  type PactaReceiptFileSummary,
  type PactaReceiptStatus,
  type PactaReturnDisposition,
  type PriceFreeAllocationMatrixResult,
  type StockpileFifoSourceOption,
  type PactaShipFromWarehouseKind,
  type PactaSourceKind,
  type PactaVarianceDisposition,
  type RecordPactaReceiptInput,
} from '@trada/core-db/pacta-fulfillment'
import {
  createFolioContractSupplyLink,
  ensureContractHierarchyAndM2mSchema,
  ensurePactaCoreSchema,
  FolioContractError,
  getFolioContract,
  getFolioFileById,
  inspectFolioContractReferences,
  listFolioContractSupplyLinks,
  listPriceFreeFolioContracts,
  nextPactaCode,
  purgeDeletedContractById,
  purgeDeletedContractsBatch,
  releaseFolioContractSupplyLink,
  restoreFolioContract,
  softDeleteFolioContract,
  updateFolioContractSupplyLink,
  acquireFileStorageLocks,
  acquireFulfillmentFinanceLocks,
  upsertFolioFile,
  type CreateFolioContractSupplyLinkInput,
  type FolioContractKind,
  type FolioContractStatus,
  type FolioContractSupplyLink,
  type RawContractReferenceBlocker,
} from '@trada/core-db/folio-master'
import {
  createFolioSigningAsset,
  deleteFolioSigningAsset,
  ensureFolderForEntity,
  ensureSigningAssetSchema,
  getFolioSigningAssetById,
  listFolioSigningAssets,
  parseDataUrlBytes,
  replaceFolioSigningAssetImage,
  updateFolioSigningAsset,
  type FolioSigningAsset,
  type SigningDefaultLayers,
  type SigningDocumentSide,
} from '@trada/core-db/signing-assets'
import {
  ensureCoreSchema,
  extractFolioProductSpecification,
  extractProductPackageUnitFromFields,
  extractProductUnitWeightKgFromFields,
  folioEntityName,
  folioEntityRoles,
  folioEntityShortName,
  folioEntitySupplierSubtypes,
  folioGroupName,
  folioLocationName,
  folioProductName,
  folioProductShortOrFullName,
  folioStringArray,
  folioText,
  isFolioCustomerEntity,
  isFolioGoodsSupplierEntity,
  isFolioOwnEntity,
  isFolioRecordActive,
  matchContractByRef,
  resolvePrintableContractRef,
  titleContainsContractToken,
  toDateOnly,
  type Queryable,
} from '@trada/core-db/folio-read'
import type {
  DocumentBootstrapLike,
  MasterDataSet,
  SigningPresetDefaultLayers,
  SigningPresetRecord,
} from '@trada/formdesk-domain/types'
import type { PactaActor, PactaRole } from './auth.js'
import { HttpError } from './httpError.js'
import {
  hasPactaPermission,
  normalizePactaPermissionOverrides,
  resolvePactaPermissionKeys,
  type PactaPermissionKey,
} from './permissions.js'

export interface PactaUserProfileRecord {
  authUserId: string
  username: string
  displayName: string
  role: PactaRole
  phone: string
  customerGroupIds: string[]
  defaultCustomerGroupId: string | null
  customerHeaderDefaults: Record<
    string,
    { pickupServiceEntityId: string; deliveryServiceEntityId: string }
  >
  favoriteWarehouseIds: string[]
  updatedAt: string
}

export interface PactaWarehouseAliasRule {
  id: string
  alias: string
  warehouseId: string | null
  warehouseKind: PactaShipFromWarehouseKind
}

export interface PactaRulesConfig {
  warehouseAliases: PactaWarehouseAliasRule[]
  contractRequiredProductIds: string[]
}

export interface PactaCatalogGroup {
  id: string
  code: string | null
  name: string
}

export interface PactaCatalogEntity {
  id: string
  code: string | null
  name: string
  shortName: string
  usage: string[]
  roles: string[]
  supplierSubtypes?: string[]
  groupIds: string[]
}

export interface PactaCatalogProduct {
  id: string
  code: string | null
  officialName: string
  aliasName: string
  specification: string
  packageUnit: string
  unitWeightKg: number | null
  requiresContract: boolean
}

export interface PactaCatalogLocation {
  id: string
  code: string | null
  name: string
  region: string
  address: string
  locationKind: PactaShipFromWarehouseKind
  entityIds: string[]
  groupIds: string[]
  receiverName: string
  receiverPhone: string
  receiverAddress: string
}

export interface PactaCatalog {
  groups: PactaCatalogGroup[]
  entities: PactaCatalogEntity[]
  serviceCompanies: PactaCatalogEntity[]
  customers: PactaCatalogEntity[]
  upstreamCompanies: PactaCatalogEntity[]
  products: PactaCatalogProduct[]
  locations: PactaCatalogLocation[]
  shipFromWarehouses: PactaCatalogLocation[]
  receivingWarehouses: PactaCatalogLocation[]
}

export interface PactaContractSummaryView extends PactaContractFulfillmentProgress {
  customerGroupName: string | null
  ownEntityIds: string[]
  ownEntityNames: string[]
  counterpartyEntityIds: string[]
  counterpartyEntityNames: string[]
  parentContractId: string | null
  addendumMode?: 'incremental' | 'override' | null
  dealId: string | null
  dealCode: string | null
  dealName: string | null
  version?: number
  deletedAt?: string | null
  deletedByDisplayName?: string | null
  purgeAt?: string | null
}

export interface PactaDispatchLineAllocationView {
  allocationId: string
  contractDirection: PactaContractDirection
  folioContractId: string | null
  contractCode: string
  contractTitle: string | null
  allocationMode: PactaAllocationMode
  splitSequence: number
  allocationStatus: PactaAllocationStatus
  allocatedOrderedBoxQty: number
  allocatedOrderedQtyTon: number | null
  allocatedPickupBoxQty: number | null
  allocatedPickupQtyTon: number | null
  allocatedReceivedBoxQty: number | null
  allocatedReceivedQtyTon: number | null
  varianceDisposition: PactaVarianceDisposition
}

export interface PactaDispatchVehicleView {
  id: string
  code: string
  vehicleKey: string | null
  vehicleNumber: string | null
  vehicleType: string | null
  driverName: string | null
  driverPhone: string | null
  driverIdCard: string | null
  externalSharedTonnage: number | null
  externalTonnageNote: string | null
}

export interface PactaDispatchDocumentView {
  id: string
  vehicleGroupId: string | null
  side: 'pickup' | 'delivery'
  documentRevision: number
  exportId: string | null
  fileName: string
  sha256: string | null
  exportedByAuthUserId: string | null
  exportedAt: string
}

export interface PactaDispatchLineView {
  id: string
  lineNo: number
  vehicleGroupId: string | null
  vehicleCode: string | null
  vehicleNumber: string | null
  productId: string
  productCode: string | null
  productName: string
  productSpec: string
  packageUnit: string
  unitWeightKg: number | null
  orderedBoxQty: number
  orderedQtyTon: number | null
  pickupBoxQty: number | null
  pickupQtyTon: number | null
  pickupStatus: PactaPickupStatus
  receivedBoxQty: number | null
  receivedQtyTon: number | null
  varianceBoxQty: number | null
  varianceReason: string | null
  receiptStatus: PactaReceiptStatus
  returnDisposition: PactaReturnDisposition | null
  batchText: string | null
  pickupNotes: string | null
  deliveryNotes: string | null
  allocations: PactaDispatchLineAllocationView[]
  receiptFiles: PactaReceiptFileSummary[]
  /** Zero-amount finance micro-status projected from Richer (strictly no amounts/percentages) */
  financeStatus?: PactaTargetFinanceStatusBundle
}

export interface PactaDispatchBatchView {
  id: string
  code: string
  sourceKind: PactaSourceKind
  sourceExportKey: string | null
  exportRevision: number
  businessType: PactaBusinessType
  attributionStatus: PactaAttributionStatus
  attributionReason: string | null
  fulfillmentStatus: PactaFulfillmentStatus
  revisionAlert: string | null
  customerGroupId: string | null
  customerGroupName: string | null
  customerEntityId: string | null
  customerEntityName: string | null
  receivingCompanyName: string | null
  upstreamEntityId: string | null
  upstreamEntityName: string | null
  pickupServiceEntityId: string | null
  deliveryServiceEntityId: string | null
  shipFromWarehouseId: string | null
  shipFromWarehouseName: string | null
  shipFromWarehouseKind: PactaShipFromWarehouseKind
  shipFromWarehouseRaw: string | null
  shipToLocationId: string | null
  shipToLocationName: string | null
  shipToWarehouseRaw: string | null
  destinationCity: string | null
  receiverName: string | null
  receiverPhone: string | null
  receiverAddress: string | null
  customerReceivingTime: string | null
  orderDate: string | null
  fillDate: string | null
  pickupDate: string | null
  shippingDate: string | null
  arrivalDate: string | null
  actualReceivedDate: string | null
  rawUpstreamContractNumber: string | null
  rawDownstreamContractNumber: string | null
  notes: string | null
  deletedAt?: string | null
  deletedByDisplayName?: string | null
  purgeAt?: string | null
  createdByAuthUserId?: string | null
  createdByDisplayName?: string | null
  createdAt: string
  updatedAt: string
  vehicles: PactaDispatchVehicleView[]
  lines: PactaDispatchLineView[]
  documents: PactaDispatchDocumentView[]
}

export interface PactaRecommendedContract {
  contractId: string
  code: string
  title: string
  contractKind: FolioContractKind
  customerGroupName: string | null
  counterpartyName: string | null
  remainingAvailableQty: number | null
  remainingAvailableTon: number | null
  agreedUnit: string | null
  isFrameworkUnlimited: boolean
  matchScore: number
  matchReason: string
}

export interface PactaPendingAttributionItem {
  batch: PactaDispatchBatchView
  recommendations: {
    sale: PactaRecommendedContract[]
    purchase: PactaRecommendedContract[]
  }
}

export interface PactaAuditLogView {
  id: string
  actorAuthUserId: string
  action: string
  targetType: string
  targetId: string
  detail: Record<string, unknown>
  createdAt: string
}

const DEFAULT_WAREHOUSE_ALIASES: PactaWarehouseAliasRule[] = [
  { id: 'default-sh', alias: '星双耀上海', warehouseId: null, warehouseKind: 'xsy_port_warehouse' },
  { id: 'default-sh-short', alias: '上海仓', warehouseId: null, warehouseKind: 'xsy_port_warehouse' },
  { id: 'default-tc', alias: '太仓', warehouseId: null, warehouseKind: 'xsy_port_warehouse' },
  { id: 'default-nb', alias: '宁波仓', warehouseId: null, warehouseKind: 'xsy_port_warehouse' },
  { id: 'default-gz', alias: '广州仓', warehouseId: null, warehouseKind: 'xsy_port_warehouse' },
]

function round3(value: number): number {
  return Math.round((value + Number.EPSILON) * 1000) / 1000
}

function boxesToTon(boxes: number | null | undefined, unitWeightKg: number | null | undefined): number | null {
  if (boxes == null || !Number.isFinite(boxes)) return null
  if (unitWeightKg != null && Number.isFinite(unitWeightKg) && unitWeightKg > 0) {
    return round3((boxes * unitWeightKg) / 1000)
  }
  return null
}

function toNum(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(num) ? num : null
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string' && value.trim()) return value
  return new Date().toISOString()
}

function classifyWarehouseKind(
  name: string,
  fields: Record<string, unknown>,
  aliases: PactaWarehouseAliasRule[],
): PactaShipFromWarehouseKind {
  const normalized = name.trim().toLowerCase()
  const typeText = `${folioText(fields['地点类型'])} ${folioText(fields['仓库性质'])} ${folioText(fields['用途'])} ${folioStringArray(fields['地点用途']).join(' ')}`
  for (const rule of aliases) {
    if (rule.alias.trim() && normalized.includes(rule.alias.trim().toLowerCase())) {
      return rule.warehouseKind
    }
  }
  if (/星双耀|港口大仓|港口仓|保税仓|大仓/.test(name) || /我方仓库|港口仓|星双耀/.test(typeText)) {
    return 'xsy_port_warehouse'
  }
  if (/工厂|厂区|生产基地/.test(name) || /工厂|供应商/.test(typeText)) {
    return 'supplier_factory'
  }
  return 'external_other'
}

function mapSigningDefaultLayers(layers: SigningDefaultLayers | null): SigningPresetDefaultLayers | undefined {
  if (!layers) return undefined
  const fallbackPickup = { x: 307, y: -21, width: 252, height: 156, rotation: -6 }
  const fallbackDelivery = { x: 257, y: -29, width: 252, height: 156, rotation: -6 }
  return {
    pickup: {
      x: layers.pickup?.x ?? fallbackPickup.x,
      y: layers.pickup?.y ?? fallbackPickup.y,
      width: layers.pickup?.width ?? fallbackPickup.width,
      height: layers.pickup?.height ?? fallbackPickup.height,
      rotation: layers.pickup?.rotation ?? fallbackPickup.rotation,
    },
    delivery: {
      x: layers.delivery?.x ?? fallbackDelivery.x,
      y: layers.delivery?.y ?? fallbackDelivery.y,
      width: layers.delivery?.width ?? fallbackDelivery.width,
      height: layers.delivery?.height ?? fallbackDelivery.height,
      rotation: layers.delivery?.rotation ?? fallbackDelivery.rotation,
    },
  }
}

export interface PactaAccountDirectoryEntry {
  id: string
  displayName: string
}

export interface PactaStoreOptions {
  actorDirectory?: () => Promise<PactaAccountDirectoryEntry[]>
}

export class PactaStore {
  readonly pool: Pool
  private readonly actorDirectory?: () => Promise<PactaAccountDirectoryEntry[]>

  constructor(pool: Pool, options: PactaStoreOptions = {}) {
    this.pool = pool
    this.actorDirectory = options.actorDirectory
  }

  /**
   * Resolves auth user IDs to display names from local `pacta.user_profiles`
   * with optional fallback to the PassAuth account directory.
   */
  private async resolveCreatorDisplayNames(
    authUserIds: Array<string | null | undefined>,
  ): Promise<Map<string, string>> {
    const ids = [...new Set(authUserIds.map((id) => id?.trim() ?? '').filter(Boolean))]
    const map = new Map<string, string>()
    if (!ids.length) return map

    const placeholders = ids.map((_, idx) => `$${idx + 1}`).join(', ')
    const profileRows = (
      await this.pool.query<{ auth_user_id: string; display_name: string }>(
        `SELECT auth_user_id, display_name
         FROM pacta.user_profiles
         WHERE auth_user_id IN (${placeholders})`,
        ids,
      )
    ).rows
    for (const row of profileRows) {
      const name = row.display_name?.trim()
      if (row.auth_user_id && name) {
        map.set(row.auth_user_id, name)
      }
    }

    const hasMissing = ids.some((id) => !map.has(id))
    if (hasMissing && this.actorDirectory) {
      try {
        const accounts = await this.actorDirectory()
        for (const account of accounts) {
          const name = account.displayName?.trim()
          if (account.id && name && !map.has(account.id)) {
            map.set(account.id, name)
          }
        }
      } catch {
        // Directory unavailability must not block order/contract queries.
      }
    }

    return map
  }

  canActorAccessCustomerGroup(actor: PactaActor, customerGroupId: string | null | undefined): boolean {
    if (actor.isPlatformAdmin || hasPactaPermission(actor, 'pacta.customer_scope.all')) return true
    if (!customerGroupId) return true
    return actor.customerGroupIds.includes(customerGroupId)
  }

  async init(): Promise<void> {
    await ensureCoreSchema(this.pool)
    await ensurePactaCoreSchema(this.pool)
    await ensureSigningAssetSchema(this.pool)
    await this.pool.query(`
      CREATE SCHEMA IF NOT EXISTS pacta;

      CREATE TABLE IF NOT EXISTS pacta.user_profiles (
        auth_user_id text PRIMARY KEY,
        username text NOT NULL DEFAULT '',
        display_name text NOT NULL DEFAULT '',
        role text NOT NULL DEFAULT 'dispatcher',
        phone text NOT NULL DEFAULT '',
        customer_group_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
        permission_overrides_json jsonb NOT NULL DEFAULT '{"allow":[],"deny":[]}'::jsonb,
        default_customer_group_id text,
        customer_header_defaults jsonb NOT NULL DEFAULT '{}'::jsonb,
        favorite_warehouse_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE pacta.user_profiles
        ADD COLUMN IF NOT EXISTS permission_overrides_json jsonb NOT NULL DEFAULT '{"allow":[],"deny":[]}'::jsonb;

      CREATE TABLE IF NOT EXISTS pacta.app_settings (
        key text PRIMARY KEY,
        value_json jsonb NOT NULL DEFAULT '{}'::jsonb,
        updated_by_auth_user_id text,
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS pacta.audit_logs (
        id text PRIMARY KEY,
        actor_auth_user_id text NOT NULL,
        action text NOT NULL,
        target_type text NOT NULL,
        target_id text NOT NULL,
        detail_json jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `)
  }

  async close(): Promise<void> {
    await this.pool.end()
  }

  async withTransaction<T>(fn: (client: Queryable) => Promise<T>): Promise<T> {
    const client: PoolClient = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const result = await fn(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  }

  private async writeAudit(
    client: Queryable,
    actorAuthUserId: string,
    action: string,
    targetType: string,
    targetId: string,
    detail: Record<string, unknown> = {},
  ): Promise<void> {
    await client.query(
      `INSERT INTO pacta.audit_logs (id, actor_auth_user_id, action, target_type, target_id, detail_json)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [randomUUID(), actorAuthUserId, action, targetType, targetId, JSON.stringify(detail)],
    )
  }

  async getOrInitActorProfile(identity: {
    authUserId: string
    username: string
    displayName: string
    isPlatformAdmin: boolean
    subordinateAuthUserIds?: string[]
    readOnlyPreview?: boolean
    overrideRole?: PactaRole
    overrideCustomerGroupIds?: string[]
    overridePhone?: string
    overridePermissionKeys?: PactaPermissionKey[]
  }): Promise<PactaActor> {
    const existing = (
      await this.pool.query<
        QueryResultRow & {
          role: string
          phone: string
          customer_group_ids: unknown
          permission_overrides_json?: unknown
        }
      >(
        `SELECT role, phone, customer_group_ids, permission_overrides_json FROM pacta.user_profiles WHERE auth_user_id = $1`,
        [identity.authUserId],
      )
    ).rows[0]

    if (!existing) {
      const initialRole: PactaRole = identity.isPlatformAdmin
        ? 'admin'
        : identity.overrideRole ?? 'dispatcher'
      const initialGroups = identity.overrideCustomerGroupIds ?? []
      if (!identity.readOnlyPreview) {
        await this.pool.query(
          `INSERT INTO pacta.user_profiles (auth_user_id, username, display_name, role, phone, customer_group_ids)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb)
           ON CONFLICT (auth_user_id) DO UPDATE SET username = EXCLUDED.username, display_name = EXCLUDED.display_name`,
          [
            identity.authUserId,
            identity.username,
            identity.displayName,
            initialRole,
            identity.overridePhone ?? '',
            JSON.stringify(initialGroups),
          ],
        )
      }
      return {
        authUserId: identity.authUserId,
        username: identity.username,
        displayName: identity.displayName,
        isPlatformAdmin: identity.isPlatformAdmin,
        role: initialRole,
        customerGroupIds: initialGroups,
        phone: identity.overridePhone ?? '',
        ...(identity.subordinateAuthUserIds?.length
          ? { subordinateAuthUserIds: identity.subordinateAuthUserIds }
          : {}),
        permissionKeys: identity.isPlatformAdmin
          ? resolvePactaPermissionKeys('admin', { allow: [], deny: [] }, { locked: true })
          : identity.overridePermissionKeys ?? resolvePactaPermissionKeys(initialRole),
      }
    }

    const effectiveRole: PactaRole = identity.isPlatformAdmin
      ? 'admin'
      : identity.overrideRole ?? (existing.role === 'admin' ? 'admin' : 'dispatcher')
    const groups = Array.isArray(existing.customer_group_ids)
      ? existing.customer_group_ids.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : []
    const overrides = normalizePactaPermissionOverrides(existing.permission_overrides_json)
    const permissionKeys = identity.isPlatformAdmin
      ? resolvePactaPermissionKeys('admin', { allow: [], deny: [] }, { locked: true })
      : identity.overridePermissionKeys ?? resolvePactaPermissionKeys(effectiveRole, overrides)

    return {
      authUserId: identity.authUserId,
      username: identity.username,
      displayName: identity.displayName,
      isPlatformAdmin: identity.isPlatformAdmin,
      role: effectiveRole,
      customerGroupIds: identity.overrideCustomerGroupIds ?? groups,
      phone: identity.overridePhone ?? existing.phone ?? '',
      ...(identity.subordinateAuthUserIds?.length
        ? { subordinateAuthUserIds: identity.subordinateAuthUserIds }
        : {}),
      permissionKeys,
    }
  }

  private canAccessCustomerGroup(actor: PactaActor, customerGroupId: string | null | undefined): boolean {
    if (actor.isPlatformAdmin || hasPactaPermission(actor, 'pacta.customer_scope.all')) return true
    if (actor.customerGroupIds.length === 0) return true
    if (!customerGroupId) return true
    return actor.customerGroupIds.includes(customerGroupId)
  }

  async getRulesConfig(): Promise<PactaRulesConfig> {
    const rows = (
      await this.pool.query<QueryResultRow & { key: string; value_json: unknown }>(
        `SELECT key, value_json FROM pacta.app_settings WHERE key IN ('warehouse_aliases', 'contract_required_products')`,
      )
    ).rows

    let warehouseAliases = DEFAULT_WAREHOUSE_ALIASES
    let contractRequiredProductIds: string[] = []

    for (const row of rows) {
      if (row.key === 'warehouse_aliases' && Array.isArray(row.value_json)) {
        warehouseAliases = row.value_json.filter(
          (item): item is PactaWarehouseAliasRule =>
            Boolean(item && typeof item === 'object' && typeof (item as PactaWarehouseAliasRule).alias === 'string'),
        )
      }
      if (row.key === 'contract_required_products' && Array.isArray(row.value_json)) {
        contractRequiredProductIds = row.value_json.filter((id): id is string => typeof id === 'string')
      }
    }

    return { warehouseAliases, contractRequiredProductIds }
  }

  async updateRulesConfig(actor: PactaActor, input: Partial<PactaRulesConfig>): Promise<PactaRulesConfig> {
    const current = await this.getRulesConfig()
    const nextAliases = Array.isArray(input.warehouseAliases)
      ? input.warehouseAliases
          .map((item) => ({
            id: item.id?.trim() || randomUUID(),
            alias: item.alias.trim(),
            warehouseId: item.warehouseId?.trim() || null,
            warehouseKind: (['xsy_port_warehouse', 'supplier_factory', 'external_other'].includes(item.warehouseKind)
              ? item.warehouseKind
              : 'external_other') as PactaShipFromWarehouseKind,
          }))
          .filter((item) => item.alias.length > 0)
      : current.warehouseAliases
    const nextRequired = Array.isArray(input.contractRequiredProductIds)
      ? [...new Set(input.contractRequiredProductIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))]
      : current.contractRequiredProductIds

    await this.withTransaction(async (client) => {
      await client.query(
        `INSERT INTO pacta.app_settings (key, value_json, updated_by_auth_user_id, updated_at)
         VALUES ('warehouse_aliases', $1::jsonb, $2, now())
         ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by_auth_user_id = EXCLUDED.updated_by_auth_user_id, updated_at = now()`,
        [JSON.stringify(nextAliases), actor.authUserId],
      )
      await client.query(
        `INSERT INTO pacta.app_settings (key, value_json, updated_by_auth_user_id, updated_at)
         VALUES ('contract_required_products', $1::jsonb, $2, now())
         ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by_auth_user_id = EXCLUDED.updated_by_auth_user_id, updated_at = now()`,
        [JSON.stringify(nextRequired), actor.authUserId],
      )
      await this.writeAudit(client, actor.authUserId, 'update_rules', 'app_settings', 'pacta_rules', {
        aliasCount: nextAliases.length,
        contractRequiredCount: nextRequired.length,
      })
    })

    return { warehouseAliases: nextAliases, contractRequiredProductIds: nextRequired }
  }

  async loadCatalog(actor: PactaActor): Promise<PactaCatalog> {
    const [recordsRes, rules] = await Promise.all([
      this.pool.query<
        QueryResultRow & {
          id: string
          kind: string
          code: string | null
          availability: string | null
          fields: Record<string, unknown> | null
        }
      >(
        `SELECT id, kind, code, availability, fields
         FROM folio.records
         WHERE kind IN ('groups', 'entities', 'products', 'locations')
         ORDER BY code ASC NULLS LAST, id ASC`,
      ),
      this.getRulesConfig(),
    ])

    const requiredSet = new Set(rules.contractRequiredProductIds)
    const groups: PactaCatalogGroup[] = []
    const entities: PactaCatalogEntity[] = []
    const products: PactaCatalogProduct[] = []
    const locations: PactaCatalogLocation[] = []

    for (const row of recordsRes.rows) {
      const fields = row.fields ?? {}
      if (!isFolioRecordActive({ availability: row.availability ?? 'available', fields })) continue

      if (row.kind === 'groups') {
        const name = folioGroupName(fields) || row.code || row.id
        if (this.canAccessCustomerGroup(actor, row.id)) {
          groups.push({ id: row.id, code: row.code, name })
        }
      } else if (row.kind === 'entities') {
        const name = folioEntityName(fields) || row.code || row.id
        const shortName = folioEntityShortName(fields) || name
        const roles = folioEntityRoles(fields)
        const supplierSubtypes = folioEntitySupplierSubtypes(fields)
        const usage: string[] = []
        if (roles.includes('我方')) usage.push('我方主体')
        if (roles.includes('客户') || roles.includes('供应商')) usage.push('往来主体')
        const groupIds = folioStringArray(fields['所属集团'])
        entities.push({ id: row.id, code: row.code, name, shortName, usage, roles, supplierSubtypes, groupIds })
      } else if (row.kind === 'products') {
        const officialName = folioProductShortOrFullName(fields) || folioProductName(fields) || row.code || row.id
        const aliasName = folioText(fields['别名']) || folioText(fields['简称']) || officialName
        const specification = extractFolioProductSpecification(fields)
        const packageUnit = extractProductPackageUnitFromFields(fields) || '箱'
        const unitWeightKg = extractProductUnitWeightKgFromFields(fields)
        products.push({
          id: row.id,
          code: row.code,
          officialName,
          aliasName,
          specification,
          packageUnit,
          unitWeightKg,
          requiresContract: requiredSet.has(row.id),
        })
      } else if (row.kind === 'locations') {
        const name = folioLocationName(fields) || row.code || row.id
        const region = folioText(fields['所在地区']) || folioText(fields['目的地']) || folioText(fields['城市'])
        const address = folioText(fields['详细地址']) || folioText(fields['地址'])
        const locationKind = classifyWarehouseKind(name, fields, rules.warehouseAliases)
        const entityIds = folioStringArray(fields['所属主体']).concat(folioStringArray(fields['关联主体']))
        const groupIds = folioStringArray(fields['所属集团'])
        locations.push({
          id: row.id,
          code: row.code,
          name,
          region,
          address,
          locationKind,
          entityIds: [...new Set(entityIds)],
          groupIds: [...new Set(groupIds)],
          receiverName: folioText(fields['收货人']) || folioText(fields['联系人']),
          receiverPhone: folioText(fields['收货电话']) || folioText(fields['联系电话']),
          receiverAddress: address,
        })
      }
    }

    const serviceCompanies = entities.filter((e) =>
      isFolioOwnEntity({ kind: 'entities', fields: { 角色: e.roles, 主体用途: e.usage } }),
    )
    const customers = entities.filter((e) => {
      const isCustomer = isFolioCustomerEntity({ kind: 'entities', fields: { 角色: e.roles, 主体用途: e.usage } })
      if (!isCustomer) return false
      if (e.groupIds.length === 0) return true
      return e.groupIds.some((gid) => this.canAccessCustomerGroup(actor, gid))
    })
    const upstreamCompanies = entities.filter((e) =>
      isFolioGoodsSupplierEntity({
        kind: 'entities',
        fields: { 角色: e.roles, 供应商细分: e.supplierSubtypes },
      }),
    )

    const shipFromWarehouses = locations.filter(
      (l) => l.locationKind === 'xsy_port_warehouse' || l.locationKind === 'supplier_factory',
    )
    const receivingWarehouses = locations.filter((l) => l.locationKind !== 'xsy_port_warehouse')

    return {
      groups,
      entities,
      serviceCompanies: serviceCompanies.length ? serviceCompanies : entities,
      customers: customers.length ? customers : entities,
      upstreamCompanies: upstreamCompanies.length ? upstreamCompanies : entities,
      products,
      locations,
      shipFromWarehouses: shipFromWarehouses.length ? shipFromWarehouses : locations,
      receivingWarehouses: receivingWarehouses.length ? receivingWarehouses : locations,
    }
  }

  async resolveWarehouseKind(
    warehouseId: string | null | undefined,
    rawName: string | null | undefined,
    explicitKind?: PactaShipFromWarehouseKind,
  ): Promise<PactaShipFromWarehouseKind> {
    if (explicitKind && ['xsy_port_warehouse', 'supplier_factory', 'external_other'].includes(explicitKind)) {
      return explicitKind
    }
    const rules = await this.getRulesConfig()
    if (warehouseId) {
      const byIdRule = rules.warehouseAliases.find((r) => r.warehouseId === warehouseId)
      if (byIdRule) return byIdRule.warehouseKind
      const rec = (
        await this.pool.query<QueryResultRow & { fields: Record<string, unknown> | null }>(
          `SELECT fields FROM folio.records WHERE id = $1`,
          [warehouseId],
        )
      ).rows[0]
      if (rec?.fields) {
        return classifyWarehouseKind(folioLocationName(rec.fields), rec.fields, rules.warehouseAliases)
      }
    }
    if (rawName?.trim()) {
      return classifyWarehouseKind(rawName, {}, rules.warehouseAliases)
    }
    return 'external_other'
  }

  private async loadContractDealMap(
    folioContractIds: string[],
  ): Promise<Map<string, { dealId: string; dealCode: string; dealName: string }>> {
    const result = new Map<string, { dealId: string; dealCode: string; dealName: string }>()
    if (!folioContractIds.length) return result
    try {
      const res = await this.pool.query<
        QueryResultRow & {
          folio_contract_id: string
          deal_id: string
          deal_code: string
          deal_name: string | null
        }
      >(
        `SELECT lc.folio_contract_id, td.id AS deal_id, td.code AS deal_code, td.name AS deal_name
         FROM legal_contracts lc
         INNER JOIN trade_deals td ON td.id = lc.deal_id
         WHERE lc.folio_contract_id = ANY($1::text[])
           AND lc.deal_id IS NOT NULL`,
        [folioContractIds],
      )
      for (const row of res.rows) {
        if (!row.folio_contract_id || !row.deal_id) continue
        result.set(row.folio_contract_id, {
          dealId: row.deal_id,
          dealCode: row.deal_code,
          dealName: row.deal_name || row.deal_code,
        })
      }
    } catch {
      // Shared trade_deals / legal_contracts tables may not exist in isolated unit-test fixtures
    }
    return result
  }

  async listContracts(
    actor: PactaActor,
    filters: {
      contractKind?: 'all' | 'sale' | 'purchase'
      status?: FolioContractStatus
      query?: string
    } = {},
  ): Promise<PactaContractSummaryView[]> {
    const contractKinds: FolioContractKind[] =
      filters.contractKind === 'sale'
        ? ['sale']
        : filters.contractKind === 'purchase'
          ? ['purchase']
          : ['sale', 'purchase']

    const [summaries, priceFreeContracts, catalog] = await Promise.all([
      listContractFulfillmentSummaries(this.pool, {
        status: filters.status ?? 'active',
        contractKinds,
        query: filters.query,
      }),
      listPriceFreeFolioContracts(this.pool, {
        status: filters.status ?? 'active',
        contractKinds,
        query: filters.query,
      }),
      this.loadCatalog(actor),
    ])

    const visibleSummaries = summaries.filter((item) => this.canAccessCustomerGroup(actor, item.customerGroupId))
    const [dealByContractId, creatorNameById] = await Promise.all([
      this.loadContractDealMap(visibleSummaries.map((item) => item.contractId)),
      this.resolveCreatorDisplayNames(
        visibleSummaries.flatMap((item) => item.orders.map((order) => order.createdByAuthUserId)),
      ),
    ])

    const contractById = new Map(priceFreeContracts.map((c) => [c.id, c]))
    const groupById = new Map(catalog.groups.map((g) => [g.id, g.name]))
    const entityById = new Map(catalog.entities.map((e) => [e.id, e.shortName || e.name]))

    return visibleSummaries
      .map((item) => {
        const meta = contractById.get(item.contractId)
        const ownEntityIds = meta?.ownEntityIds ?? []
        const counterpartyEntityIds = meta?.counterpartyEntityIds ?? []
        const deal = dealByContractId.get(item.contractId) ?? null
        return {
          ...item,
          orders: item.orders.map((order) => ({
            ...order,
            createdByDisplayName: order.createdByAuthUserId
              ? (creatorNameById.get(order.createdByAuthUserId) ?? order.createdByDisplayName ?? null)
              : null,
          })),
          customerGroupName: item.customerGroupId ? (groupById.get(item.customerGroupId) ?? null) : null,
          ownEntityIds,
          ownEntityNames: ownEntityIds.map((id) => entityById.get(id) ?? id),
          counterpartyEntityIds,
          counterpartyEntityNames: counterpartyEntityIds.map((id) => entityById.get(id) ?? id),
          parentContractId: meta?.parentContractId ?? null,
          addendumMode: meta?.addendumMode ?? null,
          dealId: deal?.dealId ?? null,
          dealCode: deal?.dealCode ?? null,
          dealName: deal?.dealName ?? null,
          version: meta?.version,
          deletedAt: meta?.deletedAt ?? null,
          deletedByDisplayName: meta?.deletedByDisplayName ?? null,
          purgeAt: meta?.purgeAt ?? null,
        }
      })
      .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || b.code.localeCompare(a.code))
  }

  async getContractDetail(actor: PactaActor, contractId: string): Promise<PactaContractSummaryView> {
    const progress = await getContractFulfillmentProgress(this.pool, contractId, { includeDeleted: true })
    if (!progress) throw new HttpError(404, '合同不存在')
    if (!this.canAccessCustomerGroup(actor, progress.customerGroupId)) {
      throw new HttpError(403, '无权访问该客户集团的合同')
    }
    const [contracts, catalog, dealByContractId, creatorNameById] = await Promise.all([
      listPriceFreeFolioContracts(this.pool, { id: contractId, includeDeleted: true }),
      this.loadCatalog(actor),
      this.loadContractDealMap([contractId]),
      this.resolveCreatorDisplayNames(progress.orders.map((order) => order.createdByAuthUserId)),
    ])
    const meta = contracts[0]
    const deal = dealByContractId.get(contractId) ?? null
    const groupById = new Map(catalog.groups.map((g) => [g.id, g.name]))
    const entityById = new Map(catalog.entities.map((e) => [e.id, e.shortName || e.name]))
    return {
      ...progress,
      orders: progress.orders.map((order) => ({
        ...order,
        createdByDisplayName: order.createdByAuthUserId
          ? (creatorNameById.get(order.createdByAuthUserId) ?? order.createdByDisplayName ?? null)
          : null,
      })),
      customerGroupName: progress.customerGroupId ? (groupById.get(progress.customerGroupId) ?? null) : null,
      ownEntityIds: meta?.ownEntityIds ?? [],
      ownEntityNames: (meta?.ownEntityIds ?? []).map((id) => entityById.get(id) ?? id),
      counterpartyEntityIds: meta?.counterpartyEntityIds ?? [],
      counterpartyEntityNames: (meta?.counterpartyEntityIds ?? []).map((id) => entityById.get(id) ?? id),
      parentContractId: meta?.parentContractId ?? null,
      addendumMode: meta?.addendumMode ?? null,
      dealId: deal?.dealId ?? null,
      dealCode: deal?.dealCode ?? null,
      dealName: deal?.dealName ?? null,
      version: meta?.version,
      deletedAt: meta?.deletedAt ?? null,
      deletedByDisplayName: meta?.deletedByDisplayName ?? null,
      purgeAt: meta?.purgeAt ?? null,
    }
  }

  async previewSplit(
    actor: PactaActor,
    input: { primaryContractId: string; productId: string; requestedBoxQty: number; unitWeightKg?: number | null },
  ): Promise<CrossContractSplitPreview> {
    const contracts = await listPriceFreeFolioContracts(this.pool, { id: input.primaryContractId })
    const primary = contracts[0]
    if (!primary) throw new HttpError(404, '合同不存在')
    if (!this.canAccessCustomerGroup(actor, primary.customerGroupId)) {
      throw new HttpError(403, '无权访问该合同')
    }
    return previewCrossContractSplit(this.pool, input)
  }

  async createOrder(
    actor: PactaActor,
    input: CreatePactaOrderBatchInput & {
      quickDispatch?: Omit<AssignPactaDispatchInput, 'actorAuthUserId' | 'vehicles'> & {
        vehicles: Array<
          AssignPactaDispatchInput['vehicles'][number] & {
            lineIndexes?: number[]
          }
        >
      }
    },
  ): Promise<{
    dispatchBatchId: string
    batchCode: string
    lineIds: string[]
    allocationIds: string[]
    batch: PactaDispatchBatchView
  }> {
    if (!this.canAccessCustomerGroup(actor, input.customerGroupId)) {
      throw new HttpError(403, '无权为该客户集团录入订单')
    }
    if (!Array.isArray(input.lines) || input.lines.length === 0) {
      throw new HttpError(400, '订单至少需要一条产品明细')
    }
    const effectiveBusinessType = input.businessType ?? 'normal_trade'
    const hasPurchaseContract = input.lines.some((line) =>
      (line.allocations ?? []).some(
        (alloc) => alloc.contractDirection === 'purchase' && Boolean(alloc.folioContractId),
      ),
    )
    if (effectiveBusinessType !== 'sample' && (input.sourceKind ?? 'pacta_native') !== 'formdesk_sync' && !hasPurchaseContract) {
      throw new HttpError(400, '发运/制单必须绑定上游采购合同')
    }
    const shipFromKind = await this.resolveWarehouseKind(
      input.shipFromWarehouseId,
      input.shipFromWarehouseRaw,
      input.shipFromWarehouseKind,
    )

    const created = await this.withTransaction(async (client) => {
      const orderRes = await createPactaOrderBatch(client, {
        ...input,
        shipFromWarehouseKind: shipFromKind,
        actorAuthUserId: actor.authUserId,
      })

      if (input.quickDispatch && input.quickDispatch.vehicles.length > 0) {
        const mappedVehicles = input.quickDispatch.vehicles.map((vehicle, vIdx) => {
          const { lineIndexes, ...rest } = vehicle
          const lineUpdates =
            rest.lineUpdates.length > 0
              ? rest.lineUpdates
              : Array.isArray(lineIndexes) && lineIndexes.length > 0
                ? lineIndexes
                    .map((idx) => orderRes.lineIds[idx])
                    .filter((id): id is string => Boolean(id))
                    .map((lineId) => ({ fulfillmentLineId: lineId }))
                : vIdx === 0
                  ? orderRes.lineIds.map((lineId) => ({ fulfillmentLineId: lineId }))
                  : []
          return { ...rest, lineUpdates }
        })
        await assignPactaDispatchAndPickup(client, orderRes.dispatchBatchId, {
          ...input.quickDispatch,
          shipFromWarehouseId: input.quickDispatch.shipFromWarehouseId ?? input.shipFromWarehouseId,
          shipFromWarehouseKind:
            input.quickDispatch.shipFromWarehouseKind ?? shipFromKind,
          shipFromWarehouseRaw: input.quickDispatch.shipFromWarehouseRaw ?? input.shipFromWarehouseRaw,
          actorAuthUserId: actor.authUserId,
          vehicles: mappedVehicles,
        })
      }

      await this.writeAudit(client, actor.authUserId, 'create_order', 'dispatch_batch', orderRes.dispatchBatchId, {
        batchCode: orderRes.batchCode,
        lineCount: orderRes.lineIds.length,
        quickDispatched: Boolean(input.quickDispatch?.vehicles.length),
      })
      return orderRes
    })

    const batch = await this.getDispatchBatch(actor, created.dispatchBatchId)
    return { ...created, batch }
  }

  async createOrdersBatch(
    actor: PactaActor,
    inputs: CreatePactaOrderBatchInput[],
  ): Promise<{
    createdCount: number
    pendingAttributionCount: number
    items: Array<{
      dispatchBatchId: string
      batchCode: string
      lineIds: string[]
      allocationIds: string[]
      attributionStatus: PactaAttributionStatus
    }>
  }> {
    if (!Array.isArray(inputs) || inputs.length === 0) {
      throw new HttpError(400, '批量录单至少需要一条订单记录')
    }
    if (inputs.length > 200) {
      throw new HttpError(400, '单次批量录单最多支持 200 笔订单，请分批提交')
    }

    const referencedContractIds = new Set<string>()
    for (const item of inputs) {
      if (!item || !Array.isArray(item.lines)) continue
      for (const line of item.lines) {
        for (const alloc of line.allocations ?? []) {
          if (alloc.folioContractId) referencedContractIds.add(alloc.folioContractId)
        }
      }
    }

    const contractById = new Map<string, Awaited<ReturnType<typeof listPriceFreeFolioContracts>>[number]>()
    if (referencedContractIds.size > 0) {
      const contracts = await listPriceFreeFolioContracts(this.pool, { status: 'active' })
      for (const contract of contracts) {
        if (referencedContractIds.has(contract.id)) {
          contractById.set(contract.id, contract)
        }
      }
    }

    const prepared: Array<{
      index: number
      input: CreatePactaOrderBatchInput
      customerGroupId: string | null
      shipFromWarehouseKind: PactaShipFromWarehouseKind
      attributionStatus: PactaAttributionStatus
      attributionReason: string | null
    }> = []

    for (const [idx, item] of inputs.entries()) {
      const rowNo = idx + 1
      if (!item || !Array.isArray(item.lines) || item.lines.length === 0) {
        throw new HttpError(400, `第 ${rowNo} 行：订单至少需要一条产品明细`)
      }
      if (!this.canAccessCustomerGroup(actor, item.customerGroupId)) {
        throw new HttpError(403, `第 ${rowNo} 行：无权为该客户集团录入订单`)
      }

      let resolvedCustomerGroupId = item.customerGroupId ?? null

      for (const line of item.lines) {
        if (!line.productId || !line.productId.trim()) {
          throw new HttpError(400, `第 ${rowNo} 行：请选择产品`)
        }
        if (!Number.isInteger(line.orderedBoxQty) || line.orderedBoxQty <= 0) {
          throw new HttpError(400, `第 ${rowNo} 行：订单箱数必须是正整数`)
        }
        for (const alloc of line.allocations ?? []) {
          const contract = contractById.get(alloc.folioContractId)
          if (!contract) {
            throw new HttpError(400, `第 ${rowNo} 行：引用的合同不存在或已归档`)
          }
          if (!this.canAccessCustomerGroup(actor, contract.customerGroupId)) {
            throw new HttpError(403, `第 ${rowNo} 行：无权归属到其他客户集团的合同`)
          }
          const expectedKind = alloc.contractDirection === 'purchase' ? 'purchase' : 'sale'
          if (contract.contractKind !== expectedKind) {
            throw new HttpError(400, `第 ${rowNo} 行：合同方向与所选合同类型不匹配`)
          }
          if (
            resolvedCustomerGroupId &&
            contract.customerGroupId &&
            resolvedCustomerGroupId !== contract.customerGroupId
          ) {
            throw new HttpError(400, `第 ${rowNo} 行：订单客户集团与所选合同所属集团不一致`)
          }
          if (!resolvedCustomerGroupId && contract.customerGroupId) {
            resolvedCustomerGroupId = contract.customerGroupId
          }
        }
      }

      if (!this.canAccessCustomerGroup(actor, resolvedCustomerGroupId)) {
        throw new HttpError(403, `第 ${rowNo} 行：无权为该客户集团录入订单`)
      }

      const shipFromWarehouseKind = await this.resolveWarehouseKind(
        item.shipFromWarehouseId,
        item.shipFromWarehouseRaw,
        item.shipFromWarehouseKind,
      )
      const hasPurchaseAllocation = item.lines.some((line) =>
        (line.allocations ?? []).some(
          (alloc) => alloc.contractDirection === 'purchase' && Boolean(alloc.folioContractId),
        ),
      )
      const effectiveBusinessType = item.businessType ?? 'normal_trade'
      if (effectiveBusinessType !== 'sample' && !hasPurchaseAllocation) {
        throw new HttpError(400, `第 ${rowNo} 行：批量录单必须绑定上游采购合同`)
      }
      if (
        effectiveBusinessType === 'normal_trade' &&
        shipFromWarehouseKind === 'xsy_port_warehouse' &&
        !resolvedCustomerGroupId
      ) {
        throw new HttpError(400, `第 ${rowNo} 行：自有大仓发货订单须确定客户集团，以便同步 Stoka 预测`)
      }

      const attributionStatus: PactaAttributionStatus = item.attributionStatus ?? 'matched'
      const attributionReason = item.attributionReason ?? null

      prepared.push({
        index: idx,
        input: item,
        customerGroupId: resolvedCustomerGroupId,
        shipFromWarehouseKind,
        attributionStatus,
        attributionReason,
      })
    }

    const items = await this.withTransaction(async (client) => {
      const createdItems: Array<{
        dispatchBatchId: string
        batchCode: string
        lineIds: string[]
        allocationIds: string[]
        attributionStatus: PactaAttributionStatus
      }> = []

      for (const entry of prepared) {
        const orderRes = await createPactaOrderBatch(client, {
          ...entry.input,
          customerGroupId: entry.customerGroupId,
          attributionStatus: entry.attributionStatus,
          attributionReason: entry.attributionReason,
          shipFromWarehouseKind: entry.shipFromWarehouseKind,
          actorAuthUserId: actor.authUserId,
        })
        createdItems.push({
          ...orderRes,
          attributionStatus: entry.attributionStatus,
        })
      }

      await this.writeAudit(client, actor.authUserId, 'batch_create_orders', 'dispatch_batch', createdItems[0]!.dispatchBatchId, {
        count: createdItems.length,
        batchCodes: createdItems.map((i) => i.batchCode),
        pendingAttributionCount: createdItems.filter((i) => i.attributionStatus === 'pending_attribution').length,
      })

      return createdItems
    })

    return {
      createdCount: items.length,
      pendingAttributionCount: items.filter((i) => i.attributionStatus === 'pending_attribution').length,
      items,
    }
  }

  async updatePendingOrder(
    actor: PactaActor,
    batchId: string,
    input: CreatePactaOrderBatchInput & {
      fillDate?: string | null
      pickupDate?: string | null
      shippingDate?: string | null
      mergeBatchIds?: string[]
      quickDispatch?: Omit<AssignPactaDispatchInput, 'actorAuthUserId' | 'vehicles'> & {
        vehicles: Array<
          AssignPactaDispatchInput['vehicles'][number] & {
            lineIndexes?: number[]
          }
        >
      }
    },
  ): Promise<{
    dispatchBatchId: string
    batchCode: string
    lineIds: string[]
    allocationIds: string[]
    batch: PactaDispatchBatchView
  }> {
    const existing = await this.getDispatchBatch(actor, batchId)
    if (existing.fulfillmentStatus === 'cancelled') {
      throw new HttpError(409, '已作废的批次不能修改')
    }
    if (existing.lines.some((line) => line.receiptStatus !== 'pending_receipt')) {
      throw new HttpError(409, '已有实收记录的批次不能覆盖修改，请新建单据')
    }
    if (!this.canAccessCustomerGroup(actor, input.customerGroupId)) {
      throw new HttpError(403, '无权修改该客户集团的订单')
    }
    if (!Array.isArray(input.lines) || input.lines.length === 0) {
      throw new HttpError(400, '订单至少需要一条产品明细')
    }
    const effectiveBusinessType = input.businessType ?? existing.businessType ?? 'normal_trade'
    const hasPurchaseContract = input.lines.some((line) =>
      (line.allocations ?? []).some(
        (alloc) => alloc.contractDirection === 'purchase' && Boolean(alloc.folioContractId),
      ),
    )
    if (effectiveBusinessType !== 'sample' && existing.sourceKind !== 'formdesk_sync' && !hasPurchaseContract) {
      throw new HttpError(400, '发运/制单必须绑定上游采购合同')
    }

    const shipFromKind = await this.resolveWarehouseKind(
      input.shipFromWarehouseId,
      input.shipFromWarehouseRaw,
      input.shipFromWarehouseKind,
    )

    const updated = await this.withTransaction(async (client) => {
      await client.query(
        `UPDATE pacta.dispatch_batches
         SET business_type = $2,
             attribution_status = $3,
             attribution_reason = $4,
             customer_group_id = $5,
             customer_entity_id = $6,
             receiving_company_name = $7,
             upstream_entity_id = $8,
             pickup_service_entity_id = $9,
             delivery_service_entity_id = $10,
             ship_from_warehouse_id = $11,
             ship_from_warehouse_kind = $12,
             ship_from_warehouse_raw = $13,
             ship_to_location_id = $14,
             ship_to_warehouse_raw = $15,
             destination_city = $16,
             receiver_name = $17,
             receiver_phone = $18,
             receiver_address = $19,
             customer_receiving_time = $20,
             order_date = COALESCE($21, order_date),
             fill_date = COALESCE($22, fill_date),
             pickup_date = COALESCE($23, pickup_date),
             shipping_date = COALESCE($24, shipping_date),
             arrival_date = $25,
             raw_upstream_contract_number = $26,
             raw_downstream_contract_number = $27,
             notes = $28,
             updated_by_auth_user_id = $29,
             updated_at = now()
         WHERE id = $1`,
        [
          batchId,
          input.businessType ?? existing.businessType ?? 'normal_trade',
          input.attributionStatus ?? 'matched',
          input.attributionReason ?? null,
          input.customerGroupId ?? null,
          input.customerEntityId ?? null,
          input.receivingCompanyName ?? null,
          input.upstreamEntityId ?? null,
          input.pickupServiceEntityId ?? null,
          input.deliveryServiceEntityId ?? null,
          input.shipFromWarehouseId ?? null,
          shipFromKind,
          input.shipFromWarehouseRaw ?? null,
          input.shipToLocationId ?? null,
          input.shipToWarehouseRaw ?? null,
          input.destinationCity ?? null,
          input.receiverName ?? null,
          input.receiverPhone ?? null,
          input.receiverAddress ?? null,
          input.customerReceivingTime ?? null,
          input.orderDate ?? null,
          input.fillDate ?? null,
          input.pickupDate ?? null,
          input.shippingDate ?? null,
          input.arrivalDate ?? null,
          input.rawUpstreamContractNumber ?? null,
          input.rawDownstreamContractNumber ?? null,
          input.notes ?? null,
          actor.authUserId,
        ],
      )

      // Detach existing document refs to vehicle groups before replacing un-received lines/vehicles
      await client.query(
        `UPDATE pacta.dispatch_documents SET vehicle_group_id = NULL WHERE dispatch_batch_id = $1`,
        [batchId],
      )
      await client.query(
        `DELETE FROM pacta.contract_allocations
         WHERE fulfillment_line_id IN (SELECT id FROM pacta.fulfillment_lines WHERE dispatch_batch_id = $1)`,
        [batchId],
      )
      await client.query(`DELETE FROM pacta.fulfillment_lines WHERE dispatch_batch_id = $1`, [batchId])
      await client.query(`DELETE FROM pacta.vehicle_groups WHERE dispatch_batch_id = $1`, [batchId])

      // Enforce executable contract guard before writing allocations
      const editContractIds = input.lines.flatMap((line) => (line.allocations ?? []).map((a) => a.folioContractId))
      try {
        await assertExecutableContractsByIds(client, editContractIds)
      } catch (err) {
        if (err instanceof FolioContractError) throw new HttpError(err.status, err.message)
        throw err
      }

      const lineIds: string[] = []
      const allocationIds: string[] = []
      for (const [idx, line] of input.lines.entries()) {
        if (!Number.isInteger(line.orderedBoxQty) || line.orderedBoxQty <= 0) {
          throw new HttpError(400, '订单箱数必须是正整数')
        }
        const lineId = randomUUID()
        const unitWeightKg = line.unitWeightKg ?? null
        const orderedQtyTon = boxesToTon(line.orderedBoxQty, unitWeightKg)
        await client.query(
          `INSERT INTO pacta.fulfillment_lines (
            id, dispatch_batch_id, vehicle_group_id, line_no, product_id, package_unit, unit_weight_kg,
            ordered_box_qty, ordered_qty_ton, pickup_box_qty, pickup_qty_ton, pickup_status,
            received_box_qty, received_qty_ton, receipt_status, batch_text, pickup_notes, delivery_notes
          ) VALUES ($1,$2,NULL,$3,$4,$5,$6,$7,$8,NULL,NULL,'pending_pickup',NULL,NULL,'pending_receipt',$9,$10,$11)`,
          [
            lineId,
            batchId,
            idx + 1,
            line.productId,
            line.packageUnit?.trim() || '箱',
            unitWeightKg,
            line.orderedBoxQty,
            orderedQtyTon,
            line.batchText ?? null,
            line.pickupNotes ?? null,
            line.deliveryNotes ?? null,
          ],
        )
        lineIds.push(lineId)

        for (const [allocIdx, alloc] of (line.allocations ?? []).entries()) {
          const allocId = randomUUID()
          const allocTon = boxesToTon(alloc.allocatedOrderedBoxQty, unitWeightKg)
          await client.query(
            `INSERT INTO pacta.contract_allocations (
              id, fulfillment_line_id, contract_direction, folio_contract_id, product_id,
              allocation_mode, split_sequence, allocated_ordered_box_qty, allocated_ordered_qty_ton,
              allocated_pickup_box_qty, allocated_pickup_qty_ton, allocated_received_box_qty, allocated_received_qty_ton,
              variance_disposition, allocation_status,
              folio_contract_product_id, input_mode, input_ratio_percent,
              fulfillment_role, cost_source_mode, explicit_fx_rate, paired_allocation_id, target_warehouse_folio_id
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL,NULL,NULL,NULL,'keep_open',$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
            [
              allocId,
              lineId,
              alloc.contractDirection,
              alloc.folioContractId,
              line.productId,
              alloc.allocationMode ?? 'single',
              alloc.splitSequence ?? allocIdx,
              alloc.allocatedOrderedBoxQty,
              allocTon,
              alloc.allocationStatus ?? 'confirmed',
              alloc.folioContractProductId ?? null,
              alloc.inputMode ?? 'quantity',
              alloc.inputRatioPercent ?? null,
              alloc.fulfillmentRole ?? 'direct_fulfillment',
              alloc.costSourceMode ?? 'contract_tier',
              alloc.explicitFxRate ?? null,
              alloc.pairedAllocationId ?? null,
              alloc.targetWarehouseFolioId ?? null,
            ],
          )
          allocationIds.push(allocId)
        }
      }

      // Cancel any merged carpool source batches whose lines were incorporated into this batch
      const extraBatchIds = [...new Set((input.mergeBatchIds ?? []).filter((id) => id && id !== batchId))]
      for (const extraId of extraBatchIds) {
        await client.query(
          `UPDATE pacta.dispatch_batches
           SET fulfillment_status = 'cancelled',
               attribution_status = 'cancelled',
               notes = COALESCE(notes || E'\n', '') || '已拼车并入批次 ' || $2,
               updated_by_auth_user_id = $3,
               updated_at = now()
           WHERE id = $1 AND fulfillment_status IN ('draft', 'ordered')`,
          [extraId, existing.code, actor.authUserId],
        )
        await client.query(
          `UPDATE pacta.fulfillment_lines SET pickup_status = 'cancelled', updated_at = now() WHERE dispatch_batch_id = $1`,
          [extraId],
        )
        await client.query(
          `UPDATE pacta.contract_allocations
           SET allocation_status = 'cancelled', updated_at = now()
           WHERE fulfillment_line_id IN (SELECT id FROM pacta.fulfillment_lines WHERE dispatch_batch_id = $1)`,
          [extraId],
        )
      }

      if (input.quickDispatch && input.quickDispatch.vehicles.length > 0) {
        const mappedVehicles = input.quickDispatch.vehicles.map((vehicle, vIdx) => {
          const { lineIndexes, ...rest } = vehicle
          const lineUpdates =
            rest.lineUpdates.length > 0
              ? rest.lineUpdates
              : Array.isArray(lineIndexes) && lineIndexes.length > 0
                ? lineIndexes
                    .map((idx) => lineIds[idx])
                    .filter((id): id is string => Boolean(id))
                    .map((lineId) => ({ fulfillmentLineId: lineId }))
                : vIdx === 0
                  ? lineIds.map((lineId) => ({ fulfillmentLineId: lineId }))
                  : []
          return { ...rest, lineUpdates }
        })
        await assignPactaDispatchAndPickup(client, batchId, {
          ...input.quickDispatch,
          shipFromWarehouseId: input.quickDispatch.shipFromWarehouseId ?? input.shipFromWarehouseId,
          shipFromWarehouseKind: input.quickDispatch.shipFromWarehouseKind ?? shipFromKind,
          shipFromWarehouseRaw: input.quickDispatch.shipFromWarehouseRaw ?? input.shipFromWarehouseRaw,
          actorAuthUserId: actor.authUserId,
          vehicles: mappedVehicles,
        })
      } else {
        await client.query(
          `UPDATE pacta.dispatch_batches SET fulfillment_status = 'ordered', updated_at = now() WHERE id = $1`,
          [batchId],
        )
      }

      await this.writeAudit(client, actor.authUserId, 'update_order', 'dispatch_batch', batchId, {
        batchCode: existing.code,
        lineCount: lineIds.length,
        quickDispatched: Boolean(input.quickDispatch?.vehicles.length),
        mergedBatchCount: extraBatchIds.length,
      })

      return { dispatchBatchId: batchId, batchCode: existing.code, lineIds, allocationIds }
    })

    const batch = await this.getDispatchBatch(actor, batchId)
    return { ...updated, batch }
  }

  async cancelBatch(actor: PactaActor, batchId: string, reason?: string): Promise<PactaDispatchBatchView> {
    const existing = await this.getDispatchBatch(actor, batchId)
    if (existing.fulfillmentStatus === 'cancelled') return existing

    await this.withTransaction(async (client) => {
      await client.query(
        `UPDATE pacta.dispatch_batches
         SET fulfillment_status = 'cancelled',
             attribution_status = 'cancelled',
             notes = CASE WHEN $2::text IS NOT NULL AND $2::text <> '' THEN COALESCE(notes || E'\n', '') || '作废原因：' || $2::text ELSE notes END,
             updated_by_auth_user_id = $3,
             updated_at = now()
         WHERE id = $1`,
        [batchId, reason?.trim() || null, actor.authUserId],
      )
      await client.query(
        `UPDATE pacta.fulfillment_lines SET pickup_status = 'cancelled', updated_at = now() WHERE dispatch_batch_id = $1`,
        [batchId],
      )
      await client.query(
        `UPDATE pacta.contract_allocations
         SET allocation_status = 'cancelled', updated_at = now()
         WHERE fulfillment_line_id IN (SELECT id FROM pacta.fulfillment_lines WHERE dispatch_batch_id = $1)`,
        [batchId],
      )
      await hideRicherDerivedRowsForCancelledBatch(client, batchId)
      await this.writeAudit(client, actor.authUserId, 'cancel_batch', 'dispatch_batch', batchId, {
        batchCode: existing.code,
        reason: reason?.trim() || null,
      })
    })

    return this.getDispatchBatch(actor, batchId)
  }

  private async hydrateDispatchBatches(
    actor: PactaActor,
    batchRows: Array<QueryResultRow & Record<string, unknown>>,
  ): Promise<PactaDispatchBatchView[]> {
    if (!batchRows.length) return []

    const batchIds = batchRows.map((b) => String(b.id))
    const placeholders = batchIds.map((_, i) => `$${i + 1}`).join(', ')

    const [vehiclesRes, linesRes, docsRes, catalog] = await Promise.all([
      this.pool.query<QueryResultRow & Record<string, unknown>>(
        `SELECT * FROM pacta.vehicle_groups WHERE dispatch_batch_id IN (${placeholders}) ORDER BY created_at ASC, code ASC`,
        batchIds,
      ),
      this.pool.query<QueryResultRow & Record<string, unknown>>(
        `SELECT * FROM pacta.fulfillment_lines WHERE dispatch_batch_id IN (${placeholders}) ORDER BY line_no ASC, created_at ASC`,
        batchIds,
      ),
      this.pool.query<QueryResultRow & Record<string, unknown>>(
        `SELECT id, dispatch_batch_id, vehicle_group_id, side, document_revision, export_id, file_name, sha256, exported_by_auth_user_id, exported_at
         FROM pacta.dispatch_documents WHERE dispatch_batch_id IN (${placeholders}) ORDER BY exported_at DESC, document_revision DESC`,
        batchIds,
      ),
      this.loadCatalog(actor),
    ])

    const lineIds = linesRes.rows.map((l) => String(l.id))
    const hasDeletedBatch = batchRows.some((b) => Boolean(b.deleted_at))
    const [allocRows, receiptFilesByLine, creatorNameById] = await Promise.all([
      lineIds.length
        ? this.pool
            .query<QueryResultRow & Record<string, unknown>>(
              `SELECT ca.*,
                      COALESCE(fc.code, ca.contract_code_snapshot, '已清理合同') AS contract_code,
                      COALESCE(fc.title, ca.contract_title_snapshot) AS contract_title
               FROM pacta.contract_allocations ca
               LEFT JOIN folio.contracts fc ON fc.id = ca.folio_contract_id
               WHERE ca.fulfillment_line_id IN (${lineIds.map((_, i) => `$${i + 1}`).join(', ')})
                 ${hasDeletedBatch ? '' : "AND ca.allocation_status <> 'cancelled'"}
               ORDER BY ca.contract_direction ASC, ca.split_sequence ASC, ca.id ASC`,
              lineIds,
            )
            .then((r) => r.rows)
        : Promise.resolve([]),
      loadPactaReceiptFilesByLineIds(this.pool, lineIds),
      this.resolveCreatorDisplayNames(
        batchRows.map((row) => (row.created_by_auth_user_id as string | null) ?? null),
      ),
    ])

    const groupNameById = new Map(catalog.groups.map((g) => [g.id, g.name]))
    const entityNameById = new Map(catalog.entities.map((e) => [e.id, e.shortName || e.name]))
    const productById = new Map(catalog.products.map((p) => [p.id, p]))
    const locationNameById = new Map(catalog.locations.map((l) => [l.id, l.name]))

    const vehiclesByBatch = new Map<string, PactaDispatchVehicleView[]>()
    const vehicleById = new Map<string, PactaDispatchVehicleView>()
    for (const row of vehiclesRes.rows) {
      const view: PactaDispatchVehicleView = {
        id: String(row.id),
        code: String(row.code),
        vehicleKey: (row.vehicle_key as string | null) ?? null,
        vehicleNumber: (row.vehicle_number as string | null) ?? null,
        vehicleType: (row.vehicle_type as string | null) ?? null,
        driverName: (row.driver_name as string | null) ?? null,
        driverPhone: (row.driver_phone as string | null) ?? null,
        driverIdCard: (row.driver_id_card as string | null) ?? null,
        externalSharedTonnage: toNum(row.external_shared_tonnage as string | number | null),
        externalTonnageNote: (row.external_tonnage_note as string | null) ?? null,
      }
      vehicleById.set(view.id, view)
      const list = vehiclesByBatch.get(String(row.dispatch_batch_id)) ?? []
      list.push(view)
      vehiclesByBatch.set(String(row.dispatch_batch_id), list)
    }

    const allocsByLine = new Map<string, PactaDispatchLineAllocationView[]>()
    for (const row of allocRows) {
      const lineId = String(row.fulfillment_line_id)
      const list = allocsByLine.get(lineId) ?? []
      list.push({
        allocationId: String(row.id),
        contractDirection: row.contract_direction as PactaContractDirection,
        folioContractId: (row.folio_contract_id as string | null) ?? null,
        contractCode: String(row.contract_code ?? ''),
        contractTitle: (row.contract_title as string | null) ?? null,
        allocationMode: row.allocation_mode as PactaAllocationMode,
        splitSequence: Number(row.split_sequence),
        allocationStatus: row.allocation_status as PactaAllocationStatus,
        allocatedOrderedBoxQty: Number(row.allocated_ordered_box_qty),
        allocatedOrderedQtyTon: toNum(row.allocated_ordered_qty_ton as string | number | null),
        allocatedPickupBoxQty: row.allocated_pickup_box_qty == null ? null : Number(row.allocated_pickup_box_qty),
        allocatedPickupQtyTon: toNum(row.allocated_pickup_qty_ton as string | number | null),
        allocatedReceivedBoxQty: row.allocated_received_box_qty == null ? null : Number(row.allocated_received_box_qty),
        allocatedReceivedQtyTon: toNum(row.allocated_received_qty_ton as string | number | null),
        varianceDisposition: row.variance_disposition as PactaVarianceDisposition,
      })
      allocsByLine.set(lineId, list)
    }

    const lineFinanceProjById = await loadPactaFinanceStatusProjections(
      this.pool,
      'fulfillment_line',
      linesRes.rows.map((r) => String(r.id)),
    )

    const linesByBatch = new Map<string, PactaDispatchLineView[]>()
    for (const row of linesRes.rows) {
      const batchId = String(row.dispatch_batch_id)
      const productId = String(row.product_id)
      const prod = productById.get(productId)
      const vgId = (row.vehicle_group_id as string | null) ?? null
      const vg = vgId ? vehicleById.get(vgId) : undefined
      const lineId = String(row.id)
      const list = linesByBatch.get(batchId) ?? []
      list.push({
        id: lineId,
        lineNo: Number(row.line_no),
        vehicleGroupId: vgId,
        vehicleCode: vg?.code ?? null,
        vehicleNumber: vg?.vehicleNumber ?? null,
        productId,
        productCode: prod?.code ?? null,
        productName: prod?.officialName ?? productId,
        productSpec: prod?.specification ?? '',
        packageUnit: String(row.package_unit ?? '箱'),
        unitWeightKg: toNum(row.unit_weight_kg as string | number | null),
        orderedBoxQty: Number(row.ordered_box_qty),
        orderedQtyTon: toNum(row.ordered_qty_ton as string | number | null),
        pickupBoxQty: row.pickup_box_qty == null ? null : Number(row.pickup_box_qty),
        pickupQtyTon: toNum(row.pickup_qty_ton as string | number | null),
        pickupStatus: row.pickup_status as PactaPickupStatus,
        receivedBoxQty: row.received_box_qty == null ? null : Number(row.received_box_qty),
        receivedQtyTon: toNum(row.received_qty_ton as string | number | null),
        varianceBoxQty: row.variance_box_qty == null ? null : Number(row.variance_box_qty),
        varianceReason: (row.variance_reason as string | null) ?? null,
        receiptStatus: row.receipt_status as PactaReceiptStatus,
        returnDisposition: ((row.return_disposition as string | null) ?? null) as PactaReturnDisposition | null,
        batchText: (row.batch_text as string | null) ?? null,
        pickupNotes: (row.pickup_notes as string | null) ?? null,
        deliveryNotes: (row.delivery_notes as string | null) ?? null,
        allocations: allocsByLine.get(lineId) ?? [],
        receiptFiles: receiptFilesByLine.get(lineId) ?? [],
        financeStatus: lineFinanceProjById.get(lineId) ?? { receivable: null, payable: null },
      })
      linesByBatch.set(batchId, list)
    }

    const docsByBatch = new Map<string, PactaDispatchDocumentView[]>()
    for (const row of docsRes.rows) {
      const batchId = String(row.dispatch_batch_id)
      const list = docsByBatch.get(batchId) ?? []
      list.push({
        id: String(row.id),
        vehicleGroupId: (row.vehicle_group_id as string | null) ?? null,
        side: row.side as 'pickup' | 'delivery',
        documentRevision: Number(row.document_revision),
        exportId: (row.export_id as string | null) ?? null,
        fileName: String(row.file_name),
        sha256: (row.sha256 as string | null) ?? null,
        exportedByAuthUserId: (row.exported_by_auth_user_id as string | null) ?? null,
        exportedAt: toIso(row.exported_at),
      })
      docsByBatch.set(batchId, list)
    }

    return batchRows
      .filter((row) => this.canAccessCustomerGroup(actor, (row.customer_group_id as string | null) ?? null))
      .map((row): PactaDispatchBatchView => {
        const id = String(row.id)
        const groupId = (row.customer_group_id as string | null) ?? null
        const custEntityId = (row.customer_entity_id as string | null) ?? null
        const upEntityId = (row.upstream_entity_id as string | null) ?? null
        const fromWhId = (row.ship_from_warehouse_id as string | null) ?? null
        const toLocId = (row.ship_to_location_id as string | null) ?? null
        const createdByAuthUserId = (row.created_by_auth_user_id as string | null) ?? null
        return {
          id,
          code: String(row.code),
          sourceKind: row.source_kind as PactaSourceKind,
          sourceExportKey: (row.source_export_key as string | null) ?? null,
          exportRevision: Number(row.export_revision ?? 1),
          businessType: row.business_type as PactaBusinessType,
          attributionStatus: row.attribution_status as PactaAttributionStatus,
          attributionReason: (row.attribution_reason as string | null) ?? null,
          fulfillmentStatus: row.fulfillment_status as PactaFulfillmentStatus,
          revisionAlert: (row.revision_alert as string | null) ?? null,
          customerGroupId: groupId,
          customerGroupName: groupId ? (groupNameById.get(groupId) ?? null) : null,
          customerEntityId: custEntityId,
          customerEntityName: custEntityId ? (entityNameById.get(custEntityId) ?? null) : null,
          receivingCompanyName: (row.receiving_company_name as string | null) ?? null,
          upstreamEntityId: upEntityId,
          upstreamEntityName: upEntityId ? (entityNameById.get(upEntityId) ?? null) : null,
          pickupServiceEntityId: (row.pickup_service_entity_id as string | null) ?? null,
          deliveryServiceEntityId: (row.delivery_service_entity_id as string | null) ?? null,
          shipFromWarehouseId: fromWhId,
          shipFromWarehouseName: (fromWhId ? locationNameById.get(fromWhId) : null) ?? (row.ship_from_warehouse_raw as string | null) ?? null,
          shipFromWarehouseKind: row.ship_from_warehouse_kind as PactaShipFromWarehouseKind,
          shipFromWarehouseRaw: (row.ship_from_warehouse_raw as string | null) ?? null,
          shipToLocationId: toLocId,
          shipToLocationName: (toLocId ? locationNameById.get(toLocId) : null) ?? (row.ship_to_warehouse_raw as string | null) ?? null,
          shipToWarehouseRaw: (row.ship_to_warehouse_raw as string | null) ?? null,
          destinationCity: (row.destination_city as string | null) ?? null,
          receiverName: (row.receiver_name as string | null) ?? null,
          receiverPhone: (row.receiver_phone as string | null) ?? null,
          receiverAddress: (row.receiver_address as string | null) ?? null,
          customerReceivingTime: (row.customer_receiving_time as string | null) ?? null,
          orderDate: toDateOnly(row.order_date),
          fillDate: toDateOnly(row.fill_date),
          pickupDate: toDateOnly(row.pickup_date),
          shippingDate: toDateOnly(row.shipping_date),
          arrivalDate: toDateOnly(row.arrival_date),
          actualReceivedDate: toDateOnly(row.actual_received_date),
          rawUpstreamContractNumber: (row.raw_upstream_contract_number as string | null) ?? null,
          rawDownstreamContractNumber: (row.raw_downstream_contract_number as string | null) ?? null,
          notes: (row.notes as string | null) ?? null,
          deletedAt: row.deleted_at ? toIso(row.deleted_at) : null,
          deletedByDisplayName: (row.deleted_by_display_name as string | null) ?? null,
          purgeAt: row.deleted_at
            ? new Date(new Date(toIso(row.deleted_at)).getTime() + PACTA_ORDER_RETENTION_DAYS * 86_400_000).toISOString()
            : null,
          createdByAuthUserId,
          createdByDisplayName: createdByAuthUserId ? (creatorNameById.get(createdByAuthUserId) ?? null) : null,
          createdAt: toIso(row.created_at),
          updatedAt: toIso(row.updated_at),
          vehicles: vehiclesByBatch.get(id) ?? [],
          lines: linesByBatch.get(id) ?? [],
          documents: docsByBatch.get(id) ?? [],
        }
      })
  }

  async listDispatchBatches(
    actor: PactaActor,
    filters: {
      stage?: 'all' | 'pending_pickup' | 'in_transit' | 'received'
      attributionStatus?: PactaAttributionStatus
      query?: string
      includeCancelled?: boolean
      lifecycle?: 'active' | 'deleted'
    } = {},
  ): Promise<PactaDispatchBatchView[]> {
    const lifecycle = filters.lifecycle === 'deleted' ? 'deleted' : 'active'
    const conditions: string[] = []
    const params: unknown[] = []
    let idx = 1

    if (lifecycle === 'deleted') {
      conditions.push(`deleted_at IS NOT NULL`)
      conditions.push(`deleted_at > now() - interval '30 days'`)
    } else {
      conditions.push(`deleted_at IS NULL`)
      if (!filters.includeCancelled) {
        conditions.push(`fulfillment_status <> 'cancelled'`)
      }
    }
    if (filters.attributionStatus) {
      conditions.push(`attribution_status = $${idx++}`)
      params.push(filters.attributionStatus)
    }
    if (filters.stage === 'pending_pickup') {
      conditions.push(`fulfillment_status IN ('draft', 'ordered')`)
    } else if (filters.stage === 'in_transit') {
      conditions.push(`fulfillment_status IN ('dispatched', 'partially_received')`)
    } else if (filters.stage === 'received') {
      conditions.push(`fulfillment_status = 'received'`)
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const orderBy =
      lifecycle === 'deleted'
        ? `ORDER BY deleted_at DESC, created_at DESC`
        : `ORDER BY COALESCE(pickup_date, shipping_date, order_date, arrival_date) DESC NULLS LAST, created_at DESC`
    const rows = (
      await this.pool.query<QueryResultRow & Record<string, unknown>>(
        `SELECT * FROM pacta.dispatch_batches ${whereClause}
         ${orderBy}`,
        params,
      )
    ).rows

    let hydrated = await this.hydrateDispatchBatches(actor, rows)
    const q = filters.query?.trim().toLowerCase()
    if (q) {
      hydrated = hydrated.filter((b) => {
        const hay = [
          b.code,
          b.customerGroupName,
          b.customerEntityName,
          b.receivingCompanyName,
          b.shipFromWarehouseName,
          b.shipToLocationName,
          b.destinationCity,
          b.rawUpstreamContractNumber,
          b.rawDownstreamContractNumber,
          ...b.vehicles.map((v) => `${v.code} ${v.vehicleNumber ?? ''} ${v.driverName ?? ''}`),
          ...b.lines.flatMap((l) => [
            l.productName,
            l.productSpec,
            ...l.allocations.map((a) => `${a.contractCode} ${a.contractTitle ?? ''}`),
          ]),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        return hay.includes(q)
      })
    }
    return hydrated
  }

  async getDispatchBatch(
    actor: PactaActor,
    batchId: string,
    options: { includeDeleted?: boolean } = {},
  ): Promise<PactaDispatchBatchView> {
    const rows = (
      await this.pool.query<QueryResultRow & Record<string, unknown>>(
        options.includeDeleted
          ? `SELECT * FROM pacta.dispatch_batches WHERE id = $1`
          : `SELECT * FROM pacta.dispatch_batches WHERE id = $1 AND deleted_at IS NULL`,
        [batchId],
      )
    ).rows
    if (!rows.length) throw new HttpError(404, '履约批次不存在')
    const hydrated = await this.hydrateDispatchBatches(actor, rows)
    if (!hydrated.length) throw new HttpError(403, '无权访问该履约批次')
    return hydrated[0]!
  }

  async softDeleteBatch(actor: PactaActor, batchId: string) {
    await this.getDispatchBatch(actor, batchId, { includeDeleted: true })
    const result = await softDeletePactaDispatchBatch(this.pool, {
      id: batchId,
      actorAuthUserId: actor.authUserId,
      actorDisplayName: actor.displayName,
    })
    if (result.outcome === 'not_found') throw new HttpError(404, '履约批次不存在')
    if (result.outcome === 'expired') throw new HttpError(410, '该订单删除已满 30 天，已进入自动清理队列')
    if (result.outcome === 'blocked') throw new HttpError(409, result.reason)
    return result
  }

  async restoreBatch(actor: PactaActor, batchId: string, mode: PactaBatchRestoreMode = 'default') {
    await this.getDispatchBatch(actor, batchId, { includeDeleted: true })
    const canRestoreContracts =
      actor.isPlatformAdmin || hasPactaPermission(actor, 'pacta.contracts.write')
    if (mode === 'restore_with_contracts' && !canRestoreContracts) {
      throw new HttpError(403, '当前账号没有合同编辑权限，无法一并恢复关联合同')
    }
    const result = await restorePactaDispatchBatch(this.pool, {
      id: batchId,
      actorAuthUserId: actor.authUserId,
      actorDisplayName: actor.displayName,
      mode,
      canRestoreContracts,
    })
    if (result.outcome === 'not_found') throw new HttpError(404, '履约批次不存在或已彻底清理')
    if (result.outcome === 'expired') throw new HttpError(410, '该订单删除已满 30 天，无法恢复')
    return result
  }

  async purgeBatch(actor: PactaActor, batchId: string) {
    await this.getDispatchBatch(actor, batchId, { includeDeleted: true })
    const result = await purgeDeletedDispatchBatchById(this.pool, batchId, {
      bypassRetentionWindow: true,
    })
    if (result.outcome === 'not_found') throw new HttpError(404, '履约批次不存在或已彻底清理')
    if (result.outcome === 'blocked') throw new HttpError(409, result.reason)
    if (result.outcome !== 'purged') throw new HttpError(409, '请先将订单移入回收站后再执行彻底删除')
    return result
  }

  async purgeRecycleBinBatches(actor: PactaActor) {
    const rows = (
      await this.pool.query<QueryResultRow & { id: string; customer_group_id: string | null }>(
        `SELECT id, customer_group_id
         FROM pacta.dispatch_batches
         WHERE deleted_at IS NOT NULL
         ORDER BY deleted_at ASC
         LIMIT 200`,
      )
    ).rows
    const scopedIds = rows
      .filter((r) => this.canAccessCustomerGroup(actor, r.customer_group_id))
      .map((r) => r.id)
      .slice(0, 100)
    return purgeDeletedDispatchBatchesBatch(this.pool, scopedIds)
  }

  private async ensureAccessibleContract(actor: PactaActor, contractId: string) {
    const contract = await getFolioContract(this.pool, contractId, {
      includeDeleted: true,
      includeExpiredDeleted: true,
    })
    if (!contract) throw new HttpError(404, '合同不存在')
    if (!this.canAccessCustomerGroup(actor, contract.customerGroupId)) {
      throw new HttpError(403, '无权访问该客户集团的合同')
    }
    return contract
  }

  private redactContractBlockersForPacta(actor: PactaActor, blockers: RawContractReferenceBlocker[]) {
    return blockers.map((b) => {
      if (b.category === 'pacta_allocations' || b.category === 'pacta_pending_unique_ref') {
        const visibleRefs: Array<{ code?: string; title?: string; status?: string }> = []
        let redactedCount = 0
        for (const ref of b.references) {
          if (this.canAccessCustomerGroup(actor, ref.customerGroupId ?? null)) {
            visibleRefs.push({ code: ref.code, status: ref.status })
          } else {
            redactedCount += 1
          }
        }
        return {
          category: b.category,
          label: b.label,
          count: b.count,
          summary: redactedCount > 0 ? `${b.summary}（其中 ${redactedCount} 笔不在当前权限范围内）` : b.summary,
          references: visibleRefs,
          redactedCount,
        }
      }
      return {
        category: b.category,
        label: b.label,
        count: b.count,
        summary: b.summary,
        references: b.references.map((ref) => ({ code: ref.code, title: ref.title, status: ref.status })),
        redactedCount: 0,
      }
    })
  }

  async checkDeleteContract(actor: PactaActor, contractId: string) {
    const contract = await this.ensureAccessibleContract(actor, contractId)
    if (contract.status === 'deleted' && contract.purgeAt && new Date(contract.purgeAt).getTime() <= Date.now()) {
      throw new HttpError(410, '合同删除已满 30 天，已进入自动清理队列')
    }
    const inspection = await inspectFolioContractReferences(this.pool, contractId)
    return {
      deletable: inspection.deletable,
      contract: {
        id: contract.id,
        code: contract.code,
        title: contract.title,
        status: contract.status,
      },
      retentionDays: 30,
      blockers: this.redactContractBlockersForPacta(actor, inspection.blockers),
    }
  }

  async softDeleteContract(actor: PactaActor, contractId: string, expectedVersion?: number) {
    await this.ensureAccessibleContract(actor, contractId)
    const result = await softDeleteFolioContract(this.pool, {
      id: contractId,
      expectedVersion,
      actorAuthUserId: actor.authUserId,
      actorDisplayName: actor.displayName,
    })
    if (result.outcome === 'not_found') throw new HttpError(404, '合同不存在')
    if (result.outcome === 'expired') throw new HttpError(410, '合同删除已满 30 天，已进入自动清理队列')
    if (result.outcome === 'version_conflict') throw new HttpError(409, '合同已被其他人修改，请刷新后重试')
    if (result.outcome === 'blocked') {
      return {
        outcome: 'blocked' as const,
        blockers: this.redactContractBlockersForPacta(actor, result.blockers),
      }
    }
    return {
      outcome: result.outcome,
      contractId: result.contract.id,
      code: result.contract.code,
      deletedAt: result.deletedAt,
      purgeAt: result.purgeAt,
    }
  }

  async restoreContract(actor: PactaActor, contractId: string) {
    await this.ensureAccessibleContract(actor, contractId)
    const result = await restoreFolioContract(this.pool, {
      id: contractId,
      actorAuthUserId: actor.authUserId,
      actorDisplayName: actor.displayName,
    })
    if (result.outcome === 'not_found') throw new HttpError(404, '合同不存在或已彻底清理')
    if (result.outcome === 'expired') throw new HttpError(410, '合同删除已满 30 天，无法恢复')
    return {
      outcome: result.outcome,
      contractId: result.contract.id,
      code: result.contract.code,
    }
  }

  async purgeContract(actor: PactaActor, contractId: string) {
    await this.ensureAccessibleContract(actor, contractId)
    const result = await purgeDeletedContractById(this.pool, contractId, {
      bypassRetentionWindow: true,
    })
    if (result.outcome === 'not_found') throw new HttpError(404, '合同不存在或已彻底清理')
    if (result.outcome === 'not_deleted') throw new HttpError(409, '请先将合同移入回收站后再执行彻底删除')
    if (result.outcome === 'blocked') {
      return {
        outcome: 'blocked' as const,
        blockers: this.redactContractBlockersForPacta(actor, result.blockers),
      }
    }
    if (result.outcome !== 'purged') throw new HttpError(409, '请先将合同移入回收站后再执行彻底删除')
    return {
      outcome: 'purged' as const,
      enqueuedFiles: result.enqueuedFiles,
    }
  }

  async purgeRecycleBinContracts(actor: PactaActor) {
    const rows = (
      await this.pool.query<QueryResultRow & { id: string; customer_group_id: string | null }>(
        `SELECT id, customer_group_id
         FROM folio.contracts
         WHERE status = 'deleted'
         ORDER BY deleted_at ASC
         LIMIT 200`,
      )
    ).rows
    const scopedIds = rows
      .filter((r) => this.canAccessCustomerGroup(actor, r.customer_group_id))
      .map((r) => r.id)
      .slice(0, 100)
    return purgeDeletedContractsBatch(this.pool, scopedIds)
  }

  /**
   * Assigns one or more vehicles to a dispatch batch (supporting 一单拆多车 via explicit line splits
   * AND 多单拼车 by pulling pending lines from `mergeBatchIds` into the shared vehicle group).
   */
  async assignDispatch(
    actor: PactaActor,
    batchId: string,
    input: AssignPactaDispatchInput & {
      pickupServiceEntityId?: string | null
      deliveryServiceEntityId?: string | null
      mergeBatchIds?: string[]
      lineSplits?: Array<{
        sourceLineId: string
        splits: Array<{ vehicleIndex: number; boxQty: number; batchText?: string | null; pickupNotes?: string | null; deliveryNotes?: string | null }>
      }>
    },
  ): Promise<PactaDispatchBatchView> {
    const batch = await this.getDispatchBatch(actor, batchId)
    if (batch.fulfillmentStatus === 'cancelled') {
      throw new HttpError(409, '已作废的批次不能排车提货')
    }
    if (!input.vehicles.length) {
      throw new HttpError(400, '请至少配置一台提货车辆')
    }

    const resolvedKind = await this.resolveWarehouseKind(
      input.shipFromWarehouseId ?? batch.shipFromWarehouseId,
      input.shipFromWarehouseRaw ?? batch.shipFromWarehouseRaw,
      input.shipFromWarehouseKind,
    )

    await this.withTransaction(async (client) => {
      // Optional header service entity updates
      if (input.pickupServiceEntityId !== undefined || input.deliveryServiceEntityId !== undefined) {
        await client.query(
          `UPDATE pacta.dispatch_batches
           SET pickup_service_entity_id = COALESCE($2, pickup_service_entity_id),
               delivery_service_entity_id = COALESCE($3, delivery_service_entity_id),
               updated_at = now()
           WHERE id = $1`,
          [batchId, input.pickupServiceEntityId ?? null, input.deliveryServiceEntityId ?? null],
        )
      }

      // Support 多单拼车: pull unpicked lines from other selected pending batches into this batch
      const extraBatchIds = [...new Set((input.mergeBatchIds ?? []).filter((id) => id && id !== batchId))]
      const mergedLineIds: string[] = []
      if (extraBatchIds.length > 0) {
        for (const extraId of extraBatchIds) {
          const extraBatch = await this.getDispatchBatch(actor, extraId)
          if (extraBatch.fulfillmentStatus === 'cancelled') continue
          const maxLineNoRow = (
            await client.query<QueryResultRow & { max_no: number | null }>(
              `SELECT MAX(line_no) AS max_no FROM pacta.fulfillment_lines WHERE dispatch_batch_id = $1`,
              [batchId],
            )
          ).rows[0]
          let nextLineNo = Number(maxLineNoRow?.max_no ?? 0) + 1
          for (const extraLine of extraBatch.lines) {
            if (extraLine.pickupStatus !== 'pending_pickup') continue
            await client.query(
              `UPDATE pacta.fulfillment_lines
               SET dispatch_batch_id = $2, line_no = $3, updated_at = now()
               WHERE id = $1`,
              [extraLine.id, batchId, nextLineNo++],
            )
            mergedLineIds.push(extraLine.id)
          }
          // Cancel now-empty merged source batch cleanly
          const remainingLines = (
            await client.query<QueryResultRow & { cnt: string | number }>(
              `SELECT count(*) AS cnt FROM pacta.fulfillment_lines WHERE dispatch_batch_id = $1`,
              [extraId],
            )
          ).rows[0]
          if (Number(remainingLines?.cnt ?? 0) === 0) {
            await client.query(
              `UPDATE pacta.dispatch_batches
               SET fulfillment_status = 'cancelled',
                   attribution_status = 'cancelled',
                   notes = COALESCE(notes || E'\n', '') || '已拼车并入批次 ' || $2,
                   updated_by_auth_user_id = $3,
                   updated_at = now()
               WHERE id = $1`,
              [extraId, batch.code, actor.authUserId],
            )
          }
        }
      }

      // Support 一单拆多车: split an unpicked fulfillment line into N child lines proportionally across its contract allocations
      const vehiclesToAssign = input.vehicles.map((v) => ({
        ...v,
        lineUpdates: [...v.lineUpdates],
      }))

      if (input.lineSplits && input.lineSplits.length > 0) {
        for (const splitSpec of input.lineSplits) {
          if (splitSpec.splits.length < 2) continue
          const srcLine = (
            await client.query<QueryResultRow & Record<string, unknown>>(
              `SELECT * FROM pacta.fulfillment_lines WHERE id = $1 AND dispatch_batch_id = $2`,
              [splitSpec.sourceLineId, batchId],
            )
          ).rows[0]
          if (!srcLine) continue
          const totalRequested = splitSpec.splits.reduce((s, x) => s + x.boxQty, 0)
          if (totalRequested <= 0) throw new HttpError(400, '拆车箱数总和必须大于 0')
          const unitWeightKg = toNum(srcLine.unit_weight_kg as string | number | null)

          const srcAllocs = (
            await client.query<QueryResultRow & Record<string, unknown>>(
              `SELECT * FROM pacta.contract_allocations WHERE fulfillment_line_id = $1 AND allocation_status <> 'cancelled' ORDER BY contract_direction ASC, split_sequence ASC`,
              [splitSpec.sourceLineId],
            )
          ).rows

          const maxNoRow = (
            await client.query<QueryResultRow & { max_no: number | null }>(
              `SELECT MAX(line_no) AS max_no FROM pacta.fulfillment_lines WHERE dispatch_batch_id = $1`,
              [batchId],
            )
          ).rows[0]
          let nextNo = Number(maxNoRow?.max_no ?? 0) + 1

          // Update first split in place on source line, insert new sibling lines for the rest
          const allocRemainingByDir = new Map<string, Array<{ alloc: Record<string, unknown>; remaining: number }>>()
          for (const alloc of srcAllocs) {
            const dir = String(alloc.contract_direction)
            const list = allocRemainingByDir.get(dir) ?? []
            list.push({ alloc, remaining: Number(alloc.allocated_ordered_box_qty) })
            allocRemainingByDir.set(dir, list)
          }

          // Delete old allocations on source line and recreate cleanly across splits
          await client.query(`DELETE FROM pacta.contract_allocations WHERE fulfillment_line_id = $1`, [splitSpec.sourceLineId])

          for (let sIdx = 0; sIdx < splitSpec.splits.length; sIdx++) {
            const part = splitSpec.splits[sIdx]!
            const targetLineId = sIdx === 0 ? splitSpec.sourceLineId : randomUUID()
            const partTon = boxesToTon(part.boxQty, unitWeightKg)
            if (sIdx === 0) {
              await client.query(
                `UPDATE pacta.fulfillment_lines
                 SET ordered_box_qty = $2, ordered_qty_ton = $3, updated_at = now()
                 WHERE id = $1`,
                [targetLineId, part.boxQty, partTon],
              )
            } else {
              await client.query(
                `INSERT INTO pacta.fulfillment_lines (
                  id, dispatch_batch_id, vehicle_group_id, line_no, product_id, package_unit, unit_weight_kg,
                  ordered_box_qty, ordered_qty_ton, pickup_box_qty, pickup_qty_ton, pickup_status,
                  received_box_qty, received_qty_ton, receipt_status, batch_text, pickup_notes, delivery_notes
                ) VALUES ($1,$2,NULL,$3,$4,$5,$6,$7,$8,NULL,NULL,'pending_pickup',NULL,NULL,'pending_receipt',$9,$10,$11)`,
                [
                  targetLineId,
                  batchId,
                  nextNo++,
                  srcLine.product_id,
                  srcLine.package_unit,
                  unitWeightKg,
                  part.boxQty,
                  partTon,
                  part.batchText ?? srcLine.batch_text ?? null,
                  part.pickupNotes ?? srcLine.pickup_notes ?? null,
                  part.deliveryNotes ?? srcLine.delivery_notes ?? null,
                ],
              )
            }

            // FIFO allocate each direction's contract quota to this vehicle split
            for (const [dir, queue] of allocRemainingByDir.entries()) {
              let need = part.boxQty
              let seq = 0
              for (let slotIdx = 0; slotIdx < queue.length; slotIdx++) {
                const slot = queue[slotIdx]!
                if (need <= 0) break
                const isLastSlot = slotIdx === queue.length - 1
                const take =
                  isLastSlot && sIdx === splitSpec.splits.length - 1 ? need : Math.min(need, slot.remaining)
                if (take <= 0) continue
                slot.remaining = Math.max(0, slot.remaining - take)
                need -= take
                const slotContractId =
                  typeof slot.alloc.folio_contract_id === 'string' ? slot.alloc.folio_contract_id : null
                if (slotContractId) {
                  try {
                    await assertExecutableContractsByIds(client, [slotContractId])
                  } catch (err) {
                    if (err instanceof FolioContractError) throw new HttpError(err.status, err.message)
                    throw err
                  }
                }
                const extraAlloc = slot.alloc as Record<string, unknown>
                await client.query(
                  `INSERT INTO pacta.contract_allocations (
                    id, fulfillment_line_id, contract_direction, folio_contract_id, product_id,
                    allocation_mode, split_sequence, allocated_ordered_box_qty, allocated_ordered_qty_ton,
                    allocated_pickup_box_qty, allocated_pickup_qty_ton, allocated_received_box_qty, allocated_received_qty_ton,
                    variance_disposition, allocation_status,
                    folio_contract_product_id, input_mode, input_ratio_percent,
                    fulfillment_role, cost_source_mode, explicit_fx_rate, target_warehouse_folio_id
                  ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL,NULL,NULL,NULL,'keep_open',$10,$11,$12,$13,$14,$15,$16,$17)`,
                  [
                    randomUUID(),
                    targetLineId,
                    dir,
                    slot.alloc.folio_contract_id,
                    srcLine.product_id,
                    slot.alloc.allocation_mode,
                    seq++,
                    take,
                    boxesToTon(take, unitWeightKg),
                    slot.alloc.allocation_status,
                    extraAlloc.folio_contract_product_id ?? null,
                    extraAlloc.input_mode ?? 'quantity',
                    extraAlloc.input_ratio_percent ?? null,
                    extraAlloc.fulfillment_role ?? 'direct_fulfillment',
                    extraAlloc.cost_source_mode ?? 'contract_tier',
                    extraAlloc.explicit_fx_rate ?? null,
                    extraAlloc.target_warehouse_folio_id ?? null,
                  ],
                )
              }
            }

            const targetVehicle = vehiclesToAssign[part.vehicleIndex] ?? vehiclesToAssign[0]!
            targetVehicle.lineUpdates = targetVehicle.lineUpdates.filter((u) => u.fulfillmentLineId !== splitSpec.sourceLineId)
            targetVehicle.lineUpdates.push({
              fulfillmentLineId: targetLineId,
              pickupBoxQty: part.boxQty,
              batchText: part.batchText ?? null,
              pickupNotes: part.pickupNotes ?? null,
              deliveryNotes: part.deliveryNotes ?? null,
            })
          }
        }
      }

      // Attach any merged carpool lines not already referenced to vehicle 0
      if (mergedLineIds.length > 0) {
        const referenced = new Set(vehiclesToAssign.flatMap((v) => v.lineUpdates.map((u) => u.fulfillmentLineId)))
        for (const mergedId of mergedLineIds) {
          if (!referenced.has(mergedId)) {
            vehiclesToAssign[0]!.lineUpdates.push({ fulfillmentLineId: mergedId })
          }
        }
      }

      // Remove stale vehicle groups only if re-assigning un-received vehicles cleanly
      const result = await assignPactaDispatchAndPickup(client, batchId, {
        ...input,
        shipFromWarehouseKind: resolvedKind,
        actorAuthUserId: actor.authUserId,
        vehicles: vehiclesToAssign,
      })

      await this.writeAudit(client, actor.authUserId, 'assign_dispatch', 'dispatch_batch', batchId, {
        batchCode: batch.code,
        vehicleCodes: result.vehicleGroups.map((v) => v.code),
        mergedBatchCount: extraBatchIds.length,
      })
    })

    return this.getDispatchBatch(actor, batchId)
  }

  async attachExportedDocument(
    actor: PactaActor,
    input: {
      dispatchBatchId: string
      side: 'pickup' | 'delivery'
      vehicleGroupId?: string | null
      exportId: string
      fileName: string
      sha256: string
      storageKey?: string | null
      snapshotJson?: Record<string, unknown>
    },
  ): Promise<string> {
    return this.withTransaction(async (client) => {
      const revRow = (
        await client.query<QueryResultRow & { max_rev: number | null }>(
          `SELECT MAX(document_revision) AS max_rev FROM pacta.dispatch_documents WHERE dispatch_batch_id = $1 AND side = $2`,
          [input.dispatchBatchId, input.side],
        )
      ).rows[0]
      const nextRev = Number(revRow?.max_rev ?? 0) + 1
      const docId = randomUUID()
      await client.query(
        `INSERT INTO pacta.dispatch_documents (
          id, dispatch_batch_id, vehicle_group_id, side, document_revision, export_id,
          file_name, sha256, storage_key, snapshot_json, exported_by_auth_user_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)`,
        [
          docId,
          input.dispatchBatchId,
          input.vehicleGroupId ?? null,
          input.side,
          nextRev,
          input.exportId,
          input.fileName,
          input.sha256,
          input.storageKey ?? null,
          JSON.stringify(input.snapshotJson ?? {}),
          actor.authUserId,
        ],
      )
      await this.writeAudit(client, actor.authUserId, 'export_pdf', 'dispatch_batch', input.dispatchBatchId, {
        side: input.side,
        revision: nextRev,
        fileName: input.fileName,
      })
      return docId
    })
  }

  async recordReceipt(
    actor: PactaActor,
    lineId: string,
    input: RecordPactaReceiptInput,
  ): Promise<{
    result: Awaited<ReturnType<typeof recordPactaReceipt>>
    batch: PactaDispatchBatchView
  }> {
    const lineRow = (
      await this.pool.query<QueryResultRow & { dispatch_batch_id: string }>(
        `SELECT dispatch_batch_id FROM pacta.fulfillment_lines WHERE id = $1`,
        [lineId],
      )
    ).rows[0]
    if (!lineRow) throw new HttpError(404, '履约明细行不存在')

    // Scope check before mutation
    await this.getDispatchBatch(actor, lineRow.dispatch_batch_id)

    const result = await this.withTransaction(async (client) => {
      // P1-1: Contend on the exact same stable batch lifecycle lock used by Richer confirmation/invoicing and batch deletion
      await acquireFulfillmentFinanceLocks(client, [lineRow.dispatch_batch_id])
      await this.assertLineNotFinanciallyLocked(client, lineId)
      const recRes = await recordPactaReceipt(client, lineId, {
        ...input,
        actorAuthUserId: actor.authUserId,
      })
      await this.writeAudit(client, actor.authUserId, 'record_receipt', 'fulfillment_line', lineId, {
        dispatchBatchId: recRes.dispatchBatchId,
        receivedBoxQty: input.receivedBoxQty,
        varianceBoxQty: recRes.varianceBoxQty,
        receiptStatus: recRes.receiptStatus,
        returnDisposition: input.returnDisposition ?? 'reusable',
      })
      return recRes
    })

    const batch = await this.getDispatchBatch(actor, result.dispatchBatchId)
    return { result, batch }
  }

  private async assertLineNotFinanciallyLocked(client: Queryable, lineId: string): Promise<void> {
    // 0. Check zero-amount Pacta finance micro-status projection lock first (P1-1)
    const projLock = await client
      .query(
        `SELECT 1 FROM pacta.order_finance_status_projections
         WHERE target_kind = 'fulfillment_line' AND target_id = $1 AND is_locked = true
         LIMIT 1`,
        [lineId],
      )
      .catch(() => ({ rowCount: 0 }))
    if (projLock.rowCount) {
      throw new HttpError(
        409,
        '该订单已进入财务对账或开票核销流程，如需变更请联系财务先在 Richer 解除对应关联或重开对账单',
      )
    }

    const hasExecutions = await client
      .query(`SELECT 1 FROM executions LIMIT 0`)
      .then(() => true)
      .catch(() => false)
    if (!hasExecutions) return

    const execRows = (
      await client
        .query<
          QueryResultRow & {
            id: string
            purchase_contract_id: string | null
            sale_contract_id: string | null
            execution_date: string | Date | null
          }
        >(
          `SELECT id, purchase_contract_id, sale_contract_id, execution_date
           FROM executions
           WHERE pacta_fulfillment_line_id = $1 AND deleted_at IS NULL`,
          [lineId],
        )
        .catch(() =>
          client.query<
            QueryResultRow & {
              id: string
              purchase_contract_id: string | null
              sale_contract_id: string | null
              execution_date: string | Date | null
            }
          >(
            `SELECT id, purchase_contract_id, sale_contract_id, execution_date
             FROM executions
             WHERE pacta_fulfillment_line_id = $1`,
            [lineId],
          ),
        )
        .catch(() => ({ rows: [] }))
    ).rows
    if (execRows.length === 0) return

    const execIds = execRows.map((r) => String(r.id))

    // 1. Check Richer confirmed settlement_periods (either via settlement_lines or date window on legal_contract_id)
    const hasSettlementPeriods = await client
      .query(`SELECT 1 FROM settlement_periods LIMIT 0`)
      .then(() => true)
      .catch(() => false)
    if (hasSettlementPeriods) {
      const hasSettlementLines = await client
        .query(`SELECT 1 FROM settlement_lines LIMIT 0`)
        .then(() => true)
        .catch(() => false)
      if (hasSettlementLines) {
        const execPlaceholders = execIds.map((_, i) => `$${i + 1}`).join(', ')
        const lineLock = await client
          .query(
            `SELECT 1 FROM settlement_lines sl
             JOIN settlement_revisions sr ON sr.id = sl.revision_id
             JOIN settlement_periods sp ON sp.id = sr.period_id
             WHERE sl.execution_id IN (${execPlaceholders}) AND sp.status = 'confirmed'
             LIMIT 1`,
            execIds,
          )
          .catch(() => ({ rowCount: 0 }))
        if (lineLock.rowCount) {
          throw new HttpError(
            409,
            '该订单已完成财务对账锁账，如需更正退货数量，请财务先在 Richer 重开对应结算期间',
          )
        }
      }

      for (const row of execRows) {
        const contractIds = [row.purchase_contract_id, row.sale_contract_id].filter(
          (id): id is string => Boolean(id),
        )
        const execDate =
          row.execution_date instanceof Date
            ? row.execution_date.toISOString().slice(0, 10)
            : typeof row.execution_date === 'string' && row.execution_date.trim()
              ? row.execution_date.slice(0, 10)
              : null
        if (!contractIds.length || !execDate) continue
        const contractPlaceholders = contractIds.map((_, i) => `$${i + 1}`).join(', ')
        const dateParamIdx = contractIds.length + 1
        const periodLock = await client
          .query(
            `SELECT 1 FROM settlement_periods
             WHERE legal_contract_id IN (${contractPlaceholders})
               AND status = 'confirmed'
               AND $${dateParamIdx} BETWEEN period_start AND period_end
             LIMIT 1`,
            [...contractIds, execDate],
          )
          .catch(() => ({ rowCount: 0 }))
        if (periodLock.rowCount) {
          throw new HttpError(
            409,
            '该订单已完成财务对账锁账，如需更正退货数量，请财务先在 Richer 重开对应结算期间',
          )
        }
      }
    }

    // 2. Check Richer payment_reminder_settlements manual settlement lock
    const hasReminderSettlements = await client
      .query(`SELECT 1 FROM payment_reminder_settlements LIMIT 0`)
      .then(() => true)
      .catch(() => false)
    if (hasReminderSettlements) {
      const reminderKeys = execIds.flatMap((id) => [`exec-pay:${id}`, `exec-rec:${id}`])
      const keyPlaceholders = reminderKeys.map((_, i) => `$${i + 1}`).join(', ')
      const reminderLock = await client
        .query(
          `SELECT 1 FROM payment_reminder_settlements WHERE reminder_key IN (${keyPlaceholders}) LIMIT 1`,
          reminderKeys,
        )
        .catch(() => ({ rowCount: 0 }))
      if (reminderLock.rowCount) {
        throw new HttpError(
          409,
          '该订单已在 Richer 收付款提醒中标记人工结清，如需更正退货数量，请先在 Richer 撤回结清状态',
        )
      }
    }
  }

  async assertCanAccessFulfillmentLine(actor: PactaActor, lineId: string): Promise<{ dispatchBatchId: string }> {
    const lineRow = (
      await this.pool.query<QueryResultRow & { dispatch_batch_id: string }>(
        `SELECT dispatch_batch_id FROM pacta.fulfillment_lines WHERE id = $1`,
        [lineId],
      )
    ).rows[0]
    if (!lineRow) throw new HttpError(404, '履约明细行不存在')
    await this.getDispatchBatch(actor, lineRow.dispatch_batch_id)
    return { dispatchBatchId: lineRow.dispatch_batch_id }
  }

  async attachReceiptFile(
    actor: PactaActor,
    lineId: string,
    input: {
      fileName: string
      mimeType: string
      byteSize: number
      sha256: string
      storageKey: string
    },
  ): Promise<{ receiptFile: PactaReceiptFileSummary; batch: PactaDispatchBatchView }> {
    const lineRow = (
      await this.pool.query<QueryResultRow & { dispatch_batch_id: string }>(
        `SELECT dispatch_batch_id FROM pacta.fulfillment_lines WHERE id = $1`,
        [lineId],
      )
    ).rows[0]
    if (!lineRow) throw new HttpError(404, '履约明细行不存在')

    // Scope check before mutation
    await this.getDispatchBatch(actor, lineRow.dispatch_batch_id)

    const receiptFile = await this.withTransaction(async (client) => {
      await ensurePactaCoreSchema(client)
      await acquireFileStorageLocks(client, input.storageKey, input.sha256)
      await client.query(
        `DELETE FROM folio.file_cleanup_jobs WHERE storage_key = $1 OR base_name = $2 OR sha256 = $3`,
        [input.storageKey, path.basename(input.storageKey), input.sha256],
      ).catch(() => {})
      const file = await upsertFolioFile(client, {
        fileName: input.fileName,
        mimeType: input.mimeType,
        byteSize: input.byteSize,
        sha256: input.sha256,
        storageKey: input.storageKey,
        ownerAuthUserId: actor.authUserId,
      })

      const existing = (
        await client.query<QueryResultRow & { id: string; created_at: Date | string; uploaded_by_auth_user_id: string | null }>(
          `SELECT id, created_at, uploaded_by_auth_user_id
           FROM pacta.fulfillment_line_receipt_files
           WHERE fulfillment_line_id = $1 AND file_id = $2
           LIMIT 1`,
          [lineId, file.id],
        )
      ).rows[0]

      let linkId: string
      let createdAt: string
      let uploadedBy: string | null
      if (existing) {
        linkId = String(existing.id)
        createdAt = toIso(existing.created_at)
        uploadedBy = existing.uploaded_by_auth_user_id ?? null
      } else {
        linkId = randomUUID()
        const inserted = (
          await client.query<QueryResultRow & { created_at: Date | string }>(
            `INSERT INTO pacta.fulfillment_line_receipt_files (
               id, fulfillment_line_id, dispatch_batch_id, file_id, uploaded_by_auth_user_id
             ) VALUES ($1, $2, $3, $4, $5)
             RETURNING created_at`,
            [linkId, lineId, lineRow.dispatch_batch_id, file.id, actor.authUserId],
          )
        ).rows[0]
        createdAt = toIso(inserted?.created_at ?? new Date())
        uploadedBy = actor.authUserId
      }

      await this.writeAudit(client, actor.authUserId, 'attach_receipt_file', 'fulfillment_line', lineId, {
        dispatchBatchId: lineRow.dispatch_batch_id,
        receiptFileId: linkId,
        fileId: file.id,
        fileName: file.fileName,
      })

      return {
        id: linkId,
        fulfillmentLineId: lineId,
        dispatchBatchId: lineRow.dispatch_batch_id,
        fileId: file.id,
        fileName: file.fileName,
        mimeType: file.mimeType,
        byteSize: file.byteSize,
        uploadedByAuthUserId: uploadedBy,
        createdAt,
      } satisfies PactaReceiptFileSummary
    })

    const batch = await this.getDispatchBatch(actor, lineRow.dispatch_batch_id)
    return { receiptFile, batch }
  }

  async deleteReceiptFile(
    actor: PactaActor,
    lineId: string,
    receiptFileId: string,
  ): Promise<{ batch: PactaDispatchBatchView }> {
    const lineRow = (
      await this.pool.query<QueryResultRow & { dispatch_batch_id: string }>(
        `SELECT dispatch_batch_id FROM pacta.fulfillment_lines WHERE id = $1`,
        [lineId],
      )
    ).rows[0]
    if (!lineRow) throw new HttpError(404, '履约明细行不存在')

    // Scope check before mutation
    await this.getDispatchBatch(actor, lineRow.dispatch_batch_id)

    await this.withTransaction(async (client) => {
      const deleted = await client.query<QueryResultRow & { id: string; file_id: string }>(
        `DELETE FROM pacta.fulfillment_line_receipt_files
         WHERE id = $1 AND fulfillment_line_id = $2
         RETURNING id, file_id`,
        [receiptFileId, lineId],
      )
      if (!deleted.rowCount) {
        throw new HttpError(404, '签收单附件不存在')
      }
      await this.writeAudit(client, actor.authUserId, 'delete_receipt_file', 'fulfillment_line', lineId, {
        dispatchBatchId: lineRow.dispatch_batch_id,
        receiptFileId,
        fileId: deleted.rows[0]!.file_id,
      })
    })

    const batch = await this.getDispatchBatch(actor, lineRow.dispatch_batch_id)
    return { batch }
  }

  async getReceiptFileForLine(
    actor: PactaActor,
    lineId: string,
    fileId: string,
  ): Promise<{ fileName: string; mimeType: string; storageKey: string }> {
    const lineRow = (
      await this.pool.query<QueryResultRow & { dispatch_batch_id: string }>(
        `SELECT dispatch_batch_id FROM pacta.fulfillment_lines WHERE id = $1`,
        [lineId],
      )
    ).rows[0]
    if (!lineRow) throw new HttpError(404, '履约明细行不存在')

    // Scope check (customer group isolation)
    await this.getDispatchBatch(actor, lineRow.dispatch_batch_id)

    const link = (
      await this.pool.query<QueryResultRow & { file_id: string }>(
        `SELECT file_id
         FROM pacta.fulfillment_line_receipt_files
         WHERE fulfillment_line_id = $1 AND (file_id = $2 OR id = $2)
         LIMIT 1`,
        [lineId, fileId],
      )
    ).rows[0]
    if (!link) throw new HttpError(404, '签收单附件不存在')

    const file = await getFolioFileById(this.pool, link.file_id)
    if (!file) throw new HttpError(404, '签收单附件不存在')
    return {
      fileName: file.fileName,
      mimeType: file.mimeType,
      storageKey: file.storageKey,
    }
  }

  async countPendingAttributions(actor: PactaActor): Promise<number> {
    const restrictedGroups =
      !actor.isPlatformAdmin && actor.role !== 'admin' && actor.customerGroupIds.length > 0
        ? actor.customerGroupIds
        : null
    const sql = restrictedGroups
      ? `SELECT COUNT(*)::int AS cnt
         FROM pacta.dispatch_batches
         WHERE deleted_at IS NULL
           AND fulfillment_status <> 'cancelled'
           AND attribution_status = 'pending_attribution'
           AND (customer_group_id IS NULL OR customer_group_id = '' OR customer_group_id = ANY($1::text[]))`
      : `SELECT COUNT(*)::int AS cnt
         FROM pacta.dispatch_batches
         WHERE deleted_at IS NULL
           AND fulfillment_status <> 'cancelled'
           AND attribution_status = 'pending_attribution'`
    const row = (
      await this.pool.query<QueryResultRow & { cnt: number | string }>(
        sql,
        restrictedGroups ? [restrictedGroups] : [],
      )
    ).rows[0]
    return Number(row?.cnt ?? 0)
  }

  async listPendingAttributions(actor: PactaActor): Promise<PactaPendingAttributionItem[]> {
    const [pendingBatches, activeContracts] = await Promise.all([
      this.listDispatchBatches(actor, { attributionStatus: 'pending_attribution' }),
      this.listContracts(actor, { contractKind: 'all', status: 'active' }),
    ])

    return pendingBatches.map((batch) => {
      const productIds = new Set(batch.lines.map((l) => l.productId))
      const rawDownNorm = normalizeContractNumberForMatch(batch.rawDownstreamContractNumber)
      const rawUpNorm = normalizeContractNumberForMatch(batch.rawUpstreamContractNumber)

      const scoreFor = (direction: 'sale' | 'purchase'): PactaRecommendedContract[] => {
        const rawStr = direction === 'sale' ? batch.rawDownstreamContractNumber : batch.rawUpstreamContractNumber
        const rawNorm = direction === 'sale' ? rawDownNorm : rawUpNorm
        const targetEntityId = direction === 'sale' ? batch.customerEntityId : batch.upstreamEntityId
        return activeContracts
          .filter((c) => c.contractKind === direction)
          .map((c) => {
            let score = 0
            const reasons: string[] = []
            if (
              rawNorm &&
              (normalizeContractNumberForMatch(c.code) === rawNorm ||
                normalizeContractNumberForMatch(c.title) === rawNorm ||
                titleContainsContractToken(c.title, rawStr))
            ) {
              score += 100
              reasons.push('合同号精确匹配')
            }
            if (batch.customerGroupId && c.customerGroupId === batch.customerGroupId) {
              score += 40
              reasons.push('同客户集团')
            }
            if (targetEntityId && c.counterpartyEntityIds.includes(targetEntityId)) {
              score += 30
              reasons.push('同往来主体')
            }
            const matchingProd = c.productProgress.find((p) => productIds.has(p.productId))
            if (matchingProd) {
              score += 25
              reasons.push('含同产品')
            }
            if (matchingProd && (matchingProd.isFrameworkUnlimited || (matchingProd.remainingAvailableQty ?? 0) > 0)) {
              score += 10
            }
            return {
              contractId: c.contractId,
              code: c.code,
              title: c.title,
              contractKind: c.contractKind,
              customerGroupName: c.customerGroupName,
              counterpartyName: c.counterpartyEntityNames[0] ?? null,
              remainingAvailableQty: matchingProd?.remainingAvailableQty ?? c.productProgress[0]?.remainingAvailableQty ?? null,
              remainingAvailableTon: matchingProd?.remainingAvailableTon ?? c.productProgress[0]?.remainingAvailableTon ?? null,
              agreedUnit: matchingProd?.agreedUnit ?? c.productProgress[0]?.agreedUnit ?? null,
              isFrameworkUnlimited: matchingProd?.isFrameworkUnlimited ?? c.productProgress[0]?.isFrameworkUnlimited ?? false,
              matchScore: score,
              matchReason: reasons.join(' · ') || '生效合同',
            }
          })
          .filter((item) => item.matchScore > 0)
          .sort((a, b) => b.matchScore - a.matchScore)
          .slice(0, 6)
      }

      return {
        batch,
        recommendations: {
          sale: scoreFor('sale'),
          purchase: scoreFor('purchase'),
        },
      }
    })
  }

  async confirmAttribution(
    actor: PactaActor,
    batchId: string,
    input:
      | {
          mode: 'assign_contracts'
          lineAllocations: Array<{
            fulfillmentLineId: string
            direction: PactaContractDirection
            allocations: Array<{
              folioContractId: string
              allocatedOrderedBoxQty: number
              allocationMode?: PactaAllocationMode
              splitSequence?: number
            }>
          }>
          shipFromWarehouseId?: string | null
          shipFromWarehouseKind?: PactaShipFromWarehouseKind
        }
      | {
          mode: 'uncontracted'
          businessType?: PactaBusinessType
          reason?: string
        }
      | {
          mode: 'confirm_warehouse'
          shipFromWarehouseId: string | null
          shipFromWarehouseKind: PactaShipFromWarehouseKind
          shipFromWarehouseRaw?: string | null
        }
      | {
          mode: 'auto_rematch'
        },
  ): Promise<PactaDispatchBatchView> {
    const batch = await this.getDispatchBatch(actor, batchId)

    if (input.mode === 'uncontracted') {
      await this.withTransaction(async (client) => {
        await client.query(
          `UPDATE pacta.dispatch_batches
           SET attribution_status = 'uncontracted_confirmed',
               attribution_reason = COALESCE($2, attribution_reason),
               business_type = COALESCE($3, business_type),
               revision_alert = NULL,
               updated_by_auth_user_id = $4,
               updated_at = now()
           WHERE id = $1`,
          [batchId, input.reason?.trim() || '人工确认为无合同散单/样品', input.businessType ?? null, actor.authUserId],
        )
        await this.writeAudit(client, actor.authUserId, 'confirm_uncontracted', 'dispatch_batch', batchId, {
          batchCode: batch.code,
          businessType: input.businessType ?? batch.businessType,
        })
      })
      return this.getDispatchBatch(actor, batchId)
    }

    if (input.mode === 'confirm_warehouse') {
      await this.withTransaction(async (client) => {
        await client.query(
          `UPDATE pacta.dispatch_batches
           SET ship_from_warehouse_id = $2,
               ship_from_warehouse_kind = $3,
               ship_from_warehouse_raw = COALESCE($4, ship_from_warehouse_raw),
               updated_by_auth_user_id = $5,
               updated_at = now()
           WHERE id = $1`,
          [
            batchId,
            input.shipFromWarehouseId,
            input.shipFromWarehouseKind,
            input.shipFromWarehouseRaw ?? null,
            actor.authUserId,
          ],
        )
        await this.writeAudit(client, actor.authUserId, 'confirm_warehouse', 'dispatch_batch', batchId, {
          shipFromWarehouseId: input.shipFromWarehouseId,
          shipFromWarehouseKind: input.shipFromWarehouseKind,
        })
      })
      return this.getDispatchBatch(actor, batchId)
    }

    if (input.mode === 'auto_rematch') {
      const activeContracts = await listPriceFreeFolioContracts(this.pool, { status: 'active' })
      const executableContracts = activeContracts.filter(
        (c) => c.documentNature !== 'framework' && !(c.documentNature === 'addendum' && c.addendumMode === 'override'),
      )
      const findMatch = (dir: PactaContractDirection, raw: string | null) => {
        const res = matchContractByRef(
          executableContracts.filter((c) => c.contractKind === dir),
          raw,
        )
        return res.status === 'matched' ? res.match : null
      }
      const saleMatch = findMatch('sale', batch.rawDownstreamContractNumber)
      const purchaseMatch = findMatch('purchase', batch.rawUpstreamContractNumber)
      if (!saleMatch && !purchaseMatch) {
        throw new HttpError(409, '尚未在 Folio 找到唯一匹配的生效合同，请先建档或手动选择合同')
      }

      const lineAllocations: Array<{
        fulfillmentLineId: string
        direction: PactaContractDirection
        allocations: Array<{ folioContractId: string; allocatedOrderedBoxQty: number; allocationMode: PactaAllocationMode; splitSequence: number }>
      }> = []
      for (const line of batch.lines) {
        if (saleMatch) {
          lineAllocations.push({
            fulfillmentLineId: line.id,
            direction: 'sale',
            allocations: [{ folioContractId: saleMatch.id, allocatedOrderedBoxQty: line.orderedBoxQty, allocationMode: 'single', splitSequence: 0 }],
          })
        }
        if (purchaseMatch) {
          lineAllocations.push({
            fulfillmentLineId: line.id,
            direction: 'purchase',
            allocations: [{ folioContractId: purchaseMatch.id, allocatedOrderedBoxQty: line.orderedBoxQty, allocationMode: 'single', splitSequence: 0 }],
          })
        }
      }
      return this.confirmAttribution(actor, batchId, { mode: 'assign_contracts', lineAllocations })
    }

    // mode === 'assign_contracts'
    await this.withTransaction(async (client) => {
      await ensureContractHierarchyAndM2mSchema(client)
      const assignContractIds = input.lineAllocations.flatMap((item) => item.allocations.map((a) => a.folioContractId))
      try {
        await assertExecutableContractsByIds(client, assignContractIds)
      } catch (err) {
        if (err instanceof FolioContractError) throw new HttpError(err.status, err.message)
        throw err
      }
      for (const item of input.lineAllocations) {
        const line = batch.lines.find((l) => l.id === item.fulfillmentLineId)
        if (!line) throw new HttpError(404, `履约明细行不存在：${item.fulfillmentLineId}`)

        await client.query(
          `DELETE FROM pacta.contract_allocations WHERE fulfillment_line_id = $1 AND contract_direction = $2`,
          [line.id, item.direction],
        )

        let remainingPickup = line.pickupBoxQty ?? line.orderedBoxQty
        let remainingReceived = line.receivedBoxQty

        for (let i = 0; i < item.allocations.length; i++) {
          const alloc = item.allocations[i]!
          if (!Number.isInteger(alloc.allocatedOrderedBoxQty) || alloc.allocatedOrderedBoxQty <= 0) {
            throw new HttpError(400, '合同分摊箱数必须是正整数')
          }
          const isLast = i === item.allocations.length - 1
          const pickupBoxes =
            line.pickupStatus === 'picked_up'
              ? isLast
                ? remainingPickup
                : Math.min(remainingPickup, alloc.allocatedOrderedBoxQty)
              : null
          if (pickupBoxes != null) remainingPickup = Math.max(0, remainingPickup - pickupBoxes)

          const receivedBoxes =
            remainingReceived != null
              ? isLast
                ? remainingReceived
                : Math.min(remainingReceived, alloc.allocatedOrderedBoxQty)
              : null
          if (receivedBoxes != null && remainingReceived != null) {
            remainingReceived = Math.max(0, remainingReceived - receivedBoxes)
          }

          await client.query(
            `INSERT INTO pacta.contract_allocations (
              id, fulfillment_line_id, contract_direction, folio_contract_id, product_id,
              allocation_mode, split_sequence,
              allocated_ordered_box_qty, allocated_ordered_qty_ton,
              allocated_pickup_box_qty, allocated_pickup_qty_ton,
              allocated_received_box_qty, allocated_received_qty_ton,
              variance_disposition, allocation_status
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'keep_open','confirmed')`,
            [
              randomUUID(),
              line.id,
              item.direction,
              alloc.folioContractId,
              line.productId,
              alloc.allocationMode ?? (item.allocations.length > 1 ? 'cross_contract_split' : 'single'),
              alloc.splitSequence ?? i,
              alloc.allocatedOrderedBoxQty,
              boxesToTon(alloc.allocatedOrderedBoxQty, line.unitWeightKg),
              pickupBoxes,
              boxesToTon(pickupBoxes, line.unitWeightKg),
              receivedBoxes,
              boxesToTon(receivedBoxes, line.unitWeightKg),
            ],
          )
        }
      }

      await client.query(
        `UPDATE pacta.dispatch_batches
         SET attribution_status = 'matched',
             attribution_reason = NULL,
             revision_alert = NULL,
             ship_from_warehouse_id = COALESCE($2, ship_from_warehouse_id),
             ship_from_warehouse_kind = COALESCE($3, ship_from_warehouse_kind),
             updated_by_auth_user_id = $4,
             updated_at = now()
         WHERE id = $1`,
        [batchId, input.shipFromWarehouseId ?? null, input.shipFromWarehouseKind ?? null, actor.authUserId],
      )

      await this.writeAudit(client, actor.authUserId, 'confirm_attribution', 'dispatch_batch', batchId, {
        batchCode: batch.code,
        assignmentCount: input.lineAllocations.length,
      })
    })

    return this.getDispatchBatch(actor, batchId)
  }

  private toSigningPresetRecord(asset: FolioSigningAsset, includeImageData: boolean): SigningPresetRecord {
    return {
      id: asset.id,
      kind: asset.kind,
      stampType: asset.stampType,
      name: asset.name,
      imageData: includeImageData
        ? asset.imageData
        : `/trada/pacta/api/signing-assets/${encodeURIComponent(asset.id)}/image`,
      userId: asset.ownerAuthUserId || undefined,
      serviceCompanyId: asset.entityId || undefined,
      isDefault: asset.isDefault,
      documentSides: asset.documentSides,
      defaultLayers: mapSigningDefaultLayers(asset.defaultLayers),
    }
  }

  private buildUserProfileRecord(
    actor: PactaActor,
    row: (QueryResultRow & Record<string, unknown>) | undefined,
  ): PactaUserProfileRecord {
    return {
      authUserId: actor.authUserId,
      username: actor.username,
      displayName: actor.displayName,
      role: actor.role,
      phone: String(row?.phone ?? actor.phone ?? ''),
      customerGroupIds: Array.isArray(row?.customer_group_ids) ? (row.customer_group_ids as string[]) : actor.customerGroupIds,
      defaultCustomerGroupId: (row?.default_customer_group_id as string | null) ?? null,
      customerHeaderDefaults:
        row?.customer_header_defaults && typeof row.customer_header_defaults === 'object'
          ? (row.customer_header_defaults as Record<string, { pickupServiceEntityId: string; deliveryServiceEntityId: string }>)
          : {},
      favoriteWarehouseIds: Array.isArray(row?.favorite_warehouse_ids) ? (row.favorite_warehouse_ids as string[]) : [],
      updatedAt: toIso(row?.updated_at),
    }
  }

  async getBootstrapWatermark(actor: PactaActor): Promise<string> {
    const [recordsRes, assetsRes, batchesRes, profileRes, settingsRes] = await Promise.all([
      this.pool.query<QueryResultRow & { cnt: number | string; max_updated: Date | string | null }>(
        `SELECT COUNT(*)::int AS cnt, MAX(updated_at) AS max_updated FROM folio.records`,
      ),
      this.pool.query<QueryResultRow & { cnt: number | string; max_updated: Date | string | null }>(
        `SELECT COUNT(*)::int AS cnt, MAX(updated_at) AS max_updated FROM folio.signing_assets WHERE enabled = true`,
      ),
      this.pool.query<QueryResultRow & { cnt: number | string; max_updated: Date | string | null }>(
        `SELECT COUNT(*)::int AS cnt, MAX(updated_at) AS max_updated FROM pacta.dispatch_batches`,
      ),
      this.pool.query<QueryResultRow & { updated_at: Date | string | null }>(
        `SELECT updated_at FROM pacta.user_profiles WHERE auth_user_id = $1`,
        [actor.authUserId],
      ),
      this.pool.query<QueryResultRow & { cnt: number | string; max_updated: Date | string | null }>(
        `SELECT COUNT(*)::int AS cnt, MAX(updated_at) AS max_updated FROM pacta.app_settings`,
      ),
    ])
    const fmt = (row?: { cnt?: number | string; max_updated?: Date | string | null; updated_at?: Date | string | null }) => {
      if (!row) return '0:'
      const ts = row.max_updated ?? row.updated_at ?? null
      const iso = ts instanceof Date ? ts.toISOString() : ts ? String(ts) : ''
      return `${row.cnt ?? 0}:${iso}`
    }
    return [
      fmt(recordsRes.rows[0]),
      fmt(assetsRes.rows[0]),
      fmt(batchesRes.rows[0]),
      fmt(profileRes.rows[0]),
      fmt(settingsRes.rows[0]),
    ].join('|')
  }

  async loadBootstrapData(actor: PactaActor): Promise<{
    catalog: PactaCatalog
    preferences: PactaUserProfileRecord
    personalSignatures: Array<{ id: string; name: string; isDefault: boolean; imageUrl: string; updatedAt: string }>
    signingPresets: SigningPresetRecord[]
    pendingAttributionCount: number
  }> {
    const [catalog, profileRes, pendingAttributionCount, stamps, signatures] = await Promise.all([
      this.loadCatalog(actor),
      this.pool.query<QueryResultRow & Record<string, unknown>>(
        `SELECT * FROM pacta.user_profiles WHERE auth_user_id = $1`,
        [actor.authUserId],
      ),
      this.countPendingAttributions(actor),
      listFolioSigningAssets(this.pool, {
        kind: 'stamp',
        enabledOnly: true,
        includeImageData: false,
      }),
      listFolioSigningAssets(this.pool, {
        kind: 'signature',
        enabledOnly: true,
        ownerAuthUserId: actor.authUserId,
        includeImageData: false,
      }),
    ])

    return {
      catalog,
      preferences: this.buildUserProfileRecord(actor, profileRes.rows[0]),
      personalSignatures: signatures.map((s) => ({
        id: s.id,
        name: s.name,
        isDefault: s.isDefault,
        imageUrl: `/trada/pacta/api/signing-assets/${encodeURIComponent(s.id)}/image`,
        updatedAt: s.updatedAt,
      })),
      signingPresets: [
        ...stamps.map((asset) => this.toSigningPresetRecord(asset, false)),
        ...signatures.map((asset) => this.toSigningPresetRecord(asset, false)),
      ],
      pendingAttributionCount,
    }
  }

  async listSigningPresetsForActor(
    actor: PactaActor,
    options: { includeImageData?: boolean } = {},
  ): Promise<SigningPresetRecord[]> {
    const includeImageData = options.includeImageData ?? false
    const [stamps, signatures] = await Promise.all([
      listFolioSigningAssets(this.pool, {
        kind: 'stamp',
        enabledOnly: true,
        includeImageData,
      }),
      listFolioSigningAssets(this.pool, {
        kind: 'signature',
        enabledOnly: true,
        ownerAuthUserId: actor.authUserId,
        includeImageData,
      }),
    ])

    return [
      ...stamps.map((asset) => this.toSigningPresetRecord(asset, includeImageData)),
      ...signatures.map((asset) => this.toSigningPresetRecord(asset, includeImageData)),
    ]
  }

  async getSigningAssetImage(
    actor: PactaActor,
    assetId: string,
  ): Promise<{ mimeType: string; bytes: Buffer; etag: string }> {
    const asset = await getFolioSigningAssetById(this.pool, assetId)
    if (!asset || !asset.enabled) throw new HttpError(404, '签章资源不存在')
    if (
      asset.kind === 'signature' &&
      asset.ownerAuthUserId &&
      asset.ownerAuthUserId !== actor.authUserId &&
      !hasPactaPermission(actor, 'pacta.admin.stamps') &&
      !actor.isPlatformAdmin
    ) {
      throw new HttpError(403, '无权访问他人电子签名')
    }
    const parsed = parseDataUrlBytes(asset.imageData)
    if (!parsed) throw new HttpError(404, '签章图像数据无效')
    return { mimeType: parsed.mimeType, bytes: parsed.bytes, etag: asset.imageHash }
  }

  async buildDocumentBootstrap(
    actor: PactaActor,
    options: { includeImageData?: boolean } = {},
  ): Promise<DocumentBootstrapLike> {
    const [catalog, signingPresets, contracts] = await Promise.all([
      this.loadCatalog(actor),
      this.listSigningPresetsForActor(actor, { includeImageData: options.includeImageData }),
      listPriceFreeFolioContracts(this.pool, { status: 'active', contractKinds: ['sale', 'purchase'] }),
    ])

    const masterData: MasterDataSet = {
      customers: catalog.customers.map((c) => ({
        id: c.id,
        name: c.name,
        shortName: c.shortName,
      })),
      upstreamCompanies: catalog.upstreamCompanies.map((u) => ({
        id: u.id,
        name: u.name,
        shortName: u.shortName,
      })),
      serviceCompanies: catalog.serviceCompanies.map((s) => ({
        id: s.id,
        name: s.name,
        shortName: s.shortName,
      })),
      products: catalog.products.map((p) => ({
        id: p.id,
        officialName: p.officialName,
        aliasName: p.aliasName,
        specification: p.specification,
        unit: p.packageUnit,
        requiresContract: p.requiresContract,
      })),
      contracts: contracts.map((c) => ({
        id: c.id,
        customerId: c.counterpartyEntityIds[0] ?? '',
        contractNumber: resolvePrintableContractRef(c.title, c.code),
        contractType: c.contractKind === 'purchase' ? 'upstream' : 'downstream',
        addedDate: c.effectiveDate ?? c.createdAt.slice(0, 10),
        description: c.title,
        folioCode: c.code,
        customerGroupId: c.customerGroupId,
      })),
      warehouses: catalog.locations.map((l) => ({
        id: l.id,
        customerId: l.entityIds[0] ?? '',
        destinationName: l.region || l.name,
        warehouseName: l.name,
        receiverName: l.receiverName,
        receiverPhone: l.receiverPhone,
        receiverAddress: l.receiverAddress,
      })),
    }

    const mySig = signingPresets.find((p) => p.kind === 'signature' && p.userId === actor.authUserId)

    return {
      authUserId: actor.authUserId,
      currentUser: {
        id: actor.authUserId,
        username: actor.username,
        name: actor.displayName,
        signatureImage: mySig?.imageData,
      },
      masterData,
      documentDefaults: {
        operatorName: actor.displayName,
        operatorPhone: actor.phone,
      },
      signingPresets,
    }
  }

  async getPreferences(actor: PactaActor): Promise<{
    profile: PactaUserProfileRecord
    signatures: Array<{ id: string; name: string; isDefault: boolean; imageUrl: string; updatedAt: string }>
  }> {
    const [rowRes, sigs] = await Promise.all([
      this.pool.query<QueryResultRow & Record<string, unknown>>(
        `SELECT * FROM pacta.user_profiles WHERE auth_user_id = $1`,
        [actor.authUserId],
      ),
      listFolioSigningAssets(this.pool, {
        kind: 'signature',
        enabledOnly: true,
        ownerAuthUserId: actor.authUserId,
        includeImageData: false,
      }),
    ])
    const profile = this.buildUserProfileRecord(actor, rowRes.rows[0])

    return {
      profile,
      signatures: sigs.map((s) => ({
        id: s.id,
        name: s.name,
        isDefault: s.isDefault,
        imageUrl: `/trada/pacta/api/signing-assets/${encodeURIComponent(s.id)}/image`,
        updatedAt: s.updatedAt,
      })),
    }
  }

  async updatePreferences(
    actor: PactaActor,
    input: {
      phone?: string
      defaultCustomerGroupId?: string | null
      customerHeaderDefaults?: Record<string, { pickupServiceEntityId: string; deliveryServiceEntityId: string }>
      favoriteWarehouseIds?: string[]
    },
  ): Promise<PactaUserProfileRecord> {
    const current = (await this.getPreferences(actor)).profile
    const phone = input.phone !== undefined ? input.phone.trim() : current.phone
    const defaultCustomerGroupId =
      input.defaultCustomerGroupId !== undefined ? input.defaultCustomerGroupId || null : current.defaultCustomerGroupId
    const customerHeaderDefaults = input.customerHeaderDefaults ?? current.customerHeaderDefaults
    const favoriteWarehouseIds = input.favoriteWarehouseIds ?? current.favoriteWarehouseIds

    await this.pool.query(
      `UPDATE pacta.user_profiles
       SET phone = $2,
           default_customer_group_id = $3,
           customer_header_defaults = $4::jsonb,
           favorite_warehouse_ids = $5::jsonb,
           updated_at = now()
       WHERE auth_user_id = $1`,
      [
        actor.authUserId,
        phone,
        defaultCustomerGroupId,
        JSON.stringify(customerHeaderDefaults),
        JSON.stringify(favoriteWarehouseIds),
      ],
    )
    return (await this.getPreferences(actor)).profile
  }

  async upsertPersonalSignature(
    actor: PactaActor,
    input: { name?: string; imageData: string },
  ): Promise<{ id: string; name: string; imageUrl: string }> {
    if (!input.imageData || !input.imageData.startsWith('data:image/')) {
      throw new HttpError(400, '请上传有效的签名图片（PNG/JPEG/WebP/SVG）')
    }
    const existing = await listFolioSigningAssets(this.pool, {
      kind: 'signature',
      enabledOnly: true,
      ownerAuthUserId: actor.authUserId,
      includeImageData: false,
    })

    if (existing.length > 0) {
      const target = existing[0]!
      const updated = await replaceFolioSigningAssetImage(this.pool, target.id, {
        imageData: input.imageData,
        sourceApp: 'pacta',
      })
      if (!updated) throw new HttpError(404, '个人签名不存在')
      if (input.name?.trim() && input.name.trim() !== target.name) {
        await updateFolioSigningAsset(this.pool, target.id, { name: input.name.trim() })
      }
      return {
        id: updated.id,
        name: input.name?.trim() || updated.name,
        imageUrl: `/trada/pacta/api/signing-assets/${encodeURIComponent(updated.id)}/image`,
      }
    }

    const created = await createFolioSigningAsset(this.pool, {
      kind: 'signature',
      name: input.name?.trim() || `${actor.displayName} 电子签名`,
      ownerAuthUserId: actor.authUserId,
      imageData: input.imageData,
      documentSides: ['pickup'],
      isDefault: true,
      enabled: true,
      sourceApp: 'pacta',
    })
    return {
      id: created.id,
      name: created.name,
      imageUrl: `/trada/pacta/api/signing-assets/${encodeURIComponent(created.id)}/image`,
    }
  }

  async deletePersonalSignature(actor: PactaActor, assetId: string): Promise<void> {
    const asset = await getFolioSigningAssetById(this.pool, assetId)
    if (!asset || asset.kind !== 'signature') throw new HttpError(404, '个人签名不存在')
    if (asset.ownerAuthUserId !== actor.authUserId && !hasPactaPermission(actor, 'pacta.admin.stamps') && !actor.isPlatformAdmin) {
      throw new HttpError(403, '无权删除他人电子签名')
    }
    await deleteFolioSigningAsset(this.pool, assetId)
  }

  // --- Admin Settings APIs ---

  async listUsers(): Promise<PactaUserProfileRecord[]> {
    const rows = (
      await this.pool.query<QueryResultRow & Record<string, unknown>>(
        `SELECT * FROM pacta.user_profiles ORDER BY updated_at DESC, username ASC`,
      )
    ).rows
    return rows.map((row) => ({
      authUserId: String(row.auth_user_id),
      username: String(row.username ?? ''),
      displayName: String(row.display_name ?? row.username ?? ''),
      role: row.role === 'admin' ? 'admin' : 'dispatcher',
      phone: String(row.phone ?? ''),
      customerGroupIds: Array.isArray(row.customer_group_ids) ? (row.customer_group_ids as string[]) : [],
      defaultCustomerGroupId: (row.default_customer_group_id as string | null) ?? null,
      customerHeaderDefaults:
        row.customer_header_defaults && typeof row.customer_header_defaults === 'object'
          ? (row.customer_header_defaults as Record<string, { pickupServiceEntityId: string; deliveryServiceEntityId: string }>)
          : {},
      favoriteWarehouseIds: Array.isArray(row.favorite_warehouse_ids) ? (row.favorite_warehouse_ids as string[]) : [],
      updatedAt: toIso(row.updated_at),
    }))
  }

  async upsertUserPermission(
    actor: PactaActor,
    targetAuthUserId: string,
    input: {
      username?: string
      displayName?: string
      role: PactaRole
      customerGroupIds: string[]
    },
  ): Promise<PactaUserProfileRecord> {
    if (!targetAuthUserId.trim()) throw new HttpError(400, '账号标识无效')
    const role: PactaRole = input.role === 'admin' ? 'admin' : 'dispatcher'
    const groups = [...new Set(input.customerGroupIds.filter((g) => typeof g === 'string' && g.trim().length > 0))]

    await this.withTransaction(async (client) => {
      await client.query(
        `INSERT INTO pacta.user_profiles (auth_user_id, username, display_name, role, customer_group_ids, updated_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, now())
         ON CONFLICT (auth_user_id) DO UPDATE
           SET role = EXCLUDED.role,
               customer_group_ids = EXCLUDED.customer_group_ids,
               username = CASE WHEN EXCLUDED.username <> '' THEN EXCLUDED.username ELSE pacta.user_profiles.username END,
               display_name = CASE WHEN EXCLUDED.display_name <> '' THEN EXCLUDED.display_name ELSE pacta.user_profiles.display_name END,
               updated_at = now()`,
        [targetAuthUserId.trim(), input.username?.trim() ?? '', input.displayName?.trim() ?? '', role, JSON.stringify(groups)],
      )
      await this.writeAudit(client, actor.authUserId, 'update_user_permission', 'user_profile', targetAuthUserId.trim(), {
        role,
        customerGroupIds: groups,
      })
    })

    const users = await this.listUsers()
    return users.find((u) => u.authUserId === targetAuthUserId.trim())!
  }

  async listCompanyStamps(): Promise<
    Array<{
      id: string
      name: string
      entityId: string
      stampType: string
      documentSides: SigningDocumentSide[]
      defaultLayers: SigningDefaultLayers | null
      isDefault: boolean
      enabled: boolean
      imageUrl: string
      updatedAt: string
    }>
  > {
    const stamps = await listFolioSigningAssets(this.pool, {
      kind: 'stamp',
      includeImageData: false,
    })
    return stamps.map((s) => ({
      id: s.id,
      name: s.name,
      entityId: s.entityId,
      stampType: s.stampType,
      documentSides: s.documentSides,
      defaultLayers: s.defaultLayers,
      isDefault: s.isDefault,
      enabled: s.enabled,
      imageUrl: `/trada/pacta/api/signing-assets/${encodeURIComponent(s.id)}/image`,
      updatedAt: s.updatedAt,
    }))
  }

  async createCompanyStamp(
    actor: PactaActor,
    input: {
      name: string
      entityId: string
      imageData: string
      documentSides?: SigningDocumentSide[]
      defaultLayers?: SigningDefaultLayers | null
      isDefault?: boolean
    },
  ) {
    if (!input.name?.trim()) throw new HttpError(400, '印章名称不能为空')
    if (!input.entityId?.trim()) throw new HttpError(400, '请选择所属我方主体')
    if (!input.imageData?.startsWith('data:image/')) throw new HttpError(400, '请上传有效的印章图片')
    const folderId = await ensureFolderForEntity(this.pool, input.entityId.trim())
    const created = await createFolioSigningAsset(this.pool, {
      kind: 'stamp',
      stampType: 'shipping',
      name: input.name.trim(),
      folderId,
      entityId: input.entityId.trim(),
      imageData: input.imageData,
      documentSides: input.documentSides?.length ? input.documentSides : ['pickup', 'delivery'],
      defaultLayers: input.defaultLayers ?? null,
      isDefault: input.isDefault ?? true,
      enabled: true,
      sourceApp: 'pacta',
    })
    await this.writeAudit(this.pool, actor.authUserId, 'create_stamp', 'signing_asset', created.id, {
      name: created.name,
      entityId: created.entityId,
    })
    return {
      id: created.id,
      name: created.name,
      entityId: created.entityId,
      stampType: created.stampType,
      documentSides: created.documentSides,
      defaultLayers: created.defaultLayers,
      isDefault: created.isDefault,
      enabled: created.enabled,
      imageUrl: `/trada/pacta/api/signing-assets/${encodeURIComponent(created.id)}/image`,
      updatedAt: created.updatedAt,
    }
  }

  async updateCompanyStamp(
    actor: PactaActor,
    id: string,
    input: {
      name?: string
      documentSides?: SigningDocumentSide[]
      defaultLayers?: SigningDefaultLayers | null
      isDefault?: boolean
      enabled?: boolean
    },
  ) {
    const updated = await updateFolioSigningAsset(this.pool, id, input)
    if (!updated) throw new HttpError(404, '发运章不存在')
    await this.writeAudit(this.pool, actor.authUserId, 'update_stamp', 'signing_asset', id, {
      name: updated.name,
      enabled: updated.enabled,
    })
    return {
      id: updated.id,
      name: updated.name,
      entityId: updated.entityId,
      stampType: updated.stampType,
      documentSides: updated.documentSides,
      defaultLayers: updated.defaultLayers,
      isDefault: updated.isDefault,
      enabled: updated.enabled,
      imageUrl: `/trada/pacta/api/signing-assets/${encodeURIComponent(updated.id)}/image`,
      updatedAt: updated.updatedAt,
    }
  }

  async deleteCompanyStamp(actor: PactaActor, id: string): Promise<void> {
    await deleteFolioSigningAsset(this.pool, id)
    await this.writeAudit(this.pool, actor.authUserId, 'delete_stamp', 'signing_asset', id, {})
  }

  async getSyncStatus(): Promise<{
    totalBatches: number
    pactaNativeBatches: number
    formdeskSyncBatches: number
    pendingAttributionCount: number
    revisionAlertCount: number
    recentFormdeskBatches: Array<{
      id: string
      code: string
      exportRevision: number
      attributionStatus: PactaAttributionStatus
      attributionReason: string | null
      revisionAlert: string | null
      rawUpstreamContractNumber: string | null
      rawDownstreamContractNumber: string | null
      updatedAt: string
    }>
  }> {
    const rows = (
      await this.pool.query<QueryResultRow & Record<string, unknown>>(
        `SELECT id, code, source_kind, export_revision, attribution_status, attribution_reason,
                revision_alert, raw_upstream_contract_number, raw_downstream_contract_number, updated_at
         FROM pacta.dispatch_batches
         WHERE fulfillment_status <> 'cancelled'
         ORDER BY updated_at DESC`,
      )
    ).rows

    const formdeskRows = rows.filter((r) => r.source_kind === 'formdesk_sync')
    return {
      totalBatches: rows.length,
      pactaNativeBatches: rows.filter((r) => r.source_kind === 'pacta_native').length,
      formdeskSyncBatches: formdeskRows.length,
      pendingAttributionCount: rows.filter((r) => r.attribution_status === 'pending_attribution').length,
      revisionAlertCount: rows.filter((r) => Boolean(r.revision_alert)).length,
      recentFormdeskBatches: formdeskRows.slice(0, 20).map((r) => ({
        id: String(r.id),
        code: String(r.code),
        exportRevision: Number(r.export_revision ?? 1),
        attributionStatus: r.attribution_status as PactaAttributionStatus,
        attributionReason: (r.attribution_reason as string | null) ?? null,
        revisionAlert: (r.revision_alert as string | null) ?? null,
        rawUpstreamContractNumber: (r.raw_upstream_contract_number as string | null) ?? null,
        rawDownstreamContractNumber: (r.raw_downstream_contract_number as string | null) ?? null,
        updatedAt: toIso(r.updated_at),
      })),
    }
  }

  async rematchAllPending(actor: PactaActor): Promise<{ attempted: number; matched: number }> {
    const pending = await this.listDispatchBatches(actor, { attributionStatus: 'pending_attribution' })
    let matched = 0
    for (const batch of pending) {
      if (!batch.rawDownstreamContractNumber && !batch.rawUpstreamContractNumber) continue
      try {
        await this.confirmAttribution(actor, batch.id, { mode: 'auto_rematch' })
        matched += 1
      } catch {
        // Leave unmatched batches in queue
      }
    }
    return { attempted: pending.length, matched }
  }

  async listAuditLogs(limit = 50): Promise<PactaAuditLogView[]> {
    const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)))
    const rows = (
      await this.pool.query<QueryResultRow & Record<string, unknown>>(
        `SELECT id, actor_auth_user_id, action, target_type, target_id, detail_json, created_at
         FROM pacta.audit_logs
         ORDER BY created_at DESC
         LIMIT $1`,
        [safeLimit],
      )
    ).rows
    return rows.map((r) => ({
      id: String(r.id),
      actorAuthUserId: String(r.actor_auth_user_id),
      action: String(r.action),
      targetType: String(r.target_type),
      targetId: String(r.target_id),
      detail: (r.detail_json as Record<string, unknown>) ?? {},
      createdAt: toIso(r.created_at),
    }))
  }

  async nextCodePreview(kind: 'batches' | 'vehicles'): Promise<string> {
    return nextPactaCode(this.pool, kind)
  }

  private async loadVisibleContractIds(actor: PactaActor): Promise<Set<string> | null> {
    if (actor.isPlatformAdmin || hasPactaPermission(actor, 'pacta.customer_scope.all') || actor.customerGroupIds.length === 0) {
      return null
    }
    const contracts = await listPriceFreeFolioContracts(this.pool, {
      status: 'active',
      contractKinds: ['purchase', 'sale'],
    })
    return new Set(
      contracts
        .filter((c) => this.canAccessCustomerGroup(actor, c.customerGroupId))
        .map((c) => c.id),
    )
  }

  private async ensureActorCanMutateSupplyLink(
    actor: PactaActor,
    contractIds: Array<string | null | undefined>,
  ): Promise<void> {
    if (!hasPactaPermission(actor, 'pacta.fulfillment.write')) {
      throw new HttpError(403, '没有配货预占编辑权限')
    }
    const uniqueIds = [...new Set(contractIds.filter((id): id is string => Boolean(id && id.trim())))]
    for (const id of uniqueIds) {
      await this.ensureAccessibleContract(actor, id)
    }
  }

  async listSupplyLinks(
    actor: PactaActor,
    filters: { purchaseContractId?: string; salesContractId?: string; productId?: string } = {},
  ): Promise<FolioContractSupplyLink[]> {
    const [links, visibleIds] = await Promise.all([
      listFolioContractSupplyLinks(this.pool, { ...filters, status: 'active' }),
      this.loadVisibleContractIds(actor),
    ])
    if (!visibleIds) return links
    return links.filter(
      (l) =>
        visibleIds.has(l.salesContractId) &&
        (!l.purchaseContractId || visibleIds.has(l.purchaseContractId)),
    )
  }

  async createSupplyLink(
    actor: PactaActor,
    input: CreateFolioContractSupplyLinkInput,
  ): Promise<FolioContractSupplyLink> {
    await this.ensureActorCanMutateSupplyLink(actor, [input.salesContractId, input.purchaseContractId])
    try {
      const created = await createFolioContractSupplyLink(this.pool, {
        ...input,
        createdBy: actor.authUserId,
      })
      await this.writeAudit(this.pool, actor.authUserId, 'create_supply_link', 'contract_supply_link', created.id, {
        purchaseContractId: created.purchaseContractId,
        salesContractId: created.salesContractId,
        productId: created.productId,
      }).catch(() => {})
      return created
    } catch (error) {
      if (error instanceof FolioContractError) {
        throw new HttpError(error.status, error.message)
      }
      throw error
    }
  }

  async updateSupplyLink(
    actor: PactaActor,
    id: string,
    patch: Parameters<typeof updateFolioContractSupplyLink>[2],
  ): Promise<FolioContractSupplyLink> {
    const existingList = await listFolioContractSupplyLinks(this.pool, {})
    const existing = existingList.find((l) => l.id === id)
    if (!existing) {
      throw new HttpError(404, '供需预占记录不存在')
    }
    await this.ensureActorCanMutateSupplyLink(actor, [existing.salesContractId, existing.purchaseContractId])
    try {
      const updated = await updateFolioContractSupplyLink(this.pool, id, patch)
      await this.writeAudit(this.pool, actor.authUserId, 'update_supply_link', 'contract_supply_link', id, {
        plannedQuantity: updated.plannedQuantity,
        status: updated.status,
      }).catch(() => {})
      return updated
    } catch (error) {
      if (error instanceof FolioContractError) {
        throw new HttpError(error.status, error.message)
      }
      throw error
    }
  }

  async deleteSupplyLink(actor: PactaActor, id: string): Promise<void> {
    const existingList = await listFolioContractSupplyLinks(this.pool, {})
    const existing = existingList.find((l) => l.id === id)
    if (!existing) {
      throw new HttpError(404, '供需预占记录不存在')
    }
    await this.ensureActorCanMutateSupplyLink(actor, [existing.salesContractId, existing.purchaseContractId])
    await releaseFolioContractSupplyLink(this.pool, id)
    await this.writeAudit(this.pool, actor.authUserId, 'release_supply_link', 'contract_supply_link', id, {
      salesContractId: existing.salesContractId,
      purchaseContractId: existing.purchaseContractId,
    }).catch(() => {})
  }

  previewRatioSplit(input: {
    totalQuantity: number
    step?: number
    targets: Array<{ id: string; ratioPercent?: number; remainingCapacity?: number | null }>
    mode?: 'by_ratio' | 'rebalance_overflow'
  }) {
    if (input.mode === 'rebalance_overflow') {
      const requested = input.targets.map((t) => ({
        key: t.id,
        allocatedQty: Number(((input.totalQuantity * (t.ratioPercent ?? 0)) / 100).toFixed(4)),
        availableQty: t.remainingCapacity ?? null,
      }))
      return rebalanceOverflowQuantities(requested, input.step ?? 1)
    }
    return allocateByRatios(
      input.totalQuantity,
      input.targets.map((t) => ({ key: t.id, ratioPercent: t.ratioPercent ?? 0 })),
      { step: input.step ?? 1 },
    )
  }

  async listStockpileFifoSources(
    actor: PactaActor,
    params: { productId: string; warehouseFolioId?: string | null },
  ): Promise<StockpileFifoSourceOption[]> {
    const [sources, visibleIds] = await Promise.all([
      listStockpileFifoSources(this.pool, params),
      this.loadVisibleContractIds(actor),
    ])
    if (!visibleIds) return sources
    return sources.filter((s) => visibleIds.has(s.contractId))
  }

  async getAllocationMatrix(
    actor: PactaActor,
    params: {
      perspective: AllocationMatrixPerspective
      query?: string | null
      productId?: string | null
      warehouseId?: string | null
    },
  ): Promise<PriceFreeAllocationMatrixResult> {
    const visibleIds = await this.loadVisibleContractIds(actor)
    return buildPriceFreeAllocationMatrix(this.pool, {
      perspective: params.perspective,
      query: params.query,
      productId: params.productId,
      warehouseId: params.warehouseId,
      allowedContractIds: visibleIds,
    })
  }
}
