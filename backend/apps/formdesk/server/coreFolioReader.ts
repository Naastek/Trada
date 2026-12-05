import type pg from 'pg'
import {
  extractFolioProductSpecification,
  folioEntityName,
  folioEntityShortName,
  folioGroupName,
  folioLinkedGroupIds,
  folioLocationName,
  folioLocationRegion,
  folioProductShortOrFullName,
  folioStringArray,
  folioText,
  isFolioCustomerEntity,
  isFolioCustomerGroup,
  isFolioGoodsSupplierEntity,
  isFolioOwnEntity,
  isFolioRecordActive,
  isFolioSupplierOnlyGroup,
  resolvePrintableContractRef,
} from '@trada/core-db/folio-read'
import type {
  AssignableUserAccount,
  BootstrapPayload,
  ContractRecord,
  CustomerRecord,
  FolioManagedMasterDataResource,
  MasterDataSet,
  MasterDataVisibilityPayload,
  MasterDataVisibilityResource,
  ProductRecord,
  ServiceCompanyRecord,
  ShipFromWarehouseKind,
  ShipFromWarehouseOption,
  UpstreamCompanyRecord,
  UserRecord,
  WarehouseRecord,
} from '../shared/types.js'
import type { Repository } from './repository.js'

export interface CoreFolioRecord {
  id: string
  kind: string
  code: string | null
  version: number
  availability: string
  fields: Record<string, unknown>
}

export interface FolioConsumerCatalog {
  records: CoreFolioRecord[]
  mappings: Array<{
    sourceSystem: string
    sourceTable: string
    sourceRecordId: string
    recordId: string
    kind: string
  }>
}

export type CoreQueryable = Pick<pg.Pool, 'query'>

const RESOURCE_TABLE: Record<FolioManagedMasterDataResource, string> = {
  customers: 'customers',
  serviceCompanies: 'service_companies',
  upstreamCompanies: 'upstream_companies',
  products: 'products',
  warehouses: 'warehouses',
}

const RESOURCE_KIND: Record<FolioManagedMasterDataResource, string> = {
  customers: 'entities',
  serviceCompanies: 'entities',
  upstreamCompanies: 'entities',
  products: 'products',
  warehouses: 'locations',
}

const str = folioText
const strArray = folioStringArray
const isRecordActive = isFolioRecordActive

export const extractProductSpecification = extractFolioProductSpecification

export function isUnifiedFolioProduct(record: CoreFolioRecord): boolean {
  return record.kind === 'products' && str(record.fields['产品全名']).length > 0
}

/** Fails fast at startup if Core PostgreSQL or required `folio.*` tables are unreadable. */
export async function assertCoreFolioReadable(pool: CoreQueryable): Promise<void> {
  await pool.query('select 1 from folio.records limit 0')
  await pool.query('select 1 from folio.contracts limit 0')
}

const isCustomerEntity = isFolioCustomerEntity
const isServiceCompanyEntity = isFolioOwnEntity
const isUpstreamCompanyEntity = isFolioGoodsSupplierEntity

export async function listCoreFolioCustomerOptions(
  pool: CoreQueryable,
): Promise<Array<{ id: string; name: string; shortName: string; status: 'active' }>> {
  const result = await pool.query<{
    id: string
    kind: string
    availability: string
    fields: Record<string, unknown>
  }>(
    `select id, kind, availability, fields
     from folio.records
     where kind = 'entities' and availability = 'available'
     order by code asc nulls last, id asc`,
  )
  const customers: Array<{ id: string; name: string; shortName: string; status: 'active' }> = []
  for (const row of result.rows) {
    const rec = { kind: row.kind, availability: row.availability, fields: row.fields ?? {} }
    if (!isCustomerEntity(rec) || !isRecordActive(rec)) continue
    const name = folioEntityName(rec.fields)
    if (!name) continue
    customers.push({
      id: row.id,
      name,
      shortName: folioEntityShortName(rec.fields),
      status: 'active',
    })
  }
  return customers
}

function groupIdsForRecord(record: CoreFolioRecord | undefined): string[] {
  if (!record) return []
  if (record.kind === 'groups') return [record.id]
  return strArray(record.fields['所属集团'])
}

const EMPTY_MASTER_DATA: MasterDataSet = {
  customers: [],
  serviceCompanies: [],
  upstreamCompanies: [],
  products: [],
  contracts: [],
  warehouses: [],
}

