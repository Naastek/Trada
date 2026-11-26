import type { PermissionDebugContext } from '@trada/shared/moduleAccess'
import type {
  ContractRecord,
  CustomerRecord,
  DocumentBootstrapLike,
  ProductRecord,
  ServiceCompanyRecord,
  ServiceCompanyStampInput,
  UpstreamCompanyRecord,
  UserRecord as DomainUserRecord,
  UserRole,
  WarehouseRecord,
} from '@trada/formdesk-domain/types'

export type {
  ContractRecord,
  ContractType,
  CustomerRecord,
  DocumentBootstrapLike,
  DocumentDefaults,
  DraftFormValues,
  DraftLineItem,
  ExportDocumentInput,
  ExportDocumentSide,
  FolioDocumentSnapshotReference,
  MasterDataResourceName,
  MasterDataSet,
  ProductRecord,
  ReceiverAutoValues,
  ResolvedDeliveryDocument,
  ResolvedDocumentDraft,
  ResolvedDocumentLineItem,
  ResolvedPickupDocument,
  ServiceCompanyRecord,
  ServiceCompanyStampInput,
  SignatureLayer,
  SignatureLayerState,
  SigningDocumentSide,
  SigningLayerGeometry,
  SigningPresetDefaultLayers,
  SigningPresetInput,
  SigningPresetKind,
  SigningPresetRecord,
  SigningStampType,
  UpstreamCompanyRecord,
  UserRole,
  WarehouseRecord,
} from '@trada/formdesk-domain/types'

export interface FormDeskPermissionCatalogItem {
  key: string
  label: string
  group: string
}

export interface FormDeskPermissionOverrides {
  allow: string[]
  deny: string[]
}

export interface FormDeskModulePermissions {
  mode: 'role-defaults-plus-overrides'
  role: UserRole
  locked: boolean
  defaultPermissionKeys: string[]
  overrides: FormDeskPermissionOverrides
  effectivePermissionKeys: string[]
}

export interface UserRecord extends DomainUserRecord {
  modulePermissions?: FormDeskModulePermissions
}

export interface CustomerAssignmentUser {
  id: string
  username: string
  name: string
}

export interface AssignableUserAccount {
  authUserId: string
  username: string
  name: string
}

export interface CustomerAssignmentsPayload {
  users: CustomerAssignmentUser[]
  assignments: Record<string, string[]>
}

export type MasterDataVisibilityResource = 'serviceCompanies' | 'products'

export interface MasterDataVisibilityPayload extends CustomerAssignmentsPayload {
  resource: MasterDataVisibilityResource
}

/** Fields FormDesk owns for making documents; shared product identity stays in Folio. */
export interface ProductSettingsInput {
  aliasName: string
  unit: string
  requiresContract: boolean
}

export interface CustomerSettingsInput {
  pickupServiceCompanyId: string
  deliveryServiceCompanyId: string
}

export interface WarehouseSettingsInput {
  customerId: string
}

export type FolioManagedMasterDataResource = Exclude<keyof import('@trada/formdesk-domain/types').MasterDataSet, 'contracts'>
export type FolioAvailability = 'active' | 'archived'

export interface CreateRecordInputMap {
  customers: Omit<CustomerRecord, 'id'>
  upstreamCompanies: Omit<UpstreamCompanyRecord, 'id'>
  serviceCompanies: Omit<ServiceCompanyRecord, 'id'> & { stamp?: ServiceCompanyStampInput }
  products: Omit<ProductRecord, 'id'>
  contracts: Omit<ContractRecord, 'id'>
  warehouses: Omit<WarehouseRecord, 'id'>
}

export type UpdateRecordInputMap = CreateRecordInputMap

export type ShipFromWarehouseKind = 'xsy_port_warehouse' | 'supplier_factory' | 'external_other'

export interface ShipFromWarehouseOption {
  id: string
  code: string | null
  warehouseName: string
  region: string
  groupId: string | null
  groupName: string
  warehouseKind: ShipFromWarehouseKind
}

export interface BootstrapPayload extends DocumentBootstrapLike {
  currentUser: UserRecord
  authenticatedUser?: UserRecord
  permissionDebug?: PermissionDebugContext
  shipFromWarehouses?: ShipFromWarehouseOption[]
}

export interface CreateUserInput {
  username: string
  role?: UserRole
  name: string
  phone?: string
  password?: string
  signatureImage?: string
  customerIds?: string[]
}

export interface ProvisionPlatformUserProfileInput {
  username: string
  displayName: string
}

export interface UpdateUserInput {
  username: string
  role?: UserRole
  name: string
  phone?: string
  signatureImage?: string
  customerIds?: string[]
}

export interface SetUserPasswordInput {
  password: string
}
