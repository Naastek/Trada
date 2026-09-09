import { describe, expect, it, vi } from 'vitest'
import bcrypt from 'bcrypt'
import { createSnapshotCapableTestPool, createTestPool } from './testDb'
import { TEST_ONLY_PASSWORDS } from './testCredentials'

describe('isolated seeded database leases', () => {
  it('restores data and real password hashes while refusing expired handles', async () => {
    const first = await createSnapshotCapableTestPool()
    const client = await first.pool.connect()
    const snapshot = first.snapshot()
    const original = await first.pool.query("select password_hash from users where id = 'USER-ADMIN'")
    const hash = original.rows[0].password_hash as string
    expect(bcrypt.getRounds(hash)).toBe(12)
    expect(await bcrypt.compare(TEST_ONLY_PASSWORDS.admin, hash)).toBe(true)
    expect(await bcrypt.compare('wrong-test-password', hash)).toBe(false)
    await first.pool.query("update users set password_hash = 'changed', status = 'disabled' where id = 'USER-ADMIN'")
    await client.query("delete from parameters where key = 'demand_consumption_lookback_days'")
    client.release()
    await first.pool.end()
    await first.pool.end()

    const second = await createTestPool()
    expect((await second.query("select password_hash, status from users where id = 'USER-ADMIN'")).rows)
      .toEqual([{ password_hash: hash, status: 'active' }])
    expect((await second.query("select value_json from parameters where key = 'demand_consumption_lookback_days'")).rows)
      .toEqual([{ value_json: 30 }])
    expect(() => first.pool.query('select 1')).toThrow('lease is closed')
    expect(() => client.query('select 1')).toThrow('lease is closed')
    expect(() => snapshot.restore()).toThrow('lease is closed')
    expect(() => first.snapshot()).toThrow('lease is closed')
    await expect(first.pool.connect()).rejects.toThrow('lease is closed')
  })

  it('keeps simultaneously open databases independent, including rollback snapshots', async () => {
    const [first, second] = await Promise.all([createSnapshotCapableTestPool(), createTestPool()])
    const snapshot = first.snapshot()
    await first.pool.query("update users set display_name = 'FIRST' where id = 'USER-ADMIN'")
    await second.query("update users set display_name = 'SECOND' where id = 'USER-ADMIN'")
    snapshot.restore()
    expect((await first.pool.query("select display_name from users where id = 'USER-ADMIN'")).rows[0].display_name).toBe('管理员')
    expect((await second.query("select display_name from users where id = 'USER-ADMIN'")).rows[0].display_name).toBe('SECOND')
  })

  it('does not expose mutable JSON or Date references from the saved baseline', async () => {
    const first = await createTestPool()
    await first.query("update parameters set value_json = '{\"SHANGHAI\":\"WH-001\"}'::jsonb where key='demand_consumption_lookback_days'")
    const result = await first.query("select value_json, updated_at from parameters where key='demand_consumption_lookback_days'")
    const expected = structuredClone(result.rows[0])
    result.rows[0].value_json.SHANGHAI = 'MUTATED'
    result.rows[0].updated_at.setUTCFullYear(2099)
    const client = await first.connect()
    const clientResult = await client.query("select updated_at from parameters where key='demand_consumption_lookback_days'")
    clientResult.rows[0].updated_at.setUTCFullYear(2098)
    const bytes = Buffer.from('fixture')
    const byteResult = await client.query('select $1::bytea as payload', [bytes])
    expect(Buffer.isBuffer(byteResult.rows[0].payload)).toBe(true)
    expect(byteResult.rows[0].payload).toEqual(bytes)
    expect((await first.query("select value_json, updated_at from parameters where key='demand_consumption_lookback_days'")).rows[0]).toEqual(expected)
    client.release()
    await first.end()
    const second = await createTestPool()
    expect((await second.query("select value_json from parameters where key='demand_consumption_lookback_days'")).rows[0]).toEqual({ value_json: 30 })
  })

  it('discards schema mutations and always creates unseeded databases from migrations', async () => {
    const first = await createTestPool()
    const client = await first.connect()
    await client.query('create table fixture_only (id text)')
    client.release()
    await first.end()
    const second = await createTestPool()
    await expect(second.query('select * from fixture_only')).rejects.toThrow()
    const empty = await createTestPool(false)
    expect((await empty.query('select * from users')).rows).toEqual([])
    await empty.query("insert into users (id, username, display_name, role, password_hash, status) values ('FIXTURE', 'fixture', 'fixture', 'admin', 'fixture', 'active')")
    await empty.end()
    expect((await (await createTestPool(false)).query('select * from users')).rows).toEqual([])
  })

  it('creates fresh seeded timestamps under a mocked clock', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2030-01-02T03:04:05Z'))
    try {
      const pool = await createTestPool()
      const result = await pool.query("select created_at from users where id = 'USER-ADMIN'")
      expect(result.rows[0].created_at).toEqual(new Date('2030-01-02T03:04:05Z'))
      await pool.end()
    } finally {
      vi.useRealTimers()
    }
    const pool = await createTestPool()
    const result = await pool.query("select created_at from users where id = 'USER-ADMIN'")
    expect(result.rows[0].created_at.getUTCFullYear()).not.toBe(2030)
  })
})