export async function fetchCoreFolioCatalog(pool: CoreQueryable, repository?: Repository): Promise<FolioConsumerCatalog> {
  const result = await pool.query<{
    id: string
    kind: string
    code: string | null
    version: number
    availability: string
    fields: Record<string, unknown>
  }>(
    `select id, kind, code, version, availability, fields
     from folio.records
     order by kind asc, code asc nulls last, id asc`,
  )
  const records: CoreFolioRecord[] = result.rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    code: row.code,
    version: Number(row.version ?? 1),
    availability: row.availability,
    fields: row.fields ?? {},
  }))
  const byId = new Map(records.map((record) => [record.id, record]))

  const mappings: FolioConsumerCatalog['mappings'] = []
  const seen = new Set<string>()
  const pushMapping = (sourceTable: string, sourceRecordId: string, recordId: string, kind: string) => {
    const key = `${sourceTable}:${sourceRecordId}:${recordId}`
    if (seen.has(key)) return
    seen.add(key)
    mappings.push({ sourceSystem: 'formdesk', sourceTable, sourceRecordId, recordId, kind })
  }

  // Carry read-only historical legacy_source_id -> folio_record_id aliases (for 398-batch export evidence & pre-alignment prefs)
  if (repository?.listLegacyFolioAliases) {
    for (const alias of repository.listLegacyFolioAliases()) {
      const table = RESOURCE_TABLE[alias.resourceType]
      const fallbackKind = RESOURCE_KIND[alias.resourceType]
      if (!table || !fallbackKind) continue
      const targetKind = byId.get(alias.folioRecordId)?.kind ?? fallbackKind
      pushMapping(table, alias.legacySourceId, alias.folioRecordId, targetKind)
    }
  }

  for (const record of records) {
    if (record.kind === 'entities') {
      if (isServiceCompanyEntity(record)) pushMapping('service_companies', record.id, record.id, 'entities')
      if (isCustomerEntity(record)) pushMapping('customers', record.id, record.id, 'entities')
      if (isUpstreamCompanyEntity(record)) pushMapping('upstream_companies', record.id, record.id, 'entities')
    } else if (record.kind === 'locations') {
      pushMapping('warehouses', record.id, record.id, 'locations')
    } else if (record.kind === 'products') {
      pushMapping('products', record.id, record.id, 'products')
    }
  }

  return { records, mappings }
}

function formatVersionTimestamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') return value
  return ''
}

export async function fetchCoreBootstrapVersion(pool: CoreQueryable): Promise<string | null> {
  try {
    const result = await pool.query<{
      records_cnt?: unknown
      records_ts?: unknown
      contracts_cnt?: unknown
      contracts_ts?: unknown
      signing_cnt?: unknown
      signing_ts?: unknown
    }>(
      `select
         (select count(*) from folio.records) as records_cnt,
         (select max(updated_at) from folio.records) as records_ts,
         (select count(*) from folio.contracts where status = 'active') as contracts_cnt,
         (select max(updated_at) from folio.contracts where status = 'active') as contracts_ts,
         (select count(*) from folio.signing_assets) as signing_cnt,
         (select max(updated_at) from folio.signing_assets) as signing_ts`,
    )
    const row = result.rows[0]
    if (
      !row ||
      row.records_cnt === undefined ||
      row.contracts_cnt === undefined ||
      row.signing_cnt === undefined
    ) {
      return null
    }
    return [
      'v2',
      `${row.records_cnt}:${formatVersionTimestamp(row.records_ts)}`,
      `${row.contracts_cnt}:${formatVersionTimestamp(row.contracts_ts)}`,
      `${row.signing_cnt}:${formatVersionTimestamp(row.signing_ts)}`,
    ].join('|')
  } catch {
    return null
  }
}

export async function loadCoreContracts(pool: CoreQueryable): Promise<ContractRecord[]> {
  const result = await pool.query<{
    id: string
    code: string
    title: string
    contract_kind: string
    customer_group_id: string | null
    signed_date: string | Date | null
    created_at: string | Date
    counterparty_entity_id: string | null
  }>(
    `select
       c.id,
       c.code,
       c.title,
       c.contract_kind,
       c.customer_group_id,
       c.signed_date,
       c.created_at,
       cp.entity_id as counterparty_entity_id
     from folio.contracts c
     left join (
       select distinct on (contract_id) contract_id, entity_id
       from folio.contract_parties
       where party_side = 'counterparty'
       order by contract_id, sort_order asc
     ) cp on cp.contract_id = c.id
     where c.status = 'active'
     order by c.created_at desc, c.code desc`,
  )
  return result.rows.map((row) => {
    const rawDate = row.signed_date ?? row.created_at
    const addedDate = rawDate instanceof Date ? rawDate.toISOString().slice(0, 10) : String(rawDate ?? '').slice(0, 10)
    const contractType = row.contract_kind === 'purchase' ? 'upstream' : row.contract_kind === 'sale' ? 'downstream' : 'general'
    return {
      id: row.id,
      customerId: row.counterparty_entity_id ?? '',
      contractNumber: resolvePrintableContractRef(row.title, row.code),
      contractType,
      addedDate,
      description: row.title,
      folioCode: row.code,
      customerGroupId: row.customer_group_id ?? null,
    }
  })
}

