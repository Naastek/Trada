import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import { Pool } from 'pg'
import { schemaSql } from '../server/db/schemaSql.js'
import { insertInventoryProjectionFixture } from '../tests/fixtures/inventoryProjection.js'
import { getDynamicInventory } from '../server/modules/inspection/dynamicInventoryService.js'
import { loadSupplyDemandDataset } from '../server/modules/inspection/supplyDemandDataset.js'
import { getFullMatrix, getSkuTrend } from '../server/modules/inspection/inspectionService.js'
import { runCalculation } from '../server/modules/calculation/calculationService.js'
import { getWarehouseInventoryOverview } from '../server/modules/warehouseInventory/warehouseInventoryService.js'

if (process.env.NODE_ENV !== 'test' || process.env.DATABASE_URL) {
  throw new Error('Only NODE_ENV=test without DATABASE_URL is allowed; this check creates its own temporary local PostgreSQL.')
}

const run = promisify(execFile)
const containerName = `trada-inventory-projection-${randomBytes(4).toString('hex')}`
const ownership = 'inventory-projection-regression'
let pool: Pool | undefined
let containerStartup: Promise<unknown> | undefined
let stopping = false
let cleanupPromise: Promise<void> | undefined
async function cleanup() {
  cleanupPromise ??= (async () => {
    // A signal can arrive before docker run returns. Wait for its result so
    // cleanup cannot miss a container that is still being created.
    await containerStartup?.catch(() => undefined)
    try { await pool?.end() } catch { process.exitCode = 1 }
    const found = await run('docker', ['container', 'ls', '-a', '--filter', `name=^/${containerName}$`, '--format', '{{.ID}}'])
    if (!found.stdout.trim()) return
    const inspect = await run('docker', ['inspect', containerName, '--format', '{{index .Config.Labels "com.trada.test-owner"}}'])
    assert.equal(inspect.stdout.trim(), ownership, 'never remove a resource with different ownership')
    await run('docker', ['rm', '--force', containerName])
    const residual = await run('docker', ['container', 'ls', '-a', '--filter', `name=^/${containerName}$`, '--format', '{{.ID}}'])
    assert.equal(residual.stdout.trim(), '')
    console.log(`CLEANUP ${containerName}: removed; tmpfs only, no volumes or bind mounts.`)
  })()
  await cleanupPromise
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stopping = true
    void cleanup().finally(() => process.exit(signal === 'SIGINT' ? 130 : 143))
  })
}
const query = {
  planModel: 'daily_linear' as const, from: '2026-09-07', to: '2026-09-07', mode: 'day' as const,
  horizonEnds: [], customEnds: [], layout: 'wide' as const, customerIds: [], productIds: ['PROJECTION-SKU'],
  warehouseIds: [], includeEmpty: false, filter: null, periodFilter: null, sort: [], groupBy: [], groupSort: [], pageSize: 100,
}
async function verify() {
  const password = randomBytes(24).toString('base64url')
  containerStartup = run('docker', ['run', '--detach', '--name', containerName, '--label', `com.trada.test-owner=${ownership}`,
    '--tmpfs', '/var/lib/postgresql/data:rw,noexec,nosuid,size=256m', '--publish', '127.0.0.1::5432',
    '--env', `POSTGRES_PASSWORD=${password}`, 'postgres:16'])
  await containerStartup
  if (stopping) throw new Error('PostgreSQL check interrupted during container startup')
  const mounts = await run('docker', ['inspect', containerName, '--format', '{{json .Mounts}}'])
  assert.equal(mounts.stdout.trim(), '[]')
  const portResult = await run('docker', ['port', containerName, '5432/tcp'])
  const port = Number(portResult.stdout.trim().split(':').at(-1))
  assert.ok(Number.isInteger(port) && port > 0)
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      await run('docker', ['exec', containerName, 'pg_isready', '-U', 'postgres'])
      break
    } catch {
      if (attempt === 49) throw new Error('temporary PostgreSQL startup timed out')
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 1000))
  pool = new Pool({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', password, max: 5 })
  await pool.query(schemaSql)
  await insertInventoryProjectionFixture(pool)
  const before = (await pool.query('select * from inventories order by id')).rows
  const dynamic = await getDynamicInventory(pool, { productId: 'PROJECTION-SKU', days: 30, planModel: 'daily_linear', today: '2026-09-07' })
  const east = dynamic.warehouses.find((row) => row.warehouseId === 'PROJECTION-EAST')!
  assert.equal(east.inventoryDate, '2026-09-01', 'PostgreSQL DATE must retain Shanghai business date')
  assert.equal(east.points[0].openingQtyTon, 120)
  assert.equal(east.points[0].balanceQtyTon, 120)
  const table = await loadSupplyDemandDataset(pool, query, [{ key: 'today', label: '当日', start: query.from, end: query.to }], '2026-09-07')
  const eastCell = table.rows.find((row) => row.warehouseId === 'PROJECTION-EAST')!.cells.today
  assert.equal(eastCell.openingBalanceQtyTon, 120)
  assert.equal(eastCell.projectedBalanceQtyTon, 120)
  const trend = await getSkuTrend(pool, { productId: 'PROJECTION-SKU', warehouseId: 'PROJECTION-EAST', from: query.from, to: query.to, planModel: 'daily_linear', today: '2026-09-07' })
  assert.equal(Number(trend.openingInventoryQtyTon), 120)
  assert.equal(Number(trend.points[0].inventoryBalanceQtyTon), 120)
  const scopedTrend = await getSkuTrend(pool, {
    productId: 'PROJECTION-SKU', customerIds: ['PROJECTION-CUSTOMER'],
    from: query.from, to: query.to, planModel: 'daily_linear', today: '2026-09-07',
  })
  assert.equal(Number(scopedTrend.openingInventoryQtyTon), 170)
  assert.equal(Number(scopedTrend.points[0].inventoryBalanceQtyTon), 157.5)
  // Historical multi-bucket queries add both customer-product scope values
  // and the entered-shipment reference date to this PostgreSQL statement.
  const scopedHistory = await getSkuTrend(pool, {
    productId: 'PROJECTION-SKU', customerIds: ['PROJECTION-CUSTOMER'],
    from: '2026-09-03', to: query.to, planModel: 'daily_linear', today: '2026-09-07',
  })
  assert.equal(scopedHistory.points.length, 5)
  const matrix = await getFullMatrix(pool, { productId: 'PROJECTION-SKU', warehouseId: 'PROJECTION-EAST', from: query.from, to: query.to, grain: 'day', planModel: 'daily_linear', today: '2026-09-07' })
  const matrixCell = Object.values(matrix.rows.find((row) => row.warehouseId === 'PROJECTION-EAST')!.cells)[0]
  assert.equal(Number(matrixCell.openingBalanceQtyTon), 120)
  assert.equal(Number(matrixCell.projectedBalanceQtyTon), 120)
  const overview = await getWarehouseInventoryOverview(pool, { today: '2026-09-07', horizonDays: 30, planModel: 'daily_linear' })
  const overviewRow = overview.rows.find((row) => row.warehouseId === 'PROJECTION-EAST')!
  assert.equal(overviewRow.currentInventoryQtyTon, '100.000')
  assert.deepEqual(overviewRow.demandCustomers, [])
  const isoQuery = { ...query, planModel: 'iso_week_linear' as const }
  const isoDynamic = await getDynamicInventory(pool, { productId: 'PROJECTION-SKU', days: 30, planModel: 'iso_week_linear', today: '2026-09-07' })
  assert.equal(isoDynamic.warehouses.find((row) => row.warehouseId === 'PROJECTION-EAST')!.points[0].balanceQtyTon, 120)
  const isoTable = await loadSupplyDemandDataset(pool, isoQuery, [{ key: 'today', label: '当日', start: query.from, end: query.to }], '2026-09-07')
  assert.equal(isoTable.rows.find((row) => row.warehouseId === 'PROJECTION-EAST')!.cells.today.projectedBalanceQtyTon, 120)
  const isoOptions = { productId: 'PROJECTION-SKU', warehouseId: 'PROJECTION-EAST', from: query.from, to: query.to, planModel: 'iso_week_linear', today: '2026-09-07' }
  const isoTrend = await getSkuTrend(pool, isoOptions)
  assert.equal(Number(isoTrend.points[0].inventoryBalanceQtyTon), 120)
  const isoMatrix = await getFullMatrix(pool, { ...isoOptions, grain: 'day' })
  assert.equal(Number(Object.values(isoMatrix.rows.find((row) => row.warehouseId === 'PROJECTION-EAST')!.cells)[0].projectedBalanceQtyTon), 120)
  for (const date of ['2026-09-02', '2026-09-07']) {
    await runCalculation(pool, { trigger: 'manual', actorId: 'PROJECTION-ADMIN', today: date })
    const result = await pool.query(`select coalesce(sum(allocated_qty_ton), 0) as qty from allocations
      where plan_model = 'daily_linear' and source_warehouse_id = 'PROJECTION-EAST'`)
    assert.equal(Number(result.rows[0].qty), 0)
  }
  assert.deepEqual((await pool.query('select * from inventories order by id')).rows, before)
  console.log(`PASS PostgreSQL ${(await pool.query('show server_version')).rows[0].server_version}, process TZ=${process.env.TZ}: dynamic/table/trend/matrix daily and ISO-week 120→120; no remaining East plan allocation after same-cycle orders; real inventory unchanged.`)
}
void verify().finally(cleanup).catch((error) => { console.error(error); process.exitCode = 1 })
