import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import { resolveDocument } from '../../../shared/documentResolver'
import { createBlankDraftValues } from '../../../shared/draftModel'
import { createEmptySignatureLayers } from '../../../shared/signingLayers'
import type { BootstrapPayload, DraftFormValues } from '../../../shared/types'
import { DraftWorkbench } from './DraftWorkbench'

const folioCatalogs = [
  {
    key: 'entities',
    label: '主体',
    nameField: '全名',
    fields: [
      { name: '全名', type: 'text', required: true },
      { name: '简称', type: 'text' },
      { name: '角色', type: 'multiSelect', options: ['我方', '客户', '供应商'] },
      { name: '供应商细分', type: 'multiSelect', options: ['货品', '物流', '仓储'] },
      { name: '资料状态', type: 'select', options: ['正常', '归档'] },
    ],
  },
]

function buildBootstrap(overrides?: Partial<BootstrapPayload['masterData']>): BootstrapPayload {
  const user: BootstrapPayload['currentUser'] = {
    id: 'user-admin',
    username: 'admin',
    name: '管理员',
    phone: '13800000000',
    role: 'admin',
    customerIds: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  }
  return {
    currentUser: user,
    authenticatedUser: user,
    masterData: {
      customers: [{ id: 'cust-1', name: '原有客户有限公司', shortName: '原有客户' }],
      serviceCompanies: [{ id: 'svc-1', name: '原有我方主体有限公司', shortName: '原有我方' }],
      upstreamCompanies: [{ id: 'up-1', name: '原有上游有限公司', shortName: '原有上游' }],
      products: [{ id: 'prod-1', officialName: '起酥油 16KG/箱', aliasName: '起酥油', specification: '16 kg/箱', unit: '箱', requiresContract: false }],
      contracts: [],
      warehouses: [],
      ...overrides,
    },
    documentDefaults: { operatorName: '管理员', operatorPhone: '13800000000' },
    signingPresets: [],
  }
}