export interface OverlayCoreOptions {
  repository?: Repository
  user?: UserRecord
  catalog?: FolioConsumerCatalog
}

function buildMappingLookup(catalog: FolioConsumerCatalog) {
  const lookup = new Map<string, string>()
  for (const mapping of catalog.mappings) {
    if (mapping.sourceSystem !== 'formdesk') continue
    const key = `${mapping.sourceTable}:${mapping.sourceRecordId}`
    if (!lookup.has(key)) lookup.set(key, mapping.recordId)
  }
  return lookup
}

function resolveFolioId(
  mappingLookup: Map<string, string>,
  repository: Repository | undefined,
  resource: FolioManagedMasterDataResource,
  localId: string,
): string {
  const alias = repository?.resolveLegacyFolioAlias?.(resource, localId)
  if (alias) return alias
  return mappingLookup.get(`${RESOURCE_TABLE[resource]}:${localId}`) ?? localId
}

export function canonicalizeFolioId(
  catalog: FolioConsumerCatalog | undefined,
  resource: FolioManagedMasterDataResource,
  id: string,
): string {
  const trimmed = id.trim()
  if (!trimmed || !catalog) return trimmed
  const table = RESOURCE_TABLE[resource]
  const match = catalog.mappings.find(
    (m) => m.sourceSystem === 'formdesk' && m.sourceTable === table && m.sourceRecordId === trimmed,
  )
  return match?.recordId ?? trimmed
}

export function canonicalizeBootstrapForCore(
  bootstrap: BootstrapPayload,
  catalog: FolioConsumerCatalog,
): BootstrapPayload {
  const byId = new Map(catalog.records.map((rec) => [rec.id, rec]))
  const mappingLookup = buildMappingLookup(catalog)
  const mapId = (resource: FolioManagedMasterDataResource, id: string) => {
    const trimmed = id.trim()
    if (!trimmed) return trimmed
    return mappingLookup.get(`${RESOURCE_TABLE[resource]}:${trimmed}`) ?? trimmed
  }

  let customersByGroupId: Map<string, string[]> | null = null
  const getCustomersByGroupId = () => {
    if (customersByGroupId) return customersByGroupId
    customersByGroupId = new Map<string, string[]>()
    for (const candidate of catalog.records) {
      if (!isCustomerEntity(candidate) || !isRecordActive(candidate)) continue
      for (const gid of groupIdsForRecord(candidate)) {
        const list = customersByGroupId.get(gid)
        if (list) list.push(candidate.id)
        else customersByGroupId.set(gid, [candidate.id])
      }
    }
    return customersByGroupId
  }

  const expandCustomerIds = (rawIds: string[] | undefined): string[] | undefined => {
    if (!rawIds) return undefined
    const resolved = new Set<string>()
    for (const rawId of rawIds) {
      const canonical = mapId('customers', rawId)
      const rec = byId.get(canonical)
      if (rec?.kind === 'groups') {
        for (const customerId of getCustomersByGroupId().get(rec.id) ?? []) {
          resolved.add(customerId)
        }
      } else {
        resolved.add(canonical)
      }
    }
    return [...resolved]
  }

  const canonicalHeaders: Record<string, { pickupServiceCompanyId: string; deliveryServiceCompanyId: string }> = {}
  for (const [custId, prefs] of Object.entries(bootstrap.customerHeaderDefaults ?? {})) {
    const canonicalCust = mapId('customers', custId)
    canonicalHeaders[canonicalCust] = {
      pickupServiceCompanyId: prefs.pickupServiceCompanyId ? mapId('serviceCompanies', prefs.pickupServiceCompanyId) : '',
      deliveryServiceCompanyId: prefs.deliveryServiceCompanyId ? mapId('serviceCompanies', prefs.deliveryServiceCompanyId) : '',
    }
  }

  return {
    ...bootstrap,
    currentUser: {
      ...bootstrap.currentUser,
      ...(bootstrap.currentUser.customerIds ? { customerIds: expandCustomerIds(bootstrap.currentUser.customerIds) } : {}),
      ...(bootstrap.currentUser.favoriteProductIds
        ? {
            favoriteProductIds: [
              ...new Set(bootstrap.currentUser.favoriteProductIds.map((pid) => mapId('products', pid))),
            ],
          }
        : {}),
    },
    signingPresets: bootstrap.signingPresets.map((preset) => ({
      ...preset,
      ...(preset.serviceCompanyId
        ? { serviceCompanyId: mapId('serviceCompanies', preset.serviceCompanyId) }
        : {}),
    })),
    ...(bootstrap.customerHeaderDefaults ? { customerHeaderDefaults: canonicalHeaders } : {}),
  }
}

