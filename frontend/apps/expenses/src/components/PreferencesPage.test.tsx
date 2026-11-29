import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import { selectChoice } from '../testChoice'
import { EXPENSES_TOAST_EVENT } from './toastEvents'

const api = vi.hoisted(() => ({
  fetchFeishuStatus: vi.fn(),
  fetchFeishuWorkflowDefaults: vi.fn(),
  fetchReceiptAccountSetting: vi.fn(),
  saveFeishuWorkflowDefaults: vi.fn(),
  saveReceiptAccountSetting: vi.fn(),
}))

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return { ...actual, ...api }
})

import { PreferencesPage } from './PreferencesPage'

describe('PreferencesPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.fetchReceiptAccountSetting.mockResolvedValue({
      setting: { value: '户名：张三\n收款人账号：622200\n收款人账号开户行：中国工商银行', configured: true, updatedAt: '2026-07-24T08:00:00.000Z' },
    })
    api.fetchFeishuStatus.mockResolvedValue({
      connections: [{ id: 'guanghui', name: '广荟食品', approvalName: '费用报销', enabled: true, submitMode: 'review' }],
      identities: [{ connectionId: 'guanghui', authUserId: 'user-1', feishuUserId: 'feishu-1', feishuUserName: '张三', accountOptionId: '', updatedAt: '2026-07-24T08:00:00.000Z' }],
      defaultConnectionId: 'guanghui',
    })
    api.fetchFeishuWorkflowDefaults.mockResolvedValue({
      setting: {
        connectionId: 'guanghui',
        connectionName: '广荟食品',
        approvalName: '费用报销',
        workflowFields: [
          { widgetId: 'guanghui-company', selectionKey: 'guanghui-company', name: '公司名称', type: 'radioV2', required: true, placement: 'topLevel', categories: [], options: [{ value: 'gh-food', label: '上海广荟食品有限公司' }] },
          { widgetId: 'guanghui-business-type', selectionKey: 'guanghui-business-type', name: '业务类型', type: 'radioV2', required: true, placement: 'topLevel', categories: [], options: [{ value: 'daily', label: '日常费用' }, { value: 'project', label: '项目费用' }] },
          { widgetId: 'guanghui-method', selectionKey: 'guanghui-method', name: '报销方式', type: 'radioV2', required: true, placement: 'topLevel', categories: [], options: [{ value: 'personal', label: '个人报销' }] },
        ],
        companyOptionId: '',
        workflowValues: { 'guanghui-company': 'gh-food' },
        updatedAt: '2026-07-24T08:00:00.000Z',
      },
    })
    api.saveFeishuWorkflowDefaults.mockImplementation(async (input: { connectionId?: string; companyOptionId?: string; workflowValues?: Record<string, string> }) => ({
      setting: {
        connectionId: input.connectionId ?? 'guanghui',
        connectionName: '广荟食品',
        companyOptionId: input.companyOptionId ?? '',
        workflowValues: input.workflowValues ?? {},
        updatedAt: '2026-07-24T09:00:00.000Z',
      },
    }))
  })

  it('loads and saves personal default approval info and reports dirty state', async () => {
    const onDirtyChange = vi.fn()
    render(
      <ToastProvider eventName={EXPENSES_TOAST_EVENT}>
        <PreferencesPage authUserId="user-1" onDirtyChange={onDirtyChange} />
      </ToastProvider>,
    )

    expect(await screen.findByText('广荟食品审批信息默认选择')).toBeInTheDocument()
    const saveButton = screen.getByRole('button', { name: '保存默认审批信息' })
    expect(saveButton).toBeDisabled()

    selectChoice(screen.getByLabelText('业务类型'), 'daily')
    await waitFor(() => expect(saveButton).toBeEnabled())
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)

    fireEvent.click(saveButton)
    await waitFor(() => expect(api.saveFeishuWorkflowDefaults).toHaveBeenCalledWith({
      connectionId: 'guanghui',
      companyOptionId: '',
      workflowValues: {
        'guanghui-company': 'gh-food',
        'guanghui-business-type': 'daily',
      },
    }))
    await waitFor(() => expect(saveButton).toBeDisabled())
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })
})
