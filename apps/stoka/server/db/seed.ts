import { parsePlatformAuthMode, type PlatformAuthMode } from '@trada/shared/moduleAccess'

import { createPool } from './client.js'
import { applySchema } from './migrate.js'
import { env } from '../env.js'
import { hashPassword } from '../modules/auth/password.js'
import type { Queryable } from '../shared/types.js'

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

const productSubstitutionSeedMigration = 'initial_substitutable_products_2026_06_09'
const productBindingSeedMigration = 'initial_customer_product_bindings_warehouse_first_2026_05_07'
const splitTemplateSeedMigration = 'initial_customer_plan_split_templates_warehouse_first_2026_05_07'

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

const defaultSplitTemplates = [
  {
    id: 'SPLIT-TPL-CUST-001-DEFAULT',
    customerId: 'CUST-001',
    templateName: '默认模板',
    seasonLabel: null,
    lines: [
      ['WH-001', '19.05'],
      ['WH-007', '4.76'],
      ['WH-002', '23.81'],
      ['WH-004', '33.33'],
      ['WH-005', '14.29'],
      ['WH-003', '4.76'],
    ],
  },
  {
    id: 'SPLIT-TPL-CUST-002-DEFAULT',
    customerId: 'CUST-002',
    templateName: '正新默认模板',
    seasonLabel: null,
    lines: [
      ['WH-006', '3.03'],
      ['WH-001', '24.24'],
      ['WH-007', '18.18'],
      ['WH-002', '15.15'],
      ['WH-004', '18.18'],
      ['WH-005', '9.09'],
      ['WH-003', '12.13'],
    ],
  },
] as const

const managedStokaUsers = [
  ['USER-JUNYU', 'junyu', '王钧宇', 'admin'],
  ['USER-AASTAR', 'AAstar', 'AAstar', 'upstream_china'],
  ['USER-KPNSG', 'KPNSG', 'KPNSG', 'upstream_singapore'],
  ['USER-JESSIE', 'jessie', '金洁华', 'sales_assistant'],
  ['USER-LIZIZHAO', 'lizizhao', '李子钊', 'sales_assistant'],
  ['USER-LIANGPAN', 'liangpan', '梁潘', 'planner'],
  ['USER-JOHNSON', 'johnson', 'Johnson', 'key_account'],
  ['USER-WENJING', 'wenjing', '闻静', 'key_account'],
] as const

