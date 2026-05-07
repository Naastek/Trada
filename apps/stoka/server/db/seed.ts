import { parsePlatformAuthMode, type PlatformAuthMode } from '@trada/shared/moduleAccess'

import { createPool } from './client'
import { applySchema } from './migrate'
import { env } from '../env'
import { hashPassword } from '../modules/auth/password'
import type { Queryable } from '../shared/types'

type SeedOptions = {
  adminPassword?: string
  compatibleUserPasswords?: Record<string, string>
  nodeEnv?: string
  platformAuthMode?: PlatformAuthMode
}

const products = [
  ['SKU-001', 'SKU-001', '土维艺起酥油', '起酥油系列', '16kg/箱', '16.000', '62.500'],
  ['SKU-002', 'SKU-002', '紫维艺起酥油', '起酥油系列', '16kg/箱', '16.000', '62.500'],
] as const

const customers = [
  ['CUST-001', 'CUST-001', '塔斯汀'],
  ['CUST-002', 'CUST-002', '正新鸡排'],
] as const

const productCustomerBindings = [
  ['PCB-SKU-001-CUST-001', 'SKU-001', 'CUST-001'],
  ['PCB-SKU-002-CUST-002', 'SKU-002', 'CUST-002'],
] as const

const legacyCustomerDcTemplates = [
  ['001', '华东 DC', 'WH-001'],
  ['002', '华南 DC', 'WH-003'],
  ['003', '华北 DC', 'WH-004'],
  ['004', '华中 DC', 'WH-002'],
  ['005', '西南 DC', 'WH-007'],
] as const

const tastienCityDcRoutes = [
  ['SUZHOU', '苏州', 'WH-001'],
  ['JIAXING', '嘉兴', 'WH-001'],
  ['LISHUI', '丽水', 'WH-001'],
  ['NANJING', '南京', 'WH-001'],
  ['LANZHOU', '兰州', 'WH-007'],
  ['XIANYANG', '咸阳', 'WH-002'],
  ['NANCHANG', '南昌', 'WH-002'],
  ['HEFEI', '合肥', 'WH-002'],
  ['ZHUMADIAN', '驻马店', 'WH-002'],
  ['ZHENGZHOU', '郑州', 'WH-002'],
  ['TIANJIN', '天津', 'WH-004'],
  ['BEIJING', '北京', 'WH-004'],
  ['SHENYANG', '沈阳', 'WH-004'],
  ['CHANGCHUN', '长春', 'WH-004'],
  ['HARBIN', '哈尔滨', 'WH-004'],
  ['HUHEHAOTE', '呼和浩特', 'WH-004'],
  ['WULUMUQI', '乌鲁木齐', 'WH-004'],
  ['JINAN', '济南', 'WH-005'],
  ['XUZHOU', '徐州', 'WH-005'],
  ['QINGDAO', '青岛', 'WH-005'],
  ['GANZHOU', '赣州', 'WH-003'],
] as const

const legacyTastienDcReplacements = [
  ['TST-DC-001', 'TST-DC-SUZHOU', 'WH-001'],
  ['TST-DC-002', 'TST-DC-GANZHOU', 'WH-003'],
  ['TST-DC-003', 'TST-DC-BEIJING', 'WH-004'],
  ['TST-DC-004', 'TST-DC-ZHENGZHOU', 'WH-002'],
  ['TST-DC-005', 'TST-DC-LANZHOU', 'WH-007'],
] as const

