import { createHash,pbkdf2Sync,randomBytes,randomUUID,timingSafeEqual } from 'node:crypto'
import { openTradaSqlite } from '@trada/backend-kit/sqlite'
import { DatabaseSync } from 'node:sqlite'
import { todayInputValue } from '../shared/draftModel.js'
import { ensureDocumentEvidenceStorage } from './documentEvidenceStorage.js'
import { ensureFolioSourceBindingStorage,folioSourceBindingSchemaSql } from './folioSourceBindingStorage.js'
import { ensurePactaExportSyncStorage } from './pactaExportSync.js'
import type { CreateRepositoryOptions,InitialPasswordEntropyProvider,InitialPasswordProvider,Repository } from './repositoryContracts.js'
import { FormDeskRuntimeRepository } from './repositoryRuntime.js'
import { seedDefaults } from './repositorySeed.js'
import { automaticWarehouseSchema } from './automaticFolioStorage.js'

export type { CreateRepositoryOptions,CustomerPermissionAuditActor,CustomerPermissionAuditLog,DocumentEvidenceAccess,DocumentExportEvidence,DocumentExportFileEvidence,FormDeskPermissionAuditLog,InitialPasswordEntropyProvider,InitialPasswordProvider,PactaExportSyncRecord,PactaExportSyncStatus,PactaExportSyncSummary,PactaExportSyncUpsertInput,PermissionAuditActor,Repository } from './repositoryContracts.js'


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

export const DEFAULT_ADMIN_USER_ID = 'user-admin'
export const DEFAULT_ADMIN_USERNAME = 'junyu'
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
      customer_id text not null,
      primary key (user_id, customer_id)
    );

    create table if not exists user_product_preferences (
      user_id text not null references users(id) on delete cascade,
      product_id text not null,
      is_favorite integer not null check(is_favorite in (0, 1)),
      updated_at text not null,
      primary key (user_id, product_id)
    );

    create table if not exists user_customer_header_preferences (
      user_id text not null references users(id) on delete cascade,
      customer_id text not null,
      pickup_service_company_id text not null default '',
      delivery_service_company_id text not null default '',
      updated_at text not null,
      primary key (user_id, customer_id)
    );

    create table if not exists formdesk_product_settings (
      product_id text primary key,
      alias_name text not null default '',
      unit text not null default '',
      requires_contract integer not null default 0 check(requires_contract in (0, 1)),
      updated_at text not null
    );

    create table if not exists formdesk_warehouse_customers (
      warehouse_id text primary key,
      customer_id text not null,
      updated_at text not null
    );

    create table if not exists formdesk_contract_customers (
      contract_id text primary key,
      customer_id text not null,
      updated_at text not null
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

    ${folioSourceBindingSchemaSql}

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

  ensureFolioSourceBindingStorage(db)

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

  relaxLegacyPreferenceForeignKeys(db)
  ensureLegacyFolioIdAliases(db)
}

function ensureLegacyFolioIdAliases(db: DatabaseSync) {
  db.exec(`
    create table if not exists legacy_folio_id_aliases (
      resource_type text not null,
      legacy_source_id text not null,
      folio_record_id text not null,
      archived_at text not null,
      primary key (resource_type, legacy_source_id)
    );
  `)
  const hasBindingsTable = Boolean(
    db.prepare("select 1 from sqlite_master where type = 'table' and name = 'folio_source_bindings'").get(),
  )
  if (hasBindingsTable) {
    db.prepare(`
      insert or ignore into legacy_folio_id_aliases (resource_type, legacy_source_id, folio_record_id, archived_at)
      select resource_type, source_id, folio_record_id, coalesce(updated_at, created_at, ?)
      from folio_source_bindings
      where source_id is not null and folio_record_id is not null and source_id <> folio_record_id
    `).run(nowIso())
  }
}

