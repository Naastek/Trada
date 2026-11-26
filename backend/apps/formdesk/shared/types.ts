import type { PermissionDebugContext } from '@trada/shared/moduleAccess'

export type UserRole = 'admin' | 'user'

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

export interface UserRecord {
  id: string
  username: string
  role: UserRole
  roleLabel?: string
  modulePermissions?: FormDeskModulePermissions
  name: string
  phone: string
  signatureImage?: string
  customerIds?: string[]
  /** FormDesk-only selection preference. It never changes Folio product data or access. */
  favoriteProductIds?: string[]
  createdAt: string
  updatedAt: string
}

export interface CustomerRecord {
  id: string
  name: string
  shortName: string
  pickupServiceCompanyId?: string
  deliveryServiceCompanyId?: string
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

export interface UpstreamCompanyRecord {
  id: string
  name: string
  shortName: string
}

export interface ServiceCompanyRecord {
  id: string
  name: string
  shortName: string
}

export interface ProductRecord {
  id: string
  officialName: string
  aliasName: string
  specification: string
  unit: string
  requiresContract: boolean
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

export type ContractType = 'upstream' | 'downstream' | 'general'

export interface ContractRecord {
  id: string
  customerId: string
  contractNumber: string
  contractType: ContractType
  addedDate: string
  description: string
  folioCode?: string
  customerGroupId?: string | null
  customerGroupName?: string
}

export interface WarehouseRecord {
  id: string
  customerId: string
  destinationName: string
  warehouseName: string
  receiverName: string
  receiverPhone: string
  receiverAddress: string
}

export interface MasterDataSet {
  customers: CustomerRecord[]
  upstreamCompanies: UpstreamCompanyRecord[]
  serviceCompanies: ServiceCompanyRecord[]
  products: ProductRecord[]
  contracts: ContractRecord[]
  warehouses: WarehouseRecord[]
}

export type MasterDataResourceName = keyof MasterDataSet
export type FolioManagedMasterDataResource = Exclude<MasterDataResourceName, 'contracts'>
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

export interface DocumentDefaults {
  operatorName: string
  operatorPhone: string
}

export type SigningPresetKind = 'signature' | 'stamp'
export type SigningDocumentSide = 'pickup' | 'delivery'
export type SigningStampType = 'shipping' | 'official' | 'contract' | 'finance' | 'other' | ''

export interface ServiceCompanyStampInput {
  name: string
  imageData: string
  documentSides: SigningDocumentSide[]
}

export interface SigningLayerGeometry {
  x: number
  y: number
  width: number
  height: number
  rotation: number
}

export interface SigningPresetDefaultLayers {
  pickup: SigningLayerGeometry
  delivery: SigningLayerGeometry
}

export interface SigningPresetRecord {
  id: string
  kind: SigningPresetKind
  stampType?: SigningStampType
  name: string
  imageData: string
  userId?: string
  serviceCompanyId?: string
  isDefault: boolean
  documentSides?: SigningDocumentSide[]
  defaultLayers?: SigningPresetDefaultLayers
}

export interface SigningPresetInput {
  kind: SigningPresetKind
  stampType?: SigningStampType
  name: string
  imageData: string
  userId?: string
  serviceCompanyId?: string
  isDefault?: boolean
  documentSides?: SigningDocumentSide[]
  defaultLayers?: SigningPresetDefaultLayers
}

export interface SignatureLayer {
  id: string
  presetId?: string
  kind: SigningPresetKind
  name: string
  imageUrl: string
  x: number
  y: number
  width: number
  height: number
  rotation: number
}

export interface SignatureLayerState {
  pickup: SignatureLayer[]
  delivery: SignatureLayer[]
}

export interface BootstrapPayload {
  receivingRelations?: Array<{ customerId: string; groupNames: string[]; warehouseIds: string[] }>
  receivingRelationsError?: string
  hiddenWarehouseIds?: string[]
  /** Stable PassAuth identity; absent only in local compatibility mode. */
  authUserId?: string | null
  currentUser: UserRecord
  authenticatedUser?: UserRecord
  permissionDebug?: PermissionDebugContext
  hiddenServiceCompanyIds?: string[]
  customerHeaderDefaults?: Record<string, { pickupServiceCompanyId: string; deliveryServiceCompanyId: string }>
  masterData: MasterDataSet
  documentDefaults: DocumentDefaults
  signingPresets: SigningPresetRecord[]
}

export type ReceiverAutoValues = Partial<Record<'receiverName' | 'receiverPhone' | 'receiverAddress', string>>
export interface DraftLineItem {
  receiverWarehouseId?: string
  receiverAutoValues?: ReceiverAutoValues
  receiverManualFields?: Array<keyof ReceiverAutoValues>
  /** Optional stable grouping key for all goods carried by one actual vehicle. */
  vehicleKey?: string
  productId: string
  destinationName?: string
  receiverWarehouseName?: string
  receiverName?: string
  receiverPhone?: string
  receiverAddress?: string
  customerReceivingTime?: string
  vehicleNumber: string
  vehicleType: string
  driverName: string
  driverPhone: string
  driverIdCard: string
  pickupTonnage: string
  deliveryTonnage: string
  pickupQuantity: string
  deliveryQuantity: string
  shipmentQuantity: string
  batch: string
  pickupNotes: string
  deliveryNotes?: string
  isPickupTonnageManual?: boolean
  isDeliveryTonnageManual?: boolean
  isPickupQuantityManual?: boolean
  isDeliveryQuantityManual?: boolean
}

export interface DraftFormValues {
  recognizedGroupName?: string
  receiverWarehouseId?: string
  manualHeaderFields?: string[]
  receiverAutoValues?: ReceiverAutoValues
  receiverManualFields?: Array<keyof ReceiverAutoValues>
  serviceCompanyId: string
  pickupServiceCompanyId?: string
  deliveryServiceCompanyId?: string
  pickupStampEnabled?: boolean
  deliveryStampEnabled?: boolean
  customerId: string
  productId: string
  upstreamCompanyName: string
  pickupWarehouseName: string
  originName: string
  destinationName: string
  receiverWarehouseName: string
  receiverName: string
  receiverPhone: string
  receiverAddress: string
  vehicleNumber: string
  vehicleType: string
  driverName: string
  driverPhone: string
  driverIdCard: string
  pickupDate: string
  shippingDate: string
  arrivalDate: string
  fillDate: string
  pickupTonnage: string
  deliveryTonnage: string
  pickupQuantity: string
  deliveryQuantity: string
  shipmentQuantity: string
  batch: string
  upstreamContractNumber: string
  downstreamContractNumber: string
  customerReceivingTime: string
  pickupNotes: string
  deliveryNotes: string
  lineItems: DraftLineItem[]
}

export interface ResolvedDocumentLineItem {
  /** Preserved only while resolving grouped delivery documents. */
  vehicleKey?: string
  productId: string
  sourceLineIndex?: number
  productName: string
  productSpecification: string
  productUnit: string
  vehicleNumber: string
  vehicleType: string
  driverName: string
  driverPhone: string
  driverIdCard: string
  pickupTonnage: string
  deliveryTonnage: string
  pickupQuantity: string
  deliveryQuantity: string
  shipmentQuantity: string
  batch: string
  pickupNotes: string
  deliveryNotes: string
}

export interface ResolvedPickupDocument {
  title: string
  upstreamCompanyName: string
  serviceCompanyName: string
  vehicleNumber: string
  productName: string
  productSpecification: string
  productUnit: string
  pickupTonnage: string
  pickupQuantity: string
  shipmentQuantity: string
  driverName: string
  driverPhone: string
  driverIdCard: string
  pickupDate: string
  pickupWarehouseName: string
  pickupNotes: string
  contractNumber: string
  contractRequired: boolean
  fillDate: string
  operatorName: string
  operatorPhone: string
  lineItems: ResolvedDocumentLineItem[]
  signatureLayers: SignatureLayerState
}

export interface ResolvedDeliveryDocument {
  title: string
  serviceCompanyName: string
  customerName: string
  downstreamContractNumber: string
  shippingDate: string
  arrivalDate: string
  originName: string
  destinationName: string
  receiverWarehouseName: string
  receiverName: string
  receiverPhone: string
  receiverAddress: string
  customerReceivingTime: string
  productName: string
  productSpecification: string
  productUnit: string
  deliveryTonnage: string
  deliveryQuantity: string
  shipmentQuantity: string
  vehicleNumber: string
  vehicleType: string
  driverName: string
  driverPhone: string
  driverIdCard: string
  batch: string
  notes: string
  lineItems: ResolvedDocumentLineItem[]
  totalShipmentQuantity: string
  signatureLayers: SignatureLayerState
}

export interface ResolvedDocumentDraft {
  pickupDocument: ResolvedPickupDocument
  deliveryDocument: ResolvedDeliveryDocument
  deliveryDocuments: ResolvedDeliveryDocument[]
}

export type ExportDocumentSide = 'pickup' | 'delivery'

/** Stable Folio revision identities selected in the current unsaved workbench. */
export interface FolioDocumentSnapshotReference {
  sourceTable: string
  sourceRecordId: string
  fieldRefs: Record<string, {
    recordId: string
    kind: string
    version: number
    fieldName: string
  }>
}

export interface ExportDocumentInput {
  draft: DraftFormValues
  signatureLayers?: SignatureLayerState
  deliveryIndex?: number
  exportId?: string
  folioSnapshots?: FolioDocumentSnapshotReference[]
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
