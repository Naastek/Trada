// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createTestPool } from '../fixtures/testDb'
import { seedDatabase } from '../../server/db/seed'
import { hashPassword, verifyPassword } from '../../server/modules/auth/password'

function sortZh(values: string[]) {
  return [...values].sort((left, right) => left.localeCompare(right, 'zh-Hans-CN'))
}

function groupDcNamesByWarehouse(rows: Array<{ dc_name: string; warehouse_id: string }>) {
  const grouped: Record<string, string[]> = {}
  for (const row of rows) {
    const dcName = row.dc_name.replace(/^塔斯汀/, '').replace(/\s*DC$/i, '').trim()
    grouped[row.warehouse_id] = grouped[row.warehouse_id] ?? []
    grouped[row.warehouse_id].push(dcName)
  }
  return Object.fromEntries(Object.entries(grouped).map(([warehouseId, dcNames]) => [warehouseId, sortZh(dcNames)]))
}

describe('seed data', () => {
  it('creates products, customers, bindings, owned DCs, warehouses, routes and admin user', async () => {
    const pool = await createTestPool()

    const products = await pool.query('select count(*)::int as count from products')
    const seededProducts = await pool.query(
      `select id, product_name, specification, box_weight_kg, box_conversion_rate
       from products
       order by id`,
    )
    const customers = await pool.query('select count(*)::int as count from customers')
    const bindings = await pool.query('select count(*)::int as count from product_customer_bindings')
	    const seededBindings = await pool.query(
	      `select id
	       from product_customer_bindings
	       order by id`,
	    )
    const dcs = await pool.query('select count(*)::int as count from customer_dcs')
    const warehouses = await pool.query('select count(*)::int as count from warehouses')
    const warehousePorts = await pool.query(
      'select warehouse_name, port_name, warehouse_type from warehouses order by warehouse_code',
    )
    const defaultRoutes = await pool.query(
      "select count(*)::int as count from customer_dc_warehouse_routes where route_role = 'default' and status = 'active'",
    )
    const inactiveZhengxinSampleDcs = await pool.query(
      `select count(*)::int as count
       from customer_dcs
       where customer_id = 'CUST-002'
         and id in ('ZX-DC-001', 'ZX-DC-002', 'ZX-DC-003', 'ZX-DC-004', 'ZX-DC-005')
         and status = 'active'`,
    )
    const zhengxinCityRoutes = await pool.query(
      `select dc.dc_name, r.warehouse_id
       from customer_dcs dc
       join customer_dc_warehouse_routes r on r.customer_id = dc.customer_id and r.dc_id = dc.id
       where dc.customer_id = 'CUST-002'
         and dc.status = 'active'
         and r.route_role = 'default'
         and r.status = 'active'
       order by dc.dc_code`,
    )
    const activeDefaultRoutesByDc = await pool.query(
      `select customer_id, dc_id, count(*)::int as count
       from customer_dc_warehouse_routes
       where route_role = 'default' and status = 'active'
       group by customer_id, dc_id`,
    )
    const tastienDemandSplitRatios = await pool.query(
      `select demand_split_ratio
       from customer_dcs
       where customer_id = 'CUST-001'
       order by id`,
    )
    const legacyTastienSampleDcs = await pool.query(
      `select count(*)::int as count
       from customer_dcs
       where customer_id = 'CUST-001'
         and id in ('TST-DC-001', 'TST-DC-002', 'TST-DC-003', 'TST-DC-004', 'TST-DC-005')`,
    )
    const tastienCityRoutes = await pool.query<{ dc_name: string; warehouse_id: string }>(
      `select dc.dc_name, r.warehouse_id
       from customer_dcs dc
       join customer_dc_warehouse_routes r on r.customer_id = dc.customer_id and r.dc_id = dc.id
       where dc.customer_id = 'CUST-001'
         and dc.status = 'active'
         and r.route_role = 'default'
         and r.status = 'active'
       order by dc.dc_code`,
    )
    const backupRoutes = await pool.query(
      "select count(*)::int as count from customer_dc_warehouse_routes where route_role = 'backup'",
    )
    const parameterLabels = await pool.query(
      "select key, label, value_json from parameters where key in ('production_days', 'safety_stock_ratio') order by key",
    )
    const removedParameters = await pool.query(
      "select key from parameters where key in ('planning_horizon_days', 'safety_stock_days', 'shipment_delay_alert_days') order by key",
    )
    const users = await pool.query("select count(*)::int as count from users where username = 'admin'")

    expect(products.rows[0].count).toBe(2)
    expect(
      seededProducts.rows.map((row) => ({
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
    expect(customers.rows[0].count).toBe(2)
	    expect(bindings.rows[0].count).toBe(2)
	    expect(seededBindings.rows).toEqual([{ id: 'PCB-SKU-001-CUST-001' }, { id: 'PCB-SKU-002-CUST-002' }])
    expect(dcs.rows[0].count).toBe(54)
    expect(warehouses.rows[0].count).toBe(10)
    expect(warehousePorts.rows.map((row) => row.port_name)).toEqual([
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
    expect(warehousePorts.rows.map((row) => row.warehouse_name)).toEqual([
      '福建厦门仓',
      '上海仓',
      '重庆仓',
      '湖北武汉仓',
      '天津新港仓',
      '山东青岛仓',
      '广州黄埔仓',
      '深圳蛇口仓',
      '辽宁大连仓',
      '江苏南京仓',
    ])
    expect(new Set(warehousePorts.rows.map((row) => row.warehouse_type))).toEqual(new Set(['星双耀港口大仓']))
    expect(defaultRoutes.rows[0].count).toBe(54)
    expect(activeDefaultRoutesByDc.rows.every((row) => Number(row.count) === 1)).toBe(true)
    expect(tastienDemandSplitRatios.rows.map((row) => Number(row.demand_split_ratio))).toEqual(Array(21).fill(0))
    expect(legacyTastienSampleDcs.rows[0].count).toBe(0)
    expect(groupDcNamesByWarehouse(tastienCityRoutes.rows)).toEqual({
      'WH-001': sortZh(['苏州', '嘉兴', '丽水', '南京']),
      'WH-002': sortZh(['咸阳', '南昌', '合肥', '驻马店', '郑州']),
      'WH-003': ['赣州'],
      'WH-004': sortZh(['天津', '北京', '沈阳', '长春', '哈尔滨', '呼和浩特', '乌鲁木齐']),
      'WH-005': sortZh(['济南', '徐州', '青岛']),
      'WH-007': ['兰州'],
    })
    expect(inactiveZhengxinSampleDcs.rows[0].count).toBe(0)
    expect(zhengxinCityRoutes.rows).toEqual([
      { dc_name: '正新鸡排长沙 DC', warehouse_id: 'WH-002' },
      { dc_name: '正新鸡排成都 DC', warehouse_id: 'WH-007' },
      { dc_name: '正新鸡排重庆 DC', warehouse_id: 'WH-007' },
      { dc_name: '正新鸡排佛山 DC', warehouse_id: 'WH-003' },
      { dc_name: '正新鸡排贵阳 DC', warehouse_id: 'WH-007' },
      { dc_name: '正新鸡排海口 DC', warehouse_id: 'WH-003' },
      { dc_name: '正新鸡排邯郸 DC', warehouse_id: 'WH-004' },
      { dc_name: '正新鸡排杭州 DC', warehouse_id: 'WH-001' },
      { dc_name: '正新鸡排合肥 DC', warehouse_id: 'WH-001' },
      { dc_name: '正新鸡排呼和浩特 DC', warehouse_id: 'WH-004' },
      { dc_name: '正新鸡排虎门 DC', warehouse_id: 'WH-003' },
      { dc_name: '正新鸡排济南 DC', warehouse_id: 'WH-005' },
      { dc_name: '正新鸡排荆门 DC', warehouse_id: 'WH-002' },
      { dc_name: '正新鸡排晋江 DC', warehouse_id: 'WH-006' },
      { dc_name: '正新鸡排昆明 DC', warehouse_id: 'WH-007' },
      { dc_name: '正新鸡排兰州 DC', warehouse_id: 'WH-007' },
      { dc_name: '正新鸡排南昌 DC', warehouse_id: 'WH-002' },
      { dc_name: '正新鸡排南宁 DC', warehouse_id: 'WH-003' },
      { dc_name: '正新鸡排南通 DC', warehouse_id: 'WH-001' },
      { dc_name: '正新鸡排宁波 DC', warehouse_id: 'WH-001' },
      { dc_name: '正新鸡排上海 DC', warehouse_id: 'WH-001' },
      { dc_name: '正新鸡排沈阳 DC', warehouse_id: 'WH-004' },
      { dc_name: '正新鸡排松江 DC', warehouse_id: 'WH-001' },
      { dc_name: '正新鸡排太原 DC', warehouse_id: 'WH-004' },
      { dc_name: '正新鸡排天津 DC', warehouse_id: 'WH-004' },
      { dc_name: '正新鸡排温州 DC', warehouse_id: 'WH-001' },
      { dc_name: '正新鸡排武汉 DC', warehouse_id: 'WH-002' },
      { dc_name: '正新鸡排乌鲁木齐 DC', warehouse_id: 'WH-004' },
      { dc_name: '正新鸡排西安 DC', warehouse_id: 'WH-007' },
      { dc_name: '正新鸡排徐州 DC', warehouse_id: 'WH-005' },
      { dc_name: '正新鸡排郑州 DC', warehouse_id: 'WH-002' },
      { dc_name: '正新鸡排镇江 DC', warehouse_id: 'WH-001' },
      { dc_name: '正新鸡排诸城 DC', warehouse_id: 'WH-005' },
    ])
    expect(backupRoutes.rows[0].count).toBe(0)
    expect(parameterLabels.rows).toEqual([
      { key: 'production_days', label: '上游准备周期', value_json: 15 },
      { key: 'safety_stock_ratio', label: '默认安全库存比例', value_json: 10 },
    ])
    expect(removedParameters.rows).toEqual([])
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
    await pool.query(
      `update customer_dc_warehouse_routes
       set route_role = 'backup', priority = 9, status = 'inactive'
       where id = 'ROUTE-TST-DC-SUZHOU-WH-001'`,
    )

    await seedDatabase(pool)

    const product = await pool.query(
      `select product_name, specification, box_weight_kg, box_conversion_rate
       from products where id = 'SKU-001'`,
    )
    expect(product.rows[0]).toMatchObject({
      product_name: '用户修改产品',
      specification: '12kg/箱',
    })
    expect(Number(product.rows[0].box_weight_kg)).toBe(12)
    expect(Number(product.rows[0].box_conversion_rate)).toBe(83.333)

    const customer = await pool.query("select customer_name from customers where id = 'CUST-001'")
    expect(customer.rows[0].customer_name).toBe('用户修改客户')

    const route = await pool.query(
      `select route_role, priority, status
       from customer_dc_warehouse_routes where id = 'ROUTE-TST-DC-SUZHOU-WH-001'`,
    )
    expect(route.rows[0]).toMatchObject({ route_role: 'backup', priority: 9, status: 'inactive' })
  })

  it('hard deletes legacy Tastien sample DCs when seed runs against existing data', async () => {
    const pool = await createTestPool()

    await pool.query(
      `insert into customer_dcs (id, customer_id, dc_code, dc_name, region, safety_stock_ratio, demand_split_ratio, status)
       values ('TST-DC-001', 'CUST-001', 'TST-DC-001', '塔斯汀华东 DC', '未分区', 0, 20, 'active')`,
    )
    await pool.query(
      `insert into customer_dc_warehouse_routes
        (id, customer_id, dc_id, warehouse_id, route_role, priority, transport_days, status)
       values ('ROUTE-TST-DC-001-WH-001', 'CUST-001', 'TST-DC-001', 'WH-001', 'default', 1, 2, 'active')`,
    )
    await pool.query(
      `insert into customer_plans
        (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, planning_buffer_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton)
       values ('PLAN-LEGACY-TST', 'CUST-001', 'SKU-001', '2026-06-01', '2026-06-01', 16, 1000, 120, 19.2, 3.2)`,
    )
    await pool.query(
      `insert into customer_plan_splits
        (id, plan_id, customer_id, dc_id, warehouse_id, product_id, split_qty_ton, split_box_qty, buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
       values ('SPLIT-LEGACY-TST', 'PLAN-LEGACY-TST', 'CUST-001', 'TST-DC-001', 'WH-001', 'SKU-001', 16, 1000, 19.2, 1200, 3.2)`,
    )
    await pool.query("delete from seed_data_migrations where migration_name = 'tastien_city_dc_default_routes_2026_05_07'")

    await seedDatabase(pool)

    const legacyRows = await pool.query(
      `select id
       from customer_dcs
       where customer_id = 'CUST-001'
         and id in ('TST-DC-001', 'TST-DC-002', 'TST-DC-003', 'TST-DC-004', 'TST-DC-005')`,
    )
    const legacyRoutes = await pool.query(
      `select id
       from customer_dc_warehouse_routes
       where customer_id = 'CUST-001'
         and dc_id in ('TST-DC-001', 'TST-DC-002', 'TST-DC-003', 'TST-DC-004', 'TST-DC-005')`,
    )
    const migratedSplit = await pool.query(
      `select dc_id, warehouse_id
       from customer_plan_splits
       where id = 'SPLIT-LEGACY-TST'`,
    )

    expect(legacyRows.rows).toEqual([])
    expect(legacyRoutes.rows).toEqual([])
    expect(migratedSplit.rows).toEqual([{ dc_id: 'TST-DC-SUZHOU', warehouse_id: 'WH-001' }])
  })

	  it('does not recreate a deleted customer supplied product when seed runs again', async () => {
	    const pool = await createTestPool()

	    await pool.query("delete from product_customer_bindings where id = 'PCB-SKU-001-CUST-001'")
	    await seedDatabase(pool)

	    const binding = await pool.query("select 1 from product_customer_bindings where id = 'PCB-SKU-001-CUST-001'")
	    expect(binding.rowCount).toBe(0)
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

  it('skips predictable compatible account creation in production without explicit passwords', async () => {
    const pool = await createTestPool(false)

    await seedDatabase(pool, { adminPassword: 'ProdAdmin123!', nodeEnv: 'production' })

    const compatibleUsers = await pool.query(
      "select username from users where username in ('junyu', 'jessie', 'lizizhao') order by username",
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
      },
      nodeEnv: 'production',
    })

    const compatibleUsers = await pool.query<{ username: string; password_hash: string }>(
      "select username, password_hash from users where username in ('junyu', 'jessie', 'lizizhao') order by username",
    )
    const passwords = Object.fromEntries(compatibleUsers.rows.map((row) => [row.username, row.password_hash]))

    expect(compatibleUsers.rows.map((row) => row.username)).toEqual(['jessie', 'junyu'])
    expect(await verifyPassword('ConfiguredJunyu123!', passwords.junyu)).toBe(true)
    expect(await verifyPassword('ConfiguredJessie123!', passwords.jessie)).toBe(true)
    expect(await verifyPassword('hwscjunyu123321@#', passwords.junyu)).toBe(false)
  })
})
