import type { DraftFormValues, ExportDocumentSide, FolioDocumentSnapshotReference, ResolvedDocumentDraft, SignatureLayerState, CreateRecordInputMap, CreateUserInput, AssignableUserAccount, CustomerAssignmentsPayload, CustomerRecord, CustomerSettingsInput, FolioAvailability, FolioManagedMasterDataResource, FormDeskModulePermissions, FormDeskPermissionOverrides, MasterDataResourceName, MasterDataSet, MasterDataVisibilityPayload, MasterDataVisibilityResource, ProductRecord, ProductSettingsInput, ProvisionPlatformUserProfileInput, SigningPresetInput, SigningPresetRecord, UpdateUserInput, UpdateRecordInputMap, UserRole, UserRecord, WarehouseRecord, WarehouseSettingsInput } from '../shared/types.js'
import type { PactaAttributionStatus } from '@trada/core-db/pacta-fulfillment'
import type { FolioBindingMetadata } from './folioSourceBindingStorage.js'

export interface CustomerPermissionAuditActor {
  actorAuthUserId: string
  actorUsername?: string
  actorDisplayName?: string
}

export interface CustomerPermissionAuditLog {
  id: string
  actorAuthUserId: string
  actorUsername: string
  actorDisplayName: string
  targetAuthUserId: string
  targetUserId: string
  oldCustomerIds: string[]
  newCustomerIds: string[]
  createdAt: string
}

export interface PermissionAuditActor {
  actorAuthUserId: string
  actorUsername?: string
  actorDisplayName?: string
}

export interface FormDeskPermissionAuditLog {
  id: string
  actionType: string
  actorAuthUserId: string
  actorUsername: string
  actorDisplayName: string
  targetAuthUserId: string
  targetUserId: string
  oldValue: unknown
  newValue: unknown
  createdAt: string
}

export interface DocumentExportEvidence {
  exportId: string
  actorUserId: string
  requestFingerprint: string
  draft: DraftFormValues
  signatureLayers: SignatureLayerState
  resolved: ResolvedDocumentDraft
  folioSnapshots: FolioDocumentSnapshotReference[]
  serviceCompanyLabels: Record<string, string>
  createdAt: string
}

export interface DocumentEvidenceAccess {
  actorUserId: string
  requestFingerprint: string
  assertCurrentAccess: (draft: DraftFormValues) => void
}

export interface DocumentExportFileEvidence {
  exportId: string
  side: 'pickup' | 'delivery'
  deliveryIndex: number | null
  filename: string
  byteLength: number
  sha256: string
  createdAt: string
}

export type PactaExportSyncStatus = 'pending' | 'synced' | 'skipped'

export interface PactaExportSyncRecord {
  exportId: string
  side: ExportDocumentSide
  deliveryIndex: number | null
  sessionId: string
  fileName: string
  sha256: string | null
  actorUserId: string
  actorAuthUserId: string | null
  status: PactaExportSyncStatus
  attemptCount: number
  lastAttemptAt: string | null
  syncedAt: string | null
  lastError: string | null
  dispatchBatchId: string | null
  batchCode: string | null
  exportRevision: number | null
  attributionStatus: PactaAttributionStatus | null
  attributionReason: string | null
  createdAt: string
  updatedAt: string
}

export interface PactaExportSyncUpsertInput {
  exportId: string
  side: ExportDocumentSide
  deliveryIndex: number | null
  sessionId: string
  fileName: string
  sha256: string | null
  actorUserId: string
  actorAuthUserId: string | null
  status: PactaExportSyncStatus
  attemptIncrement?: number
  lastAttemptAt: string | null
  syncedAt: string | null
  lastError: string | null
  dispatchBatchId?: string | null
  batchCode?: string | null
  exportRevision?: number | null
  attributionStatus?: PactaAttributionStatus | null
  attributionReason?: string | null
}

export interface PactaExportSyncSummary {
  pendingCount: number
  syncedCount: number
  skippedCount: number
  recentPending: Array<
    Pick<
      PactaExportSyncRecord,
      'exportId' | 'side' | 'deliveryIndex' | 'sessionId' | 'fileName' | 'status' | 'attemptCount' | 'lastAttemptAt' | 'lastError'
    >
  >
}

