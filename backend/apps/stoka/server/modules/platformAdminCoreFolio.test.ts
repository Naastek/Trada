import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from '../createApp.js'
import { resetCoreFolioTableCache } from './masterData/coreFolioCatalog.js'

describe('Stoka platformAdminRoutes Core PG customer enrichment & /api/health', () => {
  it('enriches /internal/platform/customers with latest Folio group name and exposes unified /api/health', async () => {
    resetCoreFolioTableCache()
    const db = newDb()
    const { Pool } = db.adapters.createPg()
    const pool = new Pool()
    await pool.query('create schema if not exists folio')
    await pool.query(`
      create table customers (
        id text primary key,
        customer_code text not null,
        customer_name text not null
      );
      create table folio.records (
        id text primary key,
        kind text not null,
        code text,
        availability text not null default 'available',
        fields jsonb not null default '{}'::jsonb
      );
    `)
    await pool.query(
      `insert into customers (id, customer_code, customer_name)
       values ('cust-folio-1', 'FG-900001', '旧集团名称')`,
    )
    await pool.query(
      `insert into folio.records (id, kind, code, availability, fields)
       values ('cust-folio-1', 'groups', 'FG-900001', 'available', '{"集团名称":"Folio 改名后集团","往来角色":["客户"],"资料状态":"正常"}'::jsonb)`,
    )

    const app = createApp({
      pool,
      useMemorySession: true,
      platformAuthMode: 'required',
      internalPlatformToken: 'internal-secret',
    })

    const healthRes = await request(app).get('/api/health').expect(200)
    expect(healthRes.body).toEqual({
      status: 'ok',
      app: 'stoka',
      runtimeEnabled: true,
      ok: true,
    })

    const customersRes = await request(app)
      .get('/internal/platform/customers')
      .set('x-trada-internal-token', 'internal-secret')
      .expect(200)

    const renamed = (customersRes.body.customers as Array<{ id: string; name: string }>).find(
      (item) => item.id === 'cust-folio-1',
    )
    expect(renamed).toEqual({ id: 'cust-folio-1', name: 'Folio 改名后集团', status: 'active' })
  })
})
