import { act, renderHook, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveDocument } from '../../../shared/documentResolver'
import { createBlankDraftValues } from '../../../shared/draftModel'
import type { BootstrapPayload, DraftFormValues } from '../../../shared/types'
import { useDraftWorkbenchBase } from './useDraftWorkbenchBase'

afterEach(() => {
  vi.unstubAllGlobals()
})

function buildBootstrap(): BootstrapPayload {
  const effectivePermissionKeys = [
    'formdesk.page.draft',
    'formdesk.document.resolve',
    'formdesk.document.exportPdf',
    'formdesk.masterData.customers.read',
    'formdesk.masterData.serviceCompanies.read',
    'formdesk.masterData.products.read',
    'formdesk.masterData.warehouses.read',
    'formdesk.masterData.warehouses.write',
  ]
  const user: BootstrapPayload['currentUser'] = {
    id: 'user-lizizhao',
    username: 'lizizhao',
    name: '李子钊',
    phone: '13800000000',
    role: 'user',
    customerIds: ['cust-jiagui'],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    modulePermissions: {
      mode: 'role-defaults-plus-overrides',
      role: 'user',
      locked: false,
      defaultPermissionKeys: effectivePermissionKeys,
      overrides: { allow: [], deny: [] },
      effectivePermissionKeys,
    },
  }
  return {
    currentUser: user,
    authenticatedUser: user,
    masterData: {
      customers: [
        { id: 'cust-jiagui', name: '上海佳规供应链管理有限公司', shortName: '' },
        { id: 'cust-other', name: '其他集团客户', shortName: '其他' },
      ],
      serviceCompanies: [
        { id: 'svc-hwsc', name: '恒伟实创（上海）食品科技有限公司', shortName: '恒伟实创' },
        { id: 'svc-giverny', name: '吉维尼（上海）实业发展有限公司', shortName: '吉维尼' },
      ],
      upstreamCompanies: [
        { id: 'up-xsy', name: '星双耀食品供应链有限公司', shortName: '星双耀' },
      ],
      products: [
        { id: 'prod-zwy', officialName: '紫维艺起酥油 16KG/箱', aliasName: '紫维艺', specification: '16 kg/箱', unit: '箱', requiresContract: true },
      ],
      contracts: [],
      warehouses: [
        {
          id: 'wh-jinjiang',
          customerId: '',
          destinationName: '晋江',
          warehouseName: '晋江',
          receiverName: '章海锋',
          receiverPhone: '18771561366',
          receiverAddress: '福建省晋江市永和镇侨晖路南星海冷库',
        },
        {
          id: 'wh-other',
          customerId: 'cust-other',
          destinationName: '杭州',
          warehouseName: '杭州仓',
          receiverName: '他组收货人',
          receiverPhone: '13900000000',
          receiverAddress: '浙江省杭州市',
        },
      ],
    },
    receivingRelations: [
      { customerId: 'cust-jiagui', groupNames: ['正新集团'], warehouseIds: ['wh-jinjiang'] },
      { customerId: 'cust-other', groupNames: ['其他集团'], warehouseIds: ['wh-other'] },
    ],
    documentDefaults: { operatorName: '李子钊', operatorPhone: '13800000000' },
    signingPresets: [],
  }
}

describe('Core PG draft workbench selection & warehouse picker', () => {
  it('never appends duplicate folio:* options and lets users pick a same-group warehouse directly', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/draft-customer-catalog')) {
        return Response.json({
          records: [{ id: 'fe-jiagui', kind: 'entities', version: 1, availability: 'available', fields: {} }],
          bindings: [{ sourceRecordId: 'cust-jiagui', folioRecordId: 'fe-jiagui' }],
          boundRecordIds: ['fe-jiagui'],
        })
      }
      if (url.includes('/api/folio-catalog')) {
        return Response.json({
          records: [
            { id: 'fe-hwsc', kind: 'entities', version: 1, availability: 'available', fields: { 全名: '恒伟实创（上海）食品科技有限公司', 主体用途: ['我方主体'] } },
            { id: 'fl-jinjiang', kind: 'locations', version: 1, availability: 'available', fields: { 仓库名称: '晋江' } },
          ],
          bindings: [],
          boundRecordIds: [],
        })
      }
      if (url.includes('/api/folio-document-snapshots')) {
        return Response.json({ snapshots: [] })
      }
      return Response.json({})
    })
    vi.stubGlobal('fetch', fetcher)

    const bootstrap = buildBootstrap()
    const onToast = vi.fn()
    const { result } = renderHook(() => {
      const [draft, setDraft] = useState<DraftFormValues>(() => createBlankDraftValues(bootstrap))
      const signatureLayers = { pickup: [], delivery: [] }
      const resolved = resolveDocument(bootstrap, draft, signatureLayers)
      return {
        draft,
        workbench: useDraftWorkbenchBase({
          bootstrap,
          draft,
          resolved,
          signatureLayers,
          onDraftChange: setDraft,
          onBootstrapChange: vi.fn(),
          onDraftReset: vi.fn(),
          onRawInputDirtyChange: vi.fn(),
          onSignatureLayersChange: vi.fn(),
          onToast,
        }),
      }
    })

    await waitFor(() => expect(result.current.workbench.previewFieldOptions.customerId?.length).toBeGreaterThan(1))

    // No folio:* duplicate options in any resource
    expect(result.current.workbench.directFolioOptions('serviceCompanies')).toEqual([])
    expect(result.current.workbench.directFolioOptions('customers')).toEqual([])
    expect(result.current.workbench.directFolioOptions('products')).toEqual([])
    expect(result.current.workbench.directFolioOptions('warehouses')).toEqual([])
    expect(result.current.workbench.previewFieldOptions.serviceCompanyId?.map((o) => o.value)).toEqual([
      '',
      'svc-hwsc',
      'svc-giverny',
    ])

    // Select customer 上海佳规 -> selectableWarehouseOptions exposes ONLY 晋江 (not 杭州仓)
    await act(async () => {
      await result.current.workbench.selectFolioCustomer('cust-jiagui')
    })
    expect(result.current.workbench.selectableWarehouseOptions.map((o) => o.value)).toEqual(['wh-jinjiang'])

    // Click warehouse 晋江 from picker -> immediately fills 收货仓 / 收货人 / 收货电话 / 收货地址
    act(() => {
      result.current.workbench.selectFolioWarehouse('wh-jinjiang')
    })
    expect(result.current.draft).toMatchObject({
      customerId: 'cust-jiagui',
      receiverWarehouseId: 'wh-jinjiang',
      receiverWarehouseName: '晋江',
      destinationName: '晋江',
      receiverName: '章海锋',
      receiverPhone: '18771561366',
      receiverAddress: '福建省晋江市永和镇侨晖路南星海冷库',
    })
    expect(onToast).not.toHaveBeenCalledWith(expect.stringContaining('请直接选择对应资料'), expect.anything())
  })
})
