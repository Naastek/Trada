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
  primaryKey,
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
  warehouseGroupId: text('warehouse_group_id'),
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

// Folio owns the shared identity and the fields listed in fieldBindings.  This
// app keeps only the local source identity and its activation state; it never
// derives a mapping from a display name.
export const folioSourceBindings = pgTable('folio_source_bindings', {
  id: text('id').primaryKey(),
  sourceTable: text('source_table').notNull(),
  sourceId: text('source_id').notNull(),
  folioRecordId: text('folio_record_id').notNull(),
  fieldBindings: jsonb('field_bindings').notNull(),
  recordVersions: jsonb('record_versions').notNull(),
  createdByAuthUserId: text('created_by_auth_user_id'),
  bindingFingerprint: text('binding_fingerprint'),
  status: text('status').notNull().default('pending'),
  ...timestamps,
}, (table) => [
  uniqueIndex('uq_folio_source_bindings_source').on(table.sourceTable, table.sourceId),
  uniqueIndex('uq_folio_source_bindings_folio').on(table.sourceTable, table.folioRecordId),
  index('idx_folio_source_bindings_active_source').on(table.status, table.sourceTable, table.sourceId),
  check('chk_folio_source_bindings_status', sql`${table.status} in ('pending', 'active')`),
])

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
    packageWeightKg: numeric('package_weight_kg'),
    totalQtyTon: numeric('total_qty_ton', { precision: 12, scale: 3 }).notNull(),
    totalBoxQty: integer('total_box_qty').notNull(),
    amplificationPct: numeric('amplification_pct', { precision: 6, scale: 2 }).notNull().default(sql`100`),
    amplificationRevision: integer('amplification_revision').notNull().default(0),
    source: text('source').notNull().default('manual'),
    status: text('status').notNull().default('active'),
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
    ...timestamps,
  },
  (table) => [unique().on(table.planId, table.warehouseId)],
)

export const planAnalysisMonthBaselines = pgTable(
  'plan_analysis_month_baselines',
  {
    month: date('month').notNull(),
    state: text('state').notNull(),
    sourceKey: text('source_key').notNull(),
    capturedBusinessDate: date('captured_business_date').notNull(),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
    frozenAt: timestamp('frozen_at', { withTimezone: true }),
    rowCount: integer('row_count').notNull(),
    rowsJson: jsonb('rows_json').notNull().default(sql`'[]'::jsonb`),
    ...timestamps,
  },
  (table) => [
    check('plan_analysis_month_baselines_state_check', sql`${table.state} in ('candidate', 'frozen')`),
    check('plan_analysis_month_baselines_month_start_check', sql`extract(day from ${table.month}) = 1`),
    check('plan_analysis_month_baselines_row_count_check', sql`${table.rowCount} >= 0`),
    primaryKey({ columns: [table.month, table.sourceKey], name: 'plan_analysis_month_baselines_pk' }),
    index('idx_plan_analysis_month_baselines_state_month').on(table.state, table.month),
  ],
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

/** Immutable Stoka-owned evidence of the common-data revision used by a saved
 * business fact.  It deliberately does not point back to mutable master rows. */
export const folioBusinessSnapshots = pgTable('folio_business_snapshots', {
  id: text('id').primaryKey(),
  sourceTable: text('source_table').notNull(),
  sourceRecordId: text('source_record_id').notNull(),
  references: jsonb('references').notNull(),
  fields: jsonb('fields').notNull(),
  capturedBy: text('captured_by').references(() => users.id),
  capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('uq_folio_business_snapshots_source').on(table.sourceTable, table.sourceRecordId),
  index('idx_folio_business_snapshots_source').on(table.sourceTable, table.sourceRecordId),
])

export const folioSourceAvailability = pgTable('folio_source_availability', {
  sourceTable: text('source_table').notNull(), sourceId: text('source_id').notNull(), availability: text('availability').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.sourceTable, table.sourceId] }), check('chk_folio_source_availability', sql`${table.availability} in ('available', 'archived')`)])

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
    outboundDate: date('outbound_date'),
    arrivalDate: date('arrival_date'),
    qtyTon: numeric('qty_ton', { precision: 12, scale: 3 }).notNull(),
    boxQty: integer('box_qty').notNull(),
    status: text('status').notNull().default('posted'),
    source: text('source').notNull().default('manual'),
    createdBy: text('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    cancelledBy: text('cancelled_by').references(() => users.id),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    remark: text('remark'),
  },
  (table) => [
    index('idx_actual_pickups_posted_product_wh_arrival').on(
      table.productId,
      table.warehouseId,
      table.arrivalDate,
    ).where(sql`${table.status} = 'posted'`),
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

// Append-only evidence captured before retired runtime models are removed.
// It deliberately has no business-table foreign keys and is excluded from
// application backup/restore so a restore can never erase or reactivate it.
export const retiredModelAudit = pgTable(
  'retired_model_audit',
  {
    retirementKey: text('retirement_key').notNull(),
    sourceTable: text('source_table').notNull(),
    sourceRecordId: text('source_record_id').notNull(),
    payload: jsonb('payload').notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('retired_model_audit_record_unique').on(
      table.retirementKey,
      table.sourceTable,
      table.sourceRecordId,
    ),
    index('idx_retired_model_audit_source').on(table.sourceTable, table.sourceRecordId),
  ],
)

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
    delayDays: integer('delay_days').notNull().default(0),
    sheetName: text('sheet_name').notNull(),
    rowNumber: integer('row_number').notNull(),
    columnName: text('column_name').notNull(),
  },
  (table) => [
    unique().on(table.snapshotId, table.productId, table.targetWarehouseId, table.scheduleYear, table.scheduleWeek),
    index('idx_shipment_schedule_lines_available').on(table.snapshotId, table.availableDate, table.productId, table.targetWarehouseId),
    check('chk_shipment_schedule_line_delay', sql`${table.delayDays} >= 0`),
    check('chk_shipment_schedule_line_quantity', sql`${table.quantityTon} > 0`),
    check('chk_shipment_schedule_line_week', sql`${table.scheduleWeek} between 1 and 53`),
    check('chk_shipment_schedule_line_year', sql`${table.scheduleYear} between 2000 and 2100`),
    check('chk_shipment_schedule_line_sunday', sql`extract(isodow from ${table.availableDate}) = 7`),
  ],
)

