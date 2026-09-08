import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  username: text('username').notNull().unique(),
  authUserId: text('auth_user_id').unique(),
  displayName: text('display_name').notNull(),
  role: text('role').notNull(),
  passwordHash: text('password_hash').notNull(),
  status: text('status').notNull().default('active'),
  ...timestamps,
})

export const products = pgTable('products', {
  id: text('id').primaryKey(),
  productCode: text('product_code').notNull().unique(),
  productName: text('product_name').notNull(),
  productFamily: text('product_family').notNull(),
  specification: text('specification').notNull().default('10kg/箱'),
  packageUnit: text('package_unit').notNull().default('箱'),
  packageQuantity: numeric('package_quantity', { precision: 12, scale: 3 }),
  measureUnit: text('measure_unit').notNull().default('kg'),
  specificationNotes: text('specification_notes').notNull().default(''),
  boxWeightKg: numeric('box_weight_kg', { precision: 12, scale: 3 }).notNull().default('10'),
  baseUnit: text('base_unit').notNull().default('ton'),
  boxConversionRate: numeric('box_conversion_rate', { precision: 12, scale: 3 }).notNull(),
  shelfLifeDays: integer('shelf_life_days'),
  minProductionQty: numeric('min_production_qty', { precision: 12, scale: 3 }),
  status: text('status').notNull().default('active'),
  ...timestamps,
})

export const productUnits = pgTable('product_units', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  ...timestamps,
}, (table) => [unique('product_units_kind_name_unique').on(table.kind, table.name)])

// Specifications without a known mass stay outside the operational product table.
// Lifecycle markers retain identity after promotion/deletion without ghost rows.
export const pendingProductSpecifications = pgTable('pending_product_specifications', {
  id: text('id').primaryKey(),
  productCode: text('product_code').notNull(),
  productName: text('product_name').notNull(),
  productFamily: text('product_family').notNull(),
  specification: text('specification').notNull(),
  specificationNotes: text('specification_notes').notNull().default(''),
  packageUnit: text('package_unit').notNull(),
  packageQuantity: numeric('package_quantity', { precision: 12, scale: 3 }).notNull(),
  measureUnit: text('measure_unit').notNull(),
  shelfLifeDays: integer('shelf_life_days'),
  minProductionQty: numeric('min_production_qty', { precision: 12, scale: 3 }),
  status: text('status').notNull().default('active'),
  lifecycle: text('lifecycle').notNull().default('pending'),
  promotedAt: timestamp('promoted_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [
  uniqueIndex('pending_product_specifications_active_code_unique').on(table.productCode).where(sql`${table.lifecycle} = 'pending'`),
  check('pending_product_specifications_lifecycle_check', sql`${table.lifecycle} in ('pending', 'promoted', 'deleted')`),
])

export const customers = pgTable('customers', {
  id: text('id').primaryKey(),
  customerCode: text('customer_code').notNull().unique(),
  customerName: text('customer_name').notNull(),
  ...timestamps,
})

export const userCustomerScopes = pgTable(
  'user_customer_scopes',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    ...timestamps,
  },
  (table) => [
    unique().on(table.userId, table.customerId),
    index('idx_user_customer_scopes_user').on(table.userId, table.customerId),
  ],
)

export const userPermissionOverrides = pgTable(
  'user_permission_overrides',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    permissionKey: text('permission_key').notNull(),
    effect: text('effect').notNull(),
    ...timestamps,
  },
  (table) => [
    unique().on(table.userId, table.permissionKey),
    index('idx_user_permission_overrides_user').on(table.userId, table.permissionKey),
    check('chk_user_permission_overrides_effect', sql`${table.effect} in ('allow', 'deny')`),
  ],
)

export const userPreferences = pgTable(
  'user_preferences',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    defaultCustomerId: text('default_customer_id').references(() => customers.id),
    defaultAllCustomers: boolean('default_all_customers').notNull().default(false),
    defaultCustomerSelectionConfigured: boolean('default_customer_selection_configured').notNull().default(false),
    defaultPlanModel: text('default_plan_model').notNull().default('iso_week_linear'),
    ...timestamps,
  },
  (table) => [index('idx_user_preferences_default_customer').on(table.defaultCustomerId)],
)

export const userDefaultManagedCustomers = pgTable(
  'user_default_managed_customers',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    unique().on(table.userId, table.customerId),
    index('idx_user_default_managed_customers_user').on(table.userId, table.customerId),
  ],
)

