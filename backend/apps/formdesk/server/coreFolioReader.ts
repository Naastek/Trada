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

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function strArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

function isRecordActive(record: CoreFolioRecord): boolean {
  return record.availability === 'available' && !['停用', '归档'].includes(str(record.fields['资料状态']))
}

export function isUnifiedFolioProduct(record: CoreFolioRecord): boolean {
  return record.kind === 'products' && str(record.fields['产品全名']).length > 0
}

/** Fails fast at startup if Core PostgreSQL or required `folio.*` tables are unreadable. */
export async function assertCoreFolioReadable(pool: CoreQueryable): Promise<void> {
  await pool.query('select 1 from folio.records limit 0')
  await pool.query('select 1 from folio.contracts limit 0')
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

  const mappings: FolioConsumerCatalog['mappings'] = []
  const seen = new Set<string>()
  const pushMapping = (sourceTable: string, sourceRecordId: string, recordId: string, kind: string) => {
    const key = `${sourceTable}:${sourceRecordId}:${recordId}`
    if (seen.has(key)) return
    seen.add(key)
    mappings.push({ sourceSystem: 'formdesk', sourceTable, sourceRecordId, recordId, kind })
  }

  // Carry over legacy source_id <-> folio_record_id bindings from formdesk.sqlite
  if (repository) {
    const localAll = repository.listMasterData()
    const resourceTables: Array<[FolioManagedMasterDataResource, string, string]> = [
      ['customers', 'customers', 'entities'],
      ['serviceCompanies', 'service_companies', 'entities'],
      ['upstreamCompanies', 'upstream_companies', 'entities'],
      ['products', 'products', 'products'],
      ['warehouses', 'warehouses', 'locations'],
    ]
    for (const [resource, table, kind] of resourceTables) {
      for (const row of localAll[resource]) {
        const meta = repository.getFolioBindingMetadata(resource, row.id)
        if (meta?.folioRecordId) {
          pushMapping(table, row.id, meta.folioRecordId, kind)
        }
      }
    }
  }

  for (const record of records) {
    const table =
      record.kind === 'entities'
        ? 'customers'
        : record.kind === 'locations'
          ? 'warehouses'
          : record.kind
    pushMapping(table, record.id, record.id, record.kind)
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
}

function resolveFolioIdForLocal(
  repository: Repository | undefined,
  resource: FolioManagedMasterDataResource,
  localId: string,
): string {
  return repository?.getFolioBindingMetadata(resource, localId)?.folioRecordId ?? localId
}

export async function overlayCoreMasterData(
  pool: CoreQueryable,
  local: MasterDataSet,
  options: OverlayCoreOptions = {},
): Promise<MasterDataSet> {
  const { repository, user } = options
  const [catalog, coreContracts] = await Promise.all([
    fetchCoreFolioCatalog(pool, repository),
    loadCoreContracts(pool),
  ])
  const byId = new Map(catalog.records.map((record) => [record.id, record]))
  const isRestrictedUser = Boolean(user && user.role !== 'admin')
  const allowedCustomerIds = isRestrictedUser ? new Set(user?.customerIds ?? []) : null

  // Map folio_record_id -> local customer id so contracts & permissions resolve across legacy bindings
  const folioToLocalCustomerId = new Map<string, string>()
  const boundCustomerFolioIds = new Set<string>()
  const customers: CustomerRecord[] = local.customers.map((customer) => {
    const folioId = resolveFolioIdForLocal(repository, 'customers', customer.id)
    folioToLocalCustomerId.set(folioId, customer.id)
    folioToLocalCustomerId.set(customer.id, customer.id)
    boundCustomerFolioIds.add(folioId)
    const rec = byId.get(folioId)
    if (!rec) return customer
    const name = str(rec.fields['全名'] ?? rec.fields['集团名称']) || customer.name
    const shortName = str(rec.fields['简称']) || customer.shortName
    return { ...customer, name, shortName }
  })

  // Append newly created Folio customer entities for admins (or unrestricted catalog)
  if (!isRestrictedUser) {
    for (const rec of catalog.records) {
      if (rec.kind !== 'entities' || !isRecordActive(rec) || boundCustomerFolioIds.has(rec.id)) continue
      const usages = strArray(rec.fields['主体用途'])
      const roles = strArray(rec.fields['往来角色'])
      if (!usages.includes('往来主体') || !roles.includes('客户')) continue
      const name = str(rec.fields['全名'])
      if (!name) continue
      folioToLocalCustomerId.set(rec.id, rec.id)
      customers.push({
        id: rec.id,
        name,
        shortName: str(rec.fields['简称']) || name,
        pickupServiceCompanyId: '',
        deliveryServiceCompanyId: '',
      })
    }
  }

  const boundServiceFolioIds = new Set<string>()
  const serviceCompanies: ServiceCompanyRecord[] = local.serviceCompanies.map((company) => {
    const folioId = resolveFolioIdForLocal(repository, 'serviceCompanies', company.id)
    boundServiceFolioIds.add(folioId)
    const rec = byId.get(folioId)
    if (!rec) return company
    const name = str(rec.fields['全名']) || company.name
    const shortName = str(rec.fields['简称']) || company.shortName
    return { ...company, name, shortName }
  })
  for (const rec of catalog.records) {
    if (rec.kind !== 'entities' || !isRecordActive(rec) || boundServiceFolioIds.has(rec.id)) continue
    if (!strArray(rec.fields['主体用途']).includes('我方主体')) continue
    const name = str(rec.fields['全名'])
    if (!name) continue
    serviceCompanies.push({ id: rec.id, name, shortName: str(rec.fields['简称']) || name })
  }

  const boundUpstreamFolioIds = new Set<string>()
  const upstreamCompanies: UpstreamCompanyRecord[] = local.upstreamCompanies.map((company) => {
    const folioId = resolveFolioIdForLocal(repository, 'upstreamCompanies', company.id)
    boundUpstreamFolioIds.add(folioId)
    const rec = byId.get(folioId)
    if (!rec) return company
    const name = str(rec.fields['全名']) || company.name
    const shortName = str(rec.fields['简称']) || company.shortName
    return { ...company, name, shortName }
  })
  for (const rec of catalog.records) {
    if (rec.kind !== 'entities' || !isRecordActive(rec) || boundUpstreamFolioIds.has(rec.id)) continue
    if (!strArray(rec.fields['往来角色']).includes('供应商')) continue
    const name = str(rec.fields['全名'])
    if (!name) continue
    upstreamCompanies.push({ id: rec.id, name, shortName: str(rec.fields['简称']) || name })
  }

  const boundProductFolioIds = new Set<string>()
  const products: ProductRecord[] = local.products.map((product) => {
    const folioId = resolveFolioIdForLocal(repository, 'products', product.id)
    boundProductFolioIds.add(folioId)
    const rec = byId.get(folioId)
    if (!rec) return product
    const officialName = str(rec.fields['产品全名'] ?? rec.fields['产品名称']) || product.officialName
    const specification = str(rec.fields['规格型号'] ?? rec.fields['包装规格']) || product.specification
    return { ...product, officialName, specification }
  })
  for (const rec of catalog.records) {
    if (rec.kind !== 'products' || !isRecordActive(rec) || boundProductFolioIds.has(rec.id)) continue
    const officialName = str(rec.fields['产品全名'] ?? rec.fields['产品名称'])
    if (!officialName) continue
    products.push({
      id: rec.id,
      officialName,
      aliasName: '',
      specification: str(rec.fields['规格型号'] ?? rec.fields['包装规格']),
      unit: str(rec.fields['包装单位']) || '箱',
      requiresContract: false,
    })
  }

  const boundWarehouseFolioIds = new Set<string>()
  const warehouses: WarehouseRecord[] = local.warehouses.map((warehouse) => {
    const folioId = resolveFolioIdForLocal(repository, 'warehouses', warehouse.id)
    boundWarehouseFolioIds.add(folioId)
    const rec = byId.get(folioId)
    if (!rec) return warehouse
    const warehouseName = str(rec.fields['仓库名称']) || warehouse.warehouseName
    const receiverName = str(rec.fields['收货联系人']) || warehouse.receiverName
    const receiverPhone = str(rec.fields['收货电话']) || warehouse.receiverPhone
    const receiverAddress = str(rec.fields['详细地址']) || warehouse.receiverAddress
    return { ...warehouse, warehouseName, receiverName, receiverPhone, receiverAddress }
  })
  if (!isRestrictedUser) {
    for (const rec of catalog.records) {
      if (rec.kind !== 'locations' || !isRecordActive(rec) || boundWarehouseFolioIds.has(rec.id)) continue
      const warehouseName = str(rec.fields['仓库名称'])
      if (!warehouseName) continue
      warehouses.push({
        id: rec.id,
        customerId: '',
        destinationName: str(rec.fields['所在地区']) || warehouseName,
        warehouseName,
        receiverName: str(rec.fields['收货联系人']),
        receiverPhone: str(rec.fields['收货电话']),
        receiverAddress: str(rec.fields['详细地址']),
      })
    }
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