const zhengxinCityDcRoutes = [
  ['JINJIANG', '晋江', 'WH-006'],
  ['SHANGHAI', '上海', 'WH-001'],
  ['SONGJIANG', '松江', 'WH-001'],
  ['NINGBO', '宁波', 'WH-001'],
  ['ZHENJIANG', '镇江', 'WH-001'],
  ['HANGZHOU', '杭州', 'WH-001'],
  ['NANTONG', '南通', 'WH-001'],
  ['WENZHOU', '温州', 'WH-001'],
  ['HEFEI', '合肥', 'WH-001'],
  ['CHONGQING', '重庆', 'WH-007'],
  ['XIAN', '西安', 'WH-007'],
  ['LANZHOU', '兰州', 'WH-007'],
  ['CHENGDU', '成都', 'WH-007'],
  ['GUIYANG', '贵阳', 'WH-007'],
  ['KUNMING', '昆明', 'WH-007'],
  ['WUHAN', '武汉', 'WH-002'],
  ['CHANGSHA', '长沙', 'WH-002'],
  ['NANCHANG', '南昌', 'WH-002'],
  ['JINGMEN', '荆门', 'WH-002'],
  ['ZHENGZHOU', '郑州', 'WH-002'],
  ['TIANJIN', '天津', 'WH-004'],
  ['TAIYUAN', '太原', 'WH-004'],
  ['HUHEHAOTE', '呼和浩特', 'WH-004'],
  ['SHENYANG', '沈阳', 'WH-004'],
  ['HANDAN', '邯郸', 'WH-004'],
  ['WULUMUQI', '乌鲁木齐', 'WH-004'],
  ['JINAN', '济南', 'WH-005'],
  ['ZHUCHENG', '诸城', 'WH-005'],
  ['XUZHOU', '徐州', 'WH-005'],
  ['HUMEN', '虎门', 'WH-003'],
  ['FOSHAN', '佛山', 'WH-003'],
  ['NANNING', '南宁', 'WH-003'],
  ['HAIKOU', '海口', 'WH-003'],
] as const

const warehouses = [
  ['WH-006', '01-XM', '福建厦门仓', '福建厦门', '未分区', '星双耀港口大仓'],
  ['WH-001', '02-SH', '上海仓', '上海', '未分区', '星双耀港口大仓'],
  ['WH-007', '03-CQ', '重庆仓', '重庆', '未分区', '星双耀港口大仓'],
  ['WH-002', '04-WH', '湖北武汉仓', '湖北武汉', '未分区', '星双耀港口大仓'],
  ['WH-004', '05-TXG', '天津新港仓', '天津新港', '未分区', '星双耀港口大仓'],
  ['WH-005', '06-QD', '山东青岛仓', '山东青岛', '未分区', '星双耀港口大仓'],
  ['WH-003', '07-GZHP', '广州黄埔仓', '广州黄埔', '未分区', '星双耀港口大仓'],
  ['WH-008', '08-SZSK', '深圳蛇口仓', '深圳蛇口', '未分区', '星双耀港口大仓'],
  ['WH-009', '09-DL', '辽宁大连仓', '辽宁大连', '未分区', '星双耀港口大仓'],
  ['WH-010', '10-NJ', '江苏南京仓', '江苏南京', '未分区', '星双耀港口大仓'],
] as const

const warehousePortSeedMigration = 'warehouse_port_warehouse_type_2026_04_30'
const warehouseTypeRenameMigration = 'warehouse_type_rename_2026_04_30'
const warehouseDefaultRouteCleanupMigration = 'warehouse_default_route_cleanup_2026_04_30'
const tastienCityDcDefaultRoutesMigration = 'tastien_city_dc_default_routes_2026_05_07'
const zhengxinCityDcDefaultRoutesMigration = 'zx_city_dc_default_routes_2026_04_30'
const tastienDemandSplitRatioMigration = 'tastien_dc_demand_split_ratio_2026_04_30'
const futureSupplyParameterLabelMigration = 'future_supply_parameter_label_2026_04_30'
const productionParameterLabelMigration = 'production_parameter_label_2026_05_01'
const productCatalogMigration = 'product_catalog_tuweiyi_ziweiyi_2026_05_01'
const productBindingMigration = 'product_customer_binding_scope_2026_05_01'
const activeParameterDefaultsMigration = 'active_parameter_defaults_2026_05_02'
const planPickupParameterDefaultsMigration = 'plan_pickup_parameter_defaults_2026_05_06'

const formDeskCompatibleUsers = [
  ['USER-JUNYU', 'junyu', '王钧宇', 'admin'],
  ['USER-JESSIE', 'jessie', '金洁华', 'planner'],
  ['USER-LIZIZHAO', 'lizizhao', '李子钊', 'planner'],
] as const