export const userResponsibleCustomers = pgTable(
  'user_responsible_customers',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps,
  },
  (table) => [
    unique().on(table.userId, table.customerId),
    index('idx_user_responsible_customers_user').on(table.userId, table.sortOrder),
  ],
)

export const productCustomerBindings = pgTable(
  'product_customer_bindings',
  {
    id: text('id').primaryKey(),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id),
    ...timestamps,
  },
  (table) => [unique().on(table.productId, table.customerId), unique().on(table.customerId, table.productId)],
)

export const productCustomerSubstitutions = pgTable(
  'product_customer_substitutions',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    productId: text('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    substituteProductId: text('substitute_product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    substitutionPriority: integer('substitution_priority').notNull().default(1),
    ...timestamps,
  },
  (table) => [
    unique().on(table.customerId, table.productId, table.substituteProductId),
    index('idx_customer_substitutions_customer_product').on(
      table.customerId,
      table.productId,
      table.substitutionPriority,
    ),
    index('idx_customer_substitutions_substitute').on(table.customerId, table.substituteProductId),
  ],
)

export const warehouses = pgTable('warehouses', {
  id: text('id').primaryKey(),
  warehouseCode: text('warehouse_code').notNull().unique(),
  warehouseName: text('warehouse_name').notNull(),
  portName: text('port_name').notNull(),
  region: text('region').notNull(),
  warehouseType: text('warehouse_type').notNull().default('星双耀港口大仓'),
  status: text('status').notNull().default('active'),
  ...timestamps,
})

export const customerPlans = pgTable(
  'customer_plans',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    planStartDate: date('plan_start_date').notNull(),
    planEndDate: date('plan_end_date').notNull(),
    totalQtyTon: numeric('total_qty_ton', { precision: 12, scale: 3 }).notNull(),
    totalBoxQty: integer('total_box_qty').notNull(),
    amplificationPct: numeric('amplification_pct', { precision: 6, scale: 2 }).notNull().default(sql`100`),
    amplificationRevision: integer('amplification_revision').notNull().default(0),
    planningBufferPct: numeric('planning_buffer_pct', { precision: 6, scale: 2 }).notNull().default('120'),
    totalBufferedQtyTon: numeric('total_buffered_qty_ton', { precision: 12, scale: 3 }).notNull(),
    totalBufferExtraQtyTon: numeric('total_buffer_extra_qty_ton', { precision: 12, scale: 3 }).notNull(),
    source: text('source').notNull().default('manual'),
    status: text('status').notNull().default('active'),
    feishuRecordId: text('feishu_record_id'),
    createdBy: text('created_by').references(() => users.id),
    ...timestamps,
  },
  (table) => [
    check('customer_plans_amplification_pct_check', sql`${table.amplificationPct} >= 100 and ${table.amplificationPct} <= 9999.99`),
    check('customer_plans_amplification_revision_check', sql`${table.amplificationRevision} >= 0`),
    index('idx_customer_plans_active_start_window').on(
      table.planStartDate,
      table.planEndDate,
      table.productId,
      table.customerId,
      table.id,
    ).where(sql`${table.status} = 'active'`),
    index('idx_customer_plans_feishu_record_id')
      .on(table.feishuRecordId)
      .where(sql`${table.feishuRecordId} is not null`),
  ],
)

export const customerPlanSplits = pgTable(
  'customer_plan_splits',
  {
    id: text('id').primaryKey(),
    planId: text('plan_id')
      .notNull()
      .references(() => customerPlans.id),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id),
    warehouseId: text('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    splitQtyTon: numeric('split_qty_ton', { precision: 12, scale: 3 }).notNull(),
    splitBoxQty: integer('split_box_qty').notNull(),
    bufferedQtyTon: numeric('buffered_qty_ton', { precision: 12, scale: 3 }).notNull(),
    bufferedBoxQty: integer('buffered_box_qty').notNull(),
    bufferExtraQtyTon: numeric('buffer_extra_qty_ton', { precision: 12, scale: 3 }).notNull(),
    ...timestamps,
  },
  (table) => [unique().on(table.planId, table.warehouseId)],
)

export const customerPlanSplitTemplates = pgTable('customer_plan_split_templates', {
  id: text('id').primaryKey(),
  customerId: text('customer_id')
    .notNull()
    .references(() => customers.id),
  templateName: text('template_name').notNull(),
  seasonLabel: text('season_label'),
  status: text('status').notNull().default('active'),
  createdBy: text('created_by').references(() => users.id),
  ...timestamps,
})

