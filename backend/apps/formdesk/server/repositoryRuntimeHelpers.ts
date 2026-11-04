import { DatabaseSync } from 'node:sqlite'
import { todayInputValue } from '../shared/draftModel.js'
import type { ContractType,CreateRecordInputMap,CustomerRecord,MasterDataResourceName,SigningPresetKind,UpdateRecordInputMap,UserRecord,UserRole } from '../shared/types.js'
import { HttpError } from './httpError.js'

export function mapUser(row: {
  id: string
  username: string
  role?: string
  name: string
  phone: string
  signatureImage?: string
  createdAt: string
  updatedAt: string
}, customerIds: string[] = [], favoriteProductIds: string[] = []): UserRecord {
  return {
    id: row.id,
    username: row.username,
    role: row.role === 'admin' ? 'admin' : 'user',
    name: row.name,
    phone: row.phone,
    signatureImage: row.signatureImage ?? '',
    customerIds,
    favoriteProductIds,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function assertResource(resource: string): MasterDataResourceName {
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

export function tableForResource(resource: MasterDataResourceName): string {
  switch (resource) {
    case 'customers':
      return 'customers'
    case 'upstreamCompanies':
      return 'upstream_companies'
    case 'serviceCompanies':
      return 'service_companies'
    case 'products':
      return 'products'
    case 'contracts':
      return 'contracts'
    case 'warehouses':
      return 'warehouses'
  }
}

export function validateName(value: string, message: string): string {
  const normalized = value.trim()

  if (!normalized) {
    throw new HttpError(400, message)
  }

  return normalized
}

export function sameFolioFieldRecords(left: Record<string, string>, right: Record<string, string>): boolean {
  const leftEntries = Object.entries(left).sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
  const rightEntries = Object.entries(right).sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
  return leftEntries.length === rightEntries.length && leftEntries.every(
    ([key, value], index) => rightEntries[index]?.[0] === key && rightEntries[index]?.[1] === value,
  )
}

export function normalizeRequiresContract(value: unknown, preserveWhenMissing = false): number | null {
  if (value === undefined) {
    return preserveWhenMissing ? null : 1
  }

  if (typeof value !== 'boolean') {
    throw new HttpError(400, '产品合同要求必须为布尔值')
  }

  return value ? 1 : 0
}

export function insertProduct(db: DatabaseSync, id: string, body: CreateRecordInputMap['products']) {
  db.prepare(
    `insert into products(id, official_name, alias_name, specification, unit, requires_contract)
     values(?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    validateName(body.officialName, '产品正式名称不能为空'),
    body.aliasName?.trim() ?? '',
    body.specification?.trim() ?? '',
    body.unit?.trim() ?? '',
    normalizeRequiresContract(body.requiresContract),
  )
}

export function updateProduct(db: DatabaseSync, id: string, body: UpdateRecordInputMap['products']) {
  db.prepare(
    `update products
     set official_name = ?, alias_name = ?, specification = ?, unit = ?,
         requires_contract = coalesce(?, requires_contract)
     where id = ?`,
  ).run(
    validateName(body.officialName, '产品正式名称不能为空'),
    body.aliasName?.trim() ?? '',
    body.specification?.trim() ?? '',
    body.unit?.trim() ?? '',
    normalizeRequiresContract(body.requiresContract, true),
    id,
  )
}

export function validateUsername(value: string): string {
  const username = validateName(value, '用户名不能为空')

  if (username.toLowerCase() === 'admin') {
    throw new HttpError(400, 'admin 仅作为管理员角色保留，不能作为用户名')
  }

  return username
}

export function validateContractType(value: string): ContractType {
  if (value === 'upstream' || value === 'downstream' || value === 'general') {
    return value
  }

  throw new HttpError(400, '合同类型不支持')
}

export function normalizeContractAddedDate(value: string | undefined): string {
  const normalized = value?.trim() ?? ''

  if (!normalized) {
    return todayInputValue()
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    throw new HttpError(400, '合同添加日期格式不支持')
  }

  return normalized
}

export function validateSigningPresetKind(value: string): SigningPresetKind {
  if (value === 'signature' || value === 'stamp') {
    return value
  }

  throw new HttpError(400, '签章素材类型不支持')
}

export function validateUserRole(value: string | undefined): UserRole {
  if (!value || value === 'user') {
    return 'user'
  }

  if (value === 'admin') {
    return 'admin'
  }

  throw new HttpError(400, '账号角色不支持')
}

export interface ServiceCompanyAccess {
  linkedServiceCompanyIds: Set<string>
  allowedServiceCompanyIds: Set<string>
}

export function addCustomerServiceCompanyIds(customer: CustomerRecord, target: Set<string>) {
  if (customer.pickupServiceCompanyId) {
    target.add(customer.pickupServiceCompanyId)
  }

  if (customer.deliveryServiceCompanyId) {
    target.add(customer.deliveryServiceCompanyId)
  }
}

export function createServiceCompanyAccess(
  customers: CustomerRecord[],
  allowedCustomerIds: Set<string>,
): ServiceCompanyAccess {
  const linkedServiceCompanyIds = new Set<string>()
  const allowedServiceCompanyIds = new Set<string>()

  customers.forEach((customer) => {
    addCustomerServiceCompanyIds(customer, linkedServiceCompanyIds)

    if (allowedCustomerIds.has(customer.id)) {
      addCustomerServiceCompanyIds(customer, allowedServiceCompanyIds)
    }
  })

  return { linkedServiceCompanyIds, allowedServiceCompanyIds }
}

export function isServiceCompanyVisibleForAccess(
  serviceCompanyId: string,
  access: ServiceCompanyAccess | null,
): boolean {
  return !access ||
    !access.linkedServiceCompanyIds.has(serviceCompanyId) ||
    access.allowedServiceCompanyIds.has(serviceCompanyId)
}


