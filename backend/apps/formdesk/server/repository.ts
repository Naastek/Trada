import { randomBytes, randomUUID, createHash, pbkdf2Sync, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { todayInputValue } from '../shared/draftModel.js'
import type { DraftFormValues, FolioDocumentSnapshotReference, ResolvedDocumentDraft, SignatureLayerState, SigningPresetKind, CreateRecordInputMap, CreateUserInput, AssignableUserAccount, CustomerAssignmentsPayload, CustomerRecord, CustomerSettingsInput, FolioAvailability, FolioManagedMasterDataResource, FormDeskModulePermissions, FormDeskPermissionOverrides, MasterDataResourceName, MasterDataSet, MasterDataVisibilityPayload, MasterDataVisibilityResource, ProductRecord, ProductSettingsInput, ProvisionPlatformUserProfileInput, SigningPresetInput, SigningPresetRecord, UpdateUserInput, UpdateRecordInputMap, UserRole, UserRecord, WarehouseRecord, WarehouseSettingsInput } from '../shared/types.js'
import { FormDeskRuntimeRepository } from './repositoryRuntime.js'
import { ensureDocumentEvidenceStorage } from './documentEvidenceStorage.js'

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
  ): UserRecord
  listCustomerPermissionAuditLogs(): CustomerPermissionAuditLog[]
  listPermissionAuditLogs(): FormDeskPermissionAuditLog[]
  setUserPassword(id: string, password: string): UserRecord
  resetUserToInitialPassword(id: string): UserRecord
  listMasterData(user?: UserRecord): MasterDataSet
  listRecords<K extends MasterDataResourceName>(resource: K, user?: UserRecord): MasterDataSet[K]
  listCustomerAssignments(eligibleAccounts?: AssignableUserAccount[]): CustomerAssignmentsPayload
  setCustomerAssignedUsers(customerId: string, userIds: string[], eligibleAccounts?: AssignableUserAccount[]): CustomerAssignmentsPayload
  listMasterDataVisibility(resource: MasterDataVisibilityResource, eligibleAccounts?: AssignableUserAccount[]): MasterDataVisibilityPayload
  setMasterDataVisibleUsers(resource: MasterDataVisibilityResource, recordId: string, userIds: string[], actor: PermissionAuditActor, eligibleAccounts?: AssignableUserAccount[]): MasterDataVisibilityPayload
  setUserFavoriteProduct(userId: string, productId: string, favorite: boolean): string[]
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
  provisionFolioRecord<K extends FolioManagedMasterDataResource>(
    resource: K,
    folioRecordId: string,
    payload: CreateRecordInputMap[K],
    fieldRecords: Record<string, string>,
    user?: UserRecord,
  ): { record: MasterDataSet[K][number]; created: boolean }
  findFolioBindingSource(resource: FolioManagedMasterDataResource, folioRecordId: string): string | undefined
  getFolioBindings(resource: FolioManagedMasterDataResource, sourceId: string): Record<string, string> | undefined
  getFolioBindingMetadata(resource: FolioManagedMasterDataResource, sourceId: string): { status: 'pending' | 'active'; folioRecordId: string; fieldRecords: Record<string, string> } | undefined
  getFolioSourceRecord<K extends FolioManagedMasterDataResource>(resource: K, sourceId: string): MasterDataSet[K][number] | null
  activateFolioRecord(resource: FolioManagedMasterDataResource, sourceId: string, actor?: UserRecord): void
  setFolioAvailability(resource: FolioManagedMasterDataResource, sourceId: string, availability: FolioAvailability, fieldRecords: Record<string, string>): void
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
  createDocumentExportEvidence(input: DocumentExportEvidence, assertCurrentAccess: DocumentEvidenceAccess['assertCurrentAccess']): { evidence: DocumentExportEvidence; created: boolean }
  recordDocumentExportFile(input: DocumentExportFileEvidence): void
}

export type InitialPasswordProvider = (username: string) => string
export type InitialPasswordEntropyProvider = (size: number) => Buffer

export interface CreateRepositoryOptions {
  sqlitePath: string
  evidenceDeduplicationEnabled?: boolean
  initialPasswordProvider?: InitialPasswordProvider
  initialPasswordEntropyProvider?: InitialPasswordEntropyProvider
}