const defaultParameters = [
  ['production_days', 15, '上游准备周期', 'time'],
  ['ocean_days', 30, '海运周期', 'time'],
  ['customs_days', 7, '清关周期', 'time'],
  ['port_to_warehouse_days', 3, '港到仓周期', 'time'],
  ['inspection_delay_days', 0, '兼容字段：旧查验延误天数', 'time'],
  ['ciq_days', 0, 'CIQ 发证周期', 'time'],
  ['use_business_days_for_clearance', true, '清关和 CIQ 使用工作日', 'time'],
  ['safety_stock_ratio', 10, '默认安全库存比例', 'inventory'],
  ['planning_buffer_pct', 120, '计划安全库存放大比例', 'inventory'],
  ['alert_runway_warning_days', 14, '库存见底预警天数 (P1)', 'alert'],
  ['alert_runway_critical_days', 7, '库存见底紧急天数 (P0)', 'alert'],
  ['overstock_dos_threshold_days', 60, '压仓 DOS 阈值', 'alert'],
  ['shipment_delay_warn_days', 5, '船期延误预警天数', 'alert'],
  ['risk_lead_p0_days', 7, '风险 P0 提前天数', 'alert'],
  ['risk_lead_p1_days', 14, '风险 P1 提前天数', 'alert'],
  ['risk_lead_p2_days', 30, '风险 P2 提前天数', 'alert'],
  ['demand_consumption_lookback_days', 30, '消耗速率回看天数', 'inventory'],
  ['quota_period_granularity', 'week', '大仓额度周期粒度', 'inventory'],
  ['snapshot_retention_days', 180, '计划快照保留天数', 'system'],
] as const

function createInitialPassword(username: string): string {
  return `hwsc${username}123321@#`
}

function parseCompatibleUserPasswords(raw: string | undefined): Record<string, string> {
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('COMPAT_USER_PASSWORDS_JSON must be a JSON object')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('COMPAT_USER_PASSWORDS_JSON must be a JSON object')
  }
  const passwords: Record<string, string> = {}
  for (const [username, password] of Object.entries(parsed)) {
    if (typeof password !== 'string' || !password.trim()) {
      throw new Error('COMPAT_USER_PASSWORDS_JSON values must be non-empty strings')
    }
    passwords[username] = password
  }
  return passwords
}

async function ensureSeedDataMigrationsTable(pool: Queryable): Promise<void> {
  await pool.query(`
    create table if not exists seed_data_migrations (
      migration_name text primary key,
      applied_at timestamptz not null default now()
    )
  `)
}

async function ensureFormDeskCompatibleUsers(pool: Queryable, options: SeedOptions): Promise<void> {
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV
  const configuredPasswords =
    options.compatibleUserPasswords ?? parseCompatibleUserPasswords(env.COMPAT_USER_PASSWORDS_JSON)

  for (const user of formDeskCompatibleUsers) {
    const existingUser = await pool.query('select 1 from users where username = $1', [user[1]])
    if (existingUser.rowCount && existingUser.rowCount > 0) {
      continue
    }
    const password = configuredPasswords[user[1]] ?? (nodeEnv === 'production' ? undefined : createInitialPassword(user[1]))
    if (!password) {
      continue
    }
    const passwordHash = await hashPassword(password)
    await pool.query(
      `insert into users (id, username, display_name, role, password_hash, status)
       values ($1, $2, $3, $4, $5, 'active')`,
      [...user, passwordHash],
    )
  }
}