export function applyCoreMasterDataOverlay(
  catalog: FolioConsumerCatalog,
  coreContracts: ContractRecord[],
  local: MasterDataSet,
  options: Omit<OverlayCoreOptions, 'catalog'> = {},
): MasterDataSet {
  const { repository, user } = options
  const byId = new Map(catalog.records.map((record) => [record.id, record]))
  const mappingLookup = buildMappingLookup(catalog)
  const hasScopeAll = !user || (
    user.modulePermissions
      ? user.modulePermissions.effectivePermissionKeys.includes('formdesk.customers.scopeAll')
      : user.role === 'admin'
  )
  const isRestrictedUser = !hasScopeAll

  // Reverse lookup: table:folioId -> local legacy IDs (for joining pre-migration FormDesk-only settings)
  const folioToLegacyIds = new Map<string, string[]>()
  for (const m of catalog.mappings) {
    if (m.sourceSystem !== 'formdesk' || m.sourceRecordId === m.recordId) continue
    const key = `${m.sourceTable}:${m.recordId}`
    const list = folioToLegacyIds.get(key) ?? []
    list.push(m.sourceRecordId)
    folioToLegacyIds.set(key, list)
  }

  // Resolve restricted user's allowed customer IDs into canonical Folio entity UUIDs (expanding legacy group grants)
  const allowedCustomerIds = isRestrictedUser ? new Set<string>() : null
  const allowedGroupIds = new Set<string>()
  if (allowedCustomerIds) {
    for (const rawId of user?.customerIds ?? []) {
      const canonical = resolveFolioId(mappingLookup, repository, 'customers', rawId)
      const rec = byId.get(canonical)
      if (rec?.kind === 'groups') {
        allowedGroupIds.add(rec.id)
        for (const candidate of catalog.records) {
          if (isCustomerEntity(candidate) && isRecordActive(candidate) && groupIdsForRecord(candidate).includes(rec.id)) {
            allowedCustomerIds.add(candidate.id)
          }
        }
      } else {
        allowedCustomerIds.add(canonical)
        for (const gid of groupIdsForRecord(rec)) allowedGroupIds.add(gid)
      }
    }
  }

  // 1. Customers: purely active Folio customer entities keyed by Folio UUID (never fall back to local shadow table)
  const customers: CustomerRecord[] = []
  for (const rec of catalog.records) {
    if (!isCustomerEntity(rec) || !isRecordActive(rec)) continue
    if (allowedCustomerIds && !allowedCustomerIds.has(rec.id)) continue
    const name = folioEntityName(rec.fields)
    if (!name) continue
    customers.push({
      id: rec.id,
      name,
      shortName: folioEntityShortName(rec.fields),
      pickupServiceCompanyId: '',
      deliveryServiceCompanyId: '',
    })
  }

  // 2. Service companies: purely active Folio own entities keyed by Folio UUID, honoring visibility configs
  const serviceCompanies: ServiceCompanyRecord[] = []
  for (const rec of catalog.records) {
    if (!isServiceCompanyEntity(rec) || !isRecordActive(rec)) continue
    const name = folioEntityName(rec.fields)
    if (!name) continue
    const legacyIds = folioToLegacyIds.get(`service_companies:${rec.id}`) ?? []
    if (isRestrictedUser && user) {
      const explicitUsers =
        repository?.getConfiguredMasterDataVisibility?.('serviceCompanies', rec.id) ??
        legacyIds
          .map((id) => repository?.getConfiguredMasterDataVisibility?.('serviceCompanies', id))
          .find((configured): configured is string[] => configured !== null && configured !== undefined) ??
        null
      if (explicitUsers !== null && !explicitUsers.includes(user.id)) {
        continue
      }
    }
    serviceCompanies.push({ id: rec.id, name, shortName: folioEntityShortName(rec.fields) })
  }

  // 3. Upstream companies: purely active Folio supplier entities keyed by Folio UUID
  const upstreamCompanies: UpstreamCompanyRecord[] = []
  for (const rec of catalog.records) {
    if (!isUpstreamCompanyEntity(rec) || !isRecordActive(rec)) continue
    const name = folioEntityName(rec.fields)
    if (!name) continue
    upstreamCompanies.push({ id: rec.id, name, shortName: folioEntityShortName(rec.fields) })
  }

  // 4. Products: purely active Folio products keyed by Folio UUID + FormDesk-only product settings
  const productSettings = repository?.listProductSettings?.() ?? {}
  const products: ProductRecord[] = []
  for (const rec of catalog.records) {
    if (rec.kind !== 'products' || !isRecordActive(rec)) continue
    const officialName = folioProductShortOrFullName(rec.fields)
    if (!officialName) continue
    const legacyIds = folioToLegacyIds.get(`products:${rec.id}`) ?? []
    const custom =
      productSettings[rec.id] ??
      legacyIds.map((id) => productSettings[id]).find(Boolean)
    products.push({
      id: rec.id,
      officialName,
      aliasName: custom ? custom.aliasName : '',
      specification: extractProductSpecification(rec.fields),
      unit: custom?.unit || str(rec.fields['包装单位']) || '箱',
      requiresContract: custom ? custom.requiresContract : false,
    })
  }

  // 5. Warehouses: purely active Folio customer-receiving locations (excluding Stoka supplier-only groups), keyed by Folio UUID
  const warehouseCustomerLinks = repository?.listWarehouseCustomerLinks?.() ?? {}
  const supplierOnlyGroupIds = new Set(
    catalog.records
      .filter((rec) => isFolioSupplierOnlyGroup(rec))
      .map((rec) => rec.id),
  )

  const warehouses: WarehouseRecord[] = []
  for (const rec of catalog.records) {
    if (rec.kind !== 'locations' || !isRecordActive(rec)) continue
    const locationGroups = folioLinkedGroupIds(rec.fields)
    if (locationGroups.some((gid) => supplierOnlyGroupIds.has(gid))) continue
    const legacyIds = folioToLegacyIds.get(`warehouses:${rec.id}`) ?? []
    const linkedRawCustomer =
      warehouseCustomerLinks[rec.id] ??
      legacyIds.map((id) => warehouseCustomerLinks[id]).find(Boolean) ??
      ''
    let mappedCustomerId = ''
    if (linkedRawCustomer) {
      const canonicalCustomer = resolveFolioId(mappingLookup, repository, 'customers', linkedRawCustomer)
      if (byId.get(canonicalCustomer)?.kind === 'entities') {
        mappedCustomerId = canonicalCustomer
      }
    }
    if (isRestrictedUser) {
      const groupAllowed = locationGroups.some((gid) => allowedGroupIds.has(gid))
      const directCustomerAllowed = Boolean(mappedCustomerId && allowedCustomerIds?.has(mappedCustomerId))
      if (!groupAllowed && !directCustomerAllowed) continue
    }
    const warehouseName = folioLocationName(rec.fields)
    if (!warehouseName) continue
    warehouses.push({
      id: rec.id,
      customerId: mappedCustomerId,
      destinationName: folioLocationRegion(rec.fields) || warehouseName,
      warehouseName,
      receiverName: str(rec.fields['联系人'] ?? rec.fields['收货联系人']),
      receiverPhone: str(rec.fields['联系电话'] ?? rec.fields['收货电话']),
      receiverAddress: str(rec.fields['详细地址']),
    })
  }
  void local

  // 6. Contracts: purely active Folio contracts keyed by Folio contract UUID
  const contractCustomerLinks = repository?.listContractCustomerLinks?.() ?? {}
  const groupToCustomerId = new Map<string, string>()
  for (const customer of customers) {
    const rec = byId.get(customer.id)
    if (!rec || rec.kind !== 'entities') continue
    for (const gid of groupIdsForRecord(rec)) {
      if (!groupToCustomerId.has(gid)) groupToCustomerId.set(gid, customer.id)
    }
  }

  const authorizedCoreContracts = coreContracts
    .map((contract) => {
      const directCounterparty = contract.customerId
        ? resolveFolioId(mappingLookup, repository, 'customers', contract.customerId)
        : ''
      const linkedCustomer = contractCustomerLinks[contract.id]
        ? resolveFolioId(mappingLookup, repository, 'customers', contractCustomerLinks[contract.id]!)
        : ''
      const mappedCustomerId =
        directCounterparty ||
        linkedCustomer ||
        (contract.customerGroupId ? groupToCustomerId.get(contract.customerGroupId) ?? '' : '')
      const groupRec = contract.customerGroupId ? byId.get(contract.customerGroupId) : undefined
      const customerGroupName = groupRec ? folioGroupName(groupRec.fields) || undefined : undefined
      return {
        ...contract,
        customerId: mappedCustomerId,
        ...(customerGroupName ? { customerGroupName } : {}),
      }
    })
    .filter((contract) => {
      if (allowedCustomerIds) {
        if (contract.contractType === 'upstream') return true
        const directOk = Boolean(contract.customerId) && allowedCustomerIds.has(contract.customerId)
        const groupOk = Boolean(contract.customerGroupId) && allowedGroupIds.has(contract.customerGroupId!)
        return directOk || groupOk
      }
      return true
    })

  return {
    customers,
    serviceCompanies,
    upstreamCompanies,
    products,
    warehouses,
    contracts: authorizedCoreContracts,
  }
}

