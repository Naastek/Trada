import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import request from 'supertest'
import type { Repository } from './repository'
import { describe, expect, it } from 'vitest'
import { adminUsername, initialPasswordFor, createTestRepository, legacyPasswordHash, registerCreateAppTestFixture } from '../tests/fixtures/createAppTestFixture'

let repository: Repository
let tempDir = ''
const { createTestApp } = registerCreateAppTestFixture({
  onSetup: (state) => {
    repository = state.repository
    tempDir = state.tempDir
  },
  currentRepository: () => repository,
})

describe('createApp', () => {
  it('preserves legacy contracts with blank customer ids during schema startup and flags them for repair', () => {
    const sqlitePath = join(tempDir, 'legacy-contracts.sqlite')
    repository.close()

    const db = new DatabaseSync(sqlitePath)
    db.exec(`
      create table contracts (
        id text primary key,
        customer_id text not null default '',
        contract_number text not null unique,
        contract_type text not null default 'general',
        added_date text not null default '',
        description text not null default ''
      );
    `)
    db.prepare(
      `insert into contracts(id, customer_id, contract_number, contract_type, added_date, description)
       values(?, ?, ?, ?, ?, ?)`,
    ).run('contract-legacy-orphan', '', 'LEGACY-ORPHAN-001', 'general', '', '缺客户归属的历史合同')
    db.close()

    repository = createTestRepository(sqlitePath)

    const inspected = new DatabaseSync(sqlitePath)
    const preserved = inspected
      .prepare(
        `select
           id,
           customer_id as customerId,
           contract_number as contractNumber,
           description
         from contracts
         where id = ?`,
      )
      .get('contract-legacy-orphan')
    const repairFlag = inspected
      .prepare("select value from repository_metadata where key = 'contracts_missing_customer_id_ids'")
      .get() as { value: string } | undefined
    inspected.close()

    expect(preserved).toEqual({
      id: 'contract-legacy-orphan',
      customerId: '',
      contractNumber: 'LEGACY-ORPHAN-001',
      description: '缺客户归属的历史合同',
    })
    expect(repairFlag).toEqual({ value: JSON.stringify(['contract-legacy-orphan']) })
  })

  it('migrates existing products to require contracts by default', () => {
    const sqlitePath = join(tempDir, 'legacy-products.sqlite')
    repository.close()

    const db = new DatabaseSync(sqlitePath)
    db.exec(`
      create table products (
        id text primary key,
        official_name text not null,
        alias_name text not null default '',
        specification text not null default '',
        unit text not null default ''
      );
    `)
    db.prepare(
      `insert into products(id, official_name, alias_name, specification, unit)
       values(?, ?, ?, ?, ?)`,
    ).run('product-legacy', '历史产品', '历史别称', '10kg/箱', '箱')
    db.close()

    repository = createTestRepository(sqlitePath)

    expect(repository.listMasterData().products).toContainEqual({
      id: 'product-legacy',
      officialName: '历史产品',
      aliasName: '历史别称',
      specification: '10kg/箱',
      unit: '箱',
      requiresContract: true,
    })
  })

  it('preserves a seeded customer whose maintained full name equals its short name', () => {
    const sqlitePath = join(tempDir, 'test.sqlite')
    repository.close()

    const db = new DatabaseSync(sqlitePath)
    db.prepare("update customers set name = '塔斯汀', short_name = '塔斯汀' where id = 'customer-tastient'").run()
    db.close()

    repository = createTestRepository(sqlitePath)

    expect(repository.listMasterData().customers).toContainEqual(
      expect.objectContaining({
        id: 'customer-tastient',
        name: '塔斯汀',
        shortName: '塔斯汀',
      }),
    )
  })

  it('migrates creator-scoped customer-name uniqueness back to global uniqueness', () => {
    const sqlitePath = join(tempDir, 'legacy-customer-name.sqlite')
    repository.close()

    const db = new DatabaseSync(sqlitePath)
    db.exec(`
      create table customers (
        id text primary key,
        name text not null,
        short_name text not null default '',
        created_by_user_id text not null default '',
        pickup_service_company_id text not null default '',
        delivery_service_company_id text not null default ''
      );
      create unique index customers_name_creator_unique on customers(name, created_by_user_id);
    `)
    db.prepare('insert into customers(id, name, short_name, created_by_user_id) values(?, ?, ?, ?)').run(
      'customer-legacy',
      '历史客户有限公司',
      '历史客户',
      'user-legacy',
    )
    db.close()

    repository = createTestRepository(sqlitePath)

    const operatorA = repository.createUser({
      username: 'legacy-a',
      name: '旧库用户A',
      role: 'user',
      customerIds: [],
    })
    const customerA = repository.createRecord('customers', {
      name: '迁移同名客户有限公司',
      shortName: '迁移同名',
    }, operatorA)
    const operatorB = repository.createUser({
      username: 'legacy-b',
      name: '旧库用户B',
      role: 'user',
      customerIds: [],
    })
    expect(() =>
      repository.createRecord('customers', {
        name: '迁移同名客户有限公司',
        shortName: '迁移同名',
      }, operatorB),
    ).toThrow('客户已存在，请联系管理员开通该客户权限')
    expect(repository.listMasterData(repository.getUserByUsername('legacy-a') ?? undefined).customers).toEqual([
      expect.objectContaining({ id: customerA.id, name: '迁移同名客户有限公司' }),
    ])
    expect(repository.listMasterData(repository.getUserByUsername('legacy-b') ?? undefined).customers).toEqual([])
  })

  it('preserves the reserved admin username while rotating its legacy weak password', async () => {
    const sqlitePath = join(tempDir, 'test.sqlite')
    repository.close()

    const db = new DatabaseSync(sqlitePath)
    const oldInitialPasswordHash = legacyPasswordHash('admin123')
    db.prepare(
      `update users
       set username = 'admin',
           password_hash = ?,
           initial_password_hash = ?
       where id = 'user-admin'`,
    ).run(oldInitialPasswordHash, oldInitialPasswordHash)
    db.close()

    repository = createTestRepository(sqlitePath)
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })

    expect(repository.getUserByUsername('admin')).toMatchObject({ id: 'user-admin', username: 'admin' })
    expect(repository.getUserByUsername(adminUsername)).toBeNull()
    await request(app).post('/api/auth/login').send({ username: 'admin', password: 'admin123' }).expect(401)
    await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: initialPasswordFor('admin') })
      .expect(401)
    await request(app)
      .post('/api/auth/login')
      .send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
      .expect(401)

    const inspected = new DatabaseSync(sqlitePath)
    const rotated = inspected
      .prepare('select password_hash as passwordHash, initial_password_hash as initialPasswordHash from users where id = ?')
      .get('user-admin') as { passwordHash: string; initialPasswordHash: string | null }
    inspected.close()

    expect(rotated.passwordHash).not.toBe(oldInitialPasswordHash)
    expect(rotated.initialPasswordHash).toBe(rotated.passwordHash)
  })

  it('migrates every seeded account still using the previous shared initial password', async () => {
    const sqlitePath = join(tempDir, 'test.sqlite')
    repository.close()

    const db = new DatabaseSync(sqlitePath)
    const oldInitialPasswordHash = legacyPasswordHash('admin123')
    db.prepare(
      `update users
       set password_hash = ?,
           initial_password_hash = null
       where username in ('junyu', 'jessie', 'lizizhao')`,
    ).run(oldInitialPasswordHash)
    db.close()

    repository = createTestRepository(sqlitePath)
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })

    for (const username of [adminUsername, 'jessie', 'lizizhao']) {
      await request(app).post('/api/auth/login').send({ username, password: 'admin123' }).expect(401)
      await request(app)
        .post('/api/auth/login')
        .send({ username, password: initialPasswordFor(username) })
        .expect(200)
    }
  })
})