async function seedInitialProductCustomerBindings(pool: Queryable): Promise<void> {
  await ensureSeedDataMigrationsTable(pool)
  const applied = await pool.query('select 1 from seed_data_migrations where migration_name = $1', [
    productBindingMigration,
  ])
  if (applied.rowCount && applied.rowCount > 0) {
    return
  }

  const existingBindings = await pool.query<{ count: number }>('select count(*)::int as count from product_customer_bindings')
  if (Number(existingBindings.rows[0]?.count ?? 0) > 0) {
    await pool.query(
      `insert into seed_data_migrations (migration_name)
       values ($1)
       on conflict (migration_name) do nothing`,
      [productBindingMigration],
    )
    return
  }

  for (const binding of productCustomerBindings) {
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values ($1, $2, $3)
       on conflict (product_id, customer_id) do nothing`,
      [...binding],
    )
  }
  await pool.query(
    `insert into seed_data_migrations (migration_name)
     values ($1)
     on conflict (migration_name) do nothing`,
    [productBindingMigration],
  )
}

async function applyWarehousePortSeed(pool: Queryable): Promise<void> {
  await pool.query(`
    create table if not exists seed_data_migrations (
      migration_name text primary key,
      applied_at timestamptz not null default now()
    )
  `)
  const applied = await pool.query('select 1 from seed_data_migrations where migration_name = $1', [
    warehousePortSeedMigration,
  ])
  if (applied.rowCount && applied.rowCount > 0) {
    return
  }

  for (const warehouse of warehouses) {
    await pool.query(
      `insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
       values ($1, $2, $3, $4, $5, $6, 'active')
       on conflict (id) do update
       set warehouse_code = excluded.warehouse_code,
           warehouse_name = excluded.warehouse_name,
           port_name = excluded.port_name,
           region = excluded.region,
           warehouse_type = excluded.warehouse_type,
           status = 'active',
           updated_at = now()`,
      [...warehouse],
    )
  }

  await pool.query(
    `insert into seed_data_migrations (migration_name)
     values ($1)
     on conflict (migration_name) do nothing`,
    [warehousePortSeedMigration],
  )
}

async function applyWarehouseTypeRename(pool: Queryable): Promise<void> {
  await pool.query(`
    create table if not exists seed_data_migrations (
      migration_name text primary key,
      applied_at timestamptz not null default now()
    )
  `)
  const applied = await pool.query('select 1 from seed_data_migrations where migration_name = $1', [
    warehouseTypeRenameMigration,
  ])
  if (applied.rowCount && applied.rowCount > 0) {
    return
  }

  await pool.query("update warehouses set warehouse_type = '星双耀港口大仓', updated_at = now() where warehouse_type = '星双耀大仓'")
  await pool.query(
    `insert into seed_data_migrations (migration_name)
     values ($1)
     on conflict (migration_name) do nothing`,
    [warehouseTypeRenameMigration],
  )
}

async function applyWarehouseDefaultRouteCleanup(pool: Queryable): Promise<void> {
  await pool.query(`
    create table if not exists seed_data_migrations (
      migration_name text primary key,
      applied_at timestamptz not null default now()
    )
  `)
  const applied = await pool.query('select 1 from seed_data_migrations where migration_name = $1', [
    warehouseDefaultRouteCleanupMigration,
  ])
  if (applied.rowCount && applied.rowCount > 0) {
    return
  }

  for (const customer of customers) {
    const prefix = customer[0] === 'CUST-001' ? 'TST' : 'ZX'
    for (const dcTemplate of legacyCustomerDcTemplates) {
      const dcId = `${prefix}-DC-${dcTemplate[0]}`
      const desiredWarehouseId = dcTemplate[2]
      await pool.query(
        `update customer_dc_warehouse_routes
         set status = 'inactive',
             updated_at = now()
         where customer_id = $1
           and dc_id = $2
           and route_role = 'default'
           and warehouse_id <> $3
           and status = 'active'
           and id like $4
           and exists (
             select 1
             from customer_dc_warehouse_routes desired_route
             where desired_route.customer_id = $1
               and desired_route.dc_id = $2
               and desired_route.route_role = 'default'
               and desired_route.warehouse_id = $3
               and desired_route.status = 'active'
           )`,
        [customer[0], dcId, desiredWarehouseId, `ROUTE-${dcId}-%`],
      )
    }
  }

  await pool.query(
    `insert into seed_data_migrations (migration_name)
     values ($1)
     on conflict (migration_name) do nothing`,
    [warehouseDefaultRouteCleanupMigration],
  )
}

async function applyTastienCityDcDefaultRoutes(pool: Queryable): Promise<void> {
  await ensureSeedDataMigrationsTable(pool)
  const applied = await pool.query('select 1 from seed_data_migrations where migration_name = $1', [
    tastienCityDcDefaultRoutesMigration,
  ])
  if (applied.rowCount && applied.rowCount > 0) {
    return
  }

  for (const [code, cityName, warehouseId] of tastienCityDcRoutes) {
    const dcId = `TST-DC-${code}`
    await pool.query(
      `insert into customer_dcs (id, customer_id, dc_code, dc_name, region, safety_stock_ratio, demand_split_ratio, status)
       values ($1, 'CUST-001', $1, $2, '未分区', 0, 0, 'active')
       on conflict (customer_id, dc_code) do update
       set dc_name = excluded.dc_name,
           region = excluded.region,
           safety_stock_ratio = excluded.safety_stock_ratio,
           demand_split_ratio = excluded.demand_split_ratio,
           status = 'active',
           updated_at = now()`,
      [dcId, `塔斯汀${cityName} DC`],
    )
    await pool.query(
      `insert into customer_dc_warehouse_routes
        (id, customer_id, dc_id, warehouse_id, route_role, priority, transport_days, status)
       values ($1, 'CUST-001', $2, $3, 'default', 1, 2, 'active')
       on conflict (customer_id, dc_id, warehouse_id) do update
       set route_role = 'default',
           priority = 1,
           transport_days = 2,
           status = 'active',
           updated_at = now()`,
      [`ROUTE-${dcId}-${warehouseId}`, dcId, warehouseId],
    )
    await pool.query(
      `update customer_dc_warehouse_routes
       set status = 'inactive',
           updated_at = now()
       where customer_id = 'CUST-001'
         and dc_id = $1
         and route_role = 'default'
         and warehouse_id <> $2
         and status = 'active'`,
      [dcId, warehouseId],
    )
  }

  for (const [legacyDcId, replacementDcId, warehouseId] of legacyTastienDcReplacements) {
    await pool.query(
      `update customer_plan_splits
       set dc_id = $2,
           warehouse_id = $3,
           updated_at = now()
       where customer_id = 'CUST-001'
         and dc_id = $1`,
      [legacyDcId, replacementDcId, warehouseId],
    )
    await pool.query(
      `update actual_pickups
       set dc_id = $2,
           warehouse_id = $3
       where customer_id = 'CUST-001'
         and dc_id = $1`,
      [legacyDcId, replacementDcId, warehouseId],
    )
    await pool.query(
      `update demand_plans
       set dc_id = $2,
           updated_at = now()
       where customer_id = 'CUST-001'
         and dc_id = $1`,
      [legacyDcId, replacementDcId],
    )
    await pool.query(
      `update historical_sales
       set dc_id = $2
       where customer_id = 'CUST-001'
         and dc_id = $1`,
      [legacyDcId, replacementDcId],
    )
    await pool.query(
      `update allocations
       set dc_id = $2
       where customer_id = 'CUST-001'
         and dc_id = $1`,
      [legacyDcId, replacementDcId],
    )
    await pool.query(
      `update allocations
       set target_dc_id = $2
       where customer_id = 'CUST-001'
         and target_dc_id = $1`,
      [legacyDcId, replacementDcId],
    )
    await pool.query(
      `update shortages
       set dc_id = $2
       where customer_id = 'CUST-001'
         and dc_id = $1`,
      [legacyDcId, replacementDcId],
    )
    await pool.query(
      `update alerts
       set dc_id = $2
       where customer_id = 'CUST-001'
         and dc_id = $1`,
      [legacyDcId, replacementDcId],
    )
    await pool.query(
      `update dc_warehouse_quotas
       set dc_id = $2,
           warehouse_id = $3,
           updated_at = now()
       where customer_id = 'CUST-001'
         and dc_id = $1`,
      [legacyDcId, replacementDcId, warehouseId],
    )
    await pool.query(
      `update outbound_logs
       set dc_id = $2,
           warehouse_id = $3
       where customer_id = 'CUST-001'
         and dc_id = $1`,
      [legacyDcId, replacementDcId, warehouseId],
    )
  }

  await pool.query(
    `delete from customer_dc_warehouse_routes
     where customer_id = 'CUST-001'
       and dc_id in ('TST-DC-001', 'TST-DC-002', 'TST-DC-003', 'TST-DC-004', 'TST-DC-005')`,
  )
  await pool.query(
    `delete from customer_dcs
     where customer_id = 'CUST-001'
       and id in ('TST-DC-001', 'TST-DC-002', 'TST-DC-003', 'TST-DC-004', 'TST-DC-005')`,
  )

  await pool.query(
    `insert into seed_data_migrations (migration_name)
     values ($1)
     on conflict (migration_name) do nothing`,
    [tastienCityDcDefaultRoutesMigration],
  )
}

async function applyZhengxinCityDcDefaultRoutes(pool: Queryable): Promise<void> {
  await pool.query(`
    create table if not exists seed_data_migrations (
      migration_name text primary key,
      applied_at timestamptz not null default now()
    )
  `)
  const applied = await pool.query('select 1 from seed_data_migrations where migration_name = $1', [
    zhengxinCityDcDefaultRoutesMigration,
  ])
  if (applied.rowCount && applied.rowCount > 0) {
    return
  }

  await pool.query(
    `update customer_dc_warehouse_routes
     set status = 'inactive',
         updated_at = now()
     where customer_id = 'CUST-002'
       and dc_id in ('ZX-DC-001', 'ZX-DC-002', 'ZX-DC-003', 'ZX-DC-004', 'ZX-DC-005')
       and status = 'active'`,
  )
  await pool.query(
    `update customer_dcs
     set status = 'inactive',
         updated_at = now()
     where customer_id = 'CUST-002'
       and id in ('ZX-DC-001', 'ZX-DC-002', 'ZX-DC-003', 'ZX-DC-004', 'ZX-DC-005')
       and status = 'active'`,
  )

  for (const [code, cityName, warehouseId] of zhengxinCityDcRoutes) {
    const dcId = `ZX-DC-${code}`
    await pool.query(
      `insert into customer_dcs (id, customer_id, dc_code, dc_name, region, safety_stock_ratio, status)
       values ($1, 'CUST-002', $1, $2, '未分区', 0, 'active')
       on conflict (customer_id, dc_code) do update
       set dc_name = excluded.dc_name,
           region = excluded.region,
           status = 'active',
           updated_at = now()`,
      [dcId, `正新鸡排${cityName} DC`],
    )
    await pool.query(
      `insert into customer_dc_warehouse_routes
        (id, customer_id, dc_id, warehouse_id, route_role, priority, transport_days, status)
       values ($1, 'CUST-002', $2, $3, 'default', 1, 2, 'active')
       on conflict (customer_id, dc_id, warehouse_id) do update
       set route_role = 'default',
           priority = 1,
           transport_days = 2,
           status = 'active',
           updated_at = now()`,
      [`ROUTE-${dcId}-${warehouseId}`, dcId, warehouseId],
    )
    await pool.query(
      `update customer_dc_warehouse_routes
       set status = 'inactive',
           updated_at = now()
       where customer_id = 'CUST-002'
         and dc_id = $1
         and route_role = 'default'
         and warehouse_id <> $2
         and status = 'active'`,
      [dcId, warehouseId],
    )
  }

  await pool.query(
    `insert into seed_data_migrations (migration_name)
     values ($1)
     on conflict (migration_name) do nothing`,
    [zhengxinCityDcDefaultRoutesMigration],
  )
}

async function applyTastienDemandSplitRatios(pool: Queryable): Promise<void> {
  await pool.query(`
    create table if not exists seed_data_migrations (
      migration_name text primary key,
      applied_at timestamptz not null default now()
    )
  `)
  const applied = await pool.query('select 1 from seed_data_migrations where migration_name = $1', [
    tastienDemandSplitRatioMigration,
  ])
  if (applied.rowCount && applied.rowCount > 0) {
    return
  }

  await pool.query(
    `update customer_dcs
     set demand_split_ratio = 20,
         updated_at = now()
     where customer_id = 'CUST-001'
       and id in ('TST-DC-001', 'TST-DC-002', 'TST-DC-003', 'TST-DC-004', 'TST-DC-005')
       and status = 'active'
       and demand_split_ratio = 0`,
  )

  await pool.query(
    `insert into seed_data_migrations (migration_name)
     values ($1)
     on conflict (migration_name) do nothing`,
    [tastienDemandSplitRatioMigration],
  )
}

async function applyFutureSupplyParameterLabel(pool: Queryable): Promise<void> {
  await pool.query(`
    create table if not exists seed_data_migrations (
      migration_name text primary key,
      applied_at timestamptz not null default now()
    )
  `)
  const applied = await pool.query('select 1 from seed_data_migrations where migration_name = $1', [
    futureSupplyParameterLabelMigration,
  ])
  if (applied.rowCount && applied.rowCount > 0) {
    return
  }

  await pool.query(
    `update parameters
     set label = '未来供应延误预警阈值',
         updated_at = now()
     where key = 'shipment_delay_alert_days'`,
  )

  await pool.query(
    `insert into seed_data_migrations (migration_name)
     values ($1)
     on conflict (migration_name) do nothing`,
    [futureSupplyParameterLabelMigration],
  )
}

async function applyProductionParameterLabel(pool: Queryable): Promise<void> {
  await pool.query(`
    create table if not exists seed_data_migrations (
      migration_name text primary key,
      applied_at timestamptz not null default now()
    )
  `)
  const applied = await pool.query('select 1 from seed_data_migrations where migration_name = $1', [
    productionParameterLabelMigration,
  ])
  if (applied.rowCount && applied.rowCount > 0) {
    return
  }

  await pool.query(
    `update parameters
     set label = '上游准备周期',
         updated_at = now()
     where key = 'production_days'`,
  )

  await pool.query(
    `insert into seed_data_migrations (migration_name)
     values ($1)
     on conflict (migration_name) do nothing`,
    [productionParameterLabelMigration],
  )
}

async function applyActiveParameterDefaults(pool: Queryable): Promise<void> {
  await ensureSeedDataMigrationsTable(pool)
  const applied = await pool.query('select 1 from seed_data_migrations where migration_name = $1', [
    activeParameterDefaultsMigration,
  ])
  if (applied.rowCount && applied.rowCount > 0) {
    return
  }

  await pool.query(
    `delete from parameters
     where key in ('planning_horizon_days', 'safety_stock_days', 'shipment_delay_alert_days')`,
  )
  await pool.query(
    `update parameters
     set label = '默认安全库存比例',
         value_json = case when value_json = '0.1'::jsonb then '10'::jsonb else value_json end,
         category = 'inventory',
         updated_at = now()
     where key = 'safety_stock_ratio'`,
  )
  await pool.query(
    `insert into seed_data_migrations (migration_name)
     values ($1)
     on conflict (migration_name) do nothing`,
    [activeParameterDefaultsMigration],
  )
}

async function applyPlanPickupParameterDefaults(pool: Queryable): Promise<void> {
  await ensureSeedDataMigrationsTable(pool)
  const applied = await pool.query('select 1 from seed_data_migrations where migration_name = $1', [
    planPickupParameterDefaultsMigration,
  ])
  if (applied.rowCount && applied.rowCount > 0) {
    return
  }

  for (const parameter of defaultParameters) {
    await pool.query(
      `insert into parameters (key, value_json, label, category)
       values ($1, $2, $3, $4)
       on conflict (key) do update
       set label = excluded.label,
           category = excluded.category`,
      [parameter[0], JSON.stringify(parameter[1]), parameter[2], parameter[3]],
    )
  }

  await pool.query(
    `insert into seed_data_migrations (migration_name)
     values ($1)
     on conflict (migration_name) do nothing`,
    [planPickupParameterDefaultsMigration],
  )
}

async function applyProductCatalogMigration(pool: Queryable): Promise<void> {
  await pool.query(`
    create table if not exists seed_data_migrations (
      migration_name text primary key,
      applied_at timestamptz not null default now()
    )
  `)
  const applied = await pool.query('select 1 from seed_data_migrations where migration_name = $1', [
    productCatalogMigration,
  ])
  if (applied.rowCount && applied.rowCount > 0) {
    return
  }

  const oldDefaults = [
    ['SKU-001', '起酥油1', '15kg/箱', '15.000', '66.667', products[0]],
    ['SKU-002', '起酥油2', '20kg/箱', '20.000', '50.000', products[1]],
  ] as const
  for (const [id, oldName, oldSpecification, oldWeight, oldRate, next] of oldDefaults) {
    await pool.query(
      `update products
       set product_name = $2,
           product_family = $3,
           specification = $4,
           box_weight_kg = $5,
           box_conversion_rate = $6,
           updated_at = now()
       where id = $1
         and product_name = $7
         and specification = $8
         and box_weight_kg = $9
         and box_conversion_rate = $10`,
      [id, next[2], next[3], next[4], next[5], next[6], oldName, oldSpecification, oldWeight, oldRate],
    )
  }

  await pool.query(
    `insert into seed_data_migrations (migration_name)
     values ($1)
     on conflict (migration_name) do nothing`,
    [productCatalogMigration],
  )
}

export async function seedDatabase(pool: Queryable = createPool(), options: SeedOptions = {}): Promise<void> {
  await applySchema(pool)
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV
  const platformAuthMode = parsePlatformAuthMode(options.platformAuthMode ?? env.PLATFORM_AUTH_MODE)
  const shouldSeedLegacyAdmin = platformAuthMode !== 'required'
  const existingAdmin = await pool.query("select 1 from users where username = 'admin'")
  if (shouldSeedLegacyAdmin && existingAdmin.rowCount === 0) {
    const initialPassword =
      options.adminPassword ?? env.INITIAL_ADMIN_PASSWORD ?? (nodeEnv === 'production' ? undefined : 'Admin123!')
    if (!initialPassword) {
      throw new Error('INITIAL_ADMIN_PASSWORD is required for first production seed')
    }
    const passwordHash = await hashPassword(initialPassword)
    await pool.query(
      `insert into users (id, username, display_name, role, password_hash, status)
       values ('USER-ADMIN', 'admin', '管理员', 'admin', $1, 'active')`,
      [passwordHash],
    )
  }
  await ensureFormDeskCompatibleUsers(pool, options)

  for (const product of products) {
    await pool.query(
      `insert into products
        (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, is_substitutable, status)
       values ($1, $2, $3, $4, $5, $6, $7, false, 'active')
       on conflict (id) do nothing`,
      [...product],
    )
  }

  for (const customer of customers) {
    await pool.query(
      `insert into customers (id, customer_code, customer_name)
       values ($1, $2, $3)
       on conflict (id) do nothing`,
      [...customer],
    )
  }

  await applyProductCatalogMigration(pool)

  await seedInitialProductCustomerBindings(pool)

  await applyWarehousePortSeed(pool)
  await applyWarehouseTypeRename(pool)

  for (const [code, cityName, warehouseId] of tastienCityDcRoutes) {
    const dcId = `TST-DC-${code}`
    await pool.query(
      `insert into customer_dcs (id, customer_id, dc_code, dc_name, region, safety_stock_ratio, demand_split_ratio, status)
       values ($1, 'CUST-001', $1, $2, '未分区', 0, 0, 'active')
       on conflict (customer_id, dc_code) do nothing`,
      [dcId, `塔斯汀${cityName} DC`],
    )
    await pool.query(
      `insert into customer_dc_warehouse_routes
        (id, customer_id, dc_id, warehouse_id, route_role, priority, transport_days, status)
       values ($1, 'CUST-001', $2, $3, 'default', 1, 2, 'active')
       on conflict (customer_id, dc_id, warehouse_id) do nothing`,
      [`ROUTE-${dcId}-${warehouseId}`, dcId, warehouseId],
    )
  }

  await applyTastienCityDcDefaultRoutes(pool)
  await applyTastienDemandSplitRatios(pool)
  await applyWarehouseDefaultRouteCleanup(pool)
  await applyZhengxinCityDcDefaultRoutes(pool)

  for (const parameter of defaultParameters) {
    await pool.query(
      `insert into parameters (key, value_json, label, category)
       values ($1, $2, $3, $4)
       on conflict (key) do nothing`,
      [parameter[0], JSON.stringify(parameter[1]), parameter[2], parameter[3]],
    )
  }
  await applyProductionParameterLabel(pool)
  await applyFutureSupplyParameterLabel(pool)
  await applyActiveParameterDefaults(pool)
  await applyPlanPickupParameterDefaults(pool)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  seedDatabase()
    .then(() => {
      console.log('Database seed complete')
      process.exit(0)
    })
    .catch((error) => {
      console.error(error)
      process.exit(1)
    })
}