export const customerPlanSplitTemplateLines = pgTable(
  'customer_plan_split_template_lines',
  {
    id: text('id').primaryKey(),
    templateId: text('template_id')
      .notNull()
      .references(() => customerPlanSplitTemplates.id),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id),
    warehouseId: text('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    splitRatioPct: numeric('split_ratio_pct', { precision: 6, scale: 2 }).notNull(),
    ...timestamps,
  },
  (table) => [unique().on(table.templateId, table.warehouseId)],
)

export const actualPickups = pgTable(
  'actual_pickups',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id),
    warehouseId: text('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    outboundDate: date('outbound_date').notNull(),
    qtyTon: numeric('qty_ton', { precision: 12, scale: 3 }).notNull(),
    boxQty: integer('box_qty').notNull(),
    status: text('status').notNull().default('posted'),
    source: text('source').notNull().default('manual'),
    feishuRecordId: text('feishu_record_id'),
    createdBy: text('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    cancelledBy: text('cancelled_by').references(() => users.id),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    remark: text('remark'),
  },
  (table) => [
    index('idx_actual_pickups_posted_product_wh_date').on(
      table.productId,
      table.warehouseId,
      table.outboundDate,
    ).where(sql`${table.status} = 'posted'`),
    index('idx_actual_pickups_feishu_record_id')
      .on(table.feishuRecordId)
      .where(sql`${table.feishuRecordId} is not null`),
  ],
)

export const feishuBitableSettings = pgTable('feishu_bitable_settings', {
  id: text('id').primaryKey(),
  appId: text('app_id'),
  appSecret: text('app_secret'),
  bitableAppToken: text('bitable_app_token'),
  planTableId: text('plan_table_id'),
  orderTableId: text('order_table_id'),
  fieldMappingJson: jsonb('field_mapping_json').notNull().default({}),
  lastProbeAt: timestamp('last_probe_at', { withTimezone: true }),
  lastProbeStatus: text('last_probe_status'),
  lastProbeError: text('last_probe_error'),
  lastProbeTablesJson: jsonb('last_probe_tables_json'),
  lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
  lastSyncStatus: text('last_sync_status'),
  lastSyncError: text('last_sync_error'),
  lastSyncSummaryJson: jsonb('last_sync_summary_json'),
  updatedBy: text('updated_by').references(() => users.id),
  ...timestamps,
})

export const feishuBitableSyncRuns = pgTable(
  'feishu_bitable_sync_runs',
  {
    id: text('id').primaryKey(),
    triggeredBy: text('triggered_by').references(() => users.id),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    status: text('status').notNull(),
    summaryJson: jsonb('summary_json'),
    errorMessage: text('error_message'),
  },
  (table) => [
    index('idx_feishu_bitable_sync_runs_started_at').on(table.startedAt),
  ],
)

export const businessCalendarDays = pgTable('business_calendar_days', {
  date: date('date').primaryKey(),
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  ...timestamps,
})