function Harness({
  initialBootstrap,
  onRefreshBootstrap,
  onDraftSpy,
}: {
  initialBootstrap: BootstrapPayload
  onRefreshBootstrap: () => Promise<BootstrapPayload | null>
  onDraftSpy: (draft: DraftFormValues) => void
}) {
  const [bootstrap, setBootstrap] = useState(initialBootstrap)
  const [draft, setDraft] = useState(() => createBlankDraftValues(initialBootstrap))
  const [layers, setLayers] = useState(() => createEmptySignatureLayers())
  const resolved = resolveDocument(bootstrap, draft, layers)
  return (
    <ToastProvider eventName="formdesk:toast">
      <DraftWorkbench
        bootstrap={bootstrap}
        draft={draft}
        resolved={resolved}
        signatureLayers={layers}
        onDraftChange={(next) => {
          setDraft(next)
          onDraftSpy(next)
        }}
        onBootstrapChange={setBootstrap}
        onRefreshBootstrap={async () => {
          const next = await onRefreshBootstrap()
          if (next) setBootstrap(next)
          return next
        }}
        onDraftReset={() => setDraft(createBlankDraftValues(bootstrap))}
        onRawInputDirtyChange={() => undefined}
        onSignatureLayersChange={setLayers}
        onToast={() => undefined}
      />
    </ToastProvider>
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('DraftWorkbench quick-create entity actions', () => {
  it.each([
    {
      comboboxName: '提货抬头',
      createLabel: '新增我方主体',
      expectedRole: '我方',
      expectedSubtype: null,
      createdId: 'svc-new',
      createdName: '新建提货我方主体',
      assertDraft: (draft: DraftFormValues) => expect(draft.pickupServiceCompanyId).toBe('svc-new'),
      addToMasterData: (base: BootstrapPayload['masterData']) => ({
        ...base,
        serviceCompanies: [...base.serviceCompanies, { id: 'svc-new', name: '新建提货我方主体', shortName: '新提货' }],
      }),
    },
    {
      comboboxName: '送货抬头',
      createLabel: '新增我方主体',
      expectedRole: '我方',
      expectedSubtype: null,
      createdId: 'svc-deliv',
      createdName: '新建送货我方主体',
      assertDraft: (draft: DraftFormValues) => expect(draft.deliveryServiceCompanyId).toBe('svc-deliv'),
      addToMasterData: (base: BootstrapPayload['masterData']) => ({
        ...base,
        serviceCompanies: [...base.serviceCompanies, { id: 'svc-deliv', name: '新建送货我方主体', shortName: '新送货' }],
      }),
    },
    {
      comboboxName: '上游公司',
      createLabel: '新增上游公司',
      expectedRole: '供应商',
      expectedSubtype: '货品',
      createdId: 'up-new',
      createdName: '吉维尼上游测试有限公司',
      assertDraft: (draft: DraftFormValues) => expect(draft.upstreamCompanyName).toBe('吉维尼上游测试有限公司'),
      addToMasterData: (base: BootstrapPayload['masterData']) => ({
        ...base,
        upstreamCompanies: [...base.upstreamCompanies, { id: 'up-new', name: '吉维尼上游测试有限公司', shortName: '吉维尼上游' }],
      }),
    },
    {
      comboboxName: '客户',
      createLabel: '新增客户',
      expectedRole: '客户',
      expectedSubtype: null,
      createdId: 'cust-new',
      createdName: '新建客户测试有限公司',
      assertDraft: (draft: DraftFormValues) => expect(draft.customerId).toBe('cust-new'),
      addToMasterData: (base: BootstrapPayload['masterData']) => ({
        ...base,
        customers: [...base.customers, { id: 'cust-new', name: '新建客户测试有限公司', shortName: '新建客户' }],
      }),
    },
  ])(
    'opens FolioRecordEditorModal from $comboboxName, prefills role/subtype, refreshes bootstrap, and selects the created entity',
    async ({ comboboxName, createLabel, expectedRole, expectedSubtype, createdId, createdName, assertDraft, addToMasterData }) => {
      const writes: Array<Record<string, unknown>> = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input)
          if (url.endsWith('/bootstrap')) {
            return Response.json({
              masterDataMode: 'primary',
              actor: { authUserId: 'user-admin', displayName: '管理员', isPlatformAdmin: true, canEdit: true },
              catalogs: folioCatalogs,
              records: [],
            })
          }
          if (url.endsWith('/records/entities') && init?.method === 'POST') {
            const body = JSON.parse(String(init.body)) as { fields: Record<string, unknown> }
            writes.push(body.fields)
            return Response.json({
              record: {
                id: createdId,
                kind: 'entities',
                code: 'FE-NEW-01',
                fields: body.fields,
                version: 1,
                availability: 'available',
                syncStatus: 'pending',
                readonlyFields: [],
                createdAt: '',
                updatedAt: '',
              },
            })
          }
          if (url.includes('/api/folio-document-snapshots')) {
            return Response.json({ snapshots: [] })
          }
          return Response.json({})
        }),
      )

      const initialBootstrap = buildBootstrap()
      let latestDraft: DraftFormValues = createBlankDraftValues(initialBootstrap)
      const onRefreshBootstrap = vi.fn(async () => buildBootstrap(addToMasterData(initialBootstrap.masterData)))

      render(
        <Harness
          initialBootstrap={initialBootstrap}
          onRefreshBootstrap={onRefreshBootstrap}
          onDraftSpy={(next) => {
            latestDraft = next
          }}
        />,
      )

      fireEvent.click(screen.getByRole('combobox', { name: comboboxName }))
      fireEvent.click(await screen.findByRole('button', { name: createLabel }))

      const dialog = await screen.findByRole('dialog', { name: '新建主体' })
      expect(within(dialog).getByRole('combobox', { name: '选择角色' })).toHaveTextContent(expectedRole)
      if (expectedSubtype) {
        expect(within(dialog).getByRole('combobox', { name: '选择供应商细分' })).toHaveTextContent(expectedSubtype)
      } else {
        expect(within(dialog).queryByRole('combobox', { name: '选择供应商细分' })).not.toBeInTheDocument()
      }

      fireEvent.change(within(dialog).getByRole('textbox', { name: '全名' }), { target: { value: createdName } })
      fireEvent.click(within(dialog).getByRole('button', { name: '保存资料' }))

      await waitFor(() => expect(writes).toHaveLength(1))
      await waitFor(() => expect(onRefreshBootstrap).toHaveBeenCalledTimes(1))
      await waitFor(() => assertDraft(latestDraft))
    },
  )
})