const DEFAULT_WAREHOUSES = [
  ['赣州', '肖体庆', '15867436763', '江西省赣州市经济技术开发区万吉智慧供应链物流园'],
  ['合肥', '刘国民', '18019971672', '安徽省合肥市瑶海区荆山路与梅山路交叉口丰树现代综合产业园2B-4'],
  ['济南', '王小林', '15236198198', '山东省济南市长清区顺达路777号'],
  ['嘉兴', '汪群平', '17758291811', '浙江省桐乡市崇骑线普洛斯物流园a8库二楼一分区'],
  ['丽水', '兰少华', '18967066283', '浙江省丽水市莲都区南明山街道惠民街963号交普丽水物流园'],
  ['南昌', '李冲', '13675957524', '江西省南昌市临空经济区龙头岗三路万纬临空物流园3号库'],
  ['南京', '赵鹏', '13913965485', '江苏省南京市江宁区江宁街道威狮路5号恒伟冷链园2期27号-30号'],
  ['青岛', '张家于', '15159336009', '山东省青岛市即墨区大信镇天山三路26号的万纬青即墨园区'],
  ['苏州', '刘宁一', '15962642076', '江苏省苏州市常熟市苏东路3号熙麦长三角时尚供应链枢纽'],
  ['长春', '林敏杰', '18129420327', '吉林省长春市宽城区机场大路7299号3号库'],
  ['徐州', '塔斯汀单证室', '19306220816', '江苏省徐州市泉山区苏山街道二环北路西延线（万纬冷链物流园）'],
  ['兰州', '王占龙', '18993093993', '甘肃省兰州市皋兰县途虎养车兰州仓库西侧230米兰州丰恩皋兰现代物流园'],
  ['郑州', '贾海洋', '19339973146', '郑州市上街区通航四路与蓝天路交汇往西200米路北普洛斯园区二期B2号库三分区'],
  ['哈尔滨', '哈尔滨仓', '15331882433', '黑龙江省哈尔滨平房区哈平路集中区哈啤路5号'],
  ['北京', '刘磊', '18501129255', '北京市平谷区马坊镇陆港西一路1号院3号楼A01一层（劢迪鸿运物流产业园）'],
  ['呼和浩特', '呼和浩特仓', '18347107254', '内蒙古自治区呼和浩特市土默特左旗台阁牧镇金山热电厂二期东侧热电厂南街北侧1号库、2号库'],
  ['沈阳', '沈阳仓', '17696652981', '辽宁省沈阳市铁西经济技术开发区十三号路19甲维龙物流园A3-2号库'],
  ['咸阳', '郭飞飞', '17730631663', '陕西省咸阳市秦都区马庄街道天马大道万纬物流园2-20  外冻库：陕西省西咸新区景平大街27号华瀚冷库1号冷库'],
  ['天津', '刘双明', '18522637085', '天津市北辰区嘉民陆路港物流中心13号库3单元1323门'],
  ['驻马店', '杨勇', '13193702505', '河南省驻马店市经济开发区丰树现代综合物流园'],
  ['乌鲁木齐', '吕新峰', '18599091735', '新疆乌鲁木齐市(第十二师)头屯河区头屯河农场酒花路东四巷11号新疆丽生恒伟供应链管理有限公司'],
] as const

export function nowIso(): string {
  return new Date().toISOString()
}

export function createId(prefix: string): string {
  return `${prefix}-${randomUUID()}`
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex')
  const hash = pbkdf2Sync(password, salt, 120_000, 32, 'sha256').toString('hex')

  return `pbkdf2_sha256$120000$${salt}$${hash}`
}

const DEFAULT_ADMIN_USER_ID = 'user-admin'
const DEFAULT_ADMIN_USERNAME = 'junyu'
// Migration-only values: never use these predictable passwords for new accounts or resets.
const LEGACY_SHARED_INITIAL_PASSWORDS = ['admin123'] as const
const LEGACY_SEED_USERNAME_BY_USER_ID = new Map([
  [DEFAULT_ADMIN_USER_ID, DEFAULT_ADMIN_USERNAME],
  ['user-jessie', 'jessie'],
  ['user-lizizhao', 'lizizhao'],
])
export const DATA_VERSION_METADATA_KEY = 'data_version'
export const BOOTSTRAP_FINGERPRINT_METADATA_KEY = 'bootstrap_fingerprint'
const CONTRACTS_MISSING_CUSTOMER_ID_METADATA_KEY = 'contracts_missing_customer_id_ids'

function legacyInitialPasswordsForUsername(username: string): string[] {
  return [
    `hwsc${username}123321@#`,
    ...LEGACY_SHARED_INITIAL_PASSWORDS,
  ]
}

export function usesLegacyWeakInitialPassword(passwordHash: string, usernames: string[]): boolean {
  return [...new Set(usernames)]
    .flatMap((username) => legacyInitialPasswordsForUsername(username))
    .some((password) => verifyPassword(password, passwordHash))
}

function createSecureInitialPassword(
  entropyProvider: InitialPasswordEntropyProvider = randomBytes,
): string {
  return entropyProvider(32).toString('base64url')
}

function createLifecycleInitialPasswordProvider(
  provider?: InitialPasswordProvider,
  entropyProvider: InitialPasswordEntropyProvider = randomBytes,
): InitialPasswordProvider {
  const resolvedProvider = provider ?? (() => createSecureInitialPassword(entropyProvider))
  const passwordsByUsername = new Map<string, string>()

  return (username) => {
    const cached = passwordsByUsername.get(username)
    if (cached) {
      return cached
    }

    const password = resolvedProvider(username)
    if (!password.trim()) {
      throw new Error('initialPasswordProvider must return a non-empty password')
    }

    passwordsByUsername.set(username, password)
    return password
  }
}

function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

function createDefaultSigningImage(kind: SigningPresetKind): string {
  if (kind === 'signature') {
    return svgDataUrl(`
      <svg xmlns="http://www.w3.org/2000/svg" width="260" height="96" viewBox="0 0 260 96">
        <rect width="260" height="96" fill="none"/>
        <text x="24" y="62" fill="#1f2937" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="38" font-weight="600">负责人签名</text>
      </svg>
    `)
  }

  return svgDataUrl(`
    <svg xmlns="http://www.w3.org/2000/svg" width="220" height="220" viewBox="0 0 220 220">
      <circle cx="110" cy="110" r="96" fill="none" stroke="#c03232" stroke-width="9"/>
      <circle cx="110" cy="110" r="54" fill="none" stroke="#c03232" stroke-width="4"/>
      <text x="110" y="104" text-anchor="middle" fill="#c03232" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="28" font-weight="700">默认图章</text>
      <text x="110" y="138" text-anchor="middle" fill="#c03232" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="18">FORMDESK</text>
    </svg>
  `)
}

