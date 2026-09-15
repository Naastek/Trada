export type FolioPartyRole = 'customer' | 'supplier' | 'carrier'
export type FolioRecordStatus = 'active' | 'inactive'

export interface FolioParty {
  id: string
  name: string
  taxId: string | null
  customerGroupId: string | null
  customerGroupName: string | null
  roles: FolioPartyRole[]
  contactName: string | null
  contactPhone: string | null
  status: FolioRecordStatus
}

export interface FolioOwnEntity {
  id: string
  name: string
  shortName: string | null
  taxId: string | null
  status: FolioRecordStatus
}

export interface FolioProduct {
  id: string
  code: string
  name: string
  categoryId: string
  specification: string | null
  status: FolioRecordStatus
}

export interface FolioCategory {
  id: string
  name: string
  status: FolioRecordStatus
}

export interface FolioCustomerGroup {
  id: string
  name: string
  status: FolioRecordStatus
}

export interface FolioCatalog {
  parties: FolioParty[]
  ownEntities: FolioOwnEntity[]
  products: FolioProduct[]
  categories: FolioCategory[]
  customerGroups: FolioCustomerGroup[]
}

export type FolioMirrorResource = 'customers' | 'upstreamCompanies' | 'serviceCompanies' | 'products'

export type FolioChangeEventType = 'deleted' | 'updated'

export interface FolioChangeNotice {
  id: string
  resource: FolioMirrorResource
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

export interface FolioCreatePartyInput {
  name: string
  taxId?: string
  customerGroupId?: string
  roles: FolioPartyRole[]
  contactName?: string
  contactPhone?: string
}

export interface FolioCreateOwnEntityInput {
  name: string
  shortName?: string
  taxId?: string
}

export interface FolioCreateProductInput {
  name: string
  categoryId: string
  specification?: string
}
