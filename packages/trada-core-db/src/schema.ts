import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgSchema,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

export const folioSchema = pgSchema('folio')

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}

export const folioRecords = folioSchema.table(
  'records',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    code: text('code'),
    fields: jsonb('fields').$type<Record<string, unknown>>().notNull().default({}),
    version: integer('version').notNull().default(1),
    availability: text('availability').notNull().default('available'),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('uq_folio_records_code').on(table.code).where(sql`${table.code} is not null`),
    index('idx_folio_records_kind_updated').on(table.kind, table.updatedAt),
    check(
      'chk_folio_records_kind',
      sql`${table.kind} in ('groups', 'entities', 'memberships', 'products', 'skus', 'locations', 'contracts')`,
    ),
    check('chk_folio_records_availability', sql`${table.availability} in ('available', 'archived')`),
  ],
)

export const folioRecordRevisions = folioSchema.table(
  'record_revisions',
  {
    id: text('id').primaryKey(),
    recordId: text('record_id')
      .notNull()
      .references(() => folioRecords.id),
    version: integer('version').notNull(),
    fields: jsonb('fields').$type<Record<string, unknown>>().notNull().default({}),
    code: text('code'),
    availability: text('availability').notNull().default('available'),
    source: text('source').notNull().default('folio'),
    actorAuthUserId: text('actor_auth_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_folio_record_revisions_ver').on(table.recordId, table.version),
    index('idx_folio_record_revisions_record').on(table.recordId),
  ],
)

export const folioRecordChanges = folioSchema.table(
  'record_changes',
  {
    id: text('id').primaryKey(),
    recordId: text('record_id').notNull(),
    kind: text('kind').notNull(),
    code: text('code'),
    label: text('label').notNull().default(''),
    version: integer('version'),
    action: text('action').notNull(),
    originSystem: text('origin_system').notNull().default('folio'),
    originApp: text('origin_app'),
    actorAuthUserId: text('actor_auth_user_id'),
    actorDisplayName: text('actor_display_name'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }),
    detectedAt: timestamp('detected_at', { withTimezone: true }).notNull().defaultNow(),
    fieldChanges: jsonb('field_changes').$type<unknown[]>().notNull().default([]),
    evidence: jsonb('evidence').$type<Record<string, unknown>>().notNull().default({}),
  },
  (table) => [
    index('idx_folio_record_changes_record').on(table.recordId, table.detectedAt),
    index('idx_folio_record_changes_kind').on(table.kind, table.detectedAt),
  ],
)

export const folioFiles = folioSchema.table(
  'files',
  {
    id: text('id').primaryKey(),
    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    byteSize: integer('byte_size').notNull(),
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key').notNull(),
    ownerAuthUserId: text('owner_auth_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_folio_files_sha256').on(table.sha256),
    check('chk_folio_files_size', sql`${table.byteSize} > 0`),
  ],
)

export const folioContracts = folioSchema.table(
  'contracts',
  {
    id: text('id').primaryKey(),
    code: text('code').notNull().unique(),
    title: text('title').notNull(),
    originalContractNumber: text('original_contract_number'),
    contractKind: text('contract_kind').notNull(),
    documentNature: text('document_nature').notNull(),
    customerGroupId: text('customer_group_id').references(() => folioRecords.id),
    parentContractId: text('parent_contract_id'),
    signedDate: date('signed_date'),
    effectiveDate: date('effective_date'),
    expiryDate: date('expiry_date'),
    currency: text('currency'),
    totalAmount: numeric('total_amount', { precision: 18, scale: 2 }),
    status: text('status').notNull().default('active'),
    partyRolesSummary: text('party_roles_summary'),
    notes: text('notes'),
    version: integer('version').notNull().default(1),
    ...timestamps,
  },
  (table) => [
    index('idx_folio_contracts_kind').on(table.contractKind),
    index('idx_folio_contracts_status').on(table.status),
    index('idx_folio_contracts_customer_group').on(table.customerGroupId),
    index('idx_folio_contracts_parent').on(table.parentContractId),
    check(
      'chk_folio_contracts_kind',
      sql`${table.contractKind} in ('purchase', 'sale', 'transport', 'tripartite', 'other')`,
    ),
    check(
      'chk_folio_contracts_nature',
      sql`${table.documentNature} in ('formal', 'framework', 'addendum', 'quotation', 'other')`,
    ),
    check('chk_folio_contracts_status', sql`${table.status} in ('active', 'archived')`),
    check(
      'chk_folio_contracts_currency',
      sql`${table.currency} is null or ${table.currency} in ('CNY', 'USD', 'HKD', 'EUR')`,
    ),
    check(
      'chk_folio_contracts_dates',
      sql`${table.effectiveDate} is null or ${table.expiryDate} is null or ${table.expiryDate} >= ${table.effectiveDate}`,
    ),
    check('chk_folio_contracts_amount', sql`${table.totalAmount} is null or ${table.totalAmount} >= 0`),
  ],
)

export const folioContractParties = folioSchema.table(
  'contract_parties',
  {
    id: text('id').primaryKey(),
    contractId: text('contract_id')
      .notNull()
      .references(() => folioContracts.id, { onDelete: 'cascade' }),
    entityId: text('entity_id')
      .notNull()
      .references(() => folioRecords.id),
    partySide: text('party_side').notNull(),
    roleLabel: text('role_label'),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    uniqueIndex('uq_folio_contract_parties_side_entity').on(table.contractId, table.partySide, table.entityId),
    index('idx_folio_contract_parties_contract').on(table.contractId),
    index('idx_folio_contract_parties_entity').on(table.entityId),
    check('chk_folio_contract_parties_side', sql`${table.partySide} in ('own', 'counterparty')`),
  ],
)

