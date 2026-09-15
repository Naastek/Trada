import { randomBytes, randomUUID, createHash, pbkdf2Sync, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import type {
  CreateRecordInputMap,
  CreateUserInput,
  AssignableUserAccount,
  ContractRecord,
  ContractType,
  CustomerAssignmentsPayload,
  CustomerRecord,
  FormDeskModulePermissions,
  FormDeskPermissionOverrides,
  MasterDataResourceName,
  MasterDataSet,
  MasterDataVisibilityPayload,
  MasterDataVisibilityResource,
  ProductRecord,
  ProvisionPlatformUserProfileInput,
  ServiceCompanyRecord,
  ServiceCompanyStampInput,
  SigningDocumentSide,
  SigningPresetInput,
  SigningPresetDefaultLayers,
  SigningPresetKind,
  SigningPresetRecord,
  UpdateUserInput,
  UpdateRecordInputMap,
  UpstreamCompanyRecord,
  UserRole,
  UserRecord,
  WarehouseRecord,
} from '../shared/types.js'
import { todayInputValue } from '../shared/draftModel.js'
import {
  allFormDeskPermissionKeys,
  isFormDeskPermissionKey,
  resolveFormDeskModulePermissions,
  type FormDeskPermissionKey,
} from './formdeskPermissions.js'
import { HttpError } from './httpError.js'
import type { FolioCatalog, FolioChangeNotice } from './folioTypes.js'
import {
  acknowledgeFolioNotice as acknowledgeFolioNoticeRow,
  applyFolioCatalog as applyFolioCatalogRows,
  attachFolioFieldsToCustomer,
  attachFolioFieldsToEntity,
  attachFolioFieldsToProduct,
  attachFolioFieldsToUpstream,
  getFolioNotice as getFolioNoticeRow,
  lastFolioSyncAt as readLastFolioSyncAt,
  listFolioNotices as listFolioNoticeRows,
  migrateFolioStore,
} from './folioStore.js'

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

export interface Repository {
  close(): void
  checkHealth(): void
  getDataVersion(): number
  authenticateUser(username: string, password: string): UserRecord | null
  createSession(userId: string): string
  getUserByAuthUserId(authUserId: string): UserRecord | null
  getUserByUsername(username: string): UserRecord | null
  revokeSession(token: string): void
  getUserBySessionToken(token: string): UserRecord | null
  listUsers(): UserRecord[]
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
  deleteRecord(resource: MasterDataResourceName, id: string, user?: UserRecord): void
  listSigningPresets(user?: UserRecord): SigningPresetRecord[]
  createSigningPreset(input: SigningPresetInput, user?: UserRecord): SigningPresetRecord
  updateSigningPreset(id: string, input: SigningPresetInput, user?: UserRecord): SigningPresetRecord
  deleteSigningPreset(id: string, user?: UserRecord): void
  applyFolioCatalog(catalog: FolioCatalog): void
  listFolioNotices(userId: string): FolioChangeNotice[]
  acknowledgeFolioNotice(userId: string, noticeId: string): void
  getFolioNotice(noticeId: string): FolioChangeNotice | null
  lastFolioSyncAt(): string | null
  grantCustomerAccess(customerId: string, user?: UserRecord): void
}

export type InitialPasswordProvider = (username: string) => string
export type InitialPasswordEntropyProvider = (size: number) => Buffer

export interface CreateRepositoryOptions {
  sqlitePath: string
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

function nowIso(): string {
  return new Date().toISOString()
}

function createId(prefix: string): string {
  return `${prefix}-${randomUUID()}`
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function hashPassword(password: string): string {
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
const DATA_VERSION_METADATA_KEY = 'data_version'
const BOOTSTRAP_FINGERPRINT_METADATA_KEY = 'bootstrap_fingerprint'
const CONTRACTS_MISSING_CUSTOMER_ID_METADATA_KEY = 'contracts_missing_customer_id_ids'

function legacyInitialPasswordsForUsername(username: string): string[] {
  return [
    `hwsc${username}123321@#`,
    ...LEGACY_SHARED_INITIAL_PASSWORDS,
  ]
}

function usesLegacyWeakInitialPassword(passwordHash: string, usernames: string[]): boolean {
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

function verifyPassword(password: string, storedHash: string): boolean {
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

  migrateFolioStore(db)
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

function createBootstrapDataFingerprint(db: DatabaseSync): string {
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

function mapUser(row: {
  id: string
  username: string
  role?: string
  name: string
  phone: string
  signatureImage?: string
  createdAt: string
  updatedAt: string
}, customerIds: string[] = []): UserRecord {
  return {
    id: row.id,
    username: row.username,
    role: row.role === 'admin' ? 'admin' : 'user',
    name: row.name,
    phone: row.phone,
    signatureImage: row.signatureImage ?? '',
    customerIds,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function assertResource(resource: string): MasterDataResourceName {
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

function tableForResource(resource: MasterDataResourceName): string {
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

function validateName(value: string, message: string): string {
  const normalized = value.trim()

  if (!normalized) {
    throw new HttpError(400, message)
  }

  return normalized
}

function normalizeRequiresContract(value: unknown, preserveWhenMissing = false): number | null {
  if (value === undefined) {
    return preserveWhenMissing ? null : 1
  }

  if (typeof value !== 'boolean') {
    throw new HttpError(400, '产品合同要求必须为布尔值')
  }

  return value ? 1 : 0
}

function insertProduct(db: DatabaseSync, id: string, body: CreateRecordInputMap['products']) {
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

function updateProduct(db: DatabaseSync, id: string, body: UpdateRecordInputMap['products']) {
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

function validateUsername(value: string): string {
  const username = validateName(value, '用户名不能为空')

  if (username.toLowerCase() === 'admin') {
    throw new HttpError(400, 'admin 仅作为管理员角色保留，不能作为用户名')
  }

  return username
}

function validateContractType(value: string): ContractType {
  if (value === 'upstream' || value === 'downstream' || value === 'general') {
    return value
  }

  throw new HttpError(400, '合同类型不支持')
}

function normalizeContractAddedDate(value: string | undefined): string {
  const normalized = value?.trim() ?? ''

  if (!normalized) {
    return todayInputValue()
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    throw new HttpError(400, '合同添加日期格式不支持')
  }

  return normalized
}

function validateSigningPresetKind(value: string): SigningPresetKind {
  if (value === 'signature' || value === 'stamp') {
    return value
  }

  throw new HttpError(400, '签章素材类型不支持')
}

function validateUserRole(value: string | undefined): UserRole {
  if (!value || value === 'user') {
    return 'user'
  }

  if (value === 'admin') {
    return 'admin'
  }

  throw new HttpError(400, '账号角色不支持')
}

interface ServiceCompanyAccess {
  linkedServiceCompanyIds: Set<string>
  allowedServiceCompanyIds: Set<string>
}

function addCustomerServiceCompanyIds(customer: CustomerRecord, target: Set<string>) {
  if (customer.pickupServiceCompanyId) {
    target.add(customer.pickupServiceCompanyId)
  }

  if (customer.deliveryServiceCompanyId) {
    target.add(customer.deliveryServiceCompanyId)
  }
}

function createServiceCompanyAccess(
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

function isServiceCompanyVisibleForAccess(
  serviceCompanyId: string,
  access: ServiceCompanyAccess | null,
): boolean {
  return !access ||
    !access.linkedServiceCompanyIds.has(serviceCompanyId) ||
    access.allowedServiceCompanyIds.has(serviceCompanyId)
}

export function createRepository({
  sqlitePath,
  initialPasswordProvider,
  initialPasswordEntropyProvider,
}: CreateRepositoryOptions): Repository {
  const initialPasswordForUsername = createLifecycleInitialPasswordProvider(
    initialPasswordProvider,
    initialPasswordEntropyProvider,
  )
  const db = new DatabaseSync(sqlitePath)
  ensureSchema(db, initialPasswordForUsername)
  seedDefaults(db, initialPasswordForUsername)
  let dataVersion = readDataVersion()
  let bootstrapFingerprint = readMetadata(BOOTSTRAP_FINGERPRINT_METADATA_KEY)
  refreshBootstrapFingerprint()

  function readDataVersion(): number {
    const version = Number(readMetadata(DATA_VERSION_METADATA_KEY) ?? 0)

    return Number.isFinite(version) ? version : 0
  }

  function readMetadata(key: string): string | null {
    const row = db
      .prepare('select value from repository_metadata where key = ?')
      .get(key) as { value: string } | undefined

    return row?.value ?? null
  }

  function writeMetadata(key: string, value: string) {
    db.prepare(
      `insert into repository_metadata(key, value)
       values(?, ?)
       on conflict(key) do update set value = excluded.value`,
    ).run(key, value)
  }

  function refreshBootstrapFingerprint() {
    const currentFingerprint = createBootstrapDataFingerprint(db)

    if (bootstrapFingerprint !== currentFingerprint) {
      bumpDataVersion(currentFingerprint)
    }
  }

  function bumpDataVersion(nextBootstrapFingerprint = createBootstrapDataFingerprint(db)) {
    dataVersion += 1
    bootstrapFingerprint = nextBootstrapFingerprint
    writeMetadata(DATA_VERSION_METADATA_KEY, String(dataVersion))
    writeMetadata(BOOTSTRAP_FINGERPRINT_METADATA_KEY, bootstrapFingerprint)
  }

  function listCustomerIdsForUser(userId: string): string[] {
    const rows = db
      .prepare(
        `select customer_id as customerId
         from user_customer_permissions
         where user_id = ?
         order by customer_id asc`,
      )
      .all(userId) as Array<{ customerId: string }>

    return rows.map((row) => row.customerId)
  }

  function parseCustomerIdSnapshot(value: string): string[] {
    try {
      const parsed = JSON.parse(value) as unknown

      return Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')
        ? parsed
        : []
    } catch {
      return []
    }
  }

  function parseJsonSnapshot(value: string): unknown {
    try {
      return JSON.parse(value) as unknown
    } catch {
      return null
    }
  }

  function readUserPermissionOverrides(userId: string): FormDeskPermissionOverrides {
    const rows = db
      .prepare(
        `select permission_key as permissionKey, effect
         from user_permission_overrides
         where user_id = ?
         order by permission_key asc`,
      )
      .all(userId) as Array<{ permissionKey: string; effect: string }>

    return {
      allow: rows.filter((row) => row.effect === 'allow').map((row) => row.permissionKey),
      deny: rows.filter((row) => row.effect === 'deny').map((row) => row.permissionKey),
    }
  }

  function normalizePermissionKeyList(value: string[], fieldName: string): FormDeskPermissionKey[] {
    if (!Array.isArray(value)) {
      throw new HttpError(400, `${fieldName} 必须是权限 key 数组`)
    }

    const normalized = value.map((item) => {
      if (typeof item !== 'string') {
        throw new HttpError(400, `${fieldName} 必须是权限 key 数组`)
      }

      return item.trim()
    })

    normalized.forEach((key) => {
      if (!isFormDeskPermissionKey(key)) {
        throw new HttpError(400, `未知 FormDesk 权限：${key}`)
      }
    })

    const ordered = allFormDeskPermissionKeys().filter((key) => normalized.includes(key))

    return [...new Set(ordered)]
  }

  function normalizePermissionOverrides(overrides: FormDeskPermissionOverrides): FormDeskPermissionOverrides {
    const allow = normalizePermissionKeyList(overrides.allow ?? [], 'allow')
    const deny = normalizePermissionKeyList(overrides.deny ?? [], 'deny')
    const allowSet = new Set(allow)
    const overlapped = deny.find((key) => allowSet.has(key))

    if (overlapped) {
      throw new HttpError(400, `权限不能同时允许和拒绝：${overlapped}`)
    }

    return { allow, deny }
  }

  function normalizedPermissionActor(actor: PermissionAuditActor): Required<PermissionAuditActor> {
    const actorAuthUserId = actor.actorAuthUserId.trim()

    if (!actorAuthUserId) {
      throw new HttpError(400, 'actorAuthUserId 必须是非空字符串')
    }

    return {
      actorAuthUserId,
      actorUsername: actor.actorUsername?.trim() ?? '',
      actorDisplayName: actor.actorDisplayName?.trim() ?? '',
    }
  }

  function writePermissionAuditLog(input: {
    actionType: string
    actor: Required<PermissionAuditActor>
    targetAuthUserId: string
    targetUserId: string
    oldValue: unknown
    newValue: unknown
  }) {
    db.prepare(
      `insert into formdesk_permission_audit_logs(
         id,
         action_type,
         actor_auth_user_id,
         actor_username,
         actor_display_name,
         target_auth_user_id,
         target_user_id,
         old_value,
         new_value,
         created_at
       )
       values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      createId('FPA'),
      input.actionType,
      input.actor.actorAuthUserId,
      input.actor.actorUsername,
      input.actor.actorDisplayName,
      input.targetAuthUserId,
      input.targetUserId,
      JSON.stringify(input.oldValue),
      JSON.stringify(input.newValue),
      nowIso(),
    )
  }

  function customerFilterForUser(user?: UserRecord): Set<string> | null {
    if (!user || isAdminUserRecord(user)) {
      return null
    }

    return new Set(user.customerIds ?? [])
  }

  function assertCustomerAccess(user: UserRecord | undefined, customerId: string) {
    const allowedCustomerIds = customerFilterForUser(user)

    if (allowedCustomerIds && !allowedCustomerIds.has(customerId)) {
      throw new HttpError(403, '无权访问该客户资料')
    }
  }

  function assertExistingRecordAccess(resource: MasterDataResourceName, id: string, user?: UserRecord) {
    if (!customerFilterForUser(user)) {
      return
    }

    if (resource === 'customers') {
      assertCustomerAccess(user, id)
      return
    }

    if (resource === 'warehouses') {
      const row = db
        .prepare('select customer_id as customerId from warehouses where id = ?')
        .get(id) as { customerId: string } | undefined

      if (row) {
        assertCustomerAccess(user, row.customerId)
      }
    }

    if (resource === 'contracts') {
      const row = db
        .prepare('select customer_id as customerId from contracts where id = ?')
        .get(id) as { customerId: string } | undefined

      if (row) {
        assertCustomerAccess(user, row.customerId)
      }
    }

    if (resource === 'serviceCompanies') {
      if (hasConfiguredMasterDataVisibility('serviceCompanies', id)) {
        if (!hasExplicitMasterDataAccess('serviceCompanies', id, user!.id)) {
          throw new HttpError(403, '无权访问该主体资料')
        }
        return
      }

      const access = serviceCompanyAccessForUser(user)

      if (access && !isServiceCompanyVisibleForAccess(id, access)) {
        throw new HttpError(403, '无权访问该主体资料')
      }
    }

    if (resource === 'products' && !canUserSeeMasterDataRecord('products', id, user!)) {
      throw new HttpError(403, '无权访问该产品资料')
    }
  }

  function filterMasterDataForUser(masterData: MasterDataSet, user?: UserRecord): MasterDataSet {
    const allowedCustomerIds = customerFilterForUser(user)

    if (!allowedCustomerIds) {
      return masterData
    }

    const customers = masterData.customers.filter((customer) => allowedCustomerIds.has(customer.id))
    const serviceCompanyAccess = createServiceCompanyAccess(masterData.customers, allowedCustomerIds)

    return {
      ...masterData,
      customers,
      serviceCompanies: masterData.serviceCompanies.filter((company) =>
        hasConfiguredMasterDataVisibility('serviceCompanies', company.id)
          ? hasExplicitMasterDataAccess('serviceCompanies', company.id, user!.id)
          : isServiceCompanyVisibleForAccess(company.id, serviceCompanyAccess),
      ),
      products: masterData.products.filter((product) => canUserSeeMasterDataRecord('products', product.id, user!)),
      contracts: masterData.contracts.filter((contract) => allowedCustomerIds.has(contract.customerId)),
      warehouses: masterData.warehouses.filter((warehouse) => allowedCustomerIds.has(warehouse.customerId)),
    }
  }

  function serviceCompanyAccessForUser(user?: UserRecord): ServiceCompanyAccess | null {
    const allowedCustomerIds = customerFilterForUser(user)

    return allowedCustomerIds ? createServiceCompanyAccess(listCustomers(), allowedCustomerIds) : null
  }

  function getUserById(id: string): UserRecord | null {
    const row = db
      .prepare(
        `select
           id,
           username,
           role,
           name,
           phone,
           signature_image as signatureImage,
           created_at as createdAt,
           updated_at as updatedAt
         from users
         where id = ? and role in ('admin', 'user')`,
      )
      .get(id) as
      | {
          id: string
          username: string
          role: string
          name: string
          phone: string
          signatureImage: string
          createdAt: string
          updatedAt: string
        }
      | undefined

    return row ? mapUser(row, listCustomerIdsForUser(row.id)) : null
  }

  function getUserByUsername(username: string): UserRecord | null {
    const normalizedUsername = username.trim()
    const row = db
      .prepare(
        `select
           id,
           username,
           role,
           name,
           phone,
           signature_image as signatureImage,
           created_at as createdAt,
           updated_at as updatedAt
         from users
         where username = ? and role in ('admin', 'user')`,
      )
      .get(normalizedUsername) as
      | {
          id: string
          username: string
          role: string
          name: string
          phone: string
          signatureImage: string
          createdAt: string
          updatedAt: string
        }
      | undefined

    return row ? mapUser(row, listCustomerIdsForUser(row.id)) : null
  }

  function getUserByAuthUserId(authUserId: string): UserRecord | null {
    const normalizedAuthUserId = authUserId.trim()

    if (!normalizedAuthUserId) {
      return null
    }

    const row = db
      .prepare(
        `select
           id,
           username,
           role,
           name,
           phone,
           signature_image as signatureImage,
           created_at as createdAt,
           updated_at as updatedAt
         from users
         where auth_user_id = ? and role in ('admin', 'user')`,
      )
      .get(normalizedAuthUserId) as
      | {
          id: string
          username: string
          role: string
          name: string
          phone: string
          signatureImage: string
          createdAt: string
          updatedAt: string
        }
      | undefined

    return row ? mapUser(row, listCustomerIdsForUser(row.id)) : null
  }

  function getUserModulePermissions(
    userId: string,
    options: { locked?: boolean } = {},
  ): FormDeskModulePermissions {
    const user = getUserById(userId)

    if (!user) {
      throw new HttpError(404, '账号不存在')
    }

    return resolveFormDeskModulePermissions(
      user.role,
      readUserPermissionOverrides(user.id),
      { locked: options.locked === true },
    )
  }

  function hasUserPermission(userId: string, key: string, options: { locked?: boolean } = {}): boolean {
    if (!isFormDeskPermissionKey(key)) {
      return false
    }

    return getUserModulePermissions(userId, options).effectivePermissionKeys.includes(key)
  }

  function getUserPasswordState(id: string): { passwordHash: string; initialPasswordHash: string | null } | null {
    const row = db
      .prepare(
        `select
           password_hash as passwordHash,
           initial_password_hash as initialPasswordHash
         from users
         where id = ?`,
      )
      .get(id) as { passwordHash: string; initialPasswordHash: string | null } | undefined

    return row ?? null
  }

  function setUserRoleByAuthUserId(
    authUserId: string,
    role: UserRole,
    actor: PermissionAuditActor,
  ): UserRecord {
    const normalizedRole = validateUserRole(role)
    const normalizedActor = normalizedPermissionActor(actor)
    const user = getUserByAuthUserId(authUserId)

    if (!user) {
      throw new HttpError(404, '账号不存在')
    }

    const timestamp = nowIso()

    db.exec('begin immediate')

    try {
      db.prepare('update users set role = ?, updated_at = ? where id = ?').run(normalizedRole, timestamp, user.id)
      writePermissionAuditLog({
        actionType: 'platform_role_update',
        actor: normalizedActor,
        targetAuthUserId: authUserId,
        targetUserId: user.id,
        oldValue: { role: user.role },
        newValue: { role: normalizedRole },
      })
      db.exec('commit')
    } catch (error) {
      db.exec('rollback')
      throw error
    }

    bumpDataVersion()

    const updatedUser = getUserByAuthUserId(authUserId)

    if (!updatedUser) {
      throw new HttpError(404, '账号不存在')
    }

    return updatedUser
  }

  function setUserPermissionOverridesByAuthUserId(
    authUserId: string,
    overrides: FormDeskPermissionOverrides,
    actor: PermissionAuditActor,
  ): UserRecord {
    const normalizedActor = normalizedPermissionActor(actor)
    const normalizedOverrides = normalizePermissionOverrides(overrides)
    const user = getUserByAuthUserId(authUserId)

    if (!user) {
      throw new HttpError(404, '账号不存在')
    }

    const oldValue = readUserPermissionOverrides(user.id)
    const timestamp = nowIso()

    db.exec('begin immediate')

    try {
      db.prepare('delete from user_permission_overrides where user_id = ?').run(user.id)

      const insertOverride = db.prepare(
        `insert into user_permission_overrides(user_id, permission_key, effect, created_at, updated_at)
         values(?, ?, ?, ?, ?)`,
      )

      normalizedOverrides.allow.forEach((key) => {
        insertOverride.run(user.id, key, 'allow', timestamp, timestamp)
      })
      normalizedOverrides.deny.forEach((key) => {
        insertOverride.run(user.id, key, 'deny', timestamp, timestamp)
      })

      writePermissionAuditLog({
        actionType: 'platform_permission_override_update',
        actor: normalizedActor,
        targetAuthUserId: authUserId,
        targetUserId: user.id,
        oldValue,
        newValue: normalizedOverrides,
      })
      db.exec('commit')
    } catch (error) {
      db.exec('rollback')
      throw error
    }

    bumpDataVersion()

    const updatedUser = getUserByAuthUserId(authUserId)

    if (!updatedUser) {
      throw new HttpError(404, '账号不存在')
    }

    return updatedUser
  }

  function replaceUserCustomerPermissions(
    userId: string,
    customerIds: string[] | undefined,
    audit?: CustomerPermissionAuditActor & { targetAuthUserId: string },
  ) {
    const normalizedCustomerIds = [...new Set(customerIds ?? [])]
    const oldCustomerIds = audit ? listCustomerIdsForUser(userId) : []

    normalizedCustomerIds.forEach((customerId) => {
      const existing = db.prepare('select id from customers where id = ?').get(customerId)

      if (!existing) {
        throw new HttpError(400, '客户不存在')
      }
    })

    db.exec('begin immediate')

    try {
      db.prepare('delete from user_customer_permissions where user_id = ?').run(userId)

      if (normalizedCustomerIds.length) {
        const insertPermission = db.prepare(
          `insert or ignore into user_customer_permissions(user_id, customer_id)
           values(?, ?)`,
        )

        normalizedCustomerIds.forEach((customerId) => {
          insertPermission.run(userId, customerId)
        })
      }

      if (audit) {
        db.prepare(
          `insert into customer_permission_audit_logs(
             id,
             actor_auth_user_id,
             actor_username,
             actor_display_name,
             target_auth_user_id,
             target_user_id,
             old_customer_ids,
             new_customer_ids,
             created_at
           )
           values(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          createId('CPA'),
          audit.actorAuthUserId,
          audit.actorUsername ?? '',
          audit.actorDisplayName ?? '',
          audit.targetAuthUserId,
          userId,
          JSON.stringify(oldCustomerIds),
          JSON.stringify(normalizedCustomerIds),
          nowIso(),
        )
      }

      db.exec('commit')
    } catch (error) {
      db.exec('rollback')
      throw error
    }
  }

  function setUserCustomerPermissionsByAuthUserId(
    authUserId: string,
    customerIds: string[],
    actor?: CustomerPermissionAuditActor,
  ): UserRecord {
    const user = getUserByAuthUserId(authUserId)

    if (!user) {
      throw new HttpError(404, '账号不存在')
    }

    const normalizedActor = actor
      ? {
          actorAuthUserId: actor.actorAuthUserId.trim(),
          actorUsername: actor.actorUsername?.trim() ?? '',
          actorDisplayName: actor.actorDisplayName?.trim() ?? '',
          targetAuthUserId: authUserId,
        }
      : undefined

    if (actor && !normalizedActor?.actorAuthUserId) {
      throw new HttpError(400, 'actorAuthUserId 必须是非空字符串')
    }

    replaceUserCustomerPermissions(user.id, customerIds, normalizedActor)
    bumpDataVersion()

    const updatedUser = getUserByAuthUserId(authUserId)

    if (!updatedUser) {
      throw new HttpError(404, '账号不存在')
    }

    return updatedUser
  }

  function provisionPlatformUserProfile(
    authUserId: string,
    input: ProvisionPlatformUserProfileInput,
  ): UserRecord {
    const normalizedAuthUserId = authUserId.trim()
    const username = validateUsername(input.username)
    const name = validateName(input.displayName || username, '显示名不能为空')

    if (!normalizedAuthUserId) {
      throw new HttpError(400, 'authUserId 必须是非空字符串')
    }

    const retiredProfile = db
      .prepare(
        `select id
         from users
         where (auth_user_id = ? or username = ?)
           and role not in ('admin', 'user')
         limit 1`,
      )
      .get(normalizedAuthUserId, username)

    if (retiredProfile) {
      throw new HttpError(409, 'FormDesk 游客角色已停用，请先删除旧 profile')
    }

    const existingByAuthUserId = getUserByAuthUserId(normalizedAuthUserId)
    const timestamp = nowIso()

    if (existingByAuthUserId) {
      try {
        db.prepare(
          `update users
           set username = ?,
               name = ?,
               updated_at = ?
           where id = ?`,
        ).run(username, name, timestamp, existingByAuthUserId.id)
      } catch (error) {
        if (error instanceof Error && error.message.includes('UNIQUE')) {
          throw new HttpError(409, '用户名已存在')
        }
        throw error
      }

      bumpDataVersion()
      return getUserByAuthUserId(normalizedAuthUserId) ?? existingByAuthUserId
    }

    const existingUsernameRow = db
      .prepare('select id, auth_user_id as authUserId from users where username = ?')
      .get(username) as { id: string; authUserId: string | null } | undefined

    if (existingUsernameRow) {
      if (existingUsernameRow.authUserId && existingUsernameRow.authUserId !== normalizedAuthUserId) {
        throw new HttpError(409, '用户名已关联其他共享账号')
      }

      db.prepare(
        `update users
         set auth_user_id = ?,
             name = ?,
             updated_at = ?
         where id = ?`,
      ).run(normalizedAuthUserId, name, timestamp, existingUsernameRow.id)

      const linkedUser = getUserByAuthUserId(normalizedAuthUserId)

      if (!linkedUser) {
        throw new HttpError(500, 'FormDesk profile 初始化失败')
      }

      bumpDataVersion()
      return linkedUser
    }

    const id = createId('user')
    const passwordHash = hashPassword(randomUUID())

    db.prepare(
      `insert into users(
         id,
         username,
         auth_user_id,
         role,
         name,
         phone,
         signature_image,
         password_hash,
         initial_password_hash,
         created_at,
         updated_at
       ) values(?, ?, ?, 'user', ?, '', '', ?, null, ?, ?)`,
    ).run(id, username, normalizedAuthUserId, name, passwordHash, timestamp, timestamp)

    const user = getUserByAuthUserId(normalizedAuthUserId)

    if (!user) {
      throw new HttpError(500, 'FormDesk profile 初始化失败')
    }

    bumpDataVersion()
    return user
  }

  function listCustomerPermissionAuditLogs(): CustomerPermissionAuditLog[] {
    const rows = db
      .prepare(
        `select
           id,
           actor_auth_user_id as actorAuthUserId,
           actor_username as actorUsername,
           actor_display_name as actorDisplayName,
           target_auth_user_id as targetAuthUserId,
           target_user_id as targetUserId,
           old_customer_ids as oldCustomerIds,
           new_customer_ids as newCustomerIds,
           created_at as createdAt
         from customer_permission_audit_logs
         order by created_at asc, id asc`,
      )
      .all() as Array<Omit<CustomerPermissionAuditLog, 'oldCustomerIds' | 'newCustomerIds'> & {
        oldCustomerIds: string
        newCustomerIds: string
      }>

    return rows.map((row) => ({
      ...row,
      oldCustomerIds: parseCustomerIdSnapshot(row.oldCustomerIds),
      newCustomerIds: parseCustomerIdSnapshot(row.newCustomerIds),
    }))
  }

  function listPermissionAuditLogs(): FormDeskPermissionAuditLog[] {
    const rows = db
      .prepare(
        `select
           id,
           action_type as actionType,
           actor_auth_user_id as actorAuthUserId,
           actor_username as actorUsername,
           actor_display_name as actorDisplayName,
           target_auth_user_id as targetAuthUserId,
           target_user_id as targetUserId,
           old_value as oldValue,
           new_value as newValue,
           created_at as createdAt
         from formdesk_permission_audit_logs
         order by created_at asc, id asc`,
      )
      .all() as Array<Omit<FormDeskPermissionAuditLog, 'oldValue' | 'newValue'> & {
        oldValue: string
        newValue: string
      }>

    return rows.map((row) => ({
      ...row,
      oldValue: parseJsonSnapshot(row.oldValue),
      newValue: parseJsonSnapshot(row.newValue),
    }))
  }

  function listCustomers(): CustomerRecord[] {
    return (db
      .prepare(
        `select
           id,
           name,
           short_name as shortName,
           pickup_service_company_id as pickupServiceCompanyId,
           delivery_service_company_id as deliveryServiceCompanyId,
           folio_id as folioId,
           folio_payload_json as folioPayloadJson,
           folio_deleted as folioDeleted
         from customers
         order by name asc`,
      )
      .all() as unknown as Array<CustomerRecord & { folioPayloadJson?: string; folioDeleted?: number }>)
      .map((row) => attachFolioFieldsToCustomer(row))
  }

  function duplicateCustomerMessage(): string {
    return '客户已存在，请联系管理员开通该客户权限'
  }

  function assertCustomerNameAvailable(name: string, excludeId = '') {
    const existing = db
      .prepare(
        `select id
         from customers
         where name = ?
           and (? = '' or id <> ?)
         limit 1`,
      )
      .get(name, excludeId, excludeId)

    if (existing) {
      throw new HttpError(409, duplicateCustomerMessage())
    }
  }

  function listAssignableUsers(eligibleAccounts?: AssignableUserAccount[]) {
    const localUsers = db
      .prepare(
        `select id, auth_user_id as authUserId, username, name
         from users
         where role = 'user'
         order by name asc, username asc`,
      )
      .all() as Array<{ id: string; authUserId: string | null; username: string; name: string }>

    if (!eligibleAccounts) {
      return localUsers.map(({ id, username, name }) => ({ id, username, name }))
    }

    const accountByAuthUserId = new Map(eligibleAccounts.map((account) => [account.authUserId, account]))

    return localUsers
      .flatMap((user) => {
        const account = user.authUserId ? accountByAuthUserId.get(user.authUserId) : undefined
        return account ? [{ id: user.id, username: account.username, name: account.name }] : []
      })
      .sort((left, right) => (left.name || left.username).localeCompare(right.name || right.username, 'zh-CN'))
  }

  function listCustomerAssignments(eligibleAccounts?: AssignableUserAccount[]): CustomerAssignmentsPayload {
    const users = listAssignableUsers(eligibleAccounts)
    const assignableUserIds = new Set(users.map((user) => user.id))
    const assignments: Record<string, string[]> = Object.fromEntries(
      listCustomers().map((customer) => [customer.id, [] as string[]]),
    )
    const rows = db
      .prepare(
        `select user_id as userId, customer_id as customerId
         from user_customer_permissions
         order by user_id asc, customer_id asc`,
      )
      .all() as Array<{ userId: string; customerId: string }>

    rows.forEach((row) => {
      if (assignableUserIds.has(row.userId) && assignments[row.customerId]) {
        assignments[row.customerId].push(row.userId)
      }
    })

    return { users, assignments }
  }

  function setCustomerAssignedUsers(
    customerId: string,
    userIds: string[],
    eligibleAccounts?: AssignableUserAccount[],
  ): CustomerAssignmentsPayload {
    const existingCustomer = db.prepare('select id from customers where id = ?').get(customerId)

    if (!existingCustomer) {
      throw new HttpError(404, '客户不存在')
    }

    const assignableUserIds = new Set(listAssignableUsers(eligibleAccounts).map((user) => user.id))
    const normalizedUserIds = [...new Set(userIds.map((userId) => userId.trim()).filter(Boolean))]

    normalizedUserIds.forEach((userId) => {
      if (!assignableUserIds.has(userId)) {
        throw new HttpError(400, '只能调配普通用户的客户权限')
      }
    })

    db.exec('begin immediate')
    try {
      db.prepare(
        `delete from user_customer_permissions
         where customer_id = ?
           and user_id in (select id from users where role = 'user')`,
      ).run(customerId)

      const insertPermission = db.prepare(
        `insert or ignore into user_customer_permissions(user_id, customer_id)
         values(?, ?)`,
      )
      normalizedUserIds.forEach((userId) => {
        insertPermission.run(userId, customerId)
      })
      db.exec('commit')
    } catch (error) {
      db.exec('rollback')
      throw error
    }

    bumpDataVersion()

    return listCustomerAssignments(eligibleAccounts)
  }

  function masterDataVisibilityTable(resource: MasterDataVisibilityResource): string {
    return resource === 'serviceCompanies' ? 'service_companies' : 'products'
  }

  function deleteMasterDataVisibilityConfiguration(resource: MasterDataVisibilityResource, recordId: string) {
    db.prepare(
      'delete from master_data_visibility_configurations where resource_type = ? and record_id = ?',
    ).run(resource, recordId)
  }

  function masterDataVisibilityRecordIds(resource: MasterDataVisibilityResource): string[] {
    return (db
      .prepare(`select id from ${masterDataVisibilityTable(resource)} order by id asc`)
      .all() as Array<{ id: string }>).map((row) => row.id)
  }

  function hasConfiguredMasterDataVisibility(resource: MasterDataVisibilityResource, recordId: string): boolean {
    return Boolean(db
      .prepare(
        `select 1
         from master_data_visibility_configurations
         where resource_type = ? and record_id = ?`,
      )
      .get(resource, recordId))
  }

  function hasExplicitMasterDataAccess(
    resource: MasterDataVisibilityResource,
    recordId: string,
    userId: string,
  ): boolean {
    const row = db
      .prepare(
        `select user_ids as userIds
         from master_data_visibility_configurations
         where resource_type = ? and record_id = ?`,
      )
      .get(resource, recordId) as { userIds: string } | undefined
    if (!row) return false
    try {
      const parsed = JSON.parse(row.userIds) as unknown
      return Array.isArray(parsed) && parsed.includes(userId)
    } catch {
      return false
    }
  }

  function legacyMasterDataAccess(
    resource: MasterDataVisibilityResource,
    recordId: string,
    user: UserRecord,
  ): boolean {
    if (resource === 'products') {
      return true
    }

    const access = createServiceCompanyAccess(listCustomers(), new Set(user.customerIds ?? []))
    return isServiceCompanyVisibleForAccess(recordId, access)
  }

  function canUserSeeMasterDataRecord(
    resource: MasterDataVisibilityResource,
    recordId: string,
    user: UserRecord,
  ): boolean {
    if (isAdminUserRecord(user)) {
      return true
    }

    return hasConfiguredMasterDataVisibility(resource, recordId)
      ? hasExplicitMasterDataAccess(resource, recordId, user.id)
      : legacyMasterDataAccess(resource, recordId, user)
  }

  function listMasterDataVisibility(
    resource: MasterDataVisibilityResource,
    eligibleAccounts?: AssignableUserAccount[],
  ): MasterDataVisibilityPayload {
    const users = listAssignableUsers(eligibleAccounts)
    const assignments = Object.fromEntries(masterDataVisibilityRecordIds(resource).map((recordId) => {
      const userIds = users.flatMap((user) => {
        const fullUser = getUserById(user.id)
        return fullUser && canUserSeeMasterDataRecord(resource, recordId, fullUser) ? [user.id] : []
      })
      return [recordId, userIds]
    }))

    return { resource, users, assignments }
  }

  function setMasterDataVisibleUsers(
    resource: MasterDataVisibilityResource,
    recordId: string,
    userIds: string[],
    actor: PermissionAuditActor,
    eligibleAccounts?: AssignableUserAccount[],
  ): MasterDataVisibilityPayload {
    const existingRecord = db.prepare(`select id from ${masterDataVisibilityTable(resource)} where id = ?`).get(recordId)
    if (!existingRecord) {
      throw new HttpError(404, resource === 'serviceCompanies' ? '主体不存在' : '产品不存在')
    }

    const assignableUserIds = new Set(listAssignableUsers(eligibleAccounts).map((user) => user.id))
    const normalizedUserIds = [...new Set(userIds.map((userId) => userId.trim()).filter(Boolean))]
    const normalizedActor = normalizedPermissionActor(actor)
    normalizedUserIds.forEach((userId) => {
      if (!assignableUserIds.has(userId)) {
        throw new HttpError(400, '只能选择当前已开通 FormDesk 的普通用户')
      }
    })

    db.exec('begin immediate')
    try {
      const oldUserIds = [...(listMasterDataVisibility(resource, eligibleAccounts).assignments[recordId] ?? [])].sort()
      db.prepare(
        `insert into master_data_visibility_configurations(resource_type, record_id, user_ids)
         values(?, ?, ?)
         on conflict(resource_type, record_id) do update set user_ids = excluded.user_ids`,
      ).run(resource, recordId, JSON.stringify([...normalizedUserIds].sort()))
      db.prepare(
        `insert into master_data_visibility_audit_logs(
           id, actor_auth_user_id, actor_username, actor_display_name,
           resource_type, record_id, old_user_ids, new_user_ids, created_at
         ) values(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        createId('MDVA'),
        normalizedActor.actorAuthUserId,
        normalizedActor.actorUsername,
        normalizedActor.actorDisplayName,
        resource,
        recordId,
        JSON.stringify(oldUserIds),
        JSON.stringify([...normalizedUserIds].sort()),
        nowIso(),
      )
      db.exec('commit')
    } catch (error) {
      db.exec('rollback')
      throw error
    }

    bumpDataVersion()
    return listMasterDataVisibility(resource, eligibleAccounts)
  }

  function listServiceCompanies(): ServiceCompanyRecord[] {
    return (db
      .prepare(
        `select id, name, short_name as shortName,
           folio_id as folioId, folio_payload_json as folioPayloadJson, folio_deleted as folioDeleted
         from service_companies order by name asc`,
      )
      .all() as unknown as Array<ServiceCompanyRecord & { folioPayloadJson?: string; folioDeleted?: number }>)
      .map((row) => attachFolioFieldsToEntity(row))
  }

  function listUpstreamCompanies(): UpstreamCompanyRecord[] {
    return (db
      .prepare(
        `select id, name, short_name as shortName,
           folio_id as folioId, folio_payload_json as folioPayloadJson, folio_deleted as folioDeleted
         from upstream_companies order by name asc`,
      )
      .all() as unknown as Array<UpstreamCompanyRecord & { folioPayloadJson?: string; folioDeleted?: number }>)
      .map((row) => attachFolioFieldsToUpstream(row))
  }

  function listProducts(): ProductRecord[] {
    const rows = db
      .prepare(
        `select
           id,
           official_name as officialName,
           alias_name as aliasName,
           specification,
           unit,
           requires_contract as requiresContract,
           folio_id as folioId,
           folio_payload_json as folioPayloadJson,
           folio_deleted as folioDeleted
         from products
         order by official_name asc, alias_name asc`,
      )
      .all() as unknown as Array<Omit<ProductRecord, 'requiresContract'> & {
        requiresContract: number
        folioPayloadJson?: string
        folioDeleted?: number
      }>

    return rows.map((row) => attachFolioFieldsToProduct({
      ...row,
      requiresContract: Boolean(row.requiresContract),
    }))
  }

  function listContracts(): ContractRecord[] {
    return db
      .prepare(
         `select
           id,
           customer_id as customerId,
           contract_number as contractNumber,
           contract_type as contractType,
           added_date as addedDate,
           description
         from contracts
         order by added_date desc, contract_number asc`,
      )
      .all() as unknown as ContractRecord[]
  }

  function listWarehouses(): WarehouseRecord[] {
    return db
      .prepare(
        `select
           id,
           customer_id as customerId,
           destination_name as destinationName,
           warehouse_name as warehouseName,
           receiver_name as receiverName,
           receiver_phone as receiverPhone,
           receiver_address as receiverAddress
         from warehouses
         order by destination_name asc, warehouse_name asc`,
      )
      .all() as unknown as WarehouseRecord[]
  }

  function mapSigningPreset(row: {
    id: string
    kind: string
    name: string
    imageData: string
    userId: string
    serviceCompanyId: string
    documentSides: string
    defaultLayers: string
    isDefault: number
  }): SigningPresetRecord {
    const defaultLayers = parseSigningPresetDefaultLayers(row.defaultLayers)

    return {
      id: row.id,
      kind: validateSigningPresetKind(row.kind),
      name: row.name,
      imageData: row.imageData,
      userId: row.userId,
      serviceCompanyId: row.serviceCompanyId,
      documentSides: parseSigningDocumentSides(row.documentSides),
      isDefault: Boolean(row.isDefault),
      ...(defaultLayers ? { defaultLayers } : {}),
    }
  }

  function listSigningPresets(user?: UserRecord): SigningPresetRecord[] {
    const isScopedUser = Boolean(user)
    const query = `select
             id,
             kind,
             name,
             image_data as imageData,
             user_id as userId,
             service_company_id as serviceCompanyId,
             document_sides as documentSides,
             default_layers as defaultLayers,
             is_default as isDefault
           from signing_presets
           ${isScopedUser ? "where kind <> 'signature' or user_id = ?" : ''}
           order by kind asc, user_id asc, is_default desc, service_company_id desc, name asc`

    return (
      db
        .prepare(query)
        .all(...(isScopedUser ? [user?.id ?? ''] : [])) as Array<{
        id: string
        kind: string
        name: string
        imageData: string
        userId: string
        serviceCompanyId: string
        documentSides: string
        defaultLayers: string
        isDefault: number
      }>
    )
      .map(mapSigningPreset)
      .filter((preset) =>
        preset.kind !== 'stamp' ||
        !preset.serviceCompanyId ||
        !user ||
        canUserSeeMasterDataRecord('serviceCompanies', preset.serviceCompanyId, user),
      )
  }

  function getSigningPreset(id: string): SigningPresetRecord | null {
    const row = db
      .prepare(
        `select
           id,
           kind,
           name,
           image_data as imageData,
           user_id as userId,
           service_company_id as serviceCompanyId,
           document_sides as documentSides,
           default_layers as defaultLayers,
           is_default as isDefault
         from signing_presets
         where id = ?`,
      )
      .get(id) as
      | {
          id: string
          kind: string
          name: string
          imageData: string
          userId: string
          serviceCompanyId: string
          documentSides: string
          defaultLayers: string
          isDefault: number
        }
      | undefined

    return row ? mapSigningPreset(row) : null
  }

  function normalizeSigningServiceCompanyId(value: string | undefined): string {
    const serviceCompanyId = value?.trim() ?? ''

    if (!serviceCompanyId) {
      return ''
    }

    const existing = db.prepare('select id from service_companies where id = ?').get(serviceCompanyId)

    if (!existing) {
      throw new HttpError(400, '关联抬头不存在')
    }

    return serviceCompanyId
  }

  function assertServiceCompanyStampAvailable(serviceCompanyId: string, excludedPresetId = '') {
    if (!serviceCompanyId) {
      return
    }

    const existing = db.prepare(
      `select id
       from signing_presets
       where kind = 'stamp' and service_company_id = ? and id <> ?
       limit 1`,
    ).get(serviceCompanyId, excludedPresetId)

    if (existing) {
      throw new HttpError(409, '该主体已绑定用章，请在主体编辑中维护')
    }
  }

  function isAdminUserRecord(user?: UserRecord): boolean {
    return !user || user.role === 'admin'
  }

  function normalizeSigningPresetUserId(
    kind: SigningPresetKind,
    value: string | undefined,
    user?: UserRecord,
  ): string {
    if (kind !== 'signature') {
      return ''
    }

    if (user) {
      return user.id
    }

    const userId = value?.trim() ?? ''

    if (!userId) {
      return ''
    }

    if (!getUserById(userId)) {
      throw new HttpError(400, '关联用户不存在')
    }

    return userId
  }

  function assertSigningPresetMutationAccess(
    existing: SigningPresetRecord | null,
    kind: SigningPresetKind,
    user?: UserRecord,
  ) {
    if (!user) {
      return
    }

    if (kind !== 'signature') {
      if (user.role !== 'admin') {
        throw new HttpError(403, '仅管理员可管理公共签章')
      }
      return
    }

    if (existing && existing.userId !== user.id) {
      throw new HttpError(403, '无权调整其他用户的签名')
    }
  }

  function normalizeServiceCompanyId(value: string | undefined): string {
    return normalizeSigningServiceCompanyId(value)
  }

  function normalizeGeometryNumber(value: unknown, fallback: number): number {
    const numericValue = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''))
    return Number.isFinite(numericValue) ? Math.round(numericValue) : fallback
  }

  function normalizeSigningPresetDefaultLayers(value: SigningPresetInput['defaultLayers']): string {
    if (!value) {
      return ''
    }

    const normalizeSide = (side: keyof SigningPresetDefaultLayers) => ({
      x: normalizeGeometryNumber(value[side]?.x, 0),
      y: normalizeGeometryNumber(value[side]?.y, 0),
      width: Math.max(1, normalizeGeometryNumber(value[side]?.width, 1)),
      height: Math.max(1, normalizeGeometryNumber(value[side]?.height, 1)),
      rotation: normalizeGeometryNumber(value[side]?.rotation, 0),
    })

    return JSON.stringify({
      pickup: normalizeSide('pickup'),
      delivery: normalizeSide('delivery'),
    })
  }

  function normalizeSigningDocumentSides(value: SigningPresetInput['documentSides']): SigningDocumentSide[] {
    if (value === undefined) {
      return ['pickup', 'delivery']
    }

    if (!Array.isArray(value) || value.some((side) => side !== 'pickup' && side !== 'delivery')) {
      throw new HttpError(400, '用章单据范围不正确')
    }

    return (['pickup', 'delivery'] as SigningDocumentSide[]).filter((side) => value.includes(side))
  }

  function upsertServiceCompanyStamp(
    serviceCompanyId: string,
    companyName: string,
    input: ServiceCompanyStampInput | undefined,
  ) {
    if (!input) {
      return
    }

    const name = validateName(input.name || `${companyName}业务章`, '用章名称不能为空')
    const imageData = validateName(input.imageData, '请上传主体用章图片')
    const documentSides = normalizeSigningDocumentSides(input.documentSides)
    const existing = db.prepare(
      `select id
       from signing_presets
       where kind = 'stamp' and service_company_id = ?
       order by is_default desc, name asc
       limit 1`,
    ).get(serviceCompanyId) as { id: string } | undefined
    const timestamp = nowIso()

    if (existing) {
      db.prepare(
        `update signing_presets
         set name = ?, image_data = ?, document_sides = ?, updated_at = ?
         where id = ?`,
      ).run(name, imageData, JSON.stringify(documentSides), timestamp, existing.id)
      return
    }

    db.prepare(
      `insert into signing_presets(
         id, kind, name, image_data, user_id, service_company_id,
         document_sides, default_layers, is_default, created_at, updated_at
       ) values(?, 'stamp', ?, ?, '', ?, ?, '', 0, ?, ?)`,
    ).run(
      createId('signing-preset'),
      name,
      imageData,
      serviceCompanyId,
      JSON.stringify(documentSides),
      timestamp,
      timestamp,
    )
  }

  function parseSigningDocumentSides(value: string): SigningDocumentSide[] {
    try {
      return normalizeSigningDocumentSides(JSON.parse(value) as SigningPresetInput['documentSides'])
    } catch {
      return ['pickup', 'delivery']
    }
  }

  function parseSigningPresetDefaultLayers(value: string): SigningPresetDefaultLayers | undefined {
    if (!value.trim()) {
      return undefined
    }

    try {
      const parsed = JSON.parse(value) as Partial<SigningPresetDefaultLayers>
      const serialized = normalizeSigningPresetDefaultLayers(parsed as SigningPresetInput['defaultLayers'])
      return serialized ? JSON.parse(serialized) as SigningPresetDefaultLayers : undefined
    } catch {
      return undefined
    }
  }

  function ensureDefaultSigningPreset(kind: SigningPresetKind, userId: string) {
    const current = db
      .prepare('select id from signing_presets where kind = ? and user_id = ? and is_default = 1 limit 1')
      .get(kind, userId) as { id: string } | undefined

    if (current) {
      return
    }

    const nextDefault = db
      .prepare('select id from signing_presets where kind = ? and user_id = ? order by name asc limit 1')
      .get(kind, userId) as { id: string } | undefined

    if (nextDefault) {
      db.prepare('update signing_presets set is_default = 1, updated_at = ? where id = ?').run(
        nowIso(),
        nextDefault.id,
      )
    }
  }

  function syncUserSignaturePreset(user: Pick<UserRecord, 'id' | 'username' | 'name' | 'signatureImage'>) {
    const imageData = user.signatureImage?.trim() ?? ''

    if (!imageData) {
      return
    }

    const existing = db
      .prepare(
        `select id
         from signing_presets
         where kind = 'signature' and user_id = ?
         order by is_default desc, name asc
         limit 1`,
      )
      .get(user.id) as { id: string } | undefined
    const timestamp = nowIso()

    if (existing) {
      db.prepare(
        `update signing_presets
         set image_data = ?,
             updated_at = ?
         where id = ?`,
      ).run(imageData, timestamp, existing.id)
      ensureDefaultSigningPreset('signature', user.id)
      return
    }

    db.prepare(
      `insert into signing_presets(
         id,
         kind,
         name,
         image_data,
         user_id,
         service_company_id,
         default_layers,
         is_default,
         created_at,
         updated_at
       ) values(?, 'signature', ?, ?, ?, '', '', 1, ?, ?)`,
    ).run(
      createId('signing-preset'),
      `${user.name || user.username}签名`,
      imageData,
      user.id,
      timestamp,
      timestamp,
    )
    ensureDefaultSigningPreset('signature', user.id)
  }

  return {
    close() {
      db.close()
    },
    checkHealth() {
      db.prepare('select 1').get()
    },
    getDataVersion() {
      return dataVersion
    },
    authenticateUser(username, password) {
      const normalizedUsername = username.trim()

      if (normalizedUsername.toLowerCase() === 'admin') {
        return null
      }

      const row = db
        .prepare(
          `select
             id,
             username,
             role,
             name,
             phone,
             signature_image as signatureImage,
             password_hash as passwordHash,
             created_at as createdAt,
             updated_at as updatedAt
           from users
           where username = ? and role in ('admin', 'user')`,
        )
        .get(normalizedUsername) as
        | {
            id: string
            username: string
            role: string
            name: string
            phone: string
            signatureImage: string
            passwordHash: string
            createdAt: string
            updatedAt: string
          }
        | undefined

      if (!row || !verifyPassword(password, row.passwordHash)) {
        return null
      }

      return mapUser(row, listCustomerIdsForUser(row.id))
    },
    getUserByUsername,
    getUserByAuthUserId,
    getUserModulePermissions,
    hasUserPermission,
    createSession(userId) {
      const user = getUserById(userId)

      if (!user) {
        throw new HttpError(404, '账号不存在')
      }

      const token = randomBytes(32).toString('base64url')
      const createdAt = nowIso()
      const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString()

      db.prepare(
        `update user_sessions
         set revoked_at = ?
         where user_id = ?
           and revoked_at is null
           and expires_at > ?`,
      ).run(createdAt, userId, createdAt)

      db.prepare(
        `insert into user_sessions(id, user_id, session_token_hash, created_at, expires_at)
         values(?, ?, ?, ?, ?)`,
      ).run(createId('session'), userId, hashToken(token), createdAt, expiresAt)

      return token
    },
    revokeSession(token) {
      db.prepare('update user_sessions set revoked_at = ? where session_token_hash = ?').run(
        nowIso(),
        hashToken(token),
      )
    },
    getUserBySessionToken(token) {
      if (!token) {
        return null
      }

      const row = db
        .prepare(
          `select
             users.id,
             users.username,
             users.role,
             users.name,
             users.phone,
             users.signature_image as signatureImage,
             users.created_at as createdAt,
             users.updated_at as updatedAt
           from user_sessions
           join users on users.id = user_sessions.user_id
           where user_sessions.session_token_hash = ?
             and user_sessions.revoked_at is null
             and user_sessions.expires_at > ?
             and users.role in ('admin', 'user')`,
        )
        .get(hashToken(token), nowIso()) as
        | {
            id: string
            username: string
            role: string
            name: string
            phone: string
            signatureImage: string
            createdAt: string
            updatedAt: string
          }
        | undefined

      return row ? mapUser(row, listCustomerIdsForUser(row.id)) : null
    },
    listUsers() {
      return (
        db
          .prepare(
            `select
               id,
               username,
               role,
               name,
               phone,
               signature_image as signatureImage,
               created_at as createdAt,
               updated_at as updatedAt
             from users
             where role in ('admin', 'user')
             order by username asc`,
          )
          .all() as Array<{
          id: string
          username: string
          role: string
          name: string
          phone: string
          signatureImage: string
          createdAt: string
          updatedAt: string
        }>
      ).map((row) => mapUser(row, listCustomerIdsForUser(row.id)))
    },
    createUser(input) {
      const username = validateUsername(input.username)
      const role = validateUserRole(input.role)
      const name = validateName(input.name, '姓名不能为空')
      const id = createId('user')
      const createdAt = nowIso()
      const initialPasswordHash = hashPassword(initialPasswordForUsername(username))

      try {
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
          input.phone?.trim() ?? '',
          input.signatureImage?.trim() ?? '',
          initialPasswordHash,
          initialPasswordHash,
          createdAt,
          createdAt,
        )
      } catch (error) {
        if (error instanceof Error && error.message.includes('UNIQUE')) {
          throw new HttpError(409, '用户名已存在')
        }
        throw error
      }

      const user = getUserById(id)

      if (!user) {
        throw new HttpError(500, '账号创建失败')
      }

      replaceUserCustomerPermissions(user.id, input.customerIds)

      const savedUser = getUserById(id) ?? user
      syncUserSignaturePreset(savedUser)
      bumpDataVersion()

      return savedUser
    },
    provisionPlatformUserProfile,
    updateUser(id, input) {
      const username = validateUsername(input.username)
      const role = validateUserRole(input.role)
      const name = validateName(input.name, '姓名不能为空')

      const existing = getUserById(id)

      if (!existing) {
        throw new HttpError(404, '账号不存在')
      }

      const passwordState = getUserPasswordState(id)
      const nextInitialPasswordHash = hashPassword(initialPasswordForUsername(username))
      const currentPasswordUsesInitialPassword = passwordState
        ? Boolean(
            (passwordState.initialPasswordHash && passwordState.passwordHash === passwordState.initialPasswordHash) ||
            usesLegacyWeakInitialPassword(passwordState.passwordHash, [existing.username]),
          )
        : false
      const signatureImage =
        input.signatureImage === undefined ? existing.signatureImage ?? '' : input.signatureImage.trim()
      const updatedAt = nowIso()

      try {
        if (currentPasswordUsesInitialPassword) {
          db.prepare(
            `update users
             set username = ?,
                 role = ?,
                 name = ?,
                 phone = ?,
                 signature_image = ?,
                 password_hash = ?,
                 initial_password_hash = ?,
                 updated_at = ?
             where id = ?`,
          ).run(
            username,
            role,
            name,
            input.phone?.trim() ?? '',
            signatureImage,
            nextInitialPasswordHash,
            nextInitialPasswordHash,
            updatedAt,
            id,
          )
        } else {
          db.prepare(
            `update users
             set username = ?,
                 role = ?,
                 name = ?,
                 phone = ?,
                 signature_image = ?,
                 initial_password_hash = ?,
                 updated_at = ?
             where id = ?`,
          ).run(
            username,
            role,
            name,
            input.phone?.trim() ?? '',
            signatureImage,
            nextInitialPasswordHash,
            updatedAt,
            id,
          )
        }
      } catch (error) {
        if (error instanceof Error && error.message.includes('UNIQUE')) {
          throw new HttpError(409, '用户名已存在')
        }
        throw error
      }

      replaceUserCustomerPermissions(id, input.customerIds)

      const user = getUserById(id)

      if (!user) {
        throw new HttpError(404, '账号不存在')
      }

      syncUserSignaturePreset(user)
      bumpDataVersion()

      return user
    },
    setUserRoleByAuthUserId,
    setUserPermissionOverridesByAuthUserId,
    setUserCustomerPermissionsByAuthUserId,
    listCustomerPermissionAuditLogs,
    listPermissionAuditLogs,
    setUserPassword(id, password) {
      const user = getUserById(id)

      if (!user) {
        throw new HttpError(404, '账号不存在')
      }

      const nextPassword = validateName(password, '密码不能为空')

      db.prepare('update users set password_hash = ?, updated_at = ? where id = ?').run(
        hashPassword(nextPassword),
        nowIso(),
        id,
      )

      const updatedUser = getUserById(id)

      if (!updatedUser) {
        throw new HttpError(404, '账号不存在')
      }

      bumpDataVersion()

      return updatedUser
    },
    resetUserToInitialPassword(id) {
      const user = getUserById(id)

      if (!user) {
        throw new HttpError(404, '账号不存在')
      }

      const initialPasswordHash = hashPassword(initialPasswordForUsername(user.username))

      db.prepare(
        `update users
         set password_hash = ?,
             initial_password_hash = ?,
             updated_at = ?
         where id = ?`,
      ).run(initialPasswordHash, initialPasswordHash, nowIso(), id)

      const updatedUser = getUserById(id)

      if (!updatedUser) {
        throw new HttpError(404, '账号不存在')
      }

      bumpDataVersion()

      return updatedUser
    },
    listMasterData(user) {
      return filterMasterDataForUser({
        customers: listCustomers(),
        upstreamCompanies: listUpstreamCompanies(),
        serviceCompanies: listServiceCompanies(),
        products: listProducts(),
        contracts: listContracts(),
        warehouses: listWarehouses(),
      }, user)
    },
    listRecords(resource, user) {
      const masterData = this.listMasterData(user)

      switch (resource) {
        case 'customers':
          return masterData.customers as MasterDataSet[typeof resource]
        case 'upstreamCompanies':
          return masterData.upstreamCompanies as MasterDataSet[typeof resource]
        case 'serviceCompanies':
          return masterData.serviceCompanies as MasterDataSet[typeof resource]
        case 'products':
          return masterData.products as MasterDataSet[typeof resource]
        case 'contracts':
          return masterData.contracts as MasterDataSet[typeof resource]
        case 'warehouses':
          return masterData.warehouses as MasterDataSet[typeof resource]
      }
    },
    listCustomerAssignments,
    setCustomerAssignedUsers,
    listMasterDataVisibility,
    setMasterDataVisibleUsers,
    createRecord(resource, payload, user) {
      assertResource(resource)
      const id = createId(tableForResource(resource).replace('_', '-'))

      if (resource === 'customers') {
        const body = payload as CreateRecordInputMap['customers']
        const customerName = validateName(body.name, '客户名称不能为空')
        assertCustomerNameAvailable(customerName)
        const pickupServiceCompanyId = normalizeServiceCompanyId(body.pickupServiceCompanyId)
        const deliveryServiceCompanyId = normalizeServiceCompanyId(body.deliveryServiceCompanyId)
        try {
          db.prepare(
            `insert into customers(
               id,
               name,
               short_name,
               created_by_user_id,
               pickup_service_company_id,
               delivery_service_company_id
             ) values(?, ?, ?, ?, ?, ?)`,
          ).run(
            id,
            customerName,
            body.shortName?.trim() ?? '',
            '',
            pickupServiceCompanyId,
            deliveryServiceCompanyId,
          )
        } catch (error) {
          if (error instanceof Error && error.message.includes('UNIQUE')) {
            throw new HttpError(409, duplicateCustomerMessage())
          }
          throw error
        }
        if (customerFilterForUser(user) && user) {
          db.prepare(
            `insert or ignore into user_customer_permissions(user_id, customer_id)
             values(?, ?)`,
          ).run(user.id, id)
        }
      } else if (resource === 'upstreamCompanies') {
        const body = payload as CreateRecordInputMap['upstreamCompanies']
        db.prepare('insert into upstream_companies(id, name, short_name) values(?, ?, ?)').run(
          id,
          validateName(body.name, '上游公司不能为空'),
          body.shortName?.trim() ?? '',
        )
      } else if (resource === 'serviceCompanies') {
        const body = payload as CreateRecordInputMap['serviceCompanies']
        const companyName = validateName(body.name, '我方抬头不能为空')
        db.exec('begin immediate')
        try {
          db.prepare('insert into service_companies(id, name, short_name) values(?, ?, ?)').run(
            id,
            companyName,
            body.shortName?.trim() ?? '',
          )
          upsertServiceCompanyStamp(id, companyName, body.stamp)
          db.exec('commit')
        } catch (error) {
          db.exec('rollback')
          throw error
        }
      } else if (resource === 'products') {
        const body = payload as CreateRecordInputMap['products']
        insertProduct(db, id, body)
      } else if (resource === 'contracts') {
        const body = payload as CreateRecordInputMap['contracts']
        const customerId = validateName(body.customerId, '绑定客户不能为空')
        assertCustomerAccess(user, customerId)
        db.prepare(
          `insert into contracts(id, customer_id, contract_number, contract_type, added_date, description)
           values(?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          customerId,
          validateName(body.contractNumber, '合同编号不能为空'),
          validateContractType(body.contractType),
          normalizeContractAddedDate(body.addedDate),
          body.description?.trim() ?? '',
        )
      } else if (resource === 'warehouses') {
        const body = payload as CreateRecordInputMap['warehouses']
        const destinationName = validateName(body.destinationName, '目的地仓库不能为空')
        const customerId = validateName(body.customerId, '绑定客户不能为空')
        assertCustomerAccess(user, customerId)
        db.prepare(
          `insert into warehouses(
             id,
             customer_id,
             destination_name,
             warehouse_name,
             receiver_name,
             receiver_phone,
             receiver_address
           ) values(?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          customerId,
          destinationName,
          body.warehouseName?.trim() || destinationName,
          body.receiverName?.trim() ?? '',
          body.receiverPhone?.trim() ?? '',
          body.receiverAddress?.trim() ?? '',
        )
      }

      const createdUser = resource === 'customers' && user ? getUserById(user.id) ?? user : user
      const created = this.listRecords(resource, createdUser).find((record) => record.id === id)

      if (!created) {
        throw new HttpError(500, '资料创建失败')
      }

      bumpDataVersion()

      return created
    },
    updateRecord(resource, id, payload, user) {
      assertResource(resource)
      assertExistingRecordAccess(resource, id, user)

      if (resource === 'customers') {
        const body = payload as UpdateRecordInputMap['customers']
        const customerName = validateName(body.name, '客户名称不能为空')
        assertCustomerNameAvailable(customerName, id)
        const pickupServiceCompanyId = normalizeServiceCompanyId(body.pickupServiceCompanyId)
        const deliveryServiceCompanyId = normalizeServiceCompanyId(body.deliveryServiceCompanyId)
        try {
          db.prepare(
            `update customers
             set name = ?,
                 short_name = ?,
                 pickup_service_company_id = ?,
                 delivery_service_company_id = ?
             where id = ?`,
          ).run(
            customerName,
            body.shortName?.trim() ?? '',
            pickupServiceCompanyId,
            deliveryServiceCompanyId,
            id,
          )
        } catch (error) {
          if (error instanceof Error && error.message.includes('UNIQUE')) {
            throw new HttpError(409, duplicateCustomerMessage())
          }
          throw error
        }
      } else if (resource === 'upstreamCompanies') {
        const body = payload as UpdateRecordInputMap['upstreamCompanies']
        db.prepare('update upstream_companies set name = ?, short_name = ? where id = ?').run(
          validateName(body.name, '上游公司不能为空'),
          body.shortName?.trim() ?? '',
          id,
        )
      } else if (resource === 'serviceCompanies') {
        const body = payload as UpdateRecordInputMap['serviceCompanies']
        const companyName = validateName(body.name, '我方抬头不能为空')
        db.exec('begin immediate')
        try {
          db.prepare('update service_companies set name = ?, short_name = ? where id = ?').run(
            companyName,
            body.shortName?.trim() ?? '',
            id,
          )
          upsertServiceCompanyStamp(id, companyName, body.stamp)
          db.exec('commit')
        } catch (error) {
          db.exec('rollback')
          throw error
        }
      } else if (resource === 'products') {
        const body = payload as UpdateRecordInputMap['products']
        updateProduct(db, id, body)
      } else if (resource === 'contracts') {
        const body = payload as UpdateRecordInputMap['contracts']
        const customerId = validateName(body.customerId, '绑定客户不能为空')
        assertCustomerAccess(user, customerId)
        db.prepare(
          `update contracts
           set customer_id = ?, contract_number = ?, contract_type = ?, added_date = ?, description = ?
           where id = ?`,
        ).run(
          customerId,
          validateName(body.contractNumber, '合同编号不能为空'),
          validateContractType(body.contractType),
          normalizeContractAddedDate(body.addedDate),
          body.description?.trim() ?? '',
          id,
        )
      } else if (resource === 'warehouses') {
        const body = payload as UpdateRecordInputMap['warehouses']
        const destinationName = validateName(body.destinationName, '目的地仓库不能为空')
        const customerId = validateName(body.customerId, '绑定客户不能为空')
        assertCustomerAccess(user, customerId)
        db.prepare(
          `update warehouses
           set customer_id = ?,
               destination_name = ?,
               warehouse_name = ?,
               receiver_name = ?,
               receiver_phone = ?,
               receiver_address = ?
           where id = ?`,
        ).run(
          customerId,
          destinationName,
          body.warehouseName?.trim() || destinationName,
          body.receiverName?.trim() ?? '',
          body.receiverPhone?.trim() ?? '',
          body.receiverAddress?.trim() ?? '',
          id,
        )
      }

      const updated = this.listRecords(resource, user).find((record) => record.id === id)

      if (!updated) {
        throw new HttpError(404, '资料不存在')
      }

      bumpDataVersion()

      return updated
    },
    deleteRecord(resource, id, user) {
      assertResource(resource)
      assertExistingRecordAccess(resource, id, user)
      db.exec('begin immediate')
      let deleted: { changes: number | bigint }
      try {
        if (resource === 'serviceCompanies' || resource === 'products') {
          deleteMasterDataVisibilityConfiguration(resource, id)
        }
        if (resource === 'serviceCompanies') {
          db.prepare("delete from signing_presets where kind = 'stamp' and service_company_id = ?").run(id)
        }
        deleted = db.prepare(`delete from ${tableForResource(resource)} where id = ?`).run(id)
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }

      if (Number(deleted.changes) > 0) {
        bumpDataVersion()
      }
    },
    listSigningPresets,
    createSigningPreset(input, user) {
      const kind = validateSigningPresetKind(input.kind)
      assertSigningPresetMutationAccess(null, kind, user)
      const name = validateName(input.name, '签章素材名称不能为空')
      const imageData = validateName(input.imageData, '签章图片不能为空')
      const userId = normalizeSigningPresetUserId(kind, input.userId, user)
      const serviceCompanyId = kind === 'stamp' ? normalizeSigningServiceCompanyId(input.serviceCompanyId) : ''
      if (kind === 'stamp') {
        assertServiceCompanyStampAvailable(serviceCompanyId)
      }
      const documentSides = normalizeSigningDocumentSides(input.documentSides)
      const defaultLayers = normalizeSigningPresetDefaultLayers(input.defaultLayers)
      const id = createId('signing-preset')
      const timestamp = nowIso()

      if (input.isDefault) {
        db.prepare('update signing_presets set is_default = 0 where kind = ? and user_id = ?').run(kind, userId)
      }

      db.prepare(
        `insert into signing_presets(
           id,
           kind,
           name,
           image_data,
           user_id,
           service_company_id,
           document_sides,
           default_layers,
           is_default,
           created_at,
           updated_at
         ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, kind, name, imageData, userId, serviceCompanyId, JSON.stringify(documentSides), defaultLayers, input.isDefault ? 1 : 0, timestamp, timestamp)
      ensureDefaultSigningPreset(kind, userId)

      const created = getSigningPreset(id)

      if (!created) {
        throw new HttpError(500, '签章素材创建失败')
      }

      bumpDataVersion()

      return created
    },
    updateSigningPreset(id, input, user) {
      const existing = getSigningPreset(id)

      if (!existing) {
        throw new HttpError(404, '签章素材不存在')
      }

      const kind = validateSigningPresetKind(input.kind)
      assertSigningPresetMutationAccess(existing, kind, user)
      const name = validateName(input.name, '签章素材名称不能为空')
      const imageData = validateName(input.imageData, '签章图片不能为空')
      const userId = normalizeSigningPresetUserId(kind, input.userId ?? existing.userId, user)
      const serviceCompanyId = kind === 'stamp' ? normalizeSigningServiceCompanyId(input.serviceCompanyId) : ''
      if (kind === 'stamp') {
        assertServiceCompanyStampAvailable(serviceCompanyId, id)
      }
      const documentSides = normalizeSigningDocumentSides(input.documentSides)
      const defaultLayers = normalizeSigningPresetDefaultLayers(input.defaultLayers)

      if (input.isDefault) {
        db.prepare('update signing_presets set is_default = 0 where kind = ? and user_id = ?').run(kind, userId)
      }

      db.prepare(
        `update signing_presets
         set kind = ?,
             name = ?,
             image_data = ?,
             user_id = ?,
             service_company_id = ?,
             document_sides = ?,
             default_layers = ?,
             is_default = ?,
             updated_at = ?
         where id = ?`,
      ).run(kind, name, imageData, userId, serviceCompanyId, JSON.stringify(documentSides), defaultLayers, input.isDefault ? 1 : 0, nowIso(), id)
      ensureDefaultSigningPreset(existing.kind, existing.userId ?? '')
      ensureDefaultSigningPreset(kind, userId)

      const updated = getSigningPreset(id)

      if (!updated) {
        throw new HttpError(404, '签章素材不存在')
      }

      bumpDataVersion()

      return updated
    },
    deleteSigningPreset(id, user) {
      const existing = getSigningPreset(id)

      if (!existing) {
        return
      }

      assertSigningPresetMutationAccess(existing, existing.kind, user)
      db.prepare('delete from signing_presets where id = ?').run(id)
      ensureDefaultSigningPreset(existing.kind, existing.userId ?? '')
      bumpDataVersion()
    },
    applyFolioCatalog(catalog) {
      applyFolioCatalogRows(db, catalog)
      bumpDataVersion()
    },
    listFolioNotices(userId) {
      return listFolioNoticeRows(db, userId)
    },
    acknowledgeFolioNotice(userId, noticeId) {
      acknowledgeFolioNoticeRow(db, userId, noticeId)
    },
    getFolioNotice(noticeId) {
      return getFolioNoticeRow(db, noticeId)
    },
    lastFolioSyncAt() {
      return readLastFolioSyncAt(db)
    },
    grantCustomerAccess(customerId, user) {
      if (customerFilterForUser(user) && user) {
        db.prepare(
          `insert or ignore into user_customer_permissions(user_id, customer_id)
           values(?, ?)`,
        ).run(user.id, customerId)
        bumpDataVersion()
      }
    },
  }
}