function relaxLegacyPreferenceForeignKeys(db: DatabaseSync) {
  const tableSql = (name: string): string => {
    const row = db
      .prepare(`select sql from sqlite_master where type = 'table' and name = ?`)
      .get(name) as { sql?: string } | undefined
    return row?.sql ?? ''
  }

  const needsCustomerPerms = /references\s+customers\s*\(/i.test(tableSql('user_customer_permissions'))
  const needsProductPrefs = /references\s+products\s*\(/i.test(tableSql('user_product_preferences'))
  const needsHeaderPrefs = /references\s+customers\s*\(/i.test(tableSql('user_customer_header_preferences'))
  if (!needsCustomerPerms && !needsProductPrefs && !needsHeaderPrefs) return

  db.exec('pragma foreign_keys = off;')
  db.exec('begin immediate')
  try {
    if (needsCustomerPerms) {
      db.exec(`
        create table user_customer_permissions_next (
          user_id text not null references users(id) on delete cascade,
          customer_id text not null,
          primary key (user_id, customer_id)
        );
        insert into user_customer_permissions_next(user_id, customer_id)
        select user_id, customer_id from user_customer_permissions;
        drop table user_customer_permissions;
        alter table user_customer_permissions_next rename to user_customer_permissions;
      `)
    }
    if (needsProductPrefs) {
      db.exec(`
        create table user_product_preferences_next (
          user_id text not null references users(id) on delete cascade,
          product_id text not null,
          is_favorite integer not null check(is_favorite in (0, 1)),
          updated_at text not null,
          primary key (user_id, product_id)
        );
        insert into user_product_preferences_next(user_id, product_id, is_favorite, updated_at)
        select user_id, product_id, is_favorite, updated_at from user_product_preferences;
        drop table user_product_preferences;
        alter table user_product_preferences_next rename to user_product_preferences;
      `)
    }
    if (needsHeaderPrefs) {
      db.exec(`
        create table user_customer_header_preferences_next (
          user_id text not null references users(id) on delete cascade,
          customer_id text not null,
          pickup_service_company_id text not null default '',
          delivery_service_company_id text not null default '',
          updated_at text not null,
          primary key (user_id, customer_id)
        );
        insert into user_customer_header_preferences_next(user_id, customer_id, pickup_service_company_id, delivery_service_company_id, updated_at)
        select user_id, customer_id, pickup_service_company_id, delivery_service_company_id, updated_at from user_customer_header_preferences;
        drop table user_customer_header_preferences;
        alter table user_customer_header_preferences_next rename to user_customer_header_preferences;
      `)
    }
    db.exec('commit')
  } catch (error) {
    db.exec('rollback')
    throw error
  } finally {
    db.exec('pragma foreign_keys = on;')
  }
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
         from (select id,customer_id,destination_name,warehouse_name,receiver_name,receiver_phone,receiver_address from warehouses
           union all select id,customer_id,destination_name,warehouse_name,receiver_name,receiver_phone,receiver_address from folio_shared_warehouses)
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

export function createRepository({ sqlitePath, initialPasswordProvider, initialPasswordEntropyProvider, evidenceDeduplicationEnabled = false }: CreateRepositoryOptions): Repository {
  const initialPasswordForUsername = createLifecycleInitialPasswordProvider(initialPasswordProvider, initialPasswordEntropyProvider)
  const db = openTradaSqlite(sqlitePath)
  // Keep migration and seed calls in this startup path. Runtime methods live on
  // the adapter prototype so ordinary writes do not change the startup fingerprint.
  ensureSchema(db, initialPasswordForUsername)
  ensureDocumentEvidenceStorage(db)
  ensurePactaExportSyncStorage(db)
  seedDefaults(db, initialPasswordForUsername)
  db.exec(automaticWarehouseSchema)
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
    listSharedCatalog: runtime.listSharedCatalog.bind(runtime),
    listRecords: (resource, user) => runtime.listRecords(resource, user),
    listCustomerAssignments: runtime.listCustomerAssignments.bind(runtime),
    setCustomerAssignedUsers: runtime.setCustomerAssignedUsers.bind(runtime),
    listMasterDataVisibility: runtime.listMasterDataVisibility.bind(runtime),
    setMasterDataVisibleUsers: runtime.setMasterDataVisibleUsers.bind(runtime),
    getConfiguredMasterDataVisibility: runtime.getConfiguredMasterDataVisibility.bind(runtime),
    setUserFavoriteProduct: runtime.setUserFavoriteProduct.bind(runtime),
    listUserCustomerHeaderPreferences: runtime.listUserCustomerHeaderPreferences.bind(runtime),
    setUserCustomerHeaderPreference: runtime.setUserCustomerHeaderPreference.bind(runtime),
    listUserMasterDataPreferenceHiddenKeys: runtime.listUserMasterDataPreferenceHiddenKeys.bind(runtime),
    setUserMasterDataPreferenceVisibility: runtime.setUserMasterDataPreferenceVisibility.bind(runtime),
    listUserMasterDataPreferenceOptions: runtime.listUserMasterDataPreferenceOptions.bind(runtime),
    setUsersMasterDataPreferenceVisibility: runtime.setUsersMasterDataPreferenceVisibility.bind(runtime),
    updateCustomerSettings: runtime.updateCustomerSettings.bind(runtime),
    updateProductSettings: runtime.updateProductSettings.bind(runtime),
    updateWarehouseSettings: runtime.updateWarehouseSettings.bind(runtime),
    listProductSettings: runtime.listProductSettings.bind(runtime),
    upsertProductSettings: runtime.upsertProductSettings.bind(runtime),
    listWarehouseCustomerLinks: runtime.listWarehouseCustomerLinks.bind(runtime),
    upsertWarehouseCustomerLink: runtime.upsertWarehouseCustomerLink.bind(runtime),
    listContractCustomerLinks: runtime.listContractCustomerLinks.bind(runtime),
    listLegacyFolioAliases: runtime.listLegacyFolioAliases.bind(runtime),
    resolveLegacyFolioAlias: runtime.resolveLegacyFolioAlias.bind(runtime),
    archiveLegacyFolioAlias: runtime.archiveLegacyFolioAlias.bind(runtime),
    provisionFolioRecord: runtime.provisionFolioRecord.bind(runtime),
    provisionExistingFolioRecord: runtime.provisionExistingFolioRecord.bind(runtime),
    findFolioBindingSource: runtime.findFolioBindingSource.bind(runtime),
    getFolioBindings: runtime.getFolioBindings.bind(runtime),
    getFolioBindingMetadata: runtime.getFolioBindingMetadata.bind(runtime),
    getFolioSourceRecord: runtime.getFolioSourceRecord.bind(runtime),
    isFolioSourceArchived: runtime.isFolioSourceArchived.bind(runtime),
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
    getDocumentExportEvidenceForSync: runtime.getDocumentExportEvidenceForSync.bind(runtime),
    createDocumentExportEvidence: runtime.createDocumentExportEvidence.bind(runtime),
    recordDocumentExportFile: runtime.recordDocumentExportFile.bind(runtime),
    getPactaExportSyncRecord: runtime.getPactaExportSyncRecord.bind(runtime),
    upsertPactaExportSyncRecord: runtime.upsertPactaExportSyncRecord.bind(runtime),
    listPendingPactaExportSyncRecords: runtime.listPendingPactaExportSyncRecords.bind(runtime),
    listPactaExportSyncSummary: runtime.listPactaExportSyncSummary.bind(runtime),
  }
}