export async function overlayCoreMasterData(
  pool: CoreQueryable,
  local: MasterDataSet,
  options: OverlayCoreOptions = {},
): Promise<MasterDataSet> {
  const { repository, user } = options
  const [catalog, coreContracts] = await Promise.all([
    options.catalog ? Promise.resolve(options.catalog) : fetchCoreFolioCatalog(pool, repository),
    loadCoreContracts(pool),
  ])
  return applyCoreMasterDataOverlay(catalog, coreContracts, local, { repository, user })
}

function includeRecordInFolioCatalog(resource: FolioManagedMasterDataResource, record: CoreFolioRecord): boolean {
  if (!isRecordActive(record)) return false
  if (resource === 'customers') return isCustomerEntity(record)
  if (resource === 'serviceCompanies') return isServiceCompanyEntity(record)
  if (resource === 'upstreamCompanies') return isUpstreamCompanyEntity(record)
  if (resource === 'products') return record.kind === 'products' || record.kind === 'skus'
  if (resource === 'warehouses') return record.kind === 'locations'
  return false
}

export function buildFolioCatalogForUser(
  repository: Repository,
  resource: FolioManagedMasterDataResource,
  user: UserRecord,
  data: FolioConsumerCatalog,
) {
  const table = RESOURCE_TABLE[resource]
  const overlaid = applyCoreMasterDataOverlay(data, [], repository.listSharedCatalog(user), { repository, user })
  const visibleSources = overlaid[resource]
  const visibleSourceIds = new Set(visibleSources.map((item) => item.id))

  const pendingBindings = visibleSources.flatMap((item) => {
    const metadata = repository.getFolioBindingMetadata(resource, item.id)
    return metadata?.status === 'pending'
      ? [{ folioRecordId: metadata.folioRecordId, sourceRecordId: item.id, ...(metadata.legacyGroupId ? { legacyGroupId: metadata.legacyGroupId } : {}) }]
      : []
  })
  const pendingSourceIds = new Set(pendingBindings.map((item) => item.sourceRecordId))
  const allMappings = data.mappings.filter(
    (item) => item.sourceSystem === 'formdesk' && item.sourceTable === table,
  )
  let mappings = allMappings.filter((item) => !pendingSourceIds.has(item.sourceRecordId))
  for (const pending of pendingBindings) {
    if (pending.legacyGroupId) {
      mappings.push({
        sourceSystem: 'formdesk',
        sourceTable: table,
        sourceRecordId: pending.sourceRecordId,
        recordId: pending.legacyGroupId,
        kind: 'groups',
      })
    }
  }

  const retainedRecordIds = new Set([
    ...allMappings.map((item) => item.recordId),
    ...pendingBindings.flatMap((item) => (item.legacyGroupId ? [item.legacyGroupId] : [])),
    ...pendingBindings.map((item) => item.folioRecordId),
  ])

  let records = data.records.filter(
    (item) => includeRecordInFolioCatalog(resource, item) || retainedRecordIds.has(item.id),
  )

  const hasScopeAll = user.modulePermissions
    ? user.modulePermissions.effectivePermissionKeys.includes('formdesk.customers.scopeAll')
    : user.role === 'admin'
  if (!hasScopeAll && (resource === 'customers' || resource === 'serviceCompanies')) {
    mappings = mappings.filter((item) => visibleSourceIds.has(item.sourceRecordId))
    const visibleFolioRecordIds = new Set([
      ...mappings.map((item) => item.recordId),
      ...pendingBindings.map((item) => item.folioRecordId),
    ])
    records = records.filter((item) => visibleFolioRecordIds.has(item.id))
  }

  // Include parent groups so settings and identity checks can display group names without exposing them as customers
  const groupIds = new Set(
    records.flatMap((record) => strArray(record.fields['所属集团'])),
  )
  const includedIds = new Set(records.map((record) => record.id))
  const parentGroups = data.records
    .filter((record) => record.kind === 'groups' && groupIds.has(record.id) && !includedIds.has(record.id))
    .map((record) => ({
      ...record,
      fields: { 集团名称: record.fields['集团名称'], 简称: record.fields['简称'] },
    }))
  records = [...records, ...parentGroups]

  const expectedKind = RESOURCE_KIND[resource]
  const validRecordIds = new Set(records.map((record) => record.id))
  const resolvedBindings = mappings
    .filter((item) => validRecordIds.has(item.recordId))
    .map((item) => ({ folioRecordId: item.recordId, sourceRecordId: item.sourceRecordId }))

  return {
    records,
    boundRecordIds: [...new Set(resolvedBindings.map((item) => item.folioRecordId))],
    bindings: resolvedBindings,
    pendingBindings,
    unmappedSourceIds: visibleSources
      .map((item) => item.id)
      .filter((sourceId) => {
        if (resolvedBindings.some((binding) => binding.sourceRecordId === sourceId)) return false
        return !records.some((record) => record.id === sourceId && record.kind === expectedKind)
      }),
  }
}

