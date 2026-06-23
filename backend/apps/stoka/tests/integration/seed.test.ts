// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createTestPool } from '../fixtures/testDb'
import { seedDatabase } from '../../server/db/seed'
import { hashPassword, verifyPassword } from '../../server/modules/auth/password'

describe('seed data', () => {
  it('creates warehouse-first master data, split templates and admin user without DC tables', async () => {
    const pool = await createTestPool()

    const products = await pool.query(
      `select id, product_name, specification, box_weight_kg, box_conversion_rate
       from products
       order by id`,
    )
    const customers = await pool.query('select id, customer_name from customers order by id')
    const bindings = await pool.query('select id from product_customer_bindings order by id')
    const warehouses = await pool.query(
      'select warehouse_code, warehouse_name, port_name, warehouse_type from warehouses order by warehouse_code',
    )
    const templates = await pool.query(
      `select tpl.customer_id, tpl.template_name, sum(line.split_ratio_pct)::numeric as ratio_sum
       from customer_plan_split_templates tpl
       join customer_plan_split_template_lines line on line.template_id = tpl.id
       group by tpl.customer_id, tpl.template_name
       order by tpl.customer_id`,
    )
    const legacyTables = await pool.query(
      `select table_name
       from information_schema.tables
       where table_schema = 'public'
         and table_name in ('customer_dcs', 'customer_dc_warehouse_routes')
       order by table_name`,
    )
    const parameterLabels = await pool.query(
      "select key, label, value_json from parameters where key in ('arrival_delay_days', 'safety_stock_ratio') order by key",
    )
    const users = await pool.query("select count(*)::int as count from users where username = 'admin'")

    expect(
      products.rows.map((row) => ({
        ...row,
        box_weight_kg: Number(row.box_weight_kg),
        box_conversion_rate: Number(row.box_conversion_rate),
      })),
    ).toEqual([
      {
        id: 'SKU-001',
        product_name: '土维艺起酥油',
        specification: '16kg/箱',
        box_weight_kg: 16,
        box_conversion_rate: 62.5,
      },
      {
        id: 'SKU-002',
        product_name: '紫维艺起酥油',
        specification: '16kg/箱',
        box_weight_kg: 16,
        box_conversion_rate: 62.5,
      },
    ])
    expect(customers.rows).toEqual([
      { id: 'CUST-001', customer_name: '塔斯汀' },
      { id: 'CUST-002', customer_name: '正新鸡排' },
    ])
    expect(bindings.rows).toEqual([{ id: 'PCB-SKU-001-CUST-001' }, { id: 'PCB-SKU-002-CUST-002' }])
    expect(warehouses.rows.map((row) => row.port_name)).toEqual([
      '福建厦门',
      '上海',
      '重庆',
      '湖北武汉',
      '天津新港',
      '山东青岛',
      '广州黄埔',
      '深圳蛇口',
      '辽宁大连',
      '江苏南京',
    ])
    expect(new Set(warehouses.rows.map((row) => row.warehouse_type))).toEqual(new Set(['星双耀港口大仓']))
    expect(
      templates.rows.map((row) => ({
        customer_id: row.customer_id,
        template_name: row.template_name,
        ratio_sum: Number(Number(row.ratio_sum).toFixed(2)),
      })),
    ).toEqual([
      { customer_id: 'CUST-001', template_name: '默认模板', ratio_sum: 100 },
      { customer_id: 'CUST-002', template_name: '正新默认模板', ratio_sum: 100 },
    ])
    expect(legacyTables.rows).toEqual([])
    expect(parameterLabels.rows).toEqual([
      { key: 'arrival_delay_days', label: '可能延迟到港天数', value_json: 0 },
      { key: 'safety_stock_ratio', label: '默认安全库存比例', value_json: 10 },
    ])
    expect(users.rows[0].count).toBe(1)
  })

  it('does not overwrite user-edited master data when seed runs again', async () => {
    const pool = await createTestPool()

    await pool.query(
      `update products
       set product_name = '用户修改产品', specification = '12kg/箱', box_weight_kg = 12, box_conversion_rate = 83.333
       where id = 'SKU-001'`,
    )
    await pool.query("update customers set customer_name = '用户修改客户' where id = 'CUST-001'")
    await pool.query("update warehouses set warehouse_name = '用户修改大仓' where id = 'WH-001'")

    await seedDatabase(pool)

    const product = await pool.query(
      `select product_name, specification, box_weight_kg, box_conversion_rate
       from products where id = 'SKU-001'`,
    )
    const customer = await pool.query("select customer_name from customers where id = 'CUST-001'")
    const warehouse = await pool.query("select warehouse_name from warehouses where id = 'WH-001'")

    expect(product.rows[0]).toMatchObject({
      product_name: '用户修改产品',
      specification: '12kg/箱',
    })
    expect(Number(product.rows[0].box_weight_kg)).toBe(12)
    expect(Number(product.rows[0].box_conversion_rate)).toBe(83.333)
    expect(customer.rows[0].customer_name).toBe('用户修改客户')
    expect(warehouse.rows[0].warehouse_name).toBe('用户修改大仓')
  })

  it('does not overwrite admin-tuned parameter values when seed runs again', async () => {
    const pool = await createTestPool()

    // Operator tunes calculation-driving parameters through the parameters UI.
    await pool.query("update parameters set value_json = '15' where key = 'safety_stock_ratio'")
    await pool.query("update parameters set value_json = '200' where key = 'planning_buffer_pct'")
    await pool.query("update parameters set value_json = '21' where key = 'alert_runway_warning_days'")

    // The production container re-runs the seed on every start.
    await seedDatabase(pool)

    const tuned = await pool.query<{ key: string; value_json: unknown; label: string }>(
      `select key, value_json, label from parameters
       where key in ('safety_stock_ratio', 'planning_buffer_pct', 'alert_runway_warning_days')
       order by key`,
    )
    const byKey = Object.fromEntries(tuned.rows.map((row) => [row.key, row]))

    expect(Number(byKey.safety_stock_ratio.value_json)).toBe(15)
    expect(Number(byKey.planning_buffer_pct.value_json)).toBe(200)
    expect(Number(byKey.alert_runway_warning_days.value_json)).toBe(21)
    // Cosmetic metadata still tracks the seed defaults.
    expect(byKey.safety_stock_ratio.label).toBe('默认安全库存比例')
  })

  it('re-inserts a missing default parameter on a later seed run without touching tuned values', async () => {
    const pool = await createTestPool()

    await pool.query("update parameters set value_json = '15' where key = 'safety_stock_ratio'")
    await pool.query("delete from parameters where key = 'customs_days'")

    await seedDatabase(pool)

    const reinserted = await pool.query<{ value_json: unknown }>(
      "select value_json from parameters where key = 'customs_days'",
    )
    const preserved = await pool.query<{ value_json: unknown }>(
      "select value_json from parameters where key = 'safety_stock_ratio'",
    )

    expect(reinserted.rowCount).toBe(1)
    expect(Number(reinserted.rows[0].value_json)).toBe(7)
    expect(Number(preserved.rows[0].value_json)).toBe(15)
  })

  it('does not recreate deleted seeded bindings or split templates when seed runs again', async () => {
    const pool = await createTestPool()

    await pool.query("delete from product_customer_bindings where id = 'PCB-SKU-001-CUST-001'")
    await pool.query("delete from customer_plan_split_templates where id = 'SPLIT-TPL-CUST-001-DEFAULT'")

    await seedDatabase(pool)

    const binding = await pool.query("select 1 from product_customer_bindings where id = 'PCB-SKU-001-CUST-001'")
    const template = await pool.query("select 1 from customer_plan_split_templates where id = 'SPLIT-TPL-CUST-001-DEFAULT'")

    expect(binding.rowCount).toBe(0)
    expect(template.rowCount).toBe(0)
  })

  it('does not overwrite existing compatible account passwords when seed runs again', async () => {
    const pool = await createTestPool()
    const changedPassword = 'ChangedJunyu123!'
    const changedPasswordHash = await hashPassword(changedPassword)

    await pool.query('update users set password_hash = $1 where username = $2', [changedPasswordHash, 'junyu'])
    await seedDatabase(pool)

    const result = await pool.query<{ password_hash: string }>('select password_hash from users where username = $1', [
      'junyu',
    ])

    expect(await verifyPassword(changedPassword, result.rows[0].password_hash)).toBe(true)
    expect(await verifyPassword('hwscjunyu123321@#', result.rows[0].password_hash)).toBe(false)
  })

  it('seeds and aligns the requested Stoka account roles once', async () => {
    const pool = await createTestPool()

    const users = await pool.query<{ username: string; role: string }>(
      `select username, role
       from users
       where username in ('junyu', 'AAstar', 'KPNSG', 'jessie', 'lizizhao', 'liangpan', 'johnson', 'wenjing')
       order by username`,
    )

    expect(Object.fromEntries(users.rows.map((row) => [row.username, row.role]))).toEqual({
      AAstar: 'upstream_china',
      KPNSG: 'upstream_singapore',
      jessie: 'sales_assistant',
      johnson: 'key_account',
      junyu: 'admin',
      liangpan: 'planner',
      lizizhao: 'sales_assistant',
      wenjing: 'key_account',
    })

    await pool.query("update users set role = 'planner' where username = 'johnson'")
    await seedDatabase(pool)

    const johnson = await pool.query<{ role: string }>("select role from users where username = 'johnson'")
    expect(johnson.rows[0].role).toBe('planner')
  })

  it('skips predictable compatible account creation in production without explicit passwords', async () => {
    const pool = await createTestPool(false)

    await seedDatabase(pool, { adminPassword: 'ProdAdmin123!', nodeEnv: 'production' })

    const compatibleUsers = await pool.query(
      "select username from users where username in ('junyu', 'AAstar', 'KPNSG', 'jessie', 'lizizhao', 'liangpan', 'johnson', 'wenjing') order by username",
    )
    const admin = await pool.query<{ password_hash: string }>("select password_hash from users where username = 'admin'")

    expect(compatibleUsers.rows).toEqual([])
    expect(await verifyPassword('ProdAdmin123!', admin.rows[0].password_hash)).toBe(true)
  })

  it('does not seed the legacy local admin when PassAuth is required', async () => {
    const pool = await createTestPool(false)
    const options = {
      adminPassword: 'ProdAdmin123!',
      nodeEnv: 'production',
      platformAuthMode: 'required',
    } as const

    await seedDatabase(pool, options)

    const admin = await pool.query("select username from users where username = 'admin'")

    expect(admin.rows).toEqual([])
  })

  it('uses explicit compatible account passwords in production seed', async () => {
    const pool = await createTestPool(false)

    await seedDatabase(pool, {
      adminPassword: 'ProdAdmin123!',
      compatibleUserPasswords: {
        junyu: 'ConfiguredJunyu123!',
        jessie: 'ConfiguredJessie123!',
        wenjing: 'ConfiguredWenjing123!',
      },
      nodeEnv: 'production',
    })

    const compatibleUsers = await pool.query<{ username: string; password_hash: string }>(
      "select username, password_hash from users where username in ('junyu', 'jessie', 'lizizhao', 'wenjing') order by username",
    )
    const passwords = Object.fromEntries(compatibleUsers.rows.map((row) => [row.username, row.password_hash]))

    expect(compatibleUsers.rows.map((row) => row.username)).toEqual(['jessie', 'junyu', 'wenjing'])
    expect(await verifyPassword('ConfiguredJunyu123!', passwords.junyu)).toBe(true)
    expect(await verifyPassword('ConfiguredJessie123!', passwords.jessie)).toBe(true)
    expect(await verifyPassword('ConfiguredWenjing123!', passwords.wenjing)).toBe(true)
    expect(await verifyPassword('hwscjunyu123321@#', passwords.junyu)).toBe(false)
  })
})