function imageAssetDataUrl(
  fileName: string,
  mimeType: string,
  fallbackKind: SigningPresetKind = 'stamp',
): string {
  try {
    const bytes = readFileSync(new URL(`./assets/${fileName}`, import.meta.url))

    return `data:${mimeType};base64,${bytes.toString('base64')}`
  } catch {
    try {
      const bytes = readFileSync(join(process.cwd(), 'server', 'assets', fileName))

      return `data:${mimeType};base64,${bytes.toString('base64')}`
    } catch {
      return createDefaultSigningImage(fallbackKind)
    }
  }
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const [algorithm, iterationsRaw, salt, expectedHash] = storedHash.split('$')

  if (algorithm !== 'pbkdf2_sha256' || !iterationsRaw || !salt || !expectedHash) {
    return false
  }

  const iterations = Number.parseInt(iterationsRaw, 10)
  const actual = pbkdf2Sync(password, salt, iterations, 32, 'sha256')
  const expected = Buffer.from(expectedHash, 'hex')

  return expected.length === actual.length && timingSafeEqual(actual, expected)
}

function quoteSqlIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`
}

function uniqueCustomerNameColumns(db: DatabaseSync): string[][] {
  const indexes = db.prepare('pragma index_list(customers)').all() as Array<{
    name: string
    unique: number
  }>

  return indexes.flatMap((index) => {
    if (!Number(index.unique)) {
      return []
    }

    const columns = db.prepare(`pragma index_info(${quoteSqlIdentifier(index.name)})`).all() as Array<{
      name: string
    }>

    return [columns.map((column) => column.name)]
  })
}

function hasGlobalCustomerNameConstraint(db: DatabaseSync): boolean {
  return uniqueCustomerNameColumns(db).some((columns) => columns.length === 1 && columns[0] === 'name')
}

function migrateCustomerNameUniqueness(db: DatabaseSync) {
  if (hasGlobalCustomerNameConstraint(db)) {
    return
  }

  db.exec('drop index if exists customers_name_creator_unique')
  const duplicate = db
    .prepare(
      `select name
       from customers
       group by name
       having count(*) > 1
       limit 1`,
    )
    .get()

  if (!duplicate) {
    db.exec('create unique index if not exists customers_name_unique on customers(name)')
  }
}

function flagContractsMissingCustomerId(db: DatabaseSync) {
  const rows = db
    .prepare("select id from contracts where customer_id = '' order by id asc")
    .all() as Array<{ id: string }>

  if (rows.length === 0) {
    db.prepare('delete from repository_metadata where key = ?').run(CONTRACTS_MISSING_CUSTOMER_ID_METADATA_KEY)
    return
  }

  db.prepare(
    `insert into repository_metadata(key, value)
     values(?, ?)
     on conflict(key) do update set value = excluded.value`,
  ).run(CONTRACTS_MISSING_CUSTOMER_ID_METADATA_KEY, JSON.stringify(rows.map((row) => row.id)))
}

function ensureSchema(db: DatabaseSync, initialPasswordForUsername: InitialPasswordProvider) {
  db.exec(`
    pragma foreign_keys = on;

    create table if not exists users (
      id text primary key,
      username text not null unique,
      role text not null default 'user',
      name text not null,
      phone text not null default '',
      signature_image text not null default '',
      auth_user_id text unique,
      password_hash text not null,
      initial_password_hash text,
      created_at text not null,
      updated_at text not null
    );

    create table if not exists user_sessions (
      id text primary key,
      user_id text not null references users(id) on delete cascade,
      session_token_hash text not null unique,
      created_at text not null,
      expires_at text not null,
      revoked_at text
    );

    create table if not exists user_customer_permissions (
      user_id text not null references users(id) on delete cascade,
      customer_id text not null references customers(id) on delete cascade,
      primary key (user_id, customer_id)
    );

    create table if not exists user_product_preferences (
      user_id text not null references users(id) on delete cascade,
      product_id text not null references products(id) on delete cascade,
      is_favorite integer not null check(is_favorite in (0, 1)),
      updated_at text not null,
      primary key (user_id, product_id)
    );

    create table if not exists user_master_data_preferences (
      user_id text not null references users(id) on delete cascade,
      resource_type text not null check(resource_type in ('customers', 'serviceCompanies', 'upstreamCompanies', 'products', 'contracts', 'warehouses')),
      record_key text not null,
      created_at text not null,
      updated_at text not null,
      primary key (user_id, resource_type, record_key)
    );

    create table if not exists master_data_preference_audit_logs (
      id text primary key,
      actor_auth_user_id text not null,
      actor_username text not null default '',
      actor_display_name text not null default '',
      target_user_id text not null references users(id) on delete cascade,
      target_auth_user_id text not null default '',
      resource_type text not null check(resource_type in ('customers', 'serviceCompanies', 'upstreamCompanies', 'products', 'contracts', 'warehouses')),
      preference_keys text not null check(json_valid(preference_keys)),
      visible integer not null check(visible in (0, 1)),
      old_hidden_keys text not null check(json_valid(old_hidden_keys)),
      new_hidden_keys text not null check(json_valid(new_hidden_keys)),
      created_at text not null
    );

    create table if not exists master_data_visibility_configurations (
      resource_type text not null check(resource_type in ('serviceCompanies', 'products')),
      record_id text not null,
      user_ids text not null,
      primary key (resource_type, record_id)
    );

    create table if not exists master_data_visibility_audit_logs (
      id text primary key,
      actor_auth_user_id text not null,
      actor_username text not null default '',
      actor_display_name text not null default '',
      resource_type text not null check(resource_type in ('serviceCompanies', 'products')),
      record_id text not null,
      old_user_ids text not null,
      new_user_ids text not null,
      created_at text not null
    );

    create table if not exists folio_projection_audit_logs (
      id text primary key,
      service_identity text not null,
      source_collection text not null,
      source_id text not null,
      field_records_json text not null check(json_valid(field_records_json)),
      created_at text not null
    );

    create table if not exists folio_source_bindings (
      resource_type text not null,
      source_id text not null,
      folio_record_id text not null,
      creator_user_id text not null default '',
      field_records_json text not null check(json_valid(field_records_json)),
      status text not null check(status in ('pending', 'active')),
      created_at text not null,
      activated_at text,
      updated_at text not null,
      primary key (resource_type, source_id),
      unique (resource_type, folio_record_id)
    );

    create table if not exists folio_source_binding_audit_logs (
      id text primary key,
      resource_type text not null,
      source_id text not null,
      folio_record_id text not null,
      actor_user_id text not null default '',
      action_type text not null check(action_type in ('provisioned', 'activated')),
      field_records_json text not null check(json_valid(field_records_json)),
      created_at text not null
    );

    create table if not exists folio_source_availability (
      resource_type text not null,
      source_id text not null,
      availability text not null check(availability in ('active', 'archived')),
      field_records_json text not null check(json_valid(field_records_json)),
      updated_at text not null,
      primary key (resource_type, source_id)
    );

    -- FormDesk deliberately has no document-history product. These rows are
    -- limited export evidence: the resolved document and Folio revisions that
    -- produced a PDF already returned successfully.
    create table if not exists document_export_evidence (
      export_id text primary key,
      actor_user_id text not null references users(id),
      request_fingerprint text not null,
      draft_json text not null check(json_valid(draft_json)),
      signature_layers_json text not null check(json_valid(signature_layers_json)),
      resolved_json text not null check(json_valid(resolved_json)),
      folio_snapshots_json text not null check(json_valid(folio_snapshots_json)),
      service_company_labels_json text not null check(json_valid(service_company_labels_json)),
      created_at text not null
    );

    create table if not exists document_export_file_evidence (
      export_id text not null references document_export_evidence(export_id) on delete cascade,
      side text not null check(side in ('pickup', 'delivery')),
      delivery_index integer,
      filename text not null,
      byte_length integer not null check(byte_length >= 0),
      sha256 text not null,
      created_at text not null,
      primary key (export_id, side, delivery_index)
    );

    create table if not exists customer_permission_audit_logs (
      id text primary key,
      actor_auth_user_id text not null,
      actor_username text not null default '',
      actor_display_name text not null default '',
      target_auth_user_id text not null,
      target_user_id text not null references users(id) on delete cascade,
      old_customer_ids text not null,
      new_customer_ids text not null,
      created_at text not null
    );

    create table if not exists user_permission_overrides (
      user_id text not null references users(id) on delete cascade,
      permission_key text not null,
      effect text not null check(effect in ('allow', 'deny')),
      created_at text not null,
      updated_at text not null,
      primary key (user_id, permission_key)
    );

    create table if not exists formdesk_permission_audit_logs (
      id text primary key,
      action_type text not null,
      actor_auth_user_id text not null,
      actor_username text not null default '',
      actor_display_name text not null default '',
      target_auth_user_id text not null,
      target_user_id text not null references users(id) on delete cascade,
      old_value text not null,
      new_value text not null,
      created_at text not null
    );

    create table if not exists customers (
      id text primary key,
      name text not null,
      short_name text not null default '',
      created_by_user_id text not null default '',
      pickup_service_company_id text not null default '',
      delivery_service_company_id text not null default ''
    );

    create table if not exists upstream_companies (
      id text primary key,
      name text not null unique,
      short_name text not null default ''
    );

    create table if not exists service_companies (
      id text primary key,
      name text not null unique,
      short_name text not null default ''
    );

    create table if not exists products (
      id text primary key,
      official_name text not null,
      alias_name text not null default '',
      specification text not null default '',
      unit text not null default ''
    );

    create table if not exists contracts (
      id text primary key,
      customer_id text not null references customers(id) on delete cascade,
      contract_number text not null unique,
      contract_type text not null default 'general',
      added_date text not null default '',
      description text not null default ''
    );

    create table if not exists warehouses (
      id text primary key,
      customer_id text not null references customers(id) on delete cascade,
      destination_name text not null,
      warehouse_name text not null,
      receiver_name text not null default '',
      receiver_phone text not null default '',
      receiver_address text not null default ''
    );

    create table if not exists signing_presets (
      id text primary key,
      kind text not null,
      name text not null,
      image_data text not null,
      user_id text not null default '',
      service_company_id text not null default '',
      default_layers text not null default '',
      is_default integer not null default 0,
      created_at text not null,
      updated_at text not null
    );

    create table if not exists repository_metadata (
      key text primary key,
      value text not null
    );
  `)

  const masterDataPreferenceAuditColumns = (
    db.prepare('pragma table_info(master_data_preference_audit_logs)').all() as Array<{ name: string }>
  ).map((column) => column.name)

  if (!masterDataPreferenceAuditColumns.includes('target_auth_user_id')) {
    db.exec("alter table master_data_preference_audit_logs add column target_auth_user_id text not null default ''")
  }

  const userColumns = (
    db.prepare('pragma table_info(users)').all() as Array<{ name: string }>
  ).map((column) => column.name)

  if (!userColumns.includes('initial_password_hash')) {
    db.exec('alter table users add column initial_password_hash text')
  }

  if (!userColumns.includes('signature_image')) {
    db.exec("alter table users add column signature_image text not null default ''")
  }

  if (!userColumns.includes('role')) {
    db.exec("alter table users add column role text not null default 'user'")
    db.prepare("update users set role = 'admin' where id = ? or username = ?").run(
      DEFAULT_ADMIN_USER_ID,
      DEFAULT_ADMIN_USERNAME,
    )
  }

  if (!userColumns.includes('auth_user_id')) {
    db.exec('alter table users add column auth_user_id text')
  }

  db.exec('create unique index if not exists users_auth_user_id_unique on users(auth_user_id) where auth_user_id is not null')

  const signingPresetColumns = (
    db.prepare('pragma table_info(signing_presets)').all() as Array<{ name: string }>
  ).map((column) => column.name)

  if (!signingPresetColumns.includes('service_company_id')) {
    db.exec("alter table signing_presets add column service_company_id text not null default ''")
  }

  if (!signingPresetColumns.includes('user_id')) {
    db.exec("alter table signing_presets add column user_id text not null default ''")
  }

  if (!signingPresetColumns.includes('default_layers')) {
    db.exec("alter table signing_presets add column default_layers text not null default ''")
  }

  if (!signingPresetColumns.includes('document_sides')) {
    db.exec("alter table signing_presets add column document_sides text not null default '[\"pickup\",\"delivery\"]'")
  }

  db.exec(
    "create unique index if not exists signing_presets_service_company_stamp_unique on signing_presets(service_company_id) where kind = 'stamp' and service_company_id <> ''",
  )

  const customerColumns = (
    db.prepare('pragma table_info(customers)').all() as Array<{ name: string }>
  ).map((column) => column.name)

  if (!customerColumns.includes('pickup_service_company_id')) {
    db.exec("alter table customers add column pickup_service_company_id text not null default ''")
  }

  if (!customerColumns.includes('delivery_service_company_id')) {
    db.exec("alter table customers add column delivery_service_company_id text not null default ''")
  }

  if (!customerColumns.includes('created_by_user_id')) {
    db.exec("alter table customers add column created_by_user_id text not null default ''")
  }

  const productColumns = (
    db.prepare('pragma table_info(products)').all() as Array<{ name: string }>
  ).map((column) => column.name)

  if (!productColumns.includes('requires_contract')) {
    db.exec('alter table products add column requires_contract integer not null default 1')
  }

  const folioBindingColumns = (
    db.prepare('pragma table_info(folio_source_bindings)').all() as Array<{ name: string }>
  ).map((row) => row.name)
  if (!folioBindingColumns.includes('creator_user_id')) {
    db.exec("alter table folio_source_bindings add column creator_user_id text not null default ''")
  }

  const folioBindingAuditColumns = (
    db.prepare('pragma table_info(folio_source_binding_audit_logs)').all() as Array<{ name: string }>
  ).map((row) => row.name)
  if (!folioBindingAuditColumns.includes('actor_user_id')) {
    db.exec("alter table folio_source_binding_audit_logs add column actor_user_id text not null default ''")
  }

  migrateCustomerNameUniqueness(db)

  const contractColumns = (
    db.prepare('pragma table_info(contracts)').all() as Array<{ name: string }>
  ).map((column) => column.name)

  if (!contractColumns.includes('customer_id')) {
    db.exec("alter table contracts add column customer_id text not null default ''")
  }

  if (!contractColumns.includes('added_date')) {
    db.exec("alter table contracts add column added_date text not null default ''")
  }

  flagContractsMissingCustomerId(db)
  db.prepare("update contracts set added_date = ? where added_date = '' and customer_id <> ''").run(todayInputValue())

  const initialPasswordRows = db
    .prepare(
      `select
         id,
         username,
         password_hash as passwordHash,
         initial_password_hash as initialPasswordHash
       from users`,
    )
    .all() as Array<{
    id: string
    username: string
    passwordHash: string
    initialPasswordHash: string | null
  }>
  const updateCurrentAndInitialPassword = db.prepare(
    `update users
     set password_hash = ?,
         initial_password_hash = ?
     where id = ?`,
  )

  initialPasswordRows.forEach((row) => {
    const usesStoredInitialPassword = Boolean(
      row.initialPasswordHash && row.passwordHash === row.initialPasswordHash,
    )
    const legacySeedUsername = LEGACY_SEED_USERNAME_BY_USER_ID.get(row.id)
    const legacyUsernames = [
      row.username,
      ...(legacySeedUsername ? [legacySeedUsername] : []),
      ...(row.id === DEFAULT_ADMIN_USER_ID ? ['admin'] : []),
    ]
    const usesLegacyPassword = !usesStoredInitialPassword &&
      usesLegacyWeakInitialPassword(row.passwordHash, legacyUsernames)

    if (usesStoredInitialPassword || usesLegacyPassword) {
      const nextInitialPasswordHash = hashPassword(initialPasswordForUsername(row.username))
      updateCurrentAndInitialPassword.run(nextInitialPasswordHash, nextInitialPasswordHash, row.id)
    }
  })
}

export function createBootstrapDataFingerprint(db: DatabaseSync): string {
  const snapshot = {
    users: db
      .prepare(
        `select id, username, role, name, phone, signature_image, created_at, updated_at
         from users
         order by id asc`,
      )
      .all(),
    userCustomerPermissions: db
      .prepare(
        `select user_id, customer_id
         from user_customer_permissions
         order by user_id asc, customer_id asc`,
      )
      .all(),
    masterDataVisibilityConfigurations: db
      .prepare(
        `select resource_type, record_id, user_ids
         from master_data_visibility_configurations
         order by resource_type asc, record_id asc`,
      )
      .all(),
    userPermissionOverrides: db
      .prepare(
        `select user_id, permission_key, effect
         from user_permission_overrides
         order by user_id asc, permission_key asc`,
      )
      .all(),
    customers: db
      .prepare(
        `select id, name, short_name, created_by_user_id, pickup_service_company_id, delivery_service_company_id
         from customers
         order by id asc`,
      )
      .all(),
    upstreamCompanies: db
      .prepare(
        `select id, name, short_name
         from upstream_companies
         order by id asc`,
      )
      .all(),
    serviceCompanies: db
      .prepare(
        `select id, name, short_name
         from service_companies
         order by id asc`,
      )
      .all(),
    products: db
      .prepare(
        `select id, official_name, alias_name, specification, unit, requires_contract
         from products
         order by id asc`,
      )
      .all(),
    contracts: db
      .prepare(
        `select id, customer_id, contract_number, contract_type, added_date, description
         from contracts
         order by id asc`,
      )
      .all(),
    warehouses: db
      .prepare(
        `select id, customer_id, destination_name, warehouse_name, receiver_name, receiver_phone, receiver_address
         from warehouses
         order by id asc`,
      )
      .all(),
    signingPresets: db
      .prepare(
        `select id, kind, name, image_data, user_id, service_company_id, default_layers, is_default, created_at, updated_at
         from signing_presets
         order by id asc`,
      )
      .all(),
  }

  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')
}

function seedDefaults(db: DatabaseSync, initialPasswordForUsername: InitialPasswordProvider) {
  const createdAt = nowIso()

  function ensureUser(
    id: string,
    username: string,
    role: UserRole,
    name: string,
    phone: string,
    signatureImage = '',
  ): { id: string; created: boolean } {
    const existing = db.prepare(
      `select id
       from users
       where id = ? or username = ?
       order by case when id = ? then 0 else 1 end
       limit 1`,
    ).get(id, username, id) as { id: string } | undefined

    if (existing) {
      return { id: existing.id, created: false }
    }

    const initialPasswordHash = hashPassword(initialPasswordForUsername(username))

    db.prepare(
      `insert into users(
         id,
         username,
         role,
         name,
         phone,
         signature_image,
         password_hash,
         initial_password_hash,
         created_at,
         updated_at
       ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      username,
      role,
      name,
      phone,
      signatureImage,
      initialPasswordHash,
      initialPasswordHash,
      createdAt,
      createdAt,
    )

    return { id, created: true }
  }

  function ensureCustomer(
    id: string,
    name: string,
    shortName: string,
    keyword: string,
  ): { id: string; created: boolean } {
    const existing = db
      .prepare(
        `select id, name, short_name as shortName
         from customers
         where id = ? or name like ? or short_name like ?
         order by case when id = ? then 0 else 1 end, name asc
         limit 1`,
      )
      .get(id, `%${keyword}%`, `%${keyword}%`, id) as
      | { id: string; name: string; shortName: string }
      | undefined

    if (existing) {
      return { id: existing.id, created: false }
    }

    db.prepare('insert into customers(id, name, short_name) values(?, ?, ?)').run(
      id,
      name,
      shortName,
    )

    return { id, created: true }
  }

  function ensureServiceCompany(
    id: string,
    name: string,
    shortName: string,
    keyword: string,
  ): { id: string; created: boolean } {
    const existing = db
      .prepare(
        `select id from service_companies
         where id = ? or name like ? or short_name like ?
         order by case when id = ? then 0 else 1 end, name asc
         limit 1`,
      )
      .get(id, `%${keyword}%`, `%${keyword}%`, id) as { id: string } | undefined

    if (existing) {
      return { id: existing.id, created: false }
    }

    db.prepare('insert into service_companies(id, name, short_name) values(?, ?, ?)').run(
      id,
      name,
      shortName,
    )

    return { id, created: true }
  }

  function ensurePermission(userId: string, customerId: string) {
    db.prepare(
      `insert or ignore into user_customer_permissions(user_id, customer_id)
       values(?, ?)`,
    ).run(userId, customerId)
  }

  const defaultAdmin = ensureUser(DEFAULT_ADMIN_USER_ID, DEFAULT_ADMIN_USERNAME, 'admin', '管理员', '')
  const tastientCustomer = ensureCustomer(
    'customer-tastient',
    '塔斯汀餐饮管理有限公司',
    '塔斯汀',
    '塔斯汀',
  )
  const zhengxinCustomer = ensureCustomer('customer-zhengxin', '正新集团', '正新', '正新')
  const jessieSignatureImage = imageAssetDataUrl('jessie-signature.png', 'image/png', 'signature')
  const lizizhaoSignatureImage = imageAssetDataUrl('lizizhao-signature.png', 'image/png', 'signature')
  const jessieUser = ensureUser(
    'user-jessie',
    'jessie',
    'user',
    'Jessie',
    '',
    jessieSignatureImage,
  )
  const lizizhaoUser = ensureUser(
    'user-lizizhao',
    'lizizhao',
    'user',
    '李子钊',
    '',
    lizizhaoSignatureImage,
  )

  if (jessieUser.created) {
    ensurePermission(jessieUser.id, tastientCustomer.id)
  }
  if (lizizhaoUser.created) {
    ensurePermission(lizizhaoUser.id, zhengxinCustomer.id)
  }
  if (defaultAdmin.created) {
    ensurePermission(defaultAdmin.id, tastientCustomer.id)
    ensurePermission(defaultAdmin.id, zhengxinCustomer.id)
  }

  const givernyServiceCompany = ensureServiceCompany(
    'service-giverny',
    '吉维尼（上海）实业发展有限公司',
    '吉维尼',
    '吉维尼',
  )
  const nanjingHengweiServiceCompany = ensureServiceCompany(
    'service-nanjing-hengwei',
    '南京恒伟供应链管理有限公司',
    '南京恒伟',
    '南京恒伟',
  )
  const hengweiShichuangServiceCompany = ensureServiceCompany(
    'service-hengwei-shichuang',
    '恒伟实创（上海）食品科技有限公司',
    '恒伟实创',
    '恒伟实创',
  )

  const updateCustomerServiceCompanyDefaults = db.prepare(
    `update customers
     set pickup_service_company_id = ?,
         delivery_service_company_id = ?
     where id = ?`,
  )
  if (tastientCustomer.created) {
    updateCustomerServiceCompanyDefaults.run(
      givernyServiceCompany.id,
      givernyServiceCompany.id,
      tastientCustomer.id,
    )
  }
  if (zhengxinCustomer.created) {
    updateCustomerServiceCompanyDefaults.run(
      nanjingHengweiServiceCompany.id,
      hengweiShichuangServiceCompany.id,
      zhengxinCustomer.id,
    )
  }

  const upstreamCompanyCount = db.prepare('select count(*) as count from upstream_companies').get() as { count: number }
  if (Number(upstreamCompanyCount.count) === 0) {
    db.prepare('insert into upstream_companies(id, name, short_name) values(?, ?, ?)').run(
      'upstream-xingshuangyao',
      '星双耀食品供应链有限公司',
      '星双耀',
    )
  }

  const productCount = db.prepare('select count(*) as count from products').get() as { count: number }
  if (Number(productCount.count) === 0) {
    db.prepare(
      `insert into products(id, official_name, alias_name, specification, unit)
       values(?, ?, ?, ?, ?)`,
    ).run('product-sample', '示例产品', '示例产品', '规格待填写', '箱')
  }

  const warehouseCount = db.prepare('select count(*) as count from warehouses').get() as { count: number }
  if (Number(warehouseCount.count) === 0) {
    const preferredCustomer = db
      .prepare(
        `select id from customers
         order by case when name like '%塔斯汀%' or short_name like '%塔斯汀%' then 0 else 1 end, name asc
         limit 1`,
      )
      .get() as { id: string } | undefined
    const customerId = preferredCustomer?.id ?? 'customer-sample'
    const insert = db.prepare(
      `insert into warehouses(
         id,
         customer_id,
         destination_name,
         warehouse_name,
         receiver_name,
         receiver_phone,
         receiver_address
       ) values(?, ?, ?, ?, ?, ?, ?)`,
    )

    DEFAULT_WAREHOUSES.forEach(([destinationName, receiverName, receiverPhone, receiverAddress]) => {
      insert.run(
        `warehouse-${destinationName}`,
        customerId,
        destinationName,
        destinationName,
        receiverName,
        receiverPhone,
        receiverAddress,
      )
    })
  }

  function ensureSigningPreset(id: string, kind: SigningPresetKind, name: string) {
    const existing = db
      .prepare(
        `select id
         from signing_presets
         where id = ? or (kind = ? and user_id = '')
         order by case when id = ? then 0 else 1 end, is_default desc, name asc
         limit 1`,
      )
      .get(id, kind, id) as { id: string } | undefined

    if (existing) {
      return
    }

    db.prepare(
      `insert into signing_presets(id, kind, name, image_data, user_id, service_company_id, default_layers, is_default, created_at, updated_at)
       values(?, ?, ?, ?, '', '', '', 1, ?, ?)`,
    ).run(id, kind, name, createDefaultSigningImage(kind), createdAt, createdAt)
  }

  function ensureLinkedSigningPreset(
    id: string,
    kind: SigningPresetKind,
    name: string,
    imageData: string,
    serviceCompanyId: string,
  ) {
    const existing = db
      .prepare(
        `select id
         from signing_presets
         where id = ? or (kind = ? and name = ? and user_id = '')
         order by case when id = ? then 0 else 1 end
         limit 1`,
      )
      .get(id, kind, name, id) as { id: string } | undefined

    if (existing) {
      return
    }

    db.prepare(
      `insert into signing_presets(id, kind, name, image_data, user_id, service_company_id, default_layers, is_default, created_at, updated_at)
       values(?, ?, ?, ?, '', ?, '', 0, ?, ?)`,
    ).run(id, kind, name, imageData, serviceCompanyId, createdAt, createdAt)
  }

  function ensureUserSignaturePreset(id: string, userId: string, name: string, imageData: string) {
    if (!imageData.trim()) {
      return
    }

    const existing = db
      .prepare(
        `select id
         from signing_presets
         where id = ? or (kind = 'signature' and user_id = ?)
         order by case when id = ? then 0 else 1 end, is_default desc, name asc
         limit 1`,
      )
      .get(id, userId, id) as { id: string } | undefined

    if (existing) {
      return
    }

    db.prepare(
      `insert into signing_presets(id, kind, name, image_data, user_id, service_company_id, default_layers, is_default, created_at, updated_at)
       values(?, 'signature', ?, ?, ?, '', '', 1, ?, ?)`,
    ).run(id, name, imageData, userId, createdAt, createdAt)
  }

  ensureSigningPreset('signing-preset-default-signature', 'signature', '默认签名')
  ensureSigningPreset('signing-preset-default-stamp', 'stamp', '默认图章')
  ensureUserSignaturePreset('signing-preset-user-jessie-signature', jessieUser.id, 'Jessie签名', jessieSignatureImage)
  ensureUserSignaturePreset('signing-preset-user-lizizhao-signature', lizizhaoUser.id, '李子钊签名', lizizhaoSignatureImage)
  ensureLinkedSigningPreset(
    'signing-preset-giverny-business-stamp',
    'stamp',
    '吉维尼业务章',
    imageAssetDataUrl('giverny-business-stamp.png', 'image/png'),
    givernyServiceCompany.id,
  )
}