export function buildCoreMasterDataVisibility(
  repository: Repository,
  resource: MasterDataVisibilityResource,
  catalog: FolioConsumerCatalog,
  eligibleAccounts?: AssignableUserAccount[],
): MasterDataVisibilityPayload {
  const users = repository.listAssignableUsers(eligibleAccounts)
  const allRecords = applyCoreMasterDataOverlay(catalog, [], EMPTY_MASTER_DATA, { repository })[resource]
  const visibleIdsByUser = new Map<string, Set<string>>()

  for (const user of users) {
    const fullUser = repository.getUserById(user.id)
    if (!fullUser) continue
    const visible = applyCoreMasterDataOverlay(catalog, [], EMPTY_MASTER_DATA, { repository, user: fullUser })[resource]
    visibleIdsByUser.set(user.id, new Set(visible.map((record) => record.id)))
  }

  const assignments = Object.fromEntries(
    allRecords.map((record) => [
      record.id,
      users.flatMap((user) => (visibleIdsByUser.get(user.id)?.has(record.id) ? [user.id] : [])),
    ]),
  )

  return { resource, users, assignments }
}

function normalizeShipFromKey(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[（）()\s]+/g, '')
    .replace(/(?:港口大仓|港口仓|大仓|仓库|仓|库|港)$/g, '')
    .trim()
}