export const folioContractProducts = folioSchema.table(
  'contract_products',
  {
    contractId: text('contract_id')
      .notNull()
      .references(() => folioContracts.id, { onDelete: 'cascade' }),
    productId: text('product_id')
      .notNull()
      .references(() => folioRecords.id),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    uniqueIndex('uq_folio_contract_products_pair').on(table.contractId, table.productId),
    index('idx_folio_contract_products_contract').on(table.contractId),
    index('idx_folio_contract_products_product').on(table.productId),
  ],
)

export const folioContractFiles = folioSchema.table(
  'contract_files',
  {
    contractId: text('contract_id')
      .notNull()
      .references(() => folioContracts.id, { onDelete: 'cascade' }),
    fileId: text('file_id')
      .notNull()
      .references(() => folioFiles.id),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    uniqueIndex('uq_folio_contract_files_pair').on(table.contractId, table.fileId),
    index('idx_folio_contract_files_contract').on(table.contractId),
  ],
)

export const folioContacts = folioSchema.table(
  'contacts',
  {
    id: text('id').primaryKey(),
    entityId: text('entity_id')
      .notNull()
      .references(() => folioRecords.id),
    name: text('name').notNull(),
    phone: text('phone').notNull().default(''),
    rolePhones: jsonb('role_phones').$type<Array<{ role: string; phone: string }>>().notNull().default([]),
    status: text('status').notNull().default('正常'),
    version: integer('version').notNull().default(1),
    ...timestamps,
  },
  (table) => [
    index('idx_folio_contacts_entity').on(table.entityId),
    check('chk_folio_contacts_status', sql`${table.status} in ('正常', '归档')`),
  ],
)

export const folioContactRevisions = folioSchema.table(
  'contact_revisions',
  {
    id: text('id').primaryKey(),
    contactId: text('contact_id')
      .notNull()
      .references(() => folioContacts.id),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    actorAuthUserId: text('actor_auth_user_id').notNull(),
    actorDisplayName: text('actor_display_name'),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_folio_contact_revisions_contact').on(table.contactId)],
)

export const folioCapabilityOverrides = folioSchema.table('capability_overrides', {
  authUserId: text('auth_user_id').primaryKey(),
  allow: jsonb('allow').$type<string[]>().notNull().default([]),
  deny: jsonb('deny').$type<string[]>().notNull().default([]),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const folioCatalogGroupings = folioSchema.table('catalog_groupings', {
  kind: text('kind').primaryKey(),
  field: text('field').notNull().default(''),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const folioAuditLogs = folioSchema.table(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    actorAuthUserId: text('actor_auth_user_id').notNull(),
    actorDisplayName: text('actor_display_name'),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_folio_audit_logs_target').on(table.targetType, table.targetId)],
)

export const folioSigningAssetFolders = folioSchema.table(
  'signing_asset_folders',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull().default('stamp'),
    name: text('name').notNull(),
    entityId: text('entity_id').references(() => folioRecords.id),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('uq_folio_signing_asset_folders_kind_name').on(table.kind, table.name),
    check('chk_folio_signing_asset_folders_kind', sql`${table.kind} in ('stamp')`),
  ],
)

export const folioSigningAssets = folioSchema.table(
  'signing_assets',
  {
    id: text('id').primaryKey(),
    assetId: text('asset_id').notNull(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    folderId: text('folder_id').notNull().default(''),
    entityId: text('entity_id').notNull().default(''),
    ownerAuthUserId: text('owner_auth_user_id').notNull().default(''),
    imageData: text('image_data').notNull(),
    imageHash: text('image_hash').notNull().default(''),
    imageSizeBytes: integer('image_size_bytes').notNull().default(0),
    widthPx: integer('width_px').notNull().default(0),
    heightPx: integer('height_px').notNull().default(0),
    defaultRotation: integer('default_rotation').notNull().default(0),
    documentSides: jsonb('document_sides').$type<string[]>().notNull().default(['pickup', 'delivery']),
    defaultLayers: jsonb('default_layers').$type<Record<string, unknown> | null>(),
    isDefault: boolean('is_default').notNull().default(false),
    enabled: boolean('enabled').notNull().default(true),
    cropSourceVersionId: text('crop_source_version_id'),
    sourceApp: text('source_app').notNull().default('folio'),
    ...timestamps,
  },
  (table) => [
    index('idx_folio_signing_assets_asset_created').on(table.assetId, table.createdAt),
    index('idx_folio_signing_assets_kind_enabled').on(table.kind, table.enabled),
    index('idx_folio_signing_assets_owner').on(table.ownerAuthUserId),
    index('idx_folio_signing_assets_entity').on(table.entityId),
    index('idx_folio_signing_assets_folder').on(table.folderId),
    check('chk_folio_signing_assets_kind', sql`${table.kind} in ('stamp', 'signature')`),
  ],
)

/**
 * Thin Richer-owned categorization over shared folio.records (kind = 'products').
 * Products without an explicit row default to Richer's 'cat-default' category.
 */
export const richerProductConfigs = pgTable('richer_product_configs', {
  productId: text('product_id')
    .primaryKey()
    .references(() => folioRecords.id),
  categoryId: text('category_id').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})
