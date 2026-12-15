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
  primaryKey,
  smallint,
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

export const folioFieldOptions = folioSchema.table(
  'field_options',
  {
    kind: text('kind').notNull(),
    fieldName: text('field_name').notNull(),
    optionValue: text('option_value').notNull(),
    normalizedValue: text('normalized_value').notNull(),
    isCore: boolean('is_core').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(100),
    createdByAuthUserId: text('created_by_auth_user_id'),
    createdByDisplayName: text('created_by_display_name'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.kind, table.fieldName, table.normalizedValue] }),
    index('idx_folio_field_options_lookup').on(table.kind, table.fieldName, table.sortOrder, table.createdAt),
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
    assetPurpose: text('asset_purpose').notNull().default('general'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_folio_files_sha256').on(table.sha256),
    check('chk_folio_files_size', sql`${table.byteSize} > 0`),
    check('chk_folio_files_purpose', sql`${table.assetPurpose} in ('general', 'ar_ap_invoice', 'ar_ap_payment')`),
  ],
)

export const folioFileCleanupJobs = folioSchema.table(
  'file_cleanup_jobs',
  {
    jobId: text('job_id').primaryKey(),
    storageKey: text('storage_key').notNull().unique(),
    baseName: text('base_name').notNull(),
    sha256: text('sha256').notNull(),
    folioCleaned: boolean('folio_cleaned').notNull().default(false),
    pactaCleaned: boolean('pacta_cleaned').notNull().default(false),
    richerCleaned: boolean('richer_cleaned').notNull().default(false),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error').notNull().default(''),
    ...timestamps,
  },
  (table) => [index('idx_folio_file_cleanup_jobs_sha256').on(table.sha256)],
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
    addendumMode: text('addendum_mode'),
    effectiveBoundaryDate: date('effective_boundary_date'),
    parentTermsResolution: jsonb('parent_terms_resolution').$type<Record<string, unknown> | null>(),
    amountDiscrepancyConfirmed: boolean('amount_discrepancy_confirmed').notNull().default(false),
    amountDiscrepancyNote: text('amount_discrepancy_note'),
    settlementCycle: text('settlement_cycle'),
    reconciliationDay: smallint('reconciliation_day'),
    reconciliationDaySecondary: smallint('reconciliation_day_secondary'),
    paymentAnchor: text('payment_anchor'),
    signedDate: date('signed_date'),
    effectiveDate: date('effective_date'),
    expiryDate: date('expiry_date'),
    currency: text('currency'),
    totalAmount: numeric('total_amount', { precision: 18, scale: 2 }),
    commercialTermsScope: text('commercial_terms_scope').notNull().default('unified'),
    taxBasis: text('tax_basis'),
    tradeTerm: text('trade_term'),
    priceBasis: text('price_basis'),
    paymentDays: integer('payment_days'),
    status: text('status').notNull().default('active'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    deletedByAuthUserId: text('deleted_by_auth_user_id'),
    deletedByDisplayName: text('deleted_by_display_name'),
    preDeleteStatus: text('pre_delete_status'),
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
    index('idx_folio_contracts_deleted_at')
      .on(table.deletedAt)
      .where(sql`${table.status} = 'deleted'`),
    check(
      'chk_folio_contracts_kind',
      sql`${table.contractKind} in ('purchase', 'sale', 'transport', 'tripartite', 'other')`,
    ),
    check(
      'chk_folio_contracts_nature',
      sql`${table.documentNature} in ('formal', 'framework', 'addendum', 'quotation', 'other')`,
    ),
    check('chk_folio_contracts_status', sql`${table.status} in ('active', 'archived', 'deleted')`),
    check(
      'chk_folio_contracts_deleted_state',
      sql`(${table.status} = 'deleted' and ${table.deletedAt} is not null and ${table.preDeleteStatus} in ('active', 'archived')) or (${table.status} in ('active', 'archived') and ${table.deletedAt} is null and ${table.preDeleteStatus} is null)`,
    ),
    check(
      'chk_folio_contracts_currency',
      sql`${table.currency} is null or ${table.currency} in ('CNY', 'USD', 'HKD', 'EUR')`,
    ),
    check(
      'chk_folio_contracts_terms_scope',
      sql`${table.commercialTermsScope} in ('unified', 'per_product')`,
    ),
    check(
      'chk_folio_contracts_tax_basis',
      sql`${table.taxBasis} is null or ${table.taxBasis} in ('tax_inclusive', 'tax_exclusive')`,
    ),
    check(
      'chk_folio_contracts_price_basis',
      sql`${table.priceBasis} is null or ${table.priceBasis} in ('delivered', 'ex_works')`,
    ),
    check(
      'chk_folio_contracts_payment_days',
      sql`${table.paymentDays} is null or (${table.paymentDays} >= 0 and ${table.paymentDays} <= 3650)`,
    ),
    check(
      'chk_folio_contracts_addendum_mode',
      sql`${table.addendumMode} is null or ${table.addendumMode} in ('incremental', 'override')`,
    ),
    check(
      'chk_folio_contracts_settlement_cycle',
      sql`${table.settlementCycle} is null or ${table.settlementCycle} in ('prepaid', 'per_order', 'weekly', 'semi_monthly', 'monthly')`,
    ),
    check(
      'chk_folio_contracts_reconciliation_day',
      sql`${table.reconciliationDay} is null or (${table.reconciliationDay} >= 1 and ${table.reconciliationDay} <= 31)`,
    ),
    check(
      'chk_folio_contracts_reconciliation_day_secondary',
      sql`${table.reconciliationDaySecondary} is null or (${table.reconciliationDaySecondary} >= 1 and ${table.reconciliationDaySecondary} <= 31)`,
    ),
    check(
      'chk_folio_contracts_payment_anchor',
      sql`${table.paymentAnchor} is null or ${table.paymentAnchor} in ('outbound_date', 'received_date', 'reconciliation_date', 'invoice_date')`,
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
    id: text('id').primaryKey(),
    contractId: text('contract_id')
      .notNull()
      .references(() => folioContracts.id, { onDelete: 'cascade' }),
    productId: text('product_id')
      .notNull()
      .references(() => folioRecords.id),
    tierIndex: integer('tier_index').notNull().default(0),
    tierLabel: text('tier_label'),
    ratioPercent: numeric('ratio_percent', { precision: 7, scale: 4 }),
    agreedQuantity: numeric('agreed_quantity', { precision: 18, scale: 3 }),
    agreedUnit: text('agreed_unit'),
    unitWeightKg: numeric('unit_weight_kg', { precision: 18, scale: 4 }),
    agreedQtyTon: numeric('agreed_qty_ton', { precision: 18, scale: 3 }),
    quotaDeductionBasis: text('quota_deduction_basis').notNull().default('auto_direction'),
    pricingMode: text('pricing_mode').notNull().default('unit_price'),
    unitPrice: numeric('unit_price', { precision: 18, scale: 6 }),
    lineTotalAmount: numeric('line_total_amount', { precision: 18, scale: 2 }),
    taxRate: numeric('tax_rate', { precision: 6, scale: 2 }),
    taxBasis: text('tax_basis'),
    tradeTerm: text('trade_term'),
    priceBasis: text('price_basis'),
    paymentDays: integer('payment_days'),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    uniqueIndex('uq_folio_contract_products_tier').on(table.contractId, table.productId, table.tierIndex),
    uniqueIndex('uq_folio_contract_products_id').on(table.id).where(sql`${table.id} is not null`),
    index('idx_folio_contract_products_contract').on(table.contractId),
    index('idx_folio_contract_products_product').on(table.productId),
    check('chk_folio_contract_products_tier_index', sql`${table.tierIndex} >= 0`),
    check(
      'chk_folio_contract_products_ratio_percent',
      sql`${table.ratioPercent} is null or (${table.ratioPercent} > 0 and ${table.ratioPercent} <= 100)`,
    ),
    check('chk_folio_contract_products_agreed_qty', sql`${table.agreedQuantity} is null or ${table.agreedQuantity} > 0`),
    check('chk_folio_contract_products_unit_weight', sql`${table.unitWeightKg} is null or ${table.unitWeightKg} > 0`),
    check('chk_folio_contract_products_agreed_ton', sql`${table.agreedQtyTon} is null or ${table.agreedQtyTon} > 0`),
    check(
      'chk_folio_contract_products_deduction_basis',
      sql`${table.quotaDeductionBasis} in ('auto_direction', 'outbound', 'received')`,
    ),
    check(
      'chk_folio_contract_products_pricing_mode',
      sql`${table.pricingMode} in ('unit_price', 'total_amount')`,
    ),
    check('chk_folio_contract_products_unit_price', sql`${table.unitPrice} is null or ${table.unitPrice} >= 0`),
    check('chk_folio_contract_products_line_total', sql`${table.lineTotalAmount} is null or ${table.lineTotalAmount} >= 0`),
    check(
      'chk_folio_contract_products_tax_rate',
      sql`${table.taxRate} is null or (${table.taxRate} >= 0 and ${table.taxRate} <= 100)`,
    ),
    check(
      'chk_folio_contract_products_tax_basis',
      sql`${table.taxBasis} is null or ${table.taxBasis} in ('tax_inclusive', 'tax_exclusive')`,
    ),
    check(
      'chk_folio_contract_products_price_basis',
      sql`${table.priceBasis} is null or ${table.priceBasis} in ('delivered', 'ex_works')`,
    ),
    check(
      'chk_folio_contract_products_payment_days',
      sql`${table.paymentDays} is null or (${table.paymentDays} >= 0 and ${table.paymentDays} <= 3650)`,
    ),
  ],
)

export const folioContractSupplyLinks = folioSchema.table(
  'contract_supply_links',
  {
    id: text('id').primaryKey(),
    purchaseContractId: text('purchase_contract_id').references(() => folioContracts.id, { onDelete: 'cascade' }),
    purchaseContractProductId: text('purchase_contract_product_id').references(() => folioContractProducts.id, {
      onDelete: 'set null',
    }),
    salesContractId: text('sales_contract_id')
      .notNull()
      .references(() => folioContracts.id, { onDelete: 'cascade' }),
    salesContractProductId: text('sales_contract_product_id').references(() => folioContractProducts.id, {
      onDelete: 'set null',
    }),
    productId: text('product_id')
      .notNull()
      .references(() => folioRecords.id),
    deliveryMode: text('delivery_mode').notNull().default('port_warehouse'),
    targetWarehouseFolioId: text('target_warehouse_folio_id'),
    costSourceMode: text('cost_source_mode').notNull().default('contract_tier'),
    explicitFxRate: numeric('explicit_fx_rate', { precision: 18, scale: 6 }),
    plannedQuantity: numeric('planned_quantity', { precision: 18, scale: 4 }),
    plannedUnit: text('planned_unit'),
    note: text('note'),
    status: text('status').notNull().default('active'),
    createdBy: text('created_by'),
    ...timestamps,
  },
  (table) => [
    index('idx_contract_supply_links_purchase').on(table.purchaseContractId),
    index('idx_contract_supply_links_sales').on(table.salesContractId),
    index('idx_contract_supply_links_product').on(table.productId),
    check('chk_contract_supply_links_delivery_mode', sql`${table.deliveryMode} in ('port_warehouse', 'direct_ship')`),
    check(
      'chk_contract_supply_links_cost_source_mode',
      sql`${table.costSourceMode} in ('contract_tier', 'warehouse_pool_mwac')`,
    ),
    check(
      'chk_contract_supply_links_fx_rate',
      sql`${table.explicitFxRate} is null or ${table.explicitFxRate} > 0`,
    ),
    check(
      'chk_contract_supply_links_planned_qty',
      sql`${table.plannedQuantity} is null or ${table.plannedQuantity} > 0`,
    ),
    check('chk_contract_supply_links_status', sql`${table.status} in ('active', 'released')`),
    check(
      'chk_contract_supply_links_source_presence',
      sql`(${table.costSourceMode} = 'contract_tier' and ${table.purchaseContractId} is not null) or (${table.costSourceMode} = 'warehouse_pool_mwac' and ${table.targetWarehouseFolioId} is not null)`,
    ),
  ],
)

export const folioContractDrafts = folioSchema.table(
  'contract_drafts',
  {
    id: text('id').primaryKey(),
    ownerAuthUserId: text('owner_auth_user_id').notNull(),
    originApp: text('origin_app').notNull().default('folio'),
    title: text('title').notNull().default(''),
    contractKind: text('contract_kind').notNull().default('purchase'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').notNull().default('editing'),
    completedContractId: text('completed_contract_id'),
    version: integer('version').notNull().default(1),
    ...timestamps,
  },
  (table) => [
    index('idx_folio_contract_drafts_owner_status').on(table.ownerAuthUserId, table.status, table.updatedAt),
    check('chk_folio_contract_drafts_status', sql`${table.status} in ('editing', 'completed', 'archived')`),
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

export const pactaSchema = pgSchema('pacta')

export const pactaDispatchBatches = pactaSchema.table(
  'dispatch_batches',
  {
    id: text('id').primaryKey(),
    code: text('code').notNull().unique(),
    sourceKind: text('source_kind').notNull().default('pacta_native'),
    sourceExportKey: text('source_export_key'),
    exportRevision: integer('export_revision').notNull().default(1),
    businessType: text('business_type').notNull().default('normal_trade'),
    attributionStatus: text('attribution_status').notNull().default('matched'),
    attributionReason: text('attribution_reason'),
    fulfillmentStatus: text('fulfillment_status').notNull().default('ordered'),
    customerGroupId: text('customer_group_id').references(() => folioRecords.id),
    customerEntityId: text('customer_entity_id').references(() => folioRecords.id),
    receivingCompanyName: text('receiving_company_name'),
    upstreamEntityId: text('upstream_entity_id').references(() => folioRecords.id),
    pickupServiceEntityId: text('pickup_service_entity_id').references(() => folioRecords.id),
    deliveryServiceEntityId: text('delivery_service_entity_id').references(() => folioRecords.id),
    shipFromWarehouseId: text('ship_from_warehouse_id').references(() => folioRecords.id),
    shipFromWarehouseKind: text('ship_from_warehouse_kind').notNull().default('external_other'),
    shipFromWarehouseRaw: text('ship_from_warehouse_raw'),
    shipToLocationId: text('ship_to_location_id').references(() => folioRecords.id),
    shipToWarehouseRaw: text('ship_to_warehouse_raw'),
    destinationCity: text('destination_city'),
    receiverName: text('receiver_name'),
    receiverPhone: text('receiver_phone'),
    receiverAddress: text('receiver_address'),
    customerReceivingTime: text('customer_receiving_time'),
    orderDate: date('order_date'),
    fillDate: date('fill_date'),
    pickupDate: date('pickup_date'),
    shippingDate: date('shipping_date'),
    arrivalDate: date('arrival_date'),
    actualReceivedDate: date('actual_received_date'),
    rawUpstreamContractNumber: text('raw_upstream_contract_number'),
    rawDownstreamContractNumber: text('raw_downstream_contract_number'),
    revisionAlert: text('revision_alert'),
    notes: text('notes'),
    createdByAuthUserId: text('created_by_auth_user_id'),
    updatedByAuthUserId: text('updated_by_auth_user_id'),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('uq_pacta_dispatch_batches_source_export_key')
      .on(table.sourceExportKey)
      .where(sql`${table.sourceExportKey} is not null`),
    index('idx_pacta_dispatch_batches_status').on(table.fulfillmentStatus, table.attributionStatus),
    index('idx_pacta_dispatch_batches_customer').on(table.customerGroupId, table.customerEntityId),
    index('idx_pacta_dispatch_batches_dates').on(table.pickupDate, table.shippingDate, table.arrivalDate),
    check(
      'chk_pacta_dispatch_batches_source_kind',
      sql`${table.sourceKind} in ('pacta_native', 'formdesk_sync', 'historical_import')`,
    ),
    check(
      'chk_pacta_dispatch_batches_business_type',
      sql`${table.businessType} in ('normal_trade', 'stockpile', 'transfer', 'sample')`,
    ),
    check(
      'chk_pacta_dispatch_batches_attribution',
      sql`${table.attributionStatus} in ('matched', 'pending_attribution', 'uncontracted_confirmed', 'cancelled')`,
    ),
    check(
      'chk_pacta_dispatch_batches_fulfillment',
      sql`${table.fulfillmentStatus} in ('draft', 'ordered', 'dispatched', 'partially_received', 'received', 'rejected', 'cancelled')`,
    ),
    check(
      'chk_pacta_dispatch_batches_ship_from_kind',
      sql`${table.shipFromWarehouseKind} in ('xsy_port_warehouse', 'supplier_factory', 'external_other')`,
    ),
  ],
)

export const pactaVehicleGroups = pactaSchema.table(
  'vehicle_groups',
  {
    id: text('id').primaryKey(),
    code: text('code').notNull().unique(),
    dispatchBatchId: text('dispatch_batch_id')
      .notNull()
      .references(() => pactaDispatchBatches.id, { onDelete: 'cascade' }),
    vehicleKey: text('vehicle_key'),
    vehicleNumber: text('vehicle_number'),
    vehicleType: text('vehicle_type'),
    driverName: text('driver_name'),
    driverPhone: text('driver_phone'),
    driverIdCard: text('driver_id_card'),
    externalSharedTonnage: numeric('external_shared_tonnage', { precision: 12, scale: 3 }),
    externalTonnageNote: text('external_tonnage_note'),
    ...timestamps,
  },
  (table) => [
    index('idx_pacta_vehicle_groups_batch').on(table.dispatchBatchId),
    check(
      'chk_pacta_vehicle_groups_ext_ton',
      sql`${table.externalSharedTonnage} is null or ${table.externalSharedTonnage} >= 0`,
    ),
  ],
)

export const pactaFulfillmentLines = pactaSchema.table(
  'fulfillment_lines',
  {
    id: text('id').primaryKey(),
    dispatchBatchId: text('dispatch_batch_id')
      .notNull()
      .references(() => pactaDispatchBatches.id, { onDelete: 'cascade' }),
    vehicleGroupId: text('vehicle_group_id').references(() => pactaVehicleGroups.id, { onDelete: 'set null' }),
    lineNo: integer('line_no').notNull().default(1),
    productId: text('product_id')
      .notNull()
      .references(() => folioRecords.id),
    packageUnit: text('package_unit').notNull().default('箱'),
    unitWeightKg: numeric('unit_weight_kg', { precision: 18, scale: 4 }),
    orderedBoxQty: integer('ordered_box_qty').notNull(),
    orderedQtyTon: numeric('ordered_qty_ton', { precision: 18, scale: 3 }),
    pickupBoxQty: integer('pickup_box_qty'),
    pickupQtyTon: numeric('pickup_qty_ton', { precision: 18, scale: 3 }),
    pickupStatus: text('pickup_status').notNull().default('pending_pickup'),
    receivedBoxQty: integer('received_box_qty'),
    receivedQtyTon: numeric('received_qty_ton', { precision: 18, scale: 3 }),
    varianceBoxQty: integer('variance_box_qty'),
    varianceReason: text('variance_reason'),
    receiptStatus: text('receipt_status').notNull().default('pending_receipt'),
    returnDisposition: text('return_disposition'),
    batchText: text('batch_text'),
    pickupNotes: text('pickup_notes'),
    deliveryNotes: text('delivery_notes'),
    ...timestamps,
  },
  (table) => [
    index('idx_pacta_fulfillment_lines_batch').on(table.dispatchBatchId, table.lineNo),
    index('idx_pacta_fulfillment_lines_vehicle').on(table.vehicleGroupId),
    index('idx_pacta_fulfillment_lines_product').on(table.productId),
    check('chk_pacta_fulfillment_lines_ordered_box', sql`${table.orderedBoxQty} > 0`),
    check('chk_pacta_fulfillment_lines_pickup_box', sql`${table.pickupBoxQty} is null or ${table.pickupBoxQty} >= 0`),
    check('chk_pacta_fulfillment_lines_received_box', sql`${table.receivedBoxQty} is null or ${table.receivedBoxQty} >= 0`),
    check('chk_pacta_fulfillment_lines_pickup_status', sql`${table.pickupStatus} in ('pending_pickup', 'picked_up', 'cancelled')`),
    check(
      'chk_pacta_fulfillment_lines_receipt_status',
      sql`${table.receiptStatus} in ('pending_receipt', 'received', 'partial_receipt', 'partial_return', 'rejected', 'received_with_variance')`,
    ),
    check(
      'chk_pacta_fulfillment_lines_return_disposition',
      sql`${table.returnDisposition} is null or ${table.returnDisposition} in ('reusable', 'damaged_loss')`,
    ),
  ],
)

export const pactaContractAllocations = pactaSchema.table(
  'contract_allocations',
  {
    id: text('id').primaryKey(),
    fulfillmentLineId: text('fulfillment_line_id')
      .notNull()
      .references(() => pactaFulfillmentLines.id, { onDelete: 'cascade' }),
    contractDirection: text('contract_direction').notNull(),
    folioContractId: text('folio_contract_id')
      .notNull()
      .references(() => folioContracts.id),
    productId: text('product_id')
      .notNull()
      .references(() => folioRecords.id),
    allocationMode: text('allocation_mode').notNull().default('single'),
    splitSequence: integer('split_sequence').notNull().default(0),
    allocatedOrderedBoxQty: integer('allocated_ordered_box_qty').notNull(),
    allocatedOrderedQtyTon: numeric('allocated_ordered_qty_ton', { precision: 18, scale: 3 }),
    allocatedPickupBoxQty: integer('allocated_pickup_box_qty'),
    allocatedPickupQtyTon: numeric('allocated_pickup_qty_ton', { precision: 18, scale: 3 }),
    allocatedReceivedBoxQty: integer('allocated_received_box_qty'),
    allocatedReceivedQtyTon: numeric('allocated_received_qty_ton', { precision: 18, scale: 3 }),
    varianceDisposition: text('variance_disposition').notNull().default('keep_open'),
    allocationStatus: text('allocation_status').notNull().default('confirmed'),
    folioContractProductId: text('folio_contract_product_id'),
    inputMode: text('input_mode').notNull().default('quantity'),
    inputRatioPercent: numeric('input_ratio_percent', { precision: 7, scale: 4 }),
    fulfillmentRole: text('fulfillment_role').notNull().default('direct_fulfillment'),
    costSourceMode: text('cost_source_mode').notNull().default('contract_tier'),
    explicitFxRate: numeric('explicit_fx_rate', { precision: 18, scale: 6 }),
    pairedAllocationId: text('paired_allocation_id'),
    targetWarehouseFolioId: text('target_warehouse_folio_id'),
    ...timestamps,
  },
  (table) => [
    index('idx_pacta_contract_allocations_line').on(table.fulfillmentLineId, table.contractDirection, table.splitSequence),
    index('idx_pacta_contract_allocations_contract').on(table.folioContractId, table.productId, table.allocationStatus),
    index('idx_pacta_allocations_product_tier').on(table.folioContractProductId),
    check('chk_pacta_contract_allocations_direction', sql`${table.contractDirection} in ('purchase', 'sale')`),
    check('chk_pacta_contract_allocations_mode', sql`${table.allocationMode} in ('single', 'cross_contract_split')`),
    check('chk_pacta_contract_allocations_ordered_box', sql`${table.allocatedOrderedBoxQty} > 0`),
    check(
      'chk_pacta_contract_allocations_pickup_box',
      sql`${table.allocatedPickupBoxQty} is null or ${table.allocatedPickupBoxQty} >= 0`,
    ),
    check(
      'chk_pacta_contract_allocations_received_box',
      sql`${table.allocatedReceivedBoxQty} is null or ${table.allocatedReceivedBoxQty} >= 0`,
    ),
    check(
      'chk_pacta_contract_allocations_variance',
      sql`${table.varianceDisposition} in ('keep_open', 'close_as_fulfilled')`,
    ),
    check(
      'chk_pacta_contract_allocations_status',
      sql`${table.allocationStatus} in ('confirmed', 'pending_confirm', 'cancelled')`,
    ),
    check('chk_pacta_contract_allocations_input_mode', sql`${table.inputMode} in ('quantity', 'ratio')`),
    check(
      'chk_pacta_contract_allocations_fulfillment_role',
      sql`${table.fulfillmentRole} in ('direct_fulfillment', 'inventory_cost_trace')`,
    ),
    check(
      'chk_pacta_contract_allocations_cost_source_mode',
      sql`${table.costSourceMode} in ('contract_tier', 'warehouse_pool_mwac')`,
    ),
    check(
      'chk_pacta_contract_allocations_fx_rate',
      sql`${table.explicitFxRate} is null or ${table.explicitFxRate} > 0`,
    ),
  ],
)

export const pactaDispatchDocuments = pactaSchema.table(
  'dispatch_documents',
  {
    id: text('id').primaryKey(),
    dispatchBatchId: text('dispatch_batch_id')
      .notNull()
      .references(() => pactaDispatchBatches.id, { onDelete: 'cascade' }),
    vehicleGroupId: text('vehicle_group_id').references(() => pactaVehicleGroups.id, { onDelete: 'set null' }),
    side: text('side').notNull(),
    documentRevision: integer('document_revision').notNull().default(1),
    exportId: text('export_id'),
    fileName: text('file_name').notNull(),
    sha256: text('sha256'),
    storageKey: text('storage_key'),
    snapshotJson: jsonb('snapshot_json').$type<Record<string, unknown>>().notNull().default({}),
    exportedByAuthUserId: text('exported_by_auth_user_id'),
    exportedAt: timestamp('exported_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_pacta_dispatch_documents_batch').on(table.dispatchBatchId, table.side, table.documentRevision),
    check('chk_pacta_dispatch_documents_side', sql`${table.side} in ('pickup', 'delivery')`),
  ],
)

export const pactaFulfillmentLineReceiptFiles = pactaSchema.table(
  'fulfillment_line_receipt_files',
  {
    id: text('id').primaryKey(),
    fulfillmentLineId: text('fulfillment_line_id')
      .notNull()
      .references(() => pactaFulfillmentLines.id, { onDelete: 'cascade' }),
    dispatchBatchId: text('dispatch_batch_id')
      .notNull()
      .references(() => pactaDispatchBatches.id, { onDelete: 'cascade' }),
    fileId: text('file_id')
      .notNull()
      .references(() => folioFiles.id, { onDelete: 'restrict' }),
    uploadedByAuthUserId: text('uploaded_by_auth_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_pacta_receipt_files_line_file').on(table.fulfillmentLineId, table.fileId),
    index('idx_pacta_receipt_files_line').on(table.fulfillmentLineId, table.createdAt),
    index('idx_pacta_receipt_files_batch').on(table.dispatchBatchId),
  ],
)

// Zero-amount cross-app invoice dropbox (Pacta -> Richer).
// Physically excludes any amount, tax, unit_price, or margin columns.
export const pactaInvoiceSubmissions = pactaSchema.table(
  'invoice_submissions',
  {
    id: text('id').primaryKey(),
    code: text('code').notNull().unique(),
    submissionKind: text('submission_kind').notNull(),
    folioFileId: text('folio_file_id')
      .notNull()
      .references(() => folioFiles.id, { onDelete: 'restrict' }),
    fileSha256: text('file_sha256').notNull(),
    customerGroupId: text('customer_group_id').references(() => folioRecords.id),
    counterpartyEntityId: text('counterparty_entity_id').references(() => folioRecords.id),
    status: text('status').notNull().default('pending_verification'),
    isActiveSubmission: boolean('is_active_submission').notNull().default(true),
    submitterNote: text('submitter_note').notNull().default(''),
    returnReasonCode: text('return_reason_code'),
    previewRecognition: jsonb('preview_recognition').$type<Record<string, unknown> | null>(),
    submittedByAuthUserId: text('submitted_by_auth_user_id').notNull(),
    submittedByDisplayName: text('submitted_by_display_name'),
    reviewedByAuthUserId: text('reviewed_by_auth_user_id'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('uq_pacta_invoice_submissions_active_sha256')
      .on(table.fileSha256)
      .where(sql`${table.isActiveSubmission}`),
    index('idx_pacta_invoice_submissions_submitter').on(table.submittedByAuthUserId, table.createdAt),
    index('idx_pacta_invoice_submissions_status').on(table.status, table.createdAt),
    check(
      'chk_pacta_invoice_submissions_kind',
      sql`${table.submissionKind} in ('sale_invoice', 'purchase_invoice', 'freight_invoice')`,
    ),
    check(
      'chk_pacta_invoice_submissions_status',
      sql`${table.status} in ('pending_verification', 'posted', 'returned', 'withdrawn')`,
    ),
    check(
      'chk_pacta_invoice_submissions_return_reason_code',
      sql`${table.returnReasonCode} is null or ${table.returnReasonCode} in ('wrong_invoice_file', 'unclear_scan', 'wrong_counterparty', 'wrong_order_link', 'duplicate_invoice', 'missing_attachment_pages', 'other_non_financial')`,
    ),
  ],
)

export const pactaInvoiceSubmissionLinks = pactaSchema.table(
  'invoice_submission_links',
  {
    id: text('id').primaryKey(),
    submissionId: text('submission_id')
      .notNull()
      .references(() => pactaInvoiceSubmissions.id, { onDelete: 'cascade' }),
    linkKind: text('link_kind').notNull(),
    targetId: text('target_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_pacta_invoice_submission_links_unique').on(table.submissionId, table.linkKind, table.targetId),
    index('idx_pacta_invoice_submission_links_target').on(table.linkKind, table.targetId),
    check(
      'chk_pacta_invoice_submission_links_kind',
      sql`${table.linkKind} in ('dispatch_batch', 'fulfillment_line', 'vehicle_group', 'folio_contract', 'other_cost_item')`,
    ),
  ],
)

// Zero-amount micro-status projection written transactionally by Richer and read by Pacta.
export const pactaOrderFinanceStatusProjections = pactaSchema.table(
  'order_finance_status_projections',
  {
    targetKind: text('target_kind').notNull(),
    targetId: text('target_id').notNull(),
    direction: text('direction').notNull(),
    reconciliationStatus: text('reconciliation_status').notNull().default('unreconciled'),
    invoiceStatus: text('invoice_status').notNull().default('uninvoiced'),
    settlementStatus: text('settlement_status').notNull().default('unsettled'),
    isLocked: boolean('is_locked').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.targetKind, table.targetId, table.direction] }),
    index('idx_pacta_finance_proj_target').on(table.targetKind, table.targetId),
    check(
      'chk_pacta_finance_proj_target_kind',
      sql`${table.targetKind} in ('fulfillment_line', 'vehicle_group', 'other_cost_item')`,
    ),
    check('chk_pacta_finance_proj_direction', sql`${table.direction} in ('receivable', 'payable')`),
    check(
      'chk_pacta_finance_proj_reconciliation',
      sql`${table.reconciliationStatus} in ('unreconciled', 'reconciling', 'reconciled')`,
    ),
    check(
      'chk_pacta_finance_proj_invoice',
      sql`${table.invoiceStatus} in ('uninvoiced', 'partially_invoiced', 'invoiced')`,
    ),
    check(
      'chk_pacta_finance_proj_settlement',
      sql`${table.settlementStatus} in ('unsettled', 'partially_settled', 'settled')`,
    ),
  ],
)