function stripXsyPrefix(key: string): string {
  return key.replace(/^星双耀/, '')
}

function shipFromKindSortOrder(kind: ShipFromWarehouseKind): number {
  if (kind === 'xsy_port_warehouse') return 0
  if (kind === 'supplier_factory') return 1
  return 2
}

/**
 * Lists Folio locations eligible as ship-from warehouses (星双耀港口大仓 & supplier factories).
 * Strictly excludes customer-group locations and customer-linked warehouses.
 */
export function listCoreShipFromWarehouses(
  catalog: FolioConsumerCatalog,
  repository?: Repository,
): ShipFromWarehouseOption[] {
  const byId = new Map(catalog.records.map((rec) => [rec.id, rec]))
  const customerGroupIds = new Set<string>()
  const xsyGroupIds = new Set<string>()
  const supplierGroupIds = new Set<string>()
  const groupNames = new Map<string, string>()

  for (const rec of catalog.records) {
    if (rec.kind !== 'groups' || !isRecordActive(rec)) continue
    const name = folioGroupName(rec.fields) || rec.code || rec.id
    groupNames.set(rec.id, name)
    if (isFolioCustomerGroup(rec)) {
      customerGroupIds.add(rec.id)
    } else if (name.includes('星双耀')) {
      xsyGroupIds.add(rec.id)
    } else if (isFolioSupplierOnlyGroup(rec)) {
      supplierGroupIds.add(rec.id)
    }
  }

  const warehouseCustomerLinks = repository?.listWarehouseCustomerLinks?.() ?? {}
  const folioToLegacyIds = new Map<string, string[]>()
  for (const m of catalog.mappings) {
    if (m.sourceSystem !== 'formdesk' || m.sourceTable !== 'warehouses' || m.sourceRecordId === m.recordId) continue
    const list = folioToLegacyIds.get(m.recordId) ?? []
    list.push(m.sourceRecordId)
    folioToLegacyIds.set(m.recordId, list)
  }

  const options: ShipFromWarehouseOption[] = []
  for (const rec of catalog.records) {
    if (rec.kind !== 'locations' || !isRecordActive(rec)) continue
    const linkedGroups = folioLinkedGroupIds(rec.fields)
    if (linkedGroups.some((gid) => customerGroupIds.has(gid))) continue

    const legacyIds = folioToLegacyIds.get(rec.id) ?? []
    const linkedCustomer =
      warehouseCustomerLinks[rec.id] ??
      legacyIds.map((id) => warehouseCustomerLinks[id]).find(Boolean) ??
      ''
    if (linkedCustomer) continue

    const warehouseName = folioLocationName(rec.fields)
    if (!warehouseName) continue
    const region = folioLocationRegion(rec.fields)

    let warehouseKind: ShipFromWarehouseKind | null = null
    let primaryGroupId: string | null = null

    const matchedXsyGroup = linkedGroups.find((gid) => xsyGroupIds.has(gid))
    const matchedSupplierGroup = linkedGroups.find((gid) => supplierGroupIds.has(gid))
    if (matchedXsyGroup || warehouseName.includes('星双耀')) {
      warehouseKind = 'xsy_port_warehouse'
      primaryGroupId = matchedXsyGroup ?? linkedGroups[0] ?? null
    } else if (
      matchedSupplierGroup ||
      (linkedGroups.length === 0 && (warehouseName.includes('工厂') || region.includes('工厂')))
    ) {
      warehouseKind = 'supplier_factory'
      primaryGroupId = matchedSupplierGroup ?? linkedGroups[0] ?? null
    }

    if (!warehouseKind) continue
    const groupRec = primaryGroupId ? byId.get(primaryGroupId) : undefined
    const groupName =
      (primaryGroupId ? groupNames.get(primaryGroupId) : undefined) ??
      (groupRec ? folioGroupName(groupRec.fields) : '') ??
      ''

    options.push({
      id: rec.id,
      code: rec.code,
      warehouseName,
      region,
      groupId: primaryGroupId,
      groupName,
      warehouseKind,
    })
  }

  return options.sort((a, b) => {
    const kindDiff = shipFromKindSortOrder(a.warehouseKind) - shipFromKindSortOrder(b.warehouseKind)
    if (kindDiff !== 0) return kindDiff
    const codeDiff = (a.code ?? '').localeCompare(b.code ?? '')
    if (codeDiff !== 0) return codeDiff
    return a.warehouseName.localeCompare(b.warehouseName, 'zh-Hans-CN')
  })
}