export function createRepository({ sqlitePath, initialPasswordProvider, initialPasswordEntropyProvider, evidenceDeduplicationEnabled = false }: CreateRepositoryOptions): Repository {
  const initialPasswordForUsername = createLifecycleInitialPasswordProvider(initialPasswordProvider, initialPasswordEntropyProvider)
  const db = new DatabaseSync(sqlitePath)
  // Keep migration and seed calls in this startup path. Runtime methods live on
  // the adapter prototype so ordinary writes do not change the startup fingerprint.
  ensureSchema(db, initialPasswordForUsername)
  ensureDocumentEvidenceStorage(db)
  seedDefaults(db, initialPasswordForUsername)
  const runtime = new FormDeskRuntimeRepository(db, initialPasswordForUsername, evidenceDeduplicationEnabled)
  return {
    close: runtime.close.bind(runtime),
    checkHealth: runtime.checkHealth.bind(runtime),
    getDataVersion: runtime.getDataVersion.bind(runtime),
    authenticateUser: runtime.authenticateUser.bind(runtime),
    getUserById: runtime.getUserById.bind(runtime),
    getUserByUsername: runtime.getUserByUsername.bind(runtime),
    getUserByAuthUserId: runtime.getUserByAuthUserId.bind(runtime),
    getUserModulePermissions: runtime.getUserModulePermissions.bind(runtime),
    hasUserPermission: runtime.hasUserPermission.bind(runtime),
    createSession: runtime.createSession.bind(runtime),
    revokeSession: runtime.revokeSession.bind(runtime),
    getUserBySessionToken: runtime.getUserBySessionToken.bind(runtime),
    listUsers: runtime.listUsers.bind(runtime),
    listAssignableUsers: runtime.listAssignableUsers.bind(runtime),
    createUser: runtime.createUser.bind(runtime),
    provisionPlatformUserProfile: runtime.provisionPlatformUserProfile.bind(runtime),
    updateUser: runtime.updateUser.bind(runtime),
    setUserRoleByAuthUserId: runtime.setUserRoleByAuthUserId.bind(runtime),
    setUserPermissionOverridesByAuthUserId: runtime.setUserPermissionOverridesByAuthUserId.bind(runtime),
    setUserCustomerPermissionsByAuthUserId: runtime.setUserCustomerPermissionsByAuthUserId.bind(runtime),
    listCustomerPermissionAuditLogs: runtime.listCustomerPermissionAuditLogs.bind(runtime),
    listPermissionAuditLogs: runtime.listPermissionAuditLogs.bind(runtime),
    setUserPassword: runtime.setUserPassword.bind(runtime),
    resetUserToInitialPassword: runtime.resetUserToInitialPassword.bind(runtime),
    listMasterData: runtime.listMasterData.bind(runtime),
    listRecords: runtime.listRecords.bind(runtime),
    listCustomerAssignments: runtime.listCustomerAssignments.bind(runtime),
    setCustomerAssignedUsers: runtime.setCustomerAssignedUsers.bind(runtime),
    listMasterDataVisibility: runtime.listMasterDataVisibility.bind(runtime),
    setMasterDataVisibleUsers: runtime.setMasterDataVisibleUsers.bind(runtime),
    setUserFavoriteProduct: runtime.setUserFavoriteProduct.bind(runtime),
    listUserMasterDataPreferenceHiddenKeys: runtime.listUserMasterDataPreferenceHiddenKeys.bind(runtime),
    setUserMasterDataPreferenceVisibility: runtime.setUserMasterDataPreferenceVisibility.bind(runtime),
    listUserMasterDataPreferenceOptions: runtime.listUserMasterDataPreferenceOptions.bind(runtime),
    setUsersMasterDataPreferenceVisibility: runtime.setUsersMasterDataPreferenceVisibility.bind(runtime),
    updateCustomerSettings: runtime.updateCustomerSettings.bind(runtime),
    updateProductSettings: runtime.updateProductSettings.bind(runtime),
    updateWarehouseSettings: runtime.updateWarehouseSettings.bind(runtime),
    provisionFolioRecord: runtime.provisionFolioRecord.bind(runtime),
    findFolioBindingSource: runtime.findFolioBindingSource.bind(runtime),
    getFolioBindings: runtime.getFolioBindings.bind(runtime),
    getFolioBindingMetadata: runtime.getFolioBindingMetadata.bind(runtime),
    getFolioSourceRecord: runtime.getFolioSourceRecord.bind(runtime),
    activateFolioRecord: runtime.activateFolioRecord.bind(runtime),
    setFolioAvailability: runtime.setFolioAvailability.bind(runtime),
    createRecord: runtime.createRecord.bind(runtime),
    updateRecord: runtime.updateRecord.bind(runtime),
    projectFolioRecord: runtime.projectFolioRecord.bind(runtime),
    deleteRecord: runtime.deleteRecord.bind(runtime),
    listSigningPresets: runtime.listSigningPresets.bind(runtime),
    createSigningPreset: runtime.createSigningPreset.bind(runtime),
    updateSigningPreset: runtime.updateSigningPreset.bind(runtime),
    deleteSigningPreset: runtime.deleteSigningPreset.bind(runtime),
    getDocumentExportEvidence: runtime.getDocumentExportEvidence.bind(runtime),
    createDocumentExportEvidence: runtime.createDocumentExportEvidence.bind(runtime),
    recordDocumentExportFile: runtime.recordDocumentExportFile.bind(runtime),
  }
}