export interface Repository {
  close(): void
  checkHealth(): void
  getDataVersion(): number
  authenticateUser(username: string, password: string): UserRecord | null
  createSession(userId: string): string
  getUserByAuthUserId(authUserId: string): UserRecord | null
  getUserById(id: string): UserRecord | null
  getUserByUsername(username: string): UserRecord | null
  revokeSession(token: string): void
  getUserBySessionToken(token: string): UserRecord | null
  listUsers(): UserRecord[]
  listAssignableUsers(eligibleAccounts?: AssignableUserAccount[]): Array<{ id: string; username: string; name: string }>
  createUser(input: CreateUserInput): UserRecord
  provisionPlatformUserProfile(authUserId: string, input: ProvisionPlatformUserProfileInput): UserRecord
  updateUser(id: string, input: UpdateUserInput): UserRecord
  getUserModulePermissions(userId: string, options?: { locked?: boolean }): FormDeskModulePermissions
  hasUserPermission(userId: string, key: string, options?: { locked?: boolean }): boolean
  setUserRoleByAuthUserId(authUserId: string, role: UserRole, actor: PermissionAuditActor): UserRecord
  setUserPermissionOverridesByAuthUserId(
    authUserId: string,
    overrides: FormDeskPermissionOverrides,
    actor: PermissionAuditActor,
  ): UserRecord
  setUserCustomerPermissionsByAuthUserId(
    authUserId: string,
    customerIds: string[],
    actor?: CustomerPermissionAuditActor,
    allowedCustomerIds?: ReadonlySet<string>,
  ): UserRecord
  listCustomerPermissionAuditLogs(): CustomerPermissionAuditLog[]
  listPermissionAuditLogs(): FormDeskPermissionAuditLog[]
  setUserPassword(id: string, password: string): UserRecord
  resetUserToInitialPassword(id: string): UserRecord
  listMasterData(user?: UserRecord): MasterDataSet
  listSharedCatalog(user?: UserRecord): MasterDataSet
  listRecords<K extends MasterDataResourceName>(resource: K, user?: UserRecord): MasterDataSet[K]
  listCustomerAssignments(eligibleAccounts?: AssignableUserAccount[], extraCustomerIds?: string[]): CustomerAssignmentsPayload
  setCustomerAssignedUsers(customerId: string, userIds: string[], eligibleAccounts?: AssignableUserAccount[], extraCustomerIds?: string[]): CustomerAssignmentsPayload
  listMasterDataVisibility(resource: MasterDataVisibilityResource, eligibleAccounts?: AssignableUserAccount[], extraRecordIds?: string[]): MasterDataVisibilityPayload
  setMasterDataVisibleUsers(resource: MasterDataVisibilityResource, recordId: string, userIds: string[], actor: PermissionAuditActor, eligibleAccounts?: AssignableUserAccount[], extraRecordIds?: string[]): MasterDataVisibilityPayload
  getConfiguredMasterDataVisibility(resource: MasterDataVisibilityResource, recordId: string): string[] | null
  setUserFavoriteProduct(userId: string, productId: string, favorite: boolean, allowExternalProductId?: boolean): string[]
  listUserCustomerHeaderPreferences(userId: string): Record<string, { pickupServiceCompanyId: string; deliveryServiceCompanyId: string }>
  setUserCustomerHeaderPreference(userId: string, customerId: string, input: { pickupServiceCompanyId: string; deliveryServiceCompanyId: string }, allowedIds?: { customerIds?: Set<string>; serviceCompanyIds?: Set<string> }): void
  listUserMasterDataPreferenceHiddenKeys(userId: string): Record<MasterDataResourceName, string[]>
  setUserMasterDataPreferenceVisibility(
    userId: string,
    resource: MasterDataResourceName,
    key: string,
    visible: boolean,
  ): Record<MasterDataResourceName, string[]>
  listUserMasterDataPreferenceOptions(
    userId: string,
  ): Record<MasterDataResourceName, Array<{ keys: string[]; label: string }>>
  setUsersMasterDataPreferenceVisibility(
    userIds: string[],
    resource: MasterDataResourceName,
    keys: string[],
    visible: boolean,
    actor: PermissionAuditActor,
    eligibleAccounts?: AssignableUserAccount[],
    allowedPreferenceKeysByUser?: Record<string, string[]>,
  ): string[]
  updateCustomerSettings(id: string, input: CustomerSettingsInput, user?: UserRecord): CustomerRecord
  updateProductSettings(id: string, input: ProductSettingsInput, user?: UserRecord): ProductRecord
  updateWarehouseSettings(id: string, input: WarehouseSettingsInput, user?: UserRecord): WarehouseRecord
  listProductSettings(): Record<string, ProductSettingsInput>
  upsertProductSettings(productId: string, input: ProductSettingsInput): void
  listWarehouseCustomerLinks(): Record<string, string>
  upsertWarehouseCustomerLink(warehouseId: string, customerId: string): void
  listContractCustomerLinks(): Record<string, string>
  listLegacyFolioAliases(): Array<{ resourceType: FolioManagedMasterDataResource; legacySourceId: string; folioRecordId: string }>
  resolveLegacyFolioAlias(resource: FolioManagedMasterDataResource, legacySourceId: string): string | null
  archiveLegacyFolioAlias(resource: FolioManagedMasterDataResource, legacySourceId: string, folioRecordId: string): void
  provisionFolioRecord<K extends FolioManagedMasterDataResource>(
    resource: K,
    folioRecordId: string,
    payload: CreateRecordInputMap[K],
    fieldRecords: Record<string, string>,
    user?: UserRecord,
    automatic?: boolean,
  ): { record: MasterDataSet[K][number]; created: boolean }
  provisionExistingFolioRecord<K extends FolioManagedMasterDataResource>(resource: K, sourceId: string, folioRecordId: string, fields: Record<string, string>, expectedSource: Record<string, unknown>, fieldRecords: Record<string, string>, user: UserRecord, legacyGroupId?: string): { record: MasterDataSet[K][number]; created: false }