const defaultParameters = [
  ['arrival_delay_days', 0, '可能延迟到港天数', 'time'],
  ['customs_days', 7, '清关时间天数', 'time'],
  ['customs_inspection_days', 0, '海关抽检查验天数', 'time'],
  ['ciq_days', 0, 'CIQ 发证过程天数', 'time'],
  ['port_to_warehouse_days', 3, '港口运输入仓天数', 'time'],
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

async function ensureManagedStokaUsers(pool: Queryable, options: SeedOptions): Promise<void> {
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV
  const configuredPasswords =
    options.compatibleUserPasswords ?? parseCompatibleUserPasswords(env.COMPAT_USER_PASSWORDS_JSON)

  for (const user of managedStokaUsers) {
    const existingUser = await pool.query('select 1 from users where username = $1', [user[1]])
    if (existingUser.rowCount && existingUser.rowCount > 0) continue
    const password = configuredPasswords[user[1]] ?? (nodeEnv === 'production' ? undefined : createInitialPassword(user[1]))
    if (!password) continue
    const passwordHash = await hashPassword(password)
    await pool.query(
      `insert into users (id, username, display_name, role, password_hash, status)
       values ($1, $2, $3, $4, $5, 'active')`,
      [...user, passwordHash],
    )
  }
}

async function alignManagedStokaUserRolesOnce(pool: Queryable): Promise<void> {
  const migrationName = '2026-06-09-managed-stoka-user-roles'
  if (await hasSeedDataMigration(pool, migrationName)) return

  for (const [, username, displayName, role] of managedStokaUsers) {
    await pool.query(
      `update users
       set role = $2,
           display_name = case when display_name = '' then $3 else display_name end,
           updated_at = now()
       where username = $1`,
      [username, role, displayName],
    )
  }

  await markSeedDataMigration(pool, migrationName)
}

async function ensureSeedDataMigrationsTable(pool: Queryable): Promise<void> {
  await pool.query(`
    create table if not exists seed_data_migrations (
      migration_name text primary key,
      applied_at timestamptz not null default now()
    )
  `)
}

async function hasSeedDataMigration(pool: Queryable, migrationName: string): Promise<boolean> {
  const result = await pool.query('select 1 from seed_data_migrations where migration_name = $1', [migrationName])
  return Boolean(result.rowCount && result.rowCount > 0)
}

async function markSeedDataMigration(pool: Queryable, migrationName: string): Promise<void> {
  await pool.query(
    `insert into seed_data_migrations (migration_name)
     values ($1)
     on conflict (migration_name) do nothing`,
    [migrationName],
  )
}

async function seedProducts(pool: Queryable): Promise<void> {
  for (const product of products) {
    await pool.query(
      `insert into products
        (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, is_substitutable, status)
       values ($1, $2, $3, $4, $5, $6, $7, true, 'active')
       on conflict (id) do nothing`,
      [...product],
    )
  }
}

async function seedSubstitutableProducts(pool: Queryable): Promise<void> {
  if (await hasSeedDataMigration(pool, productSubstitutionSeedMigration)) return
  await pool.query(
    `update products
     set is_substitutable = true,
         updated_at = now()
     where id in ('SKU-001', 'SKU-002')`,
  )
  await markSeedDataMigration(pool, productSubstitutionSeedMigration)
}

async function seedCustomers(pool: Queryable): Promise<void> {
  for (const customer of customers) {
    await pool.query(
      `insert into customers (id, customer_code, customer_name)
       values ($1, $2, $3)
       on conflict (id) do nothing`,
      [...customer],
    )
  }
}

async function seedProductCustomerBindings(pool: Queryable): Promise<void> {
  if (await hasSeedDataMigration(pool, productBindingSeedMigration)) return
  const existing = await pool.query('select 1 from product_customer_bindings limit 1')
  if (existing.rowCount && existing.rowCount > 0) {
    await markSeedDataMigration(pool, productBindingSeedMigration)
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
  await markSeedDataMigration(pool, productBindingSeedMigration)
}

async function seedWarehouses(pool: Queryable): Promise<void> {
  for (const warehouse of warehouses) {
    await pool.query(
      `insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
       values ($1, $2, $3, $4, $5, $6, 'active')
       on conflict (id) do nothing`,
      [...warehouse],
    )
  }
}

async function seedParameters(pool: Queryable): Promise<void> {
  await pool.query("delete from parameters where key in ('planning_horizon_days', 'safety_stock_days', 'shipment_delay_alert_days')")
  for (const parameter of defaultParameters) {
    await pool.query(
      `insert into parameters (key, value_json, label, category)
       values ($1, $2, $3, $4)
       on conflict (key) do update
       set label = excluded.label,
           category = excluded.category,
           value_json = excluded.value_json,
           updated_at = now()`,
      [parameter[0], JSON.stringify(parameter[1]), parameter[2], parameter[3]],
    )
  }
}

async function seedDefaultSplitTemplates(pool: Queryable): Promise<void> {
  if (await hasSeedDataMigration(pool, splitTemplateSeedMigration)) return
  const existing = await pool.query('select 1 from customer_plan_split_templates limit 1')
  if (existing.rowCount && existing.rowCount > 0) {
    await markSeedDataMigration(pool, splitTemplateSeedMigration)
    return
  }
  for (const template of defaultSplitTemplates) {
    await pool.query(
      `insert into customer_plan_split_templates (id, customer_id, template_name, season_label, status)
       values ($1, $2, $3, $4, 'active')
       on conflict (id) do nothing`,
      [template.id, template.customerId, template.templateName, template.seasonLabel],
    )
    for (const [warehouseId, ratioPct] of template.lines) {
      await pool.query(
        `insert into customer_plan_split_template_lines
          (id, template_id, customer_id, warehouse_id, split_ratio_pct)
         values ($1, $2, $3, $4, $5)
         on conflict (template_id, warehouse_id) do nothing`,
        [`SPLIT-TPL-LINE-${template.customerId}-${warehouseId}`, template.id, template.customerId, warehouseId, ratioPct],
      )
    }
  }
  await markSeedDataMigration(pool, splitTemplateSeedMigration)
}

export async function seedDatabase(pool: Queryable = createPool(), options: SeedOptions = {}): Promise<void> {
  await applySchema(pool)
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV
  const platformAuthMode = parsePlatformAuthMode(options.platformAuthMode ?? env.PLATFORM_AUTH_MODE)
  const shouldSeedLegacyAdmin = platformAuthMode !== 'required'
  await ensureSeedDataMigrationsTable(pool)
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
  await ensureManagedStokaUsers(pool, options)
  await alignManagedStokaUserRolesOnce(pool)
  await seedProducts(pool)
  await seedSubstitutableProducts(pool)
  await seedCustomers(pool)
  await seedWarehouses(pool)
  await seedProductCustomerBindings(pool)
  await seedParameters(pool)
  await seedDefaultSplitTemplates(pool)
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