export const parameters = pgTable('parameters', {
  key: text('key').primaryKey(),
  valueJson: jsonb('value_json').notNull(),
  label: text('label').notNull(),
  category: text('category').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const inventories = pgTable(
  'inventories',
  {
    id: text('id').primaryKey(),
    warehouseId: text('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    onHandQtyTon: numeric('on_hand_qty_ton', { precision: 12, scale: 3 }).notNull().default('0'),
    availableQtyTon: numeric('available_qty_ton', { precision: 12, scale: 3 }).notNull().default('0'),
    allocatedQtyTon: numeric('allocated_qty_ton', { precision: 12, scale: 3 }).notNull().default('0'),
    frozenQtyTon: numeric('frozen_qty_ton', { precision: 12, scale: 3 }).notNull().default('0'),
    safetyStockQtyTon: numeric('safety_stock_qty_ton', { precision: 12, scale: 3 }).notNull().default('0'),
    expiryDate: date('expiry_date'),
    balanceDate: date('balance_date'),
    updateSource: text('update_source').notNull().default('manual'),
    sourceSnapshotId: text('source_snapshot_id'),
    updateTime: timestamp('update_time', { withTimezone: true }).notNull().defaultNow(),
    status: text('status').notNull().default('normal'),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('idx_inventories_current_wh_product_unique').on(table.warehouseId, table.productId)
      .where(sql`${table.status} = 'normal'`),
    index('idx_inventories_normal_product_wh').on(table.productId, table.warehouseId)
      .where(sql`${table.status} = 'normal'`),
  ],
)

export const inventorySnapshots = pgTable(
  'inventory_snapshots',
  {
    id: text('id').primaryKey(),
    warehouseId: text('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    onHandQtyTon: numeric('on_hand_qty_ton', { precision: 12, scale: 3 }).notNull(),
    allocatedQtyTon: numeric('allocated_qty_ton', { precision: 12, scale: 3 }).notNull(),
    frozenQtyTon: numeric('frozen_qty_ton', { precision: 12, scale: 3 }).notNull(),
    safetyStockQtyTon: numeric('safety_stock_qty_ton', { precision: 12, scale: 3 }).notNull(),
    balanceDate: date('balance_date'),
    snapshotAt: timestamp('snapshot_at', { withTimezone: true }).notNull().defaultNow(),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    source: text('source').notNull(),
    sourceSnapshotId: text('source_snapshot_id'),
    operatorId: text('operator_id').references(() => users.id),
    reason: text('reason'),
  },
  (table) => [unique().on(table.warehouseId, table.productId, table.snapshotAt)],
)

export const inventoryImportTemplates = pgTable(
  'inventory_import_templates',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull().unique(),
    isDefault: boolean('is_default').notNull().default(false),
    totalRowPolicy: text('total_row_policy').notNull(),
    sheetProductMappings: jsonb('sheet_product_mappings').notNull(),
    warehouseColumn: text('warehouse_column').notNull(),
    quantityColumn: text('quantity_column').notNull(),
    dataStartRow: integer('data_start_row').notNull(),
    quantityUnit: text('quantity_unit').notNull(),
    warehouseMappings: jsonb('warehouse_mappings').notNull(),
    ignoredSheetNames: jsonb('ignored_sheet_names').notNull().default(sql`'[]'::jsonb`),
    createdBy: text('created_by').references(() => users.id),
    ...timestamps,
  },
  (table) => [
    uniqueIndex('idx_inventory_import_templates_one_default').on(table.isDefault)
      .where(sql`${table.isDefault} = true`),
    check('chk_inventory_import_templates_total_row_policy', sql`${table.totalRowPolicy} in ('ignore', 'include')`),
    check('chk_inventory_import_templates_quantity_unit', sql`${table.quantityUnit} in ('ton', 'kilogram')`),
    check('chk_inventory_import_templates_data_start_row', sql`${table.dataStartRow} >= 1`),
  ],
)

export const inventoryImportPreviews = pgTable(
  'inventory_import_previews',
  {
    tokenHash: text('token_hash').primaryKey(),
    actorId: text('actor_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    fileSha256: text('file_sha256').notNull(),
    templateId: text('template_id')
      .notNull()
      .references(() => inventoryImportTemplates.id, { onDelete: 'cascade' }),
    templateRuleDigest: text('template_rule_digest').notNull(),
    balanceDate: date('balance_date').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_inventory_import_previews_expires_at').on(table.expiresAt),
  ],
)

/** Immutable weekly-arrival workbook snapshots. Only one snapshot can supply the
 * forecast at a time; earlier snapshots remain auditable history. */
export const shipmentScheduleSnapshots = pgTable(
  'shipment_schedule_snapshots',
  {
    id: text('id').primaryKey(),
    snapshotDate: date('snapshot_date').notNull(),
    scheduleYear: integer('schedule_year').notNull(),
    // A snapshot preserves the template evidence even after an administrator
    // deletes that editable inventory-template definition.
    templateId: text('template_id').notNull(),
    templateName: text('template_name').notNull(),
    templateRules: jsonb('template_rules').notNull(),
    fileSha256: text('file_sha256').notNull(),
    sheetSources: jsonb('sheet_sources').notNull().default([]),
    sourceDocument: jsonb('source_document'),
    isCurrent: boolean('is_current').notNull().default(false),
    confirmedBy: text('confirmed_by').references(() => users.id),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uniq_shipment_schedule_current_snapshot').on(table.isCurrent).where(sql`${table.isCurrent}`),
    index('idx_shipment_schedule_snapshots_date').on(table.snapshotDate.desc(), table.confirmedAt.desc()),
    check('chk_shipment_schedule_snapshot_year', sql`${table.scheduleYear} between 2000 and 2100`),
  ],
)

export const shipmentScheduleLines = pgTable(
  'shipment_schedule_lines',
  {
    id: text('id').primaryKey(),
    snapshotId: text('snapshot_id')
      .notNull()
      .references(() => shipmentScheduleSnapshots.id),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    targetWarehouseId: text('target_warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    quantityTon: numeric('quantity_ton', { precision: 12, scale: 3 }).notNull(),
    scheduleYear: integer('schedule_year').notNull(),
    scheduleWeek: integer('schedule_week').notNull(),
    availableDate: date('available_date').notNull(),
    sheetName: text('sheet_name').notNull(),
    rowNumber: integer('row_number').notNull(),
    columnName: text('column_name').notNull(),
  },
  (table) => [
    unique().on(table.snapshotId, table.productId, table.targetWarehouseId, table.scheduleYear, table.scheduleWeek),
    index('idx_shipment_schedule_lines_available').on(table.snapshotId, table.availableDate, table.productId, table.targetWarehouseId),
    check('chk_shipment_schedule_line_quantity', sql`${table.quantityTon} > 0`),
    check('chk_shipment_schedule_line_week', sql`${table.scheduleWeek} between 1 and 53`),
    check('chk_shipment_schedule_line_year', sql`${table.scheduleYear} between 2000 and 2100`),
    check('chk_shipment_schedule_line_sunday', sql`extract(isodow from ${table.availableDate}) = 7`),
  ],
)

/** One-use preview receipts bind a confirmation to the exact workbook, template,
 * requested date/year and the snapshot that was current during preflight. */
export const shipmentSchedulePreviews = pgTable(
  'shipment_schedule_previews',
  {
    tokenHash: text('token_hash').primaryKey(),
    actorId: text('actor_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    fileSha256: text('file_sha256').notNull(),
    templateId: text('template_id')
      .notNull()
      .references(() => inventoryImportTemplates.id, { onDelete: 'cascade' }),
    templateRuleDigest: text('template_rule_digest').notNull(),
    snapshotDate: date('snapshot_date').notNull(),
    scheduleYear: integer('schedule_year').notNull(),
    currentSnapshotId: text('current_snapshot_id').references(() => shipmentScheduleSnapshots.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_shipment_schedule_previews_expires_at').on(table.expiresAt)],
)

/** The Sheets source reuses Stoka's application credentials, but never its
 * Bitable document/mapping or automatic plan/order synchronization state. */
export const feishuInventorySettings = pgTable('feishu_inventory_settings', {
  id: text('id').primaryKey(),
  sourceUrl: text('source_url').notNull(),
  sourceRules: jsonb('source_rules'),
  templateId: text('template_id').references(() => inventoryImportTemplates.id, { onDelete: 'set null' }),
  revision: text('revision').notNull(),
  documentTitle: text('document_title'),
  lastReadAt: timestamp('last_read_at', { withTimezone: true }),
  lastReadStatus: text('last_read_status'),
  lastReadError: text('last_read_error'),
  lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
  lastSyncStatus: text('last_sync_status'),
  lastSyncError: text('last_sync_error'),
  lastSnapshotId: text('last_snapshot_id'),
  updatedBy: text('updated_by').references(() => users.id),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const feishuInventoryPreviews = pgTable('feishu_inventory_previews', {
  tokenHash: text('token_hash').primaryKey(),
  actorId: text('actor_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  settingsRevision: text('settings_revision').notNull(),
  credentialsDigest: text('credentials_digest').notNull(),
  sourceSha256: text('source_sha256').notNull(),
  sourceRevision: integer('source_revision').notNull(),
  templateId: text('template_id').notNull().references(() => inventoryImportTemplates.id, { onDelete: 'cascade' }),
  templateRuleDigest: text('template_rule_digest').notNull(),
  currentSnapshotId: text('current_snapshot_id').references(() => shipmentScheduleSnapshots.id),
  inventoryDigest: text('inventory_digest').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('idx_feishu_inventory_previews_expires_at').on(table.expiresAt)])

export const feishuInventorySourcePreviews = pgTable('feishu_inventory_source_previews', {
  tokenHash: text('token_hash').primaryKey(),
  actorId: text('actor_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  settingsRevision: text('settings_revision').notNull(),
  credentialsDigest: text('credentials_digest').notNull(),
  sourceSha256: text('source_sha256').notNull(),
  sourceRevision: integer('source_revision').notNull(),
  sourceRulesDigest: text('source_rules_digest').notNull(),
  currentSnapshotId: text('current_snapshot_id').references(() => shipmentScheduleSnapshots.id),
  inventoryDigest: text('inventory_digest').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('idx_feishu_inventory_source_previews_expires_at').on(table.expiresAt)])

export const shipments = pgTable(
  'shipments',
  {
    id: text('id').primaryKey(),
    shipmentCode: text('shipment_code').notNull().unique(),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    quantityTon: numeric('quantity_ton', { precision: 12, scale: 3 }).notNull(),
    origin: text('origin'),
    destinationPort: text('destination_port').notNull(),
    targetWarehouseId: text('target_warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    plannedProductionDate: date('planned_production_date'),
    productionFinishDate: date('production_finish_date'),
    etd: date('etd'),
    atd: date('atd'),
    eta: date('eta'),
    ata: date('ata'),
    arrivalDelayDays: integer('arrival_delay_days').notNull().default(0),
    customsDays: integer('customs_days').notNull().default(7),
    customsInspectionDays: integer('customs_inspection_days').notNull().default(0),
    ciqDays: integer('ciq_days').notNull().default(0),
    portToWarehouseDays: integer('port_to_warehouse_days').notNull().default(3),
    expectedArrivalDate: date('expected_arrival_date'),
    expectedCustomsCompleteDate: date('expected_customs_complete_date'),
    expectedCustomsInspectionCompleteDate: date('expected_customs_inspection_complete_date'),
    expectedCiqCertificationDate: date('expected_ciq_certification_date'),
    expectedWarehouseDate: date('expected_warehouse_date'),
    expectedAvailableDate: date('expected_available_date').notNull(),
    inventoryReminderNotifiedAt: timestamp('inventory_reminder_notified_at', { withTimezone: true }),
    inventoryReminderNotifiedBy: text('inventory_reminder_notified_by').references(() => users.id),
    inventoryEnteredAt: timestamp('inventory_entered_at', { withTimezone: true }),
    inventoryEnteredBy: text('inventory_entered_by').references(() => users.id),
    inventoryEntrySnapshotId: text('inventory_entry_snapshot_id').references(() => inventorySnapshots.id),
    status: text('status').notNull().default('planned'),
    remark: text('remark'),
    bookingNo: text('booking_no'),
    vesselName: text('vessel_name'),
    importSourceKey: text('import_source_key'),
    importSourceRowKey: text('import_source_row_key'),
    importSourceMetadata: jsonb('import_source_metadata'),
    ...timestamps,
  },
  (table) => [
    index('idx_shipments_active_available_date_product_wh').on(
      sql`(coalesce(${table.expectedWarehouseDate}, ${table.expectedAvailableDate}))`,
      table.productId,
      table.targetWarehouseId,
    ).where(sql`${table.status} not in ('cancelled', 'deleted')`),
    index('idx_shipments_unentered_expected_wh_product').on(
      table.targetWarehouseId,
      table.productId,
      table.expectedWarehouseDate,
      table.expectedAvailableDate,
      table.id,
    ).where(sql`${table.status} not in ('cancelled', 'deleted') and ${table.inventoryEnteredAt} is null`),
    index('idx_shipments_import_source_row').on(table.importSourceKey, table.importSourceRowKey)
      .where(sql`${table.importSourceKey} is not null and ${table.importSourceRowKey} is not null`),
  ],
)

/** Supplier-workbook aliases are intentionally Stoka-local: they resolve external
 * product and port labels into the current Stoka master data without leaking the
 * supplier's vocabulary into the shared platform. */
export const shipmentImportMappingRevisions = pgTable('shipment_import_mapping_revisions', {
  sourceKey: text('source_key').primaryKey(),
  revision: integer('revision').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const shipmentImportMappings = pgTable(
  'shipment_import_mappings',
  {
    id: text('id').primaryKey(),
    sourceKey: text('source_key').notNull(),
    kind: text('kind').notNull(),
    sourceValue: text('source_value').notNull(),
    normalizedValue: text('normalized_value').notNull(),
    resolution: text('resolution').notNull(),
    targetId: text('target_id'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: text('updated_by').references(() => users.id),
  },
  (table) => [
    unique().on(table.sourceKey, table.kind, table.normalizedValue),
    index('idx_shipment_import_mappings_source').on(table.sourceKey, table.kind, table.normalizedValue),
    check('chk_shipment_import_mapping_kind', sql`${table.kind} in ('product', 'port')`),
    check('chk_shipment_import_mapping_resolution', sql`${table.resolution} in ('mapped', 'ignored')`),
  ],
)

export const calculationRuns = pgTable(
  'calculation_runs',
  {
    id: text('id').primaryKey(),
    triggeredBy: text('triggered_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    pinned: boolean('pinned').notNull().default(false),
    summaryJson: jsonb('summary_json').notNull().default({}),
  },
  (table) => [index('idx_calculation_runs_created_at_desc').on(table.createdAt.desc(), table.id.desc())],
)

export const allocations = pgTable(
  'allocations',
  {
    id: text('id').primaryKey(),
    calculationRunId: text('calculation_run_id')
      .notNull()
      .references(() => calculationRuns.id),
    planModel: text('plan_model').notNull().default('iso_week_linear'),
    demandId: text('demand_id')
      .notNull(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    sourceType: text('source_type').notNull(),
    sourceId: text('source_id').notNull(),
    sourceWarehouseId: text('source_warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    requiredDate: date('required_date').notNull(),
    availableDate: date('available_date').notNull(),
    allocatedQtyTon: numeric('allocated_qty_ton', { precision: 12, scale: 3 }).notNull(),
    shortageQtyTon: numeric('shortage_qty_ton', { precision: 12, scale: 3 }).notNull().default('0'),
    status: text('status').notNull().default('suggested'),
    adjustedBy: text('adjusted_by').references(() => users.id),
    adjustmentReason: text('adjustment_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
)

export const shortages = pgTable(
  'shortages',
  {
    id: text('id').primaryKey(),
    calculationRunId: text('calculation_run_id')
      .notNull()
      .references(() => calculationRuns.id),
    planModel: text('plan_model').notNull().default('iso_week_linear'),
    demandId: text('demand_id')
      .notNull(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id),
    warehouseId: text('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    demandDate: date('demand_date').notNull(),
    requiredQtyTon: numeric('required_qty_ton', { precision: 12, scale: 3 }).notNull(),
    allocatedQtyTon: numeric('allocated_qty_ton', { precision: 12, scale: 3 }).notNull(),
    shortageQtyTon: numeric('shortage_qty_ton', { precision: 12, scale: 3 }).notNull(),
    affectedWarehouseId: text('affected_warehouse_id').references(() => warehouses.id),
    reason: text('reason').notNull(),
    riskLevel: text('risk_level').notNull(),
    suggestedAction: text('suggested_action').notNull(),
    owner: text('owner'),
    status: text('status').notNull().default('open'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
)

export const alerts = pgTable(
  'alerts',
  {
    id: text('id').primaryKey(),
    calculationRunId: text('calculation_run_id').references(() => calculationRuns.id),
    planModel: text('plan_model').notNull().default('iso_week_linear'),
    alertType: text('alert_type').notNull(),
    riskLevel: text('risk_level').notNull(),
    customerId: text('customer_id').references(() => customers.id),
    warehouseId: text('warehouse_id').references(() => warehouses.id),
    productId: text('product_id').references(() => products.id),
    affectedQtyTon: numeric('affected_qty_ton', { precision: 12, scale: 3 }),
    affectedDate: date('affected_date'),
    reason: text('reason').notNull(),
    suggestedAction: text('suggested_action').notNull(),
    owner: text('owner'),
    status: text('status').notNull().default('open'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
)

export const warehouseReplenishmentRequirements = pgTable(
  'warehouse_replenishment_requirements',
  {
    id: text('id').primaryKey(),
    calculationRunId: text('calculation_run_id').references(() => calculationRuns.id),
    planModel: text('plan_model').notNull().default('iso_week_linear'),
    demandId: text('demand_id'),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id),
    warehouseId: text('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    periodStart: date('period_start').notNull(),
    periodEnd: date('period_end').notNull(),
    requiredQtyTon: numeric('required_qty_ton', { precision: 12, scale: 3 }).notNull(),
    reservedQtyTon: numeric('reserved_qty_ton', { precision: 12, scale: 3 }).notNull().default('0'),
    shortageQtyTon: numeric('shortage_qty_ton', { precision: 12, scale: 3 }).notNull().default('0'),
    source: text('source').notNull().default('auto'),
    status: text('status').notNull().default('open'),
    ...timestamps,
  },
  (table) => [unique().on(table.planModel, table.customerId, table.warehouseId, table.productId, table.periodStart)],
)

export const coveragePeriodCells = pgTable(
  'coverage_period_cells',
  {
    id: text('id').primaryKey(),
    calculationRunId: text('calculation_run_id')
      .notNull()
      .references(() => calculationRuns.id, { onDelete: 'cascade' }),
    planModel: text('plan_model').notNull().default('iso_week_linear'),
    periodKey: text('period_key').notNull(),
    periodLabel: text('period_label').notNull(),
    periodStart: date('period_start').notNull(),
    periodEnd: date('period_end').notNull(),
    lens: text('lens').notNull(),
    rowKey: text('row_key').notNull(),
    rowLabelPrimary: text('row_label_primary').notNull(),
    rowLabelSecondary: text('row_label_secondary').notNull().default(''),
    customerId: text('customer_id').references(() => customers.id),
    warehouseId: text('warehouse_id').references(() => warehouses.id),
    productId: text('product_id').references(() => products.id),
    requiredQtyTon: numeric('required_qty_ton', { precision: 12, scale: 3 }).notNull().default('0'),
    allocatedQtyTon: numeric('allocated_qty_ton', { precision: 12, scale: 3 }).notNull().default('0'),
    shortageQtyTon: numeric('shortage_qty_ton', { precision: 12, scale: 3 }).notNull().default('0'),
    coveragePercent: numeric('coverage_percent', { precision: 8, scale: 1 }).notNull().default('0'),
    openAlertCount: integer('open_alert_count').notNull().default(0),
    totalAlertCount: integer('total_alert_count').notNull().default(0),
    status: text('status').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique().on(table.calculationRunId, table.planModel, table.periodKey, table.lens, table.rowKey)],
)

export const operationLogs = pgTable('operation_logs', {
  id: text('id').primaryKey(),
  userId: text('user_id').references(() => users.id),
  actionType: text('action_type').notNull(),
  objectType: text('object_type').notNull(),
  objectId: text('object_id').notNull(),
  oldValue: jsonb('old_value'),
  newValue: jsonb('new_value'),
  reason: text('reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const backupFiles = pgTable('backup_files', {
  id: text('id').primaryKey(),
  fileName: text('file_name').notNull(),
  filePath: text('file_path').notNull(),
  fileSizeBytes: bigint('file_size_bytes', { mode: 'number' }).notNull().default(0),
  checksum: text('checksum'),
  backupType: text('backup_type').notNull(),
  status: text('status').notNull(),
  createdBy: text('created_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  message: text('message'),
})

export const restoreJobs = pgTable('restore_jobs', {
  id: text('id').primaryKey(),
  backupFileId: text('backup_file_id')
    .notNull()
    .references(() => backupFiles.id),
  status: text('status').notNull(),
  requestedBy: text('requested_by').references(() => users.id),
  preRestoreBackupFileId: text('pre_restore_backup_file_id').references(() => backupFiles.id),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  message: text('message'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const platformSessionReauthBlocks = pgTable(
  'platform_session_reauth_blocks',
  {
    sessionFingerprint: text('session_fingerprint').primaryKey(),
    platformAccountId: text('platform_account_id').notNull(),
    stokaUserId: text('stoka_user_id')
      .notNull()
      .references(() => users.id),
    restoreJobId: text('restore_job_id')
      .notNull()
      .references(() => restoreJobs.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_platform_session_reauth_blocks_account')
      .on(table.platformAccountId, table.createdAt),
    index('idx_platform_session_reauth_blocks_user')
      .on(table.stokaUserId, table.createdAt),
  ],
)

// Explicitly published display settings; historical plan fields are preserved.
export const planAmplificationPublications = pgTable('plan_amplification_publications', {
  id: integer('id').primaryKey(),
  version: integer('version').notNull(),
  revision: text('revision').notNull(),
  publishedBy: text('published_by').notNull(),
  publisherName: text('publisher_name').notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  sourceKey: text('source_key').notNull().default(''),
  settingsJson: jsonb('settings_json').notNull().default(sql`'{}'::jsonb`),
}, (table) => [check('plan_amplification_publications_singleton', sql`${table.id} = 1`), check('plan_amplification_publications_version', sql`${table.version} >= 0`)])

export const planAmplificationReceipts = pgTable('plan_amplification_receipts', {
  userId: text('user_id').primaryKey().references(() => users.id),
  seenRevision: text('seen_revision').notNull(),
  seenAt: timestamp('seen_at', { withTimezone: true }).notNull().defaultNow(),
})
