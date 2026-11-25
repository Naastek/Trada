import type pg from 'pg'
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

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function strArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

function isRecordActive(record: CoreFolioRecord): boolean {
  return record.availability === 'available' && !['停用', '归档'].includes(str(record.fields['资料状态']))
}

function normalizeSpecKey(value: string): string {
  return value.replace(/\s+/g, '').toLowerCase()
}

function normalizeWarehouseMatchKey(value: string): string {
  return value
    .replace(/[（）()]/g, '')
    .replace(/\s+/g, '')
    .replace(/(?:仓库?|库)$/, '')
    .trim()
}

export function extractProductSpecification(fields: Record<string, unknown>): string {
  const derived = str(fields['规格名称'])
  if (derived && derived !== '待完善规格') return derived

  const packageUnit = str(fields['包装单位'])
  const contentAmount = num(fields['每包装净含量'])
  const contentUnit = str(fields['计量单位'])
  if (contentAmount !== null && contentUnit) {
    return `${contentAmount} ${contentUnit}${packageUnit ? `/${packageUnit}` : ''}`
  }

  const netWeightAmount = num(fields['每包装净重'])
  const netWeightUnit = str(fields['净重单位'])
  if (netWeightAmount !== null && netWeightUnit) {
    return `${netWeightAmount} ${netWeightUnit}${packageUnit ? `/${packageUnit}` : ''}`
  }

  return str(fields['规格型号'] ?? fields['包装规格'])
}

export function isUnifiedFolioProduct(record: CoreFolioRecord): boolean {
  return record.kind === 'products' && str(record.fields['产品全名']).length > 0
}

/** Fails fast at startup if Core PostgreSQL or required `folio.*` tables are unreadable. */
export async function assertCoreFolioReadable(pool: CoreQueryable): Promise<void> {
  await pool.query('select 1 from folio.records limit 0')
  await pool.query('select 1 from folio.contracts limit 0')
}

function isCustomerEntity(record: CoreFolioRecord): boolean {
  return (
    record.kind === 'entities' &&
    strArray(record.fields['主体用途']).includes('往来主体') &&
    strArray(record.fields['往来角色']).includes('客户')
  )
}

function isServiceCompanyEntity(record: CoreFolioRecord): boolean {
  return record.kind === 'entities' && strArray(record.fields['主体用途']).includes('我方主体')
}

function isUpstreamCompanyEntity(record: CoreFolioRecord): boolean {
  return record.kind === 'entities' && strArray(record.fields['往来角色']).includes('供应商')
}

