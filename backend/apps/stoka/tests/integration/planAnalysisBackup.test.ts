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

it('restores plan source state and accepts older backups without that field', async () => {
  const { app, pool } = await createSeededTestApp()
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  const state = { active: 'feishu_bitable:test', tables: { 'test-table': 'feishu_bitable:test' } }
  await pool.query(`insert into feishu_bitable_settings (id, plan_source_state_json) values ('default', $1::jsonb)`,
    [JSON.stringify(state)])
  const backup = await agent.post('/api/backups').send({}).expect(201)
  const payload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8'))
  expect(payload.tables.feishu_bitable_settings[0].plan_source_state_json).toEqual(state)
  await pool.query("update feishu_bitable_settings set plan_source_state_json = null")
  await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)
  const sourceState = async () => (await pool.query("select plan_source_state_json from feishu_bitable_settings where id = 'default'"))
    .rows[0].plan_source_state_json
  expect(await sourceState()).toEqual(state)

  delete payload.tables.feishu_bitable_settings[0].plan_source_state_json
  const imported = await agent.post('/api/backups/import')
    .attach('file', Buffer.from(JSON.stringify(payload)), 'old-plan-backup.json').expect(201)
  await agent.post(`/api/backups/${imported.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)
  expect(await sourceState()).toBeNull()
})
