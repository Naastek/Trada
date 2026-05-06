import {
  bigint,
  boolean,
  date,
  foreignKey,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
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
  boxWeightKg: numeric('box_weight_kg', { precision: 12, scale: 3 }).notNull().default('10'),
  baseUnit: text('base_unit').notNull().default('ton'),
  boxConversionRate: numeric('box_conversion_rate', { precision: 12, scale: 3 }).notNull(),
  isSubstitutable: boolean('is_substitutable').notNull().default(false),
  shelfLifeDays: integer('shelf_life_days'),
  minProductionQty: numeric('min_production_qty', { precision: 12, scale: 3 }),
  status: text('status').notNull().default('active'),
  ...timestamps,
})

export const customers = pgTable('customers', {
  id: text('id').primaryKey(),
  customerCode: text('customer_code').notNull().unique(),
  customerName: text('customer_name').notNull(),
  demandMode: text('demand_mode').notNull().default('estimated_precise'),
  defaultForecastMethod: text('default_forecast_method'),
  ...timestamps,
})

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

export const customerDcs = pgTable(
  'customer_dcs',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id),
    dcCode: text('dc_code').notNull(),
    dcName: text('dc_name').notNull(),
    region: text('region').notNull(),
    safetyStockRatio: numeric('safety_stock_ratio', { precision: 5, scale: 2 }).notNull().default('0'),
    demandSplitRatio: numeric('demand_split_ratio', { precision: 5, scale: 2 }).notNull().default('0'),
    status: text('status').notNull().default('active'),
    ...timestamps,
  },
  (table) => [unique().on(table.customerId, table.dcCode), unique().on(table.customerId, table.id)],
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

export const customerDcWarehouseRoutes = pgTable(
  'customer_dc_warehouse_routes',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id),
    dcId: text('dc_id')
      .notNull()
      .references(() => customerDcs.id),
    warehouseId: text('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    routeRole: text('route_role').notNull(),
    priority: integer('priority').notNull().default(1),
    transportDays: integer('transport_days').notNull().default(0),
    status: text('status').notNull().default('active'),
    ...timestamps,
  },
  (table) => [
    unique().on(table.customerId, table.dcId, table.warehouseId),
    foreignKey({
      columns: [table.customerId, table.dcId],
      foreignColumns: [customerDcs.customerId, customerDcs.id],
    }),
  ],
)

export const customerPlans = pgTable('customer_plans', {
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
  planningBufferPct: numeric('planning_buffer_pct', { precision: 6, scale: 2 }).notNull().default('120'),
  totalBufferedQtyTon: numeric('total_buffered_qty_ton', { precision: 12, scale: 3 }).notNull(),
  totalBufferExtraQtyTon: numeric('total_buffer_extra_qty_ton', { precision: 12, scale: 3 }).notNull(),
  source: text('source').notNull().default('manual'),
  status: text('status').notNull().default('active'),
  createdBy: text('created_by').references(() => users.id),
  ...timestamps,
})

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
    dcId: text('dc_id')
      .notNull()
      .references(() => customerDcs.id),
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
  (table) => [
    unique().on(table.planId, table.dcId),
    foreignKey({
      columns: [table.customerId, table.dcId],
      foreignColumns: [customerDcs.customerId, customerDcs.id],
    }),
  ],
)

