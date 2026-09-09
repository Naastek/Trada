// Reproducible checks against an empty, task-owned local PostgreSQL database.
import assert from 'node:assert/strict'
import { Pool } from 'pg'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createBackup } from '../server/modules/backup/backupService.js'
import { schemaSql } from '../server/db/schemaSql.js'
import { refreshFuturePlanAnalysisBaselineCandidates, sealEligiblePlanAnalysisBaselines } from '../server/modules/planAnalysis/planAnalysisBaselineService.js'
import { getPlanAnalysis } from '../server/modules/planAnalysis/planAnalysisService.js'
import { feishuBitableSourceKey } from '../server/modules/feishuBitable/feishuBitableContract.js'
import { MOCK_BITABLE_APP_TOKEN, MOCK_FIELD_MAPPING, MOCK_ORDER_TABLE_ID, MOCK_PLAN_TABLE_ID } from '../server/modules/feishuBitable/feishuBitableMockFixture.js'
import { withPlanAnalysisReadSnapshot } from '../server/modules/planAnalysis/planAnalysisReadSnapshot.js'

const connectionString = process.env.PLAN_ANALYSIS_TEST_DATABASE_URL
if (process.env.NODE_ENV !== 'test' || !connectionString || process.env.DATABASE_URL) {
  throw new Error('Use NODE_ENV=test and PLAN_ANALYSIS_TEST_DATABASE_URL only; DATABASE_URL must be absent')
}
const target = new URL(connectionString)
if (!['127.0.0.1', 'localhost'].includes(target.hostname) || !/^\/plan_analysis_test_[a-z0-9_]+$/.test(target.pathname)) {
  throw new Error('Refusing a non-local or non-disposable plan-analysis database')
}
const pool = new Pool({ connectionString, max: 3 })
try {
  const tables = await pool.query("select table_name from information_schema.tables where table_schema = 'public'")
  assert.equal(tables.rowCount, 0, 'The dedicated test database must be empty')
  await pool.query(schemaSql)
  const planSource = feishuBitableSourceKey(MOCK_BITABLE_APP_TOKEN, MOCK_PLAN_TABLE_ID, MOCK_FIELD_MAPPING.plans)!
  const orderSource = feishuBitableSourceKey(MOCK_BITABLE_APP_TOKEN, MOCK_ORDER_TABLE_ID, MOCK_FIELD_MAPPING.orders)!
  await pool.query(`insert into customers (id,customer_code,customer_name) values ('C1','TEST-C1','测试客户');
    insert into products (id,product_code,product_name,product_family,specification,box_weight_kg,box_conversion_rate,status)
      values ('P1','TEST-P1','测试产品','测试','10kg/箱',10,0.01,'active');
    insert into warehouses (id,warehouse_code,warehouse_name,port_name,region,warehouse_type,status)
      values ('W1','TEST-W1','测试仓库','上海','华东','港口大仓','active')`)
  await pool.query(`insert into feishu_bitable_settings (id,bitable_app_token,plan_table_id,order_table_id,field_mapping_json)
    values ('default',$1,$2,$3,$4::jsonb)`, [MOCK_BITABLE_APP_TOKEN, MOCK_PLAN_TABLE_ID, MOCK_ORDER_TABLE_ID, JSON.stringify(MOCK_FIELD_MAPPING)])
  await pool.query(`insert into customer_plans (id,customer_id,product_id,plan_start_date,plan_end_date,total_qty_ton,total_box_qty,source,status,feishu_record_id)
    values ('PLAN','C1','P1','2026-09-30','2026-10-01',0.02,2,$1,'active','TEST-PLAN')`, [planSource])
  await pool.query(`insert into customer_plan_splits (id,plan_id,customer_id,warehouse_id,product_id,split_qty_ton,split_box_qty)
    values ('SPLIT','PLAN','C1','W1','P1',0.02,2)`)
  await pool.query(`insert into actual_pickups (id,customer_id,warehouse_id,product_id,outbound_date,qty_ton,box_qty,status,source,feishu_record_id)
    values ('ORDER','C1','W1','P1','2026-10-01',0.01,1,'posted',$1,'TEST-ORDER')`, [orderSource])
  const analysis = await withPlanAnalysisReadSnapshot(pool, (client) => getPlanAnalysis(client,
    { fromMonth: '2026-09', toMonth: '2026-10' },
    { id: 'TEST-ADMIN', username: 'test-admin', displayName: '测试管理员', role: 'admin' }, '2026-11-01'))
  assert.equal(analysis.rows.find((row) => row.month === '2026-10')?.planQtyTon, '0.010')
  assert.equal(analysis.rows.find((row) => row.month === '2026-10')?.orderQtyTon, '0.010')
  assert.equal(analysis.rows.find((row) => row.month === '2026-09')?.orderQtyTon, '0.000')
  assert.equal(analysis.rows.find((row) => row.month === '2026-10')?.planDetails[0]?.planEndDate, '2026-10-01')
  await refreshFuturePlanAnalysisBaselineCandidates(pool, 'TEST-SOURCE-A', new Date('2026-09-30T15:59:00Z'))
  const transaction = await pool.connect()
  try {
    await transaction.query('begin')
    assert.ok((await sealEligiblePlanAnalysisBaselines(transaction, undefined, new Date('2026-09-30T16:01:00Z'))).includes('2026-10'))
    await transaction.query('rollback')
  } finally { transaction.release() }
  assert.equal((await pool.query("select state from plan_analysis_month_baselines where month='2026-10-01' and source_key='TEST-SOURCE-A'")).rows[0].state, 'candidate')
  assert.ok((await sealEligiblePlanAnalysisBaselines(pool, undefined, new Date('2026-09-30T16:01:00Z'))).includes('2026-10'))
  const frozen = (await pool.query("select * from plan_analysis_month_baselines where month='2026-10-01' and source_key='TEST-SOURCE-A'")).rows[0]
  await refreshFuturePlanAnalysisBaselineCandidates(pool, 'TEST-SOURCE-A', new Date('2026-09-30T15:59:30Z'))
  assert.deepEqual((await pool.query("select * from plan_analysis_month_baselines where month='2026-10-01' and source_key='TEST-SOURCE-A'")).rows[0], frozen)
  await withPlanAnalysisReadSnapshot(pool, async (client) => {
    const before = await client.query('select month, source_key, state from plan_analysis_month_baselines order by month, source_key')
    await refreshFuturePlanAnalysisBaselineCandidates(pool, 'TEST-SOURCE-B', new Date('2026-09-30T15:59:00Z'))
    const after = await client.query('select month, source_key, state from plan_analysis_month_baselines order by month, source_key')
    assert.deepEqual(after.rows, before.rows, 'Concurrent committed writes must not enter the active read snapshot')
    assert.equal((await client.query('show transaction_read_only')).rows[0].transaction_read_only, 'on')
    assert.equal((await client.query('show transaction_isolation')).rows[0].transaction_isolation, 'repeatable read')
  })
  assert.equal((await pool.query("select source_key from plan_analysis_month_baselines where month='2026-10-01'")).rowCount, 2)
  await refreshFuturePlanAnalysisBaselineCandidates(pool, planSource, new Date('2026-09-30T15:59:00Z'))
  const backupDirectory = await mkdtemp(path.join(tmpdir(), 'plan-analysis-backup-check-'))
  try {
    const backup = await createBackup(pool, undefined, 'manual', { directory: backupDirectory })
    const payload = JSON.parse(await readFile(backup.filePath, 'utf8')) as { tables: Record<string, Array<Record<string, unknown>>> }
    const baselines = payload.tables.plan_analysis_month_baselines!
    const stored = baselines.find((row) => row.month === '2026-10-01' && row.source_key === planSource)!
    assert.equal(stored.captured_business_date, '2026-09-30')
    assert.equal((stored.rows_json as Array<{ planQtyTon: number }>)[0]?.planQtyTon, 0.01)
    assert.deepEqual(baselines.find((row) => row.month === '2026-10-01' && row.source_key === 'TEST-SOURCE-A')?.rows_json, [])
  } finally { await rm(backupDirectory, { recursive: true, force: true }) }
  console.log('PASS: SQL date-only plans/orders, Beijing month boundary, rollback, immutable frozen source, composite identity, repeatable-read/read-only snapshot and backup date/JSON serialization')
} finally { await pool.end() }