export const inventoryMatrixWarehouseOrders = pgTable(
  'inventory_matrix_warehouse_orders',
  {
    productId: text('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    warehouseId: text('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull(),
    updatedBy: text('updated_by').references(() => users.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: 'inventory_matrix_warehouse_orders_pk', columns: [table.productId, table.warehouseId] }),
    index('idx_inventory_matrix_warehouse_orders_product').on(table.productId, table.sortOrder, table.warehouseId),
    check('chk_inventory_matrix_warehouse_orders_sort', sql`${table.sortOrder} >= 0`),
  ],
)

/** The Sheets source reuses Stoka's application credentials, and stores them
 * directly when configured in the database. */
export const feishuInventorySettings = pgTable('feishu_inventory_settings', {
  id: text('id').primaryKey(),
  appId: text('app_id'),
  appSecret: text('app_secret'),
  sourceUrl: text('source_url').notNull(),
  sourceRules: jsonb('source_rules'),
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

export const folioIntakeSources = pgTable('folio_intake_sources', {
  sourceId: text('source_id').primaryKey(), sourceTable: text('source_table').notNull(), fields: jsonb('fields').notNull(),
  configuration: jsonb('configuration').notNull().default({}), missingFields: jsonb('missing_fields').notNull().default([]),
  businessReady: boolean('business_ready').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const planningProductSettings = pgTable(
  'planning_product_settings',
  {
    productId: text('product_id')
      .primaryKey()
      .references(() => products.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull(),
    updatedBy: text('updated_by').references(() => users.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_planning_product_settings_sort').on(table.sortOrder, table.productId),
    check('chk_planning_product_settings_sort', sql`${table.sortOrder} >= 0`),
  ],
)

export const planningCustomerSettings = pgTable(
  'planning_customer_settings',
  {
    customerId: text('customer_id')
      .primaryKey()
      .references(() => customers.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull(),
    updatedBy: text('updated_by').references(() => users.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_planning_customer_settings_sort').on(table.sortOrder, table.customerId),
    check('chk_planning_customer_settings_sort', sql`${table.sortOrder} >= 0`),
  ],
)
