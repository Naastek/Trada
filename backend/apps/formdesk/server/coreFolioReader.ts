import type pg from 'pg'
import type {
  ContractRecord,
  CustomerRecord,
  FolioManagedMasterDataResource,
  MasterDataSet,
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
      const nameMatches = activeRecords.filter(
        (rec) =>
          !claimed.has(rec.id) &&
          rec.kind === 'products' &&
          (str(rec.fields['产品全名']) === officialName || str(rec.fields['产品名称']) === officialName),
      )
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
  const allowedCustomerIds = isRestrictedUser ? new Set(user?.customerIds ?? []) : null

  // Map folio_record_id -> local customer id so contracts & permissions resolve across legacy bindings
  const folioToLocalCustomerId = new Map<string, string>()
  const boundCustomerFolioIds = new Set<string>()
  const allowedGroupIds = new Set<string>()

  const customers: CustomerRecord[] = local.customers.map((customer) => {
    const folioId = resolveFolioId(mappingLookup, repository, 'customers', customer.id)
    folioToLocalCustomerId.set(folioId, customer.id)
    folioToLocalCustomerId.set(customer.id, customer.id)
    boundCustomerFolioIds.add(folioId)
    const rec = byId.get(folioId)
    if (allowedCustomerIds?.has(customer.id)) {
      for (const gid of groupIdsForRecord(rec)) allowedGroupIds.add(gid)
    }
    if (!rec) return customer
    const name = str(rec.fields['全名'] ?? rec.fields['集团名称']) || customer.name
    const shortName = str(rec.fields['简称']) || customer.shortName
    return { ...customer, name, shortName }
  })

  // Append newly created Folio customer entities for admins, or for restricted users explicitly granted that Folio ID
  for (const rec of catalog.records) {
    if (!isCustomerEntity(rec) || !isRecordActive(rec) || boundCustomerFolioIds.has(rec.id)) continue
    if (allowedCustomerIds && !allowedCustomerIds.has(rec.id)) continue
    const name = str(rec.fields['全名'])
    if (!name) continue
    folioToLocalCustomerId.set(rec.id, rec.id)
    if (allowedCustomerIds?.has(rec.id)) {
      for (const gid of groupIdsForRecord(rec)) allowedGroupIds.add(gid)
    }
    customers.push({
      id: rec.id,
      name,
      shortName: str(rec.fields['简称']) || name,
      pickupServiceCompanyId: '',
      deliveryServiceCompanyId: '',
    })
  }

  const boundServiceFolioIds = new Set<string>()
  const serviceCompanies: ServiceCompanyRecord[] = local.serviceCompanies.map((company) => {
    const folioId = resolveFolioId(mappingLookup, repository, 'serviceCompanies', company.id)
    boundServiceFolioIds.add(folioId)
    const rec = byId.get(folioId)
    if (!rec) return company
    const name = str(rec.fields['全名']) || company.name
    const shortName = str(rec.fields['简称']) || company.shortName
    return { ...company, name, shortName }
  })
  for (const rec of catalog.records) {
    if (!isServiceCompanyEntity(rec) || !isRecordActive(rec) || boundServiceFolioIds.has(rec.id)) continue
    const name = str(rec.fields['全名'])
    if (!name) continue
    serviceCompanies.push({ id: rec.id, name, shortName: str(rec.fields['简称']) || name })
  }

  const boundUpstreamFolioIds = new Set<string>()
  const upstreamCompanies: UpstreamCompanyRecord[] = local.upstreamCompanies.map((company) => {
    const folioId = resolveFolioId(mappingLookup, repository, 'upstreamCompanies', company.id)
    boundUpstreamFolioIds.add(folioId)
    const rec = byId.get(folioId)
    if (!rec) return company
    const name = str(rec.fields['全名']) || company.name
    const shortName = str(rec.fields['简称']) || company.shortName
    return { ...company, name, shortName }
  })
  for (const rec of catalog.records) {
    if (!isUpstreamCompanyEntity(rec) || !isRecordActive(rec) || boundUpstreamFolioIds.has(rec.id)) continue
    const name = str(rec.fields['全名'])
    if (!name) continue
    upstreamCompanies.push({ id: rec.id, name, shortName: str(rec.fields['简称']) || name })
  }

  const boundProductFolioIds = new Set<string>()
  const products: ProductRecord[] = local.products.map((product) => {
    const folioId = resolveFolioId(mappingLookup, repository, 'products', product.id)
    boundProductFolioIds.add(folioId)
    const rec = byId.get(folioId)
    if (!rec) return product
    const officialName = str(rec.fields['产品全名'] ?? rec.fields['产品名称']) || product.officialName
    const specification = extractProductSpecification(rec.fields) || product.specification
    const unit = product.unit || str(rec.fields['包装单位']) || '箱'
    return { ...product, officialName, specification, unit }
  })
  for (const rec of catalog.records) {
    if (rec.kind !== 'products' || !isRecordActive(rec) || boundProductFolioIds.has(rec.id)) continue
    const officialName = str(rec.fields['产品全名'] ?? rec.fields['产品名称'])
    if (!officialName) continue
    products.push({
      id: rec.id,
      officialName,
      aliasName: '',
      specification: extractProductSpecification(rec.fields),
      unit: str(rec.fields['包装单位']) || '箱',
      requiresContract: false,
    })
  }

  const boundWarehouseFolioIds = new Set<string>()
  const warehouses: WarehouseRecord[] = local.warehouses.map((warehouse) => {
    const folioId = resolveFolioId(mappingLookup, repository, 'warehouses', warehouse.id)
    boundWarehouseFolioIds.add(folioId)
    const rec = byId.get(folioId)
    if (!rec) return warehouse
    const warehouseName = str(rec.fields['仓库名称']) || warehouse.warehouseName
    const receiverName = str(rec.fields['联系人'] ?? rec.fields['收货联系人']) || warehouse.receiverName
    const receiverPhone = str(rec.fields['联系电话'] ?? rec.fields['收货电话']) || warehouse.receiverPhone
    const receiverAddress = str(rec.fields['详细地址']) || warehouse.receiverAddress
    return { ...warehouse, warehouseName, receiverName, receiverPhone, receiverAddress }
  })
  for (const rec of catalog.records) {
    if (rec.kind !== 'locations' || !isRecordActive(rec) || boundWarehouseFolioIds.has(rec.id)) continue
    if (isRestrictedUser) {
      const locationGroups = strArray(rec.fields['所属集团'])
      if (!locationGroups.some((gid) => allowedGroupIds.has(gid))) continue
    }
    const warehouseName = str(rec.fields['仓库名称'])
    if (!warehouseName) continue
    warehouses.push({
      id: rec.id,
      customerId: '',
      destinationName: str(rec.fields['所在地区']) || warehouseName,
      warehouseName,
      receiverName: str(rec.fields['联系人'] ?? rec.fields['收货联系人']),
      receiverPhone: str(rec.fields['联系电话'] ?? rec.fields['收货电话']),
      receiverAddress: str(rec.fields['详细地址']),
    })
  }

  const existingContractIds = new Set(local.contracts.map((c) => c.id))
  const existingContractNumbers = new Set(local.contracts.map((c) => c.contractNumber))
  const authorizedCoreContracts = coreContracts
    .map((contract) => {
      const mappedCustomerId = folioToLocalCustomerId.get(contract.customerId) ?? contract.customerId
      return { ...contract, customerId: mappedCustomerId }
    })
    .filter((contract) => {
      if (existingContractIds.has(contract.id) || existingContractNumbers.has(contract.contractNumber)) {
        return false
      }
      if (allowedCustomerIds) {
        return Boolean(contract.customerId) && allowedCustomerIds.has(contract.customerId)
      }
      return true
    })

  return {
    ...local,
    customers,
    serviceCompanies,
    upstreamCompanies,
    products,
    warehouses,
    contracts: [...local.contracts, ...authorizedCoreContracts],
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
