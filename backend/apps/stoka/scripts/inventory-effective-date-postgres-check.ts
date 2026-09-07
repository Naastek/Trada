import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import { Pool } from 'pg'
import { schemaSql } from '../server/db/schemaSql.js'
import { correctInventoryEffectiveDates } from '../server/modules/inventory/inventoryEffectiveDateService.js'
import { getWarehouseInventoryHistory } from '../server/modules/warehouseInventory/warehouseInventoryService.js'

if (process.env.NODE_ENV !== 'test' || process.env.DATABASE_URL) {
  throw new Error('Only NODE_ENV=test without DATABASE_URL is allowed; this check creates its own temporary local PostgreSQL.')
}

const run = promisify(execFile)
const containerName = `trada-inventory-date-${randomBytes(4).toString('hex')}`
const ownership = 'inventory-date-regression'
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

  const db = pool
  await db.query(`insert into products (id, product_code, product_name, product_family, specification, box_conversion_rate, status)
    values ('DATE-PROD', 'DATE-PROD', '日期修正测试产品', '测试系列', '10kg/箱', 100, 'active')`)
  const ids: string[] = []
  for (let n = 0; n < 16; n += 1) {
    const id = `DATE-${String(n).padStart(2, '0')}`
    ids.push(id)
    await db.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
      values ($1, $1, $1, '测试港', '测试区域', '港口大仓', 'active')`, [id])
    await db.query(`insert into inventories (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton,
      allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, update_time, update_source, status)
      values ($1, $1, 'DATE-PROD', 10, 7, 2, 1, 0.5, $2, $3, 'alignment', 'normal')`,
    [id, n < 2 ? '2026-08-06' : '2026-09-03', n < 2 ? '2026-08-06T00:37:04.439674Z' : '2026-09-03T04:14:38.756237Z'])
    await db.query(`insert into inventory_snapshots (id, warehouse_id, product_id, on_hand_qty_ton,
      allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, balance_date, snapshot_at, source)
      values ($1, $2, 'DATE-PROD', $3, 2, 1, $4, $5, $6, 'alignment')`,
    [`SNAP-${id}`, id, n < 2 ? 8 : 10, n < 2 ? 0 : 0.5,
      n < 2 ? '2026-08-01' : '2026-09-03', n < 2 ? '2026-08-01T12:00:00Z' : '2026-09-03T04:14:38.756237Z'])
  }
  async function expected(selectedIds = ids) {
    return (await db.query(`select id, update_time, to_char(balance_date, 'YYYY-MM-DD') as balance_date
      from inventories where id = any($1::text[]) order by id`, [selectedIds])).rows.map((row) => ({
      id: row.id, updateTime: row.update_time.toISOString(), balanceDate: row.balance_date,
    }))
  }
  async function correct(date: string, selectedIds = ids, rollback = false) {
    const expectedRows = await expected(selectedIds)
    const client = await db.connect()
    try {
      await client.query('begin')
      const result = await correctInventoryEffectiveDates(client, undefined, selectedIds,
        { balanceDate: date, reason: '合成数据日期修正验收', expectedRows })
      await client.query(rollback ? 'rollback' : 'commit')
      return result
    } catch (error) {
      await client.query('rollback')
      throw error
    } finally { client.release() }
  }
  async function quantities() {
    return (await db.query(`select id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton,
      frozen_qty_ton, safety_stock_qty_ton, update_source, status from inventories order by id`)).rows
  }
  const original = await quantities()
  const retained = (await db.query(`select * from inventory_snapshots where warehouse_id in ('DATE-00', 'DATE-01') order by id`)).rows
  const first = await correct('2026-09-01')
  assert.equal(first.length, 16)
  assert.equal(first.filter((row) => row.retainedHistorySnapshotId).length, 2)
  assert.equal(first.filter((row) => row.supersededSnapshotId).length, 14)
  assert.deepEqual(await quantities(), original)
  assert.ok((await expected()).every((row) => row.balanceDate === '2026-09-01'))
  assert.deepEqual((await db.query(`select * from inventory_snapshots where id in ('SNAP-DATE-00', 'SNAP-DATE-01') order by id`)).rows, retained)
  const history = await getWarehouseInventoryHistory(db, 'DATE-00', { productId: 'DATE-PROD' })
  assert.deepEqual(new Set(history.points.map((point) => point.id)), new Set(['SNAP-DATE-00', first[0].inventorySnapshotId]))
  const second = await correct('2026-09-02')
  assert.deepEqual(second.map((row) => row.supersededSnapshotId), first.map((row) => row.inventorySnapshotId))
  assert.deepEqual((await db.query(`select * from inventory_snapshots where id in ('SNAP-DATE-00', 'SNAP-DATE-01') order by id`)).rows, retained)
  assert.deepEqual(await quantities(), original)
  const beforeRollback = (await db.query(`select * from inventory_snapshots order by id`)).rows
  const audits = (await db.query(`select * from operation_logs order by id`)).rows
  await correct('2026-09-01', ids, true)
  assert.deepEqual((await db.query(`select * from inventory_snapshots order by id`)).rows, beforeRollback)
  assert.deepEqual((await db.query(`select * from operation_logs order by id`)).rows, audits)
  assert.ok((await expected()).every((row) => row.balanceDate === '2026-09-02'))

  // Real PostgreSQL preserves microseconds; pg-mem and JS Date cannot establish
  // this boundary. Equal/newer history must fail, one microsecond older may pass.
  await db.query(`update inventories set balance_date = '2026-08-06', update_time = '2026-08-06T12:00:00.123456Z'
    where id = 'DATE-00'`)
  for (const timestamp of ['2026-08-06T12:00:00.123456Z', '2026-08-06T12:00:00.123457Z']) {
    await db.query(`update inventory_snapshots set balance_date = '2026-08-01', on_hand_qty_ton = 8,
      snapshot_at = $2 where id = $1`, [second[0].inventorySnapshotId, timestamp])
    await assert.rejects(correct('2026-09-01', ['DATE-00']), (error: unknown) =>
      error instanceof Error && 'status' in error && error.status === 409)
  }
  await db.query(`update inventory_snapshots set snapshot_at = '2026-08-06T12:00:00.123455Z'
    where id = $1`, [second[0].inventorySnapshotId])
  const precise = await correct('2026-09-01', ['DATE-00'])
  assert.equal(precise[0].retainedHistorySnapshotId, second[0].inventorySnapshotId)
  assert.deepEqual(await quantities(), original)
  console.log('PASS PostgreSQL 16: mixed 16-row correction; quantities unchanged; 2 older histories preserved; 14 matched snapshots superseded; historical reads, repeated correction, rollback, audits and microsecond chronology verified.')
}
try { await verify() } finally { await cleanup() }