  findFolioBindingSource(resource: FolioManagedMasterDataResource, folioRecordId: string): string | undefined
  getFolioBindings(resource: FolioManagedMasterDataResource, sourceId: string): Record<string, string> | undefined
  getFolioBindingMetadata(resource: FolioManagedMasterDataResource, sourceId: string): FolioBindingMetadata | undefined
  getFolioSourceRecord<K extends FolioManagedMasterDataResource>(resource: K, sourceId: string): MasterDataSet[K][number] | null
  activateFolioRecord(resource: FolioManagedMasterDataResource, sourceId: string, actor?: UserRecord, expectedValues?: Record<string, string>, serviceActor?: 'folio:service'): void
  setFolioAvailability(resource: FolioManagedMasterDataResource, sourceId: string, availability: FolioAvailability, fieldRecords: Record<string, string>): void
  isFolioSourceArchived(resource: FolioManagedMasterDataResource, sourceId: string): boolean
  createRecord<K extends MasterDataResourceName>(
    resource: K,
    payload: CreateRecordInputMap[K],
    user?: UserRecord,
  ): MasterDataSet[K][number]
  updateRecord<K extends MasterDataResourceName>(
    resource: K,
    id: string,
    payload: UpdateRecordInputMap[K],
    user?: UserRecord,
  ): MasterDataSet[K][number]
  projectFolioRecord<K extends MasterDataResourceName>(
    resource: K,
    id: string,
    expected: Record<string, unknown>,
    fields: Record<string, unknown>,
    fieldRecords: Record<string, string>,
  ): MasterDataSet[K][number]
  deleteRecord(resource: MasterDataResourceName, id: string, user?: UserRecord): void
  listSigningPresets(user?: UserRecord, options?: { sharedOnly?: boolean }): SigningPresetRecord[]
  createSigningPreset(input: SigningPresetInput, user?: UserRecord): SigningPresetRecord
  updateSigningPreset(id: string, input: SigningPresetInput, user?: UserRecord): SigningPresetRecord
  deleteSigningPreset(id: string, user?: UserRecord): void
  getDocumentExportEvidence(exportId: string, access: DocumentEvidenceAccess): DocumentExportEvidence | undefined
  getDocumentExportEvidenceForSync(exportId: string): DocumentExportEvidence | undefined
  createDocumentExportEvidence(input: DocumentExportEvidence, assertCurrentAccess: DocumentEvidenceAccess['assertCurrentAccess']): { evidence: DocumentExportEvidence; created: boolean }
  recordDocumentExportFile(input: DocumentExportFileEvidence): void
  getPactaExportSyncRecord(exportId: string, side: ExportDocumentSide, deliveryIndex: number | null): PactaExportSyncRecord | undefined
  upsertPactaExportSyncRecord(input: PactaExportSyncUpsertInput): PactaExportSyncRecord
  listPendingPactaExportSyncRecords(limit?: number): PactaExportSyncRecord[]
  listPactaExportSyncSummary(): PactaExportSyncSummary
}

export type InitialPasswordProvider = (username: string) => string
export type InitialPasswordEntropyProvider = (size: number) => Buffer

export interface CreateRepositoryOptions {
  sqlitePath: string
  evidenceDeduplicationEnabled?: boolean
  initialPasswordProvider?: InitialPasswordProvider
  initialPasswordEntropyProvider?: InitialPasswordEntropyProvider
}
