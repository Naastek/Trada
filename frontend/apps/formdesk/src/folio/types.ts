export type FolioNoticeResource = 'customers' | 'upstreamCompanies' | 'serviceCompanies' | 'products'
export type FolioChangeEventType = 'deleted' | 'updated'
export type FolioPartyRole = 'customer' | 'supplier' | 'carrier'
export type FolioRecordStatus = 'active' | 'inactive'

export interface FolioChangeNotice {
  id: string
  resource: FolioNoticeResource
  recordId: string
  folioId: string
  eventType: FolioChangeEventType
  title: string
  subjectLabel: string
  impactLines: string[]
  restorePayload: Record<string, unknown> | null
  createdAt: string
  acknowledged: boolean
}

export interface FolioCategoryOption {
  id: string
  name: string
}

export interface FolioCustomerGroupOption {
  id: string
  name: string
}

export interface FolioCatalogPayload {
  parties?: unknown[]
  ownEntities?: unknown[]
  products?: unknown[]
  categories?: FolioCategoryOption[]
  customerGroups?: FolioCustomerGroupOption[]
  syncedAt?: string | null
}

export type FolioCreateKind = 'customers' | 'upstreamCompanies' | 'serviceCompanies' | 'products'

export interface FolioCreateValues {
  name: string
  taxId: string
  customerGroupId: string
  newCustomerGroupName: string
  contactName: string
  contactPhone: string
  shortName: string
  categoryId: string
  newCategoryName: string
  specification: string
}

export function emptyFolioCreateValues(): FolioCreateValues {
  return {
    name: '',
    taxId: '',
    customerGroupId: '',
    newCustomerGroupName: '',
    contactName: '',
    contactPhone: '',
    shortName: '',
    categoryId: '',
    newCategoryName: '',
    specification: '',
  }
}

export function folioViewHref(resource: FolioNoticeResource): string {
  switch (resource) {
    case 'customers':
    case 'upstreamCompanies':
      return '/trada/richer/?view=masterData&subview=parties'
    case 'serviceCompanies':
      return '/trada/richer/?view=masterData&subview=entities'
    case 'products':
      return '/trada/richer/?view=masterData&subview=products'
    default: {
      const exhaustive: never = resource
      return exhaustive
    }
  }
}

export function folioRoleLabel(role: FolioPartyRole): string {
  switch (role) {
    case 'customer':
      return '客户'
    case 'supplier':
      return '上游'
    case 'carrier':
      return '承运'
    default: {
      const exhaustive: never = role
      return exhaustive
    }
  }
}

export function folioStatusLabel(status: FolioRecordStatus | undefined, deleted?: boolean): string {
  if (deleted) {
    return '已删除'
  }
  if (status === 'inactive') {
    return '停用'
  }
  if (status === 'active') {
    return '启用'
  }
  return '/'
}