export function matchCoreShipFromWarehouse(
  catalog: FolioConsumerCatalog,
  rawWarehouseName: string | null | undefined,
  repository?: Repository,
): {
  shipFromWarehouseId: string | null
  shipFromWarehouseKind: ShipFromWarehouseKind
  shipFromWarehouseRaw: string | null
  ambiguous: boolean
} {
  const raw = rawWarehouseName?.trim() ?? ''
  if (!raw) {
    return {
      shipFromWarehouseId: null,
      shipFromWarehouseKind: 'external_other',
      shipFromWarehouseRaw: null,
      ambiguous: false,
    }
  }

  const candidates = listCoreShipFromWarehouses(catalog, repository)
  const exactClean = raw.normalize('NFKC').replace(/[（）()\s]+/g, '')
  const exactMatches = candidates.filter(
    (c) => c.warehouseName.normalize('NFKC').replace(/[（）()\s]+/g, '') === exactClean,
  )
  if (exactMatches.length === 1) {
    return {
      shipFromWarehouseId: exactMatches[0]!.id,
      shipFromWarehouseKind: exactMatches[0]!.warehouseKind,
      shipFromWarehouseRaw: raw,
      ambiguous: false,
    }
  }

  const rawKey = normalizeShipFromKey(raw)
  if (!rawKey) {
    return {
      shipFromWarehouseId: null,
      shipFromWarehouseKind: 'external_other',
      shipFromWarehouseRaw: raw,
      ambiguous: false,
    }
  }
  const rawKeys = [...new Set([rawKey, stripXsyPrefix(rawKey)].filter(Boolean))]
  const keyMatches = candidates.filter((c) => {
    const nameKey = normalizeShipFromKey(c.warehouseName)
    const candidateKeys = new Set([nameKey, stripXsyPrefix(nameKey)].filter(Boolean))
    if (c.warehouseKind === 'xsy_port_warehouse' && c.region) {
      const regionKey = normalizeShipFromKey(c.region)
      if (regionKey) candidateKeys.add(regionKey)
    }
    return rawKeys.some((rk) => candidateKeys.has(rk))
  })

  if (keyMatches.length === 1) {
    return {
      shipFromWarehouseId: keyMatches[0]!.id,
      shipFromWarehouseKind: keyMatches[0]!.warehouseKind,
      shipFromWarehouseRaw: raw,
      ambiguous: false,
    }
  }

  return {
    shipFromWarehouseId: null,
    shipFromWarehouseKind: 'external_other',
    shipFromWarehouseRaw: raw,
    ambiguous: keyMatches.length > 1,
  }
}
