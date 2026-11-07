import { describe, expect, it } from 'vitest'
import request from 'supertest'
import { join } from 'node:path'
import type { Repository } from './repository'
import { adminUsername, initialPasswordFor, createTestRepository, registerCreateAppTestFixture } from '../tests/fixtures/createAppTestFixture'

let repository: Repository
let tempDir: string
const { createTestApp } = registerCreateAppTestFixture({
  onSetup: state => { repository = state.repository; tempDir = state.tempDir },
  currentRepository: () => repository,
})

describe('个人客户默认抬头', () => {
  it('按用户和客户独立存储，保留明确手选值', () => {
    const users = repository.listUsers()
    const customers = repository.listRecords('customers')
    const company = repository.listRecords('serviceCompanies')[0]!
    const first = users[0]!
    const second = users[1]!
    const customer = customers[0]!
    const otherCustomer = customers[1]!
    const before = repository.listRecords('customers')
    repository.setUserCustomerHeaderPreference(first.id, customer.id, { pickupServiceCompanyId: company.id, deliveryServiceCompanyId: '' })
    expect(repository.listUserCustomerHeaderPreferences(first.id)[customer.id]).toEqual({ pickupServiceCompanyId: company.id, deliveryServiceCompanyId: '' })
    expect(repository.listUserCustomerHeaderPreferences(second.id)).toEqual({})
    expect(repository.listUserCustomerHeaderPreferences(first.id)[otherCustomer.id]).toBeUndefined()
    repository.setUserCustomerHeaderPreference(first.id, customer.id, { pickupServiceCompanyId: '', deliveryServiceCompanyId: '' })
    expect(repository.listUserCustomerHeaderPreferences(first.id)[customer.id]).toEqual({ pickupServiceCompanyId: '', deliveryServiceCompanyId: '' })
    expect(repository.listRecords('customers')).toEqual(before)
  })

  it('重启后保留个人默认及已有隐藏，不为其他用户回填共享默认', () => {
    const user = repository.listUsers()[0]!
    const customer = repository.listRecords('customers')[0]!
    const company = repository.listRecords('serviceCompanies')[0]!
    repository.setUserCustomerHeaderPreference(user.id, customer.id, { pickupServiceCompanyId: company.id, deliveryServiceCompanyId: '' })
    repository.setUserMasterDataPreferenceVisibility(user.id, 'serviceCompanies', `local:${company.id}`, false)
    repository.close()
    repository = createTestRepository(join(tempDir, 'test.sqlite'))
    expect(repository.listUserCustomerHeaderPreferences(user.id)[customer.id]?.pickupServiceCompanyId).toBe(company.id)
    expect(repository.listUserMasterDataPreferenceHiddenKeys(user.id).serviceCompanies).toContain(`local:${company.id}`)
    expect(repository.listUserCustomerHeaderPreferences(repository.listUsers()[1]!.id)).toEqual({})
  })

  it('拒绝无效引用，失败不会覆盖已有个人值', () => {
    const user = repository.listUsers()[0]!
    const customer = repository.listRecords('customers')[0]!
    repository.setUserCustomerHeaderPreference(user.id, customer.id, { pickupServiceCompanyId: '', deliveryServiceCompanyId: '' })
    expect(() => repository.setUserCustomerHeaderPreference(user.id, customer.id, { pickupServiceCompanyId: 'missing', deliveryServiceCompanyId: '' })).toThrow('抬头不存在或已归档')
    expect(() => repository.setUserCustomerHeaderPreference(user.id, 'missing', { pickupServiceCompanyId: '', deliveryServiceCompanyId: '' })).toThrow('客户不存在或已归档')
    expect(repository.listUserCustomerHeaderPreferences(user.id)[customer.id]).toEqual({ pickupServiceCompanyId: '', deliveryServiceCompanyId: '' })
  })

  it('服务端从会话确定目标用户，拒绝指定其他用户及未登录写入', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const customer = repository.listRecords('customers')[0]!
    const path = `/api/customer-header-preferences/${customer.id}`
    await request(app).put(path).send({ pickupServiceCompanyId: '', deliveryServiceCompanyId: '' }).expect(401)
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    await agent.put(path).send({ userId: 'other', pickupServiceCompanyId: '', deliveryServiceCompanyId: '' }).expect(400)
    await agent.put(path).send({ pickupServiceCompanyId: '', deliveryServiceCompanyId: '' }).expect(200)
    const result = await agent.get('/api/customer-header-preferences').expect(200)
    expect(result.body.defaults[customer.id]).toEqual({ pickupServiceCompanyId: '', deliveryServiceCompanyId: '' })
  })
})