export const actualPickups = pgTable(
  'actual_pickups',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id),
    dcId: text('dc_id')
      .notNull()
      .references(() => customerDcs.id),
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
    createdBy: text('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    cancelledBy: text('cancelled_by').references(() => users.id),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    remark: text('remark'),
  },
  (table) => [
    foreignKey({
      columns: [table.customerId, table.dcId],
      foreignColumns: [customerDcs.customerId, customerDcs.id],
    }),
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

export const demandPlans = pgTable('demand_plans', {
  id: text('id').primaryKey(),
  customerId: text('customer_id')
    .notNull()
    .references(() => customers.id),
  dcId: text('dc_id')
    .notNull()
    .references(() => customerDcs.id),
  productId: text('product_id')
    .notNull()
    .references(() => products.id),
  demandType: text('demand_type').notNull(),
  demandTier: text('demand_tier').notNull().default('detailed_nearterm'),
  granularity: text('granularity').notNull().default('day'),
  supersedesDemandId: text('supersedes_demand_id'),
  demandDate: date('demand_date').notNull(),
  demandStartDate: date('demand_start_date').notNull(),
  demandEndDate: date('demand_end_date').notNull(),
  demandPeriod: text('demand_period').notNull().default('day'),
  quantityTon: numeric('quantity_ton', { precision: 12, scale: 3 }).notNull(),
  confidenceLevel: numeric('confidence_level', { precision: 5, scale: 2 }),
  source: text('source').notNull().default('manual'),
  version: text('version').notNull().default('v1'),
  status: text('status').notNull().default('confirmed'),
  reason: text('reason'),
  createdBy: text('created_by').references(() => users.id),
  ...timestamps,
}, (table) => [
  foreignKey({
    columns: [table.customerId, table.dcId],
    foreignColumns: [customerDcs.customerId, customerDcs.id],
  }),
])

export const historicalSales = pgTable('historical_sales', {
  id: text('id').primaryKey(),
  customerId: text('customer_id')
    .notNull()
    .references(() => customers.id),
  dcId: text('dc_id')
    .notNull()
    .references(() => customerDcs.id),
  productId: text('product_id')
    .notNull()
    .references(() => products.id),
  periodStart: date('period_start').notNull(),
  periodEnd: date('period_end').notNull(),
  quantityTon: numeric('quantity_ton', { precision: 12, scale: 3 }).notNull(),
  sourceYear: integer('source_year').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const inventories = pgTable('inventories', {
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
  updateSource: text('update_source').notNull().default('manual'),
  updateTime: timestamp('update_time', { withTimezone: true }).notNull().defaultNow(),
  status: text('status').notNull().default('normal'),
  ...timestamps,
})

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
    snapshotAt: timestamp('snapshot_at', { withTimezone: true }).notNull().defaultNow(),
    source: text('source').notNull(),
  },
  (table) => [unique().on(table.warehouseId, table.productId, table.snapshotAt)],
)

export const shipments = pgTable('shipments', {
  id: text('id').primaryKey(),
  shipmentCode: text('shipment_code').notNull().unique(),
  vesselCode: text('vessel_code').notNull().default('未设置'),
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
  productionDays: integer('production_days').notNull().default(15),
  oceanDays: integer('ocean_days').notNull().default(30),
  customsDays: integer('customs_days').notNull().default(7),
  inspectionDelayDays: integer('inspection_delay_days').notNull().default(0),
  ciqDays: integer('ciq_days').notNull().default(0),
  portToWarehouseDays: integer('port_to_warehouse_days').notNull().default(3),
  expectedArrivalDate: date('expected_arrival_date'),
  expectedCustomsCompleteDate: date('expected_customs_complete_date'),
  expectedCiqCertificationDate: date('expected_ciq_certification_date'),
  expectedWarehouseDate: date('expected_warehouse_date'),
  expectedAvailableDate: date('expected_available_date').notNull(),
  status: text('status').notNull().default('planned'),
  remark: text('remark'),
  ...timestamps,
})

export const calculationRuns = pgTable('calculation_runs', {
  id: text('id').primaryKey(),
  triggeredBy: text('triggered_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const allocations = pgTable('allocations', {
  id: text('id').primaryKey(),
  calculationRunId: text('calculation_run_id')
    .notNull()
    .references(() => calculationRuns.id),
  demandId: text('demand_id')
    .notNull(),
  customerId: text('customer_id')
    .notNull()
    .references(() => customers.id),
  dcId: text('dc_id')
    .notNull()
    .references(() => customerDcs.id),
  productId: text('product_id')
    .notNull()
    .references(() => products.id),
  sourceType: text('source_type').notNull(),
  sourceId: text('source_id').notNull(),
  sourceWarehouseId: text('source_warehouse_id')
    .notNull()
    .references(() => warehouses.id),
  targetDcId: text('target_dc_id')
    .notNull()
    .references(() => customerDcs.id),
  requiredDate: date('required_date').notNull(),
  availableDate: date('available_date').notNull(),
  allocatedQtyTon: numeric('allocated_qty_ton', { precision: 12, scale: 3 }).notNull(),
  shortageQtyTon: numeric('shortage_qty_ton', { precision: 12, scale: 3 }).notNull().default('0'),
  status: text('status').notNull().default('suggested'),
  adjustedBy: text('adjusted_by').references(() => users.id),
  adjustmentReason: text('adjustment_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const shortages = pgTable('shortages', {
  id: text('id').primaryKey(),
  calculationRunId: text('calculation_run_id')
    .notNull()
    .references(() => calculationRuns.id),
  demandId: text('demand_id')
    .notNull(),
  customerId: text('customer_id')
    .notNull()
    .references(() => customers.id),
  dcId: text('dc_id')
    .notNull()
    .references(() => customerDcs.id),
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
})

export const alerts = pgTable('alerts', {
  id: text('id').primaryKey(),
  calculationRunId: text('calculation_run_id').references(() => calculationRuns.id),
  alertType: text('alert_type').notNull(),
  riskLevel: text('risk_level').notNull(),
  customerId: text('customer_id').references(() => customers.id),
  dcId: text('dc_id').references(() => customerDcs.id),
  productId: text('product_id').references(() => products.id),
  affectedQtyTon: numeric('affected_qty_ton', { precision: 12, scale: 3 }),
  affectedDate: date('affected_date'),
  reason: text('reason').notNull(),
  suggestedAction: text('suggested_action').notNull(),
  owner: text('owner'),
  status: text('status').notNull().default('open'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const dcWarehouseQuotas = pgTable(
  'dc_warehouse_quotas',
  {
    id: text('id').primaryKey(),
    calculationRunId: text('calculation_run_id').references(() => calculationRuns.id),
    demandId: text('demand_id'),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id),
    dcId: text('dc_id')
      .notNull()
      .references(() => customerDcs.id),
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
  (table) => [
    unique().on(table.customerId, table.dcId, table.warehouseId, table.productId, table.periodStart),
    foreignKey({
      columns: [table.customerId, table.dcId],
      foreignColumns: [customerDcs.customerId, customerDcs.id],
    }),
  ],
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

export const planSnapshots = pgTable('plan_snapshots', {
  id: text('id').primaryKey(),
  calculationRunId: text('calculation_run_id')
    .notNull()
    .references(() => calculationRuns.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  summaryJson: jsonb('summary_json').notNull(),
  pinned: boolean('pinned').notNull().default(false),
})

export const outboundLogs = pgTable(
  'outbound_logs',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id),
    dcId: text('dc_id')
      .notNull()
      .references(() => customerDcs.id),
    warehouseId: text('warehouse_id')
      .notNull()
      .references(() => warehouses.id),
    productId: text('product_id')
      .notNull()
      .references(() => products.id),
    inventoryId: text('inventory_id')
      .notNull()
      .references(() => inventories.id),
    demandId: text('demand_id')
      .notNull()
      .references(() => demandPlans.id),
    quantityTon: numeric('quantity_ton', { precision: 12, scale: 3 }).notNull(),
    pickupDate: date('pickup_date').notNull(),
    status: text('status').notNull().default('posted'),
    createdBy: text('created_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    undoneBy: text('undone_by').references(() => users.id),
    undoneAt: timestamp('undone_at', { withTimezone: true }),
    remark: text('remark'),
  },
  (table) => [
    foreignKey({
      columns: [table.customerId, table.dcId],
      foreignColumns: [customerDcs.customerId, customerDcs.id],
    }),
  ],
)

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