function groupIdsForRecord(record: CoreFolioRecord | undefined): string[] {
  if (!record) return []
  if (record.kind === 'groups') return [record.id]
  return strArray(record.fields['所属集团'])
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
  const activeRecords = records.filter(isRecordActive)

  const mappings: FolioConsumerCatalog['mappings'] = []
  const seen = new Set<string>()
  const boundSourceByTable = new Map<string, Map<string, string>>()
  const boundFolioByTable = new Map<string, Set<string>>()
  const pushMapping = (sourceTable: string, sourceRecordId: string, recordId: string, kind: string) => {
    const key = `${sourceTable}:${sourceRecordId}:${recordId}`
    if (seen.has(key)) return
    seen.add(key)
    mappings.push({ sourceSystem: 'formdesk', sourceTable, sourceRecordId, recordId, kind })
    if (!boundSourceByTable.has(sourceTable)) boundSourceByTable.set(sourceTable, new Map())
    boundSourceByTable.get(sourceTable)!.set(sourceRecordId, recordId)
    if (!boundFolioByTable.has(sourceTable)) boundFolioByTable.set(sourceTable, new Set())
    boundFolioByTable.get(sourceTable)!.add(recordId)
  }

  if (repository) {
    const localAll = repository.listMasterData()
    const resourceTables: Array<[FolioManagedMasterDataResource, string, string]> = [
      ['customers', 'customers', 'entities'],
      ['serviceCompanies', 'service_companies', 'entities'],
      ['upstreamCompanies', 'upstream_companies', 'entities'],
      ['products', 'products', 'products'],
      ['warehouses', 'warehouses', 'locations'],
    ]

    // Pass 1: Carry over explicit legacy source_id <-> folio_record_id bindings from formdesk.sqlite
    for (const [resource, table, fallbackKind] of resourceTables) {
      for (const row of localAll[resource]) {
        const meta = repository.getFolioBindingMetadata(resource, row.id)
        if (meta?.folioRecordId) {
          const targetKind = byId.get(meta.folioRecordId)?.kind ?? fallbackKind
          pushMapping(table, row.id, meta.folioRecordId, targetKind)
        }
      }
    }

    // Pass 2: Deterministically resolve historical unbound SQLite rows (whose mappings previously lived in Folio SQLite)
    const claimedFolio = (table: string) => boundFolioByTable.get(table) ?? new Set<string>()
    const isBound = (table: string, id: string) => boundSourceByTable.get(table)?.has(id) === true

    for (const customer of localAll.customers) {
      if (isBound('customers', customer.id)) continue
      const name = customer.name.trim()
      if (!name) continue
      const claimed = claimedFolio('customers')
      const entityMatches = activeRecords.filter(
        (rec) => !claimed.has(rec.id) && isCustomerEntity(rec) && str(rec.fields['全名']) === name,
      )
      if (entityMatches.length === 1) {
        pushMapping('customers', customer.id, entityMatches[0].id, 'entities')
        continue
      }
      const groupMatches = activeRecords.filter(
        (rec) => !claimed.has(rec.id) && rec.kind === 'groups' && str(rec.fields['集团名称']) === name,
      )
      if (groupMatches.length === 1) {
        pushMapping('customers', customer.id, groupMatches[0].id, 'groups')
      }
    }

    for (const company of localAll.serviceCompanies) {
      if (isBound('service_companies', company.id)) continue
      const name = company.name.trim()
      if (!name) continue
      const claimed = claimedFolio('service_companies')
      const matches = activeRecords.filter(
        (rec) => !claimed.has(rec.id) && isServiceCompanyEntity(rec) && str(rec.fields['全名']) === name,
      )
      if (matches.length === 1) {
        pushMapping('service_companies', company.id, matches[0].id, 'entities')
      }
    }

    for (const company of localAll.upstreamCompanies) {
      if (isBound('upstream_companies', company.id)) continue
      const name = company.name.trim()
      if (!name) continue
      const claimed = claimedFolio('upstream_companies')
      const matches = activeRecords.filter(
        (rec) => !claimed.has(rec.id) && isUpstreamCompanyEntity(rec) && str(rec.fields['全名']) === name,
      )
      if (matches.length === 1) {
        pushMapping('upstream_companies', company.id, matches[0].id, 'entities')
      }
    }

    for (const product of localAll.products) {
      if (isBound('products', product.id)) continue
      const officialName = product.officialName.trim()
      if (!officialName) continue
      const claimed = claimedFolio('products')
      const matchName = (rec: CoreFolioRecord) =>
        !claimed.has(rec.id) &&
        rec.kind === 'products' &&
        (str(rec.fields['产品全名']) === officialName || str(rec.fields['产品名称']) === officialName)
      const activeNameMatches = activeRecords.filter(matchName)
      const nameMatches = activeNameMatches.length > 0 ? activeNameMatches : records.filter(matchName)
      if (nameMatches.length === 1) {
        pushMapping('products', product.id, nameMatches[0].id, 'products')
        continue
      }
      if (nameMatches.length > 1 && product.specification.trim()) {
        const specKey = normalizeSpecKey(product.specification)
        const specMatches = nameMatches.filter(
          (rec) => normalizeSpecKey(extractProductSpecification(rec.fields)) === specKey,
        )
        if (specMatches.length === 1) {
          pushMapping('products', product.id, specMatches[0].id, 'products')
        }
      }
    }

    // Warehouses: strictly respect customer group ownership — never cross-customer fallback by name.
    const customerFolioMap = boundSourceByTable.get('customers') ?? new Map<string, string>()
    for (const warehouse of localAll.warehouses) {
      if (isBound('warehouses', warehouse.id)) continue
      const customerFolioId = customerFolioMap.get(warehouse.customerId)
      const customerGroupIds = groupIdsForRecord(customerFolioId ? byId.get(customerFolioId) : undefined)
      if (customerGroupIds.length === 0) continue

      const key = normalizeWarehouseMatchKey(warehouse.warehouseName || warehouse.destinationName)
      if (!key) continue
      const claimed = claimedFolio('warehouses')
      const groupMatches = activeRecords.filter(
        (rec) =>
          !claimed.has(rec.id) &&
          rec.kind === 'locations' &&
          strArray(rec.fields['所属集团']).some((gid) => customerGroupIds.includes(gid)) &&
          normalizeWarehouseMatchKey(str(rec.fields['仓库名称'])) === key,
      )
      if (groupMatches.length === 1) {
        pushMapping('warehouses', warehouse.id, groupMatches[0].id, 'locations')
        continue
      }
      if (groupMatches.length > 1) {
        const address = warehouse.receiverAddress.trim()
        const receiver = warehouse.receiverName.trim()
        const refined = groupMatches.filter(
          (rec) =>
            (address && str(rec.fields['详细地址']) === address) ||
            (receiver && str(rec.fields['联系人'] ?? rec.fields['收货联系人']) === receiver),
        )
        if (refined.length === 1) {
          pushMapping('warehouses', warehouse.id, refined[0].id, 'locations')
        }
      }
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

export async function loadCoreContracts(pool: CoreQueryable): Promise<ContractRecord[]> {
  const result = await pool.query<{
    id: string
    code: string
    title: string
    original_contract_number: string | null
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
       c.original_contract_number,
       c.contract_kind,
       c.customer_group_id,
       c.signed_date,
       c.created_at,
       (select cp.entity_id from folio.contract_parties cp where cp.contract_id = c.id and cp.party_side = 'counterparty' order by cp.sort_order asc limit 1) as counterparty_entity_id
     from folio.contracts c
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
      contractNumber: str(row.original_contract_number) || row.code,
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
  const explicit = repository?.getFolioBindingMetadata(resource, localId)?.folioRecordId
  if (explicit) return explicit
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
  const mapId = (resource: FolioManagedMasterDataResource, id: string) =>
    canonicalizeFolioId(catalog, resource, id)

  const expandCustomerIds = (rawIds: string[] | undefined): string[] | undefined => {
    if (!rawIds) return undefined
    const resolved = new Set<string>()
    for (const rawId of rawIds) {
      const canonical = mapId('customers', rawId)
      const rec = byId.get(canonical)
      if (rec?.kind === 'groups') {
        for (const candidate of catalog.records) {
          if (isCustomerEntity(candidate) && isRecordActive(candidate) && groupIdsForRecord(candidate).includes(rec.id)) {
            resolved.add(candidate.id)
          }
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
  const isRestrictedUser = Boolean(user && user.role !== 'admin')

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

  // 1. Customers: purely active Folio customer entities keyed by Folio UUID
  const hasCoreCustomers = catalog.records.some(isCustomerEntity)
  const customers: CustomerRecord[] = []
  if (hasCoreCustomers) {
    for (const rec of catalog.records) {
      if (!isCustomerEntity(rec) || !isRecordActive(rec)) continue
      if (allowedCustomerIds && !allowedCustomerIds.has(rec.id)) continue
      const name = str(rec.fields['全名'])
      if (!name) continue
      customers.push({
        id: rec.id,
        name,
        shortName: str(rec.fields['简称']) || name,
        pickupServiceCompanyId: '',
        deliveryServiceCompanyId: '',
      })
    }
  } else {
    customers.push(...local.customers)
  }

  // 2. Service companies: purely active Folio own entities keyed by Folio UUID, honoring visibility configs
  const hasCoreServiceCompanies = catalog.records.some(isServiceCompanyEntity)
  const linkedCoreServiceCompanyIds = new Set<string>()
  const allowedCoreServiceCompanyIds = new Set<string>()
  if (isRestrictedUser && user && hasCoreServiceCompanies) {
    const rawUserCustomerIds = new Set(user.customerIds ?? [])
    const allLocalCustomers = repository ? repository.listMasterData().customers : local.customers
    for (const customer of allLocalCustomers) {
      const linkedRawIds = [customer.pickupServiceCompanyId, customer.deliveryServiceCompanyId].filter(
        (id): id is string => Boolean(id),
      )
      if (linkedRawIds.length === 0) continue
      const canonicalCustomerId = resolveFolioId(mappingLookup, repository, 'customers', customer.id)
      const customerRec = byId.get(canonicalCustomerId)
      const customerAllowed = customerRec?.kind === 'groups'
        ? allowedGroupIds.has(customerRec.id) || rawUserCustomerIds.has(customer.id)
        : Boolean(allowedCustomerIds?.has(canonicalCustomerId)) || rawUserCustomerIds.has(customer.id)
      for (const rawServiceId of linkedRawIds) {
        const canonicalServiceId = resolveFolioId(mappingLookup, repository, 'serviceCompanies', rawServiceId)
        linkedCoreServiceCompanyIds.add(canonicalServiceId)
        if (customerAllowed) allowedCoreServiceCompanyIds.add(canonicalServiceId)
      }
    }
  }
  const serviceCompanies: ServiceCompanyRecord[] = []
  if (hasCoreServiceCompanies) {
    for (const rec of catalog.records) {
      if (!isServiceCompanyEntity(rec) || !isRecordActive(rec)) continue
      const name = str(rec.fields['全名'])
      if (!name) continue
      const legacyIds = folioToLegacyIds.get(`service_companies:${rec.id}`) ?? []
      // Respect explicit local folio_source_availability archival without confusing permission filtering for archival
      const boundSourceId = repository?.findFolioBindingSource?.('serviceCompanies', rec.id)
      const isLocallyArchived = [...new Set([rec.id, ...legacyIds, ...(boundSourceId ? [boundSourceId] : [])])].some(
        (id) => repository?.isFolioSourceArchived?.('serviceCompanies', id) === true,
      )
      if (isLocallyArchived) continue
      if (isRestrictedUser && user) {
        const explicitUsers =
          repository?.getConfiguredMasterDataVisibility?.('serviceCompanies', rec.id) ??
          legacyIds
            .map((id) => repository?.getConfiguredMasterDataVisibility?.('serviceCompanies', id))
            .find((configured): configured is string[] => configured !== null && configured !== undefined) ??
          null
        if (explicitUsers !== null) {
          if (!explicitUsers.includes(user.id)) continue
        } else if (linkedCoreServiceCompanyIds.has(rec.id) && !allowedCoreServiceCompanyIds.has(rec.id)) {
          continue
        }
      }
      serviceCompanies.push({ id: rec.id, name, shortName: str(rec.fields['简称']) || name })
    }
  } else {
    serviceCompanies.push(...local.serviceCompanies)
  }

  // 3. Upstream companies: purely active Folio supplier entities keyed by Folio UUID
  const hasCoreUpstream = catalog.records.some(isUpstreamCompanyEntity)
  const upstreamCompanies: UpstreamCompanyRecord[] = []
  if (hasCoreUpstream) {
    for (const rec of catalog.records) {
      if (!isUpstreamCompanyEntity(rec) || !isRecordActive(rec)) continue
      const name = str(rec.fields['全名'])
      if (!name) continue
      upstreamCompanies.push({ id: rec.id, name, shortName: str(rec.fields['简称']) || name })
    }
  } else {
    upstreamCompanies.push(...local.upstreamCompanies)
  }

  // 4. Products: purely active Folio products keyed by Folio UUID + FormDesk-only product settings
  const hasCoreProducts = catalog.records.some((rec) => rec.kind === 'products')
  const productSettings = repository?.listProductSettings?.() ?? {}
  const localProductById = new Map(local.products.map((p) => [p.id, p]))
  const products: ProductRecord[] = []
  if (hasCoreProducts) {
    for (const rec of catalog.records) {
      if (rec.kind !== 'products' || !isRecordActive(rec)) continue
      const officialName = str(rec.fields['产品全名'] ?? rec.fields['产品名称'])
      if (!officialName) continue
      const legacyIds = folioToLegacyIds.get(`products:${rec.id}`) ?? []
      const legacyProduct = legacyIds.map((id) => localProductById.get(id)).find(Boolean)
      const custom =
        productSettings[rec.id] ??
        legacyIds.map((id) => productSettings[id]).find(Boolean)
      products.push({
        id: rec.id,
        officialName,
        aliasName: custom ? custom.aliasName : (legacyProduct?.aliasName ?? ''),
        specification: extractProductSpecification(rec.fields),
        unit: (custom?.unit || legacyProduct?.unit) || str(rec.fields['包装单位']) || '箱',
        requiresContract: custom ? custom.requiresContract : (legacyProduct?.requiresContract ?? false),
      })
    }
  } else {
    products.push(...local.products)
  }

  // 5. Warehouses: purely active Folio customer-receiving locations (excluding Stoka supplier-only groups), keyed by Folio UUID
  const hasCoreLocations = catalog.records.some((rec) => rec.kind === 'locations')
  const warehouseCustomerLinks = repository?.listWarehouseCustomerLinks?.() ?? {}
  const localWarehouseById = new Map(local.warehouses.map((w) => [w.id, w]))
  const supplierOnlyGroupIds = new Set(
    catalog.records
      .filter(
        (rec) =>
          rec.kind === 'groups' &&
          strArray(rec.fields['往来角色']).includes('供应商') &&
          !strArray(rec.fields['往来角色']).includes('客户'),
      )
      .map((rec) => rec.id),
  )

  const warehouses: WarehouseRecord[] = []
  if (hasCoreLocations) {
    for (const rec of catalog.records) {
      if (rec.kind !== 'locations' || !isRecordActive(rec)) continue
      const locationGroups = strArray(rec.fields['所属集团'])
      if (locationGroups.some((gid) => supplierOnlyGroupIds.has(gid))) continue
      const legacyIds = folioToLegacyIds.get(`warehouses:${rec.id}`) ?? []
      const legacyWh = legacyIds.map((id) => localWarehouseById.get(id)).find(Boolean)
      const linkedRawCustomer =
        warehouseCustomerLinks[rec.id] ??
        legacyIds.map((id) => warehouseCustomerLinks[id]).find(Boolean) ??
        legacyWh?.customerId ??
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
      const warehouseName = str(rec.fields['仓库名称'])
      if (!warehouseName) continue
      warehouses.push({
        id: rec.id,
        customerId: mappedCustomerId,
        destinationName: str(rec.fields['所在地区']) || warehouseName,
        warehouseName,
        receiverName: str(rec.fields['联系人'] ?? rec.fields['收货联系人']),
        receiverPhone: str(rec.fields['联系电话'] ?? rec.fields['收货电话']),
        receiverAddress: str(rec.fields['详细地址']),
      })
    }
  } else {
    warehouses.push(...local.warehouses)
  }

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
      const customerGroupName = groupRec ? str(groupRec.fields['集团名称']) : undefined
      return {
        ...contract,
        customerId: mappedCustomerId,
        ...(customerGroupName ? { customerGroupName } : {}),
      }
    })
    .filter((contract) => {
      if (allowedCustomerIds) {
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

  if (user.role !== 'admin' && (resource === 'customers' || resource === 'serviceCompanies')) {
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
  const localAll = repository.listMasterData()
  const allRecords = applyCoreMasterDataOverlay(catalog, [], localAll, { repository })[resource]
  const visibleIdsByUser = new Map<string, Set<string>>()

  for (const user of users) {
    const fullUser = repository.getUserById(user.id)
    if (!fullUser) continue
    const visible = applyCoreMasterDataOverlay(catalog, [], localAll, { repository, user: fullUser })[resource]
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
