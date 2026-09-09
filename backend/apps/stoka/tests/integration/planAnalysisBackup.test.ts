// @vitest-environment node
import { readFile } from 'node:fs/promises'
import request from 'supertest'
import { expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'

it('round-trips frozen plan analysis JSON arrays, including an explicit empty source baseline', async () => {
  const { app, pool } = await createSeededTestApp()
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  const rows = [{ month: '2026-09-01', customerId: 'C1', productId: 'P1', warehouseId: 'W1', planQtyTon: 0,
    planDetails: [{ planId: 'PLAN-1', splitId: 'SPLIT-1', qtyTon: 0 }] }]
  for (const [source, contents] of [['TEST-SOURCE-A', rows], ['TEST-SOURCE-B', []]] as const) {
    await pool.query(`insert into plan_analysis_month_baselines
      (month,state,source_key,captured_business_date,row_count,rows_json)
      values ('2026-09-01','frozen',$1,'2026-08-31',$2,$3::jsonb)`, [source, contents.length, JSON.stringify(contents)])
  }
  const backup = await agent.post('/api/backups').send({}).expect(201)
  const payload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8'))
  expect(payload.tables.plan_analysis_month_baselines).toEqual(expect.arrayContaining([
    expect.objectContaining({ source_key: 'TEST-SOURCE-A', rows_json: rows }),
    expect.objectContaining({ source_key: 'TEST-SOURCE-B', rows_json: [] }),
  ]))
  await pool.query("update plan_analysis_month_baselines set rows_json='[]'::jsonb, row_count=0")
  await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)
  const restored = await pool.query('select source_key, row_count, rows_json from plan_analysis_month_baselines order by source_key')
  expect(restored.rows).toEqual([
    { source_key: 'TEST-SOURCE-A', row_count: 1, rows_json: rows },
    { source_key: 'TEST-SOURCE-B', row_count: 0, rows_json: [] },
  ])
})
