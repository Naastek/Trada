import { describe, expect, it } from 'vitest'

import { createBlankDraftValues, getDraftExportMissingFields } from './draftModel'
import type { BootstrapPayload } from './types'

function createBootstrapForUser(username: string, name: string): BootstrapPayload {
  return {
    currentUser: {
      id: `user-${username}`,
      username,
      role: 'user',
      name,
      phone: '',
      createdAt: '',
      updatedAt: '',
    },
    masterData: {
      customers: [
        { id: 'customer-tastient', name: '塔斯汀餐饮管理有限公司', shortName: '塔斯汀' },
        {
          id: 'customer-zhengxin',
          name: '正新集团',
          shortName: '正新',
          pickupServiceCompanyId: 'service-nanjing-hengwei',
          deliveryServiceCompanyId: 'service-hengwei-shichuang',
        },
      ],
      upstreamCompanies: [
        { id: 'upstream-xingshuangyao', name: '星双耀食品供应链有限公司', shortName: '星双耀' },
      ],
      serviceCompanies: [
        { id: 'service-giverny', name: '吉维尼（上海）实业发展有限公司', shortName: '吉维尼' },
        {
          id: 'service-nanjing-hengwei',
          name: '南京恒伟供应链管理有限公司',
          shortName: '南京恒伟',
        },
        {
          id: 'service-hengwei-shichuang',
          name: '恒伟实创（上海）食品科技有限公司',
          shortName: '恒伟实创',
        },
      ],
      products: [],
      contracts: [],
      warehouses: [],
    },
    documentDefaults: {
      operatorName: name,
      operatorPhone: '',
    },
    signingPresets: [],
  }
}

describe('createBlankDraftValues', () => {
  it('prefills Jessie drafts with Giverny and Tastient while keeping fields editable', () => {
    const draft = createBlankDraftValues(createBootstrapForUser('jessie', 'Jessie'))

    expect(draft.serviceCompanyId).toBe('service-giverny')
    expect(draft.customerId).toBe('customer-tastient')

    const manuallyChanged = {
      ...draft,
      serviceCompanyId: 'service-hengwei-shichuang',
      customerId: 'customer-zhengxin',
    }

    expect(manuallyChanged.serviceCompanyId).toBe('service-hengwei-shichuang')
    expect(manuallyChanged.customerId).toBe('customer-zhengxin')
  })

  it('prefills Li Zizhao drafts with Hengwei Shichuang and Zhengxin', () => {
    const draft = createBlankDraftValues(createBootstrapForUser('lizizhao', '李子钊'))

    expect(draft.serviceCompanyId).toBe('service-hengwei-shichuang')
    expect(draft.pickupServiceCompanyId).toBe('service-nanjing-hengwei')
    expect(draft.deliveryServiceCompanyId).toBe('service-hengwei-shichuang')
    expect(draft.customerId).toBe('customer-zhengxin')
  })

  it('prefills drafts from account customer permissions for configured business owners', () => {
    const bootstrap = createBootstrapForUser('operator', '业务员')
    bootstrap.currentUser.customerIds = ['customer-zhengxin']

    const draft = createBlankDraftValues(bootstrap)

    expect(draft.customerId).toBe('customer-zhengxin')
    expect(draft.pickupServiceCompanyId).toBe('service-nanjing-hengwei')
    expect(draft.deliveryServiceCompanyId).toBe('service-hengwei-shichuang')
    expect(draft.serviceCompanyId).toBe('service-hengwei-shichuang')
  })
})

describe('getDraftExportMissingFields', () => {
  it('requires the upstream contract number without treating customer receiving time as required', () => {
    const draft = createBlankDraftValues(createBootstrapForUser('jessie', 'Jessie'))

    expect(getDraftExportMissingFields(draft)).toContain('合同编号')
    expect(getDraftExportMissingFields(draft)).not.toContain('客户收货时间')
  })
})
