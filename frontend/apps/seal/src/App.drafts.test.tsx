import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./components/PdfWorkspace', () => ({
  PdfWorkspace: () => <div aria-label="PDF 用印预览" />,
}))

import App from './App'
import type { BootstrapPayload } from './api/client'

const draftCase = {
  id: 'case-1',
  title: '6.8批次，鹰嘴豆奶(1)',
  sealReason: '客户审批完成后用印',
  status: 'draft' as const,
  operatorAuthUserId: 'auth-user-1',
  operatorUsername: 'junyu',
  operatorDisplayName: 'Junyu',
  approvalProofFileName: '',
  sourceFileName: '',
  archivedPdfPath: '',
  pageCount: 0,
  layers: [],
  oaExternalRef: '',
  createdAt: '2026-06-18T00:00:00.000Z',
  updatedAt: '2026-06-18T00:00:00.000Z',
  archivedAt: '',
}

const bootstrap: BootstrapPayload = {
  currentUser: {
    authUserId: 'auth-user-1',
    username: 'junyu',
    displayName: 'Junyu',
    isPlatformAdmin: true,
    role: 'admin',
    effectivePermissionKeys: [
      'page.workbench',
      'page.drafts',
      'page.archive',
      'page.assets',
      'case.create',
      'case.delete_draft',
      'case.finalize',
      'asset.read',
      'asset.stamp.manage',
      'asset.folder.manage',
      'asset.signature.manage',
    ],
  },
  assetFolders: [],
  assets: [],
  cases: [draftCase],
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
    status,
  })
}

describe('Seal draft workflow', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(bootstrap)))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('keeps the workbench page title fixed and allows deleting a draft from the draft box', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        return jsonResponse(bootstrap)
      }
      if (path.endsWith('/api/cases/case-1') && init?.method === 'DELETE') {
        return jsonResponse({ deletedCaseId: 'case-1' })
      }

      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<App />)

    expect(await screen.findByRole('heading', { level: 1, name: '工作台' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1, name: '6.8批次，鹰嘴豆奶(1)' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '草稿箱' }))
    const leaveButton = await screen
      .findByRole('button', { name: '不保存离开' }, { timeout: 100 })
      .catch(() => null)
    if (leaveButton) {
      fireEvent.click(leaveButton)
    }
    const draftBox = await screen.findByRole('region', { name: '草稿箱' })
    expect(within(draftBox).getByText('6.8批次，鹰嘴豆奶(1)')).toBeInTheDocument()

    fireEvent.click(within(draftBox).getByRole('button', { name: '删除草稿 6.8批次，鹰嘴豆奶(1)' }))
    const deleteDialog = await screen.findByRole('dialog', { name: '彻底删除草稿' })
    expect(confirmSpy).not.toHaveBeenCalled()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.pointerDown(within(deleteDialog).getByRole('button', { name: '删除草稿' }), { button: 0, pointerId: 1 })
    await act(async () => { await vi.advanceTimersByTimeAsync(950) })
    vi.useRealTimers()

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/seal/api/cases/case-1',
        expect.objectContaining({ method: 'DELETE' }),
      ),
    )
    expect(await within(draftBox).findByText('暂无草稿')).toBeInTheDocument()
  })

  it('does not show the delete action for an imported Feishu task', async () => {
    const feishuTask = {
      ...draftCase,
      status: 'ready' as const,
      source: 'feishu' as const,
      sourceFileName: '采购合同.pdf',
    }
    const feishuBootstrap: BootstrapPayload = {
      ...bootstrap,
      manualCaseCreationEnabled: false,
      cases: [feishuTask],
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) return jsonResponse(feishuBootstrap)
      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    const inbox = await screen.findByRole('region', { name: /^收件箱/ })
    expect(within(inbox).queryByRole('button', { name: '删除待办 6.8批次，鹰嘴豆奶(1)' })).not.toBeInTheDocument()
    expect(within(inbox).getByRole('button', { name: '关闭任务 6.8批次，鹰嘴豆奶(1)' })).toHaveClass('text-action--danger')
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/trada/seal/api/cases/case-1',
      expect.objectContaining({ method: 'DELETE' }),
    )
  })

  it('requires a close reason and keeps the attachment in the operation log', async () => {
    const feishuTask = {
      ...draftCase,
      status: 'ready' as const,
      source: 'feishu' as const,
      sourceFileName: '采购合同.pdf',
      companyName: '上海测试公司',
      feishuInstanceCode: 'instance-close',
    }
    const feishuBootstrap: BootstrapPayload = {
      ...bootstrap,
      manualCaseCreationEnabled: false,
      cases: [feishuTask],
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) return jsonResponse(feishuBootstrap)
      if (path.endsWith('/api/cases/case-1/close') && init?.method === 'POST') {
        return jsonResponse({
          case: {
            ...feishuTask,
            status: 'closed',
            summaryJson: { closeReason: '实体印章已用印' },
            updatedAt: '2026-08-05T10:00:00.000Z',
          },
          cases: [{ ...feishuTask, status: 'closed', summaryJson: { closeReason: '实体印章已用印' } }],
        })
      }
      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    const inbox = await screen.findByRole('region', { name: /^收件箱/ })
    fireEvent.click(within(inbox).getByRole('button', { name: '关闭任务 6.8批次，鹰嘴豆奶(1)' }))
    const closeDialog = await screen.findByRole('dialog', { name: '关闭任务' })
    expect(within(closeDialog).getByText(/附件和已保存的用印内容继续保留/)).toBeInTheDocument()
    expect(within(closeDialog).getByRole('button', { name: '关闭任务' })).toBeDisabled()
    fireEvent.click(within(closeDialog).getByRole('combobox', { name: '关闭原因' }))
    fireEvent.click(await screen.findByRole('option', { name: '实体印章已用印' }))
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.pointerDown(within(closeDialog).getByRole('button', { name: '关闭任务' }), { button: 0, pointerId: 1 })
    await act(async () => { await vi.advanceTimersByTimeAsync(950) })
    vi.useRealTimers()

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/cases/case-1/close',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ reason: '实体印章已用印' }) }),
    ))
    await waitFor(() => expect(within(inbox).queryByRole('article', { name: '待办 6.8批次，鹰嘴豆奶(1)' })).not.toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: '用印归档' }))
    const operationLog = await screen.findByRole('region', { name: '用印归档' })
    expect(within(operationLog).getByText('客户审批完成后用印')).toBeInTheDocument()
    expect(within(operationLog).getByText('上海测试公司，审批编号 instance-close')).toBeInTheDocument()
    expect(within(operationLog).getByText('已关闭')).toBeInTheDocument()
    expect(within(operationLog).getByText('关闭原因：实体印章已用印')).toBeInTheDocument()
    expect(within(operationLog).getByText('采购合同.pdf')).toBeInTheDocument()
  })

  it('hides the close action without delete permission', async () => {
    const feishuBootstrap: BootstrapPayload = {
      ...bootstrap,
      currentUser: {
        ...bootstrap.currentUser,
        isPlatformAdmin: false,
        role: 'operator',
        effectivePermissionKeys: ['page.drafts', 'page.archive', 'case.read'],
      },
      manualCaseCreationEnabled: false,
      cases: [{
        ...draftCase,
        status: 'ready',
        source: 'feishu',
        sourceFileName: '采购合同.pdf',
      }],
    }
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(feishuBootstrap)))
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: /^收件箱/ }))
    const inbox = await screen.findByRole('region', { name: /^收件箱/ })
    expect(within(inbox).queryByRole('button', { name: '关闭任务 6.8批次，鹰嘴豆奶(1)' })).not.toBeInTheDocument()
  })

  it('keeps an import failure in the ordinary user inbox until it is acknowledged', async () => {
    let acknowledgeAttempts = 0
    const operatorBootstrap: BootstrapPayload = {
      ...bootstrap,
      currentUser: {
        authUserId: 'auth-user-1',
        username: 'junyu',
        displayName: 'Junyu',
        role: 'operator',
        effectivePermissionKeys: ['page.drafts', 'case.read'],
      },
      manualCaseCreationEnabled: false,
      cases: [],
      feishuImportFailures: [{
        id: 'feishu-batch-xlsx',
        instanceCode: '8CF9FDE3-011F-46D2-A2CF-2DF2CA7AEB3F',
        applicantFeishuUserId: 'feishu-user-1',
        operatorAuthUserId: 'auth-user-1',
        tradaUsername: 'junyu',
        feishuUserName: 'Junyu 飞书',
        companyName: '恒伟实创（上海）食品科技有限公司',
        sealReason: '202607 BRF 对账函盖章',
        attempts: 1,
        errorMessage: '附件“202607 BRF对账函.xlsx”格式不支持；仅支持 PDF、Word 或 PNG/JPEG 图片',
        updatedAt: '2026-08-03T04:30:05.372Z',
      }],
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) return jsonResponse(operatorBootstrap)
      if (path.endsWith('/api/feishu/import-failures/feishu-batch-xlsx/acknowledge') && init?.method === 'POST') {
        acknowledgeAttempts += 1
        if (acknowledgeAttempts === 1) return jsonResponse({ message: '确认通知失败，请稍后重试' }, 500)
        return jsonResponse({ acknowledgedFailureId: 'feishu-batch-xlsx' })
      }
      return jsonResponse({})
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: /^收件箱/ }))
    const inbox = await screen.findByRole('region', { name: /^收件箱/ })
    expect(within(inbox).getByText('审批通知（1）')).toBeInTheDocument()
    expect(within(inbox).getByText(/202607 BRF对账函\.xlsx/)).toBeInTheDocument()
    expect(within(inbox).queryByText('Trada：junyu；飞书：Junyu 飞书')).not.toBeInTheDocument()
    expect(within(inbox).getByText('1 次')).toBeInTheDocument()

    fireEvent.click(within(inbox).getByRole('button', { name: '我知道了，隐藏提醒' }))
    expect(await within(inbox).findByText('未能隐藏审批提醒')).toBeInTheDocument()
    expect(within(inbox).getByText('审批通知（1）')).toBeInTheDocument()

    fireEvent.click(within(inbox).getByRole('button', { name: '我知道了，隐藏提醒' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/feishu/import-failures/feishu-batch-xlsx/acknowledge',
      expect.objectContaining({ method: 'POST' }),
    ))
    expect(acknowledgeAttempts).toBe(2)
    await waitFor(() => expect(within(inbox).queryByText('审批通知（1）')).not.toBeInTheDocument())
  })

  it('shows the Trada username before the Feishu username and falls back to the Feishu user ID', async () => {
    const adminBootstrap: BootstrapPayload = {
      ...bootstrap,
      manualCaseCreationEnabled: false,
      cases: [],
      feishuImportFailures: [
        {
          id: 'own-failure',
          instanceCode: 'OWN-INSTANCE',
          applicantFeishuUserId: 'own-feishu-id',
          operatorAuthUserId: 'auth-user-1',
          tradaUsername: 'junyu',
          feishuUserName: 'Junyu 飞书',
          companyName: '本公司',
          sealReason: '我的失败记录',
          attempts: 1,
          errorMessage: '我的历史文字记录',
          updatedAt: '2026-08-04T11:59:00.000Z',
        },
        {
          id: 'bound-failure',
          instanceCode: 'BOUND-INSTANCE',
          applicantFeishuUserId: 'bound-feishu-id',
          operatorAuthUserId: 'auth-user-2',
          tradaUsername: 'toby',
          feishuUserName: 'Toby 飞书',
          companyName: '甲公司',
          sealReason: '已绑定用户的历史记录',
          attempts: 1,
          errorMessage: '历史文字记录',
          updatedAt: '2026-08-04T12:00:00.000Z',
        },
        {
          id: 'unbound-failure',
          instanceCode: 'UNBOUND-INSTANCE',
          applicantFeishuUserId: 'unbound-feishu-id',
          operatorAuthUserId: '',
          tradaUsername: '',
          feishuUserName: '',
          companyName: '乙公司',
          sealReason: '尚未绑定用户的历史记录',
          attempts: 1,
          errorMessage: '飞书申请人尚未绑定 Trada 用户；未接收附件，仅保留审批文字记录',
          updatedAt: '2026-08-04T12:01:00.000Z',
        },
      ],
    }
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(adminBootstrap)))
    render(<App />)

    const inbox = await screen.findByRole('region', { name: /^收件箱/ })
    expect(within(inbox).getByText('我的失败记录')).toBeInTheDocument()
    expect(within(inbox).queryByText('Trada：toby；飞书：Toby 飞书')).not.toBeInTheDocument()
    expect(within(inbox).queryByText('飞书 ID：unbound-feishu-id')).not.toBeInTheDocument()
    fireEvent.click(within(inbox).getByRole('button', { name: '查看其他人的收件箱' }))
    expect(within(inbox).getByText('我的失败记录')).toBeInTheDocument()
    expect(within(inbox).getByText('Trada：toby；飞书：Toby 飞书')).toBeInTheDocument()
    expect(within(inbox).getByText('飞书 ID：unbound-feishu-id')).toBeInTheDocument()

    fireEvent.click(within(inbox).getByRole('button', { name: '返回我的收件箱' }))
    expect(within(inbox).getByText('我的失败记录')).toBeInTheDocument()
    expect(within(inbox).queryByText('Trada：toby；飞书：Toby 飞书')).not.toBeInTheDocument()
    expect(within(inbox).queryByText('飞书 ID：unbound-feishu-id')).not.toBeInTheDocument()
  })

  it('lets an operator choose another active Seal user and transfer the inbox task', async () => {
    const feishuTask = {
      ...draftCase,
      status: 'ready' as const,
      source: 'feishu' as const,
      sourceFileName: '采购合同.pdf',
    }
    const operatorBootstrap: BootstrapPayload = {
      ...bootstrap,
      currentUser: {
        authUserId: 'auth-user-1',
        username: 'junyu',
        displayName: 'Junyu',
        role: 'operator',
      },
      manualCaseCreationEnabled: false,
      sealUsers: [
        { authUserId: 'auth-user-1', displayName: 'Junyu' },
        { authUserId: 'auth-user-2', displayName: '同事小王' },
      ],
      cases: [feishuTask],
    }
    const transferredTask = {
      ...feishuTask,
      operatorAuthUserId: 'auth-user-2',
      operatorUsername: 'colleague',
      operatorDisplayName: '同事小王',
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) return jsonResponse(operatorBootstrap)
      if (path.endsWith('/api/cases/case-1/assignee') && init?.method === 'PATCH') {
        return jsonResponse({ case: transferredTask })
      }
      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    const inbox = await screen.findByRole('region', { name: /^收件箱/ })
    const transferGroup = within(inbox).getByRole('group', { name: '转交待办 6.8批次，鹰嘴豆奶(1)' })
    fireEvent.click(within(transferGroup).getByRole('combobox', { name: '选择 6.8批次，鹰嘴豆奶(1) 的转交同事' }))
    fireEvent.click(await screen.findByRole('option', { name: '同事小王' }))
    fireEvent.click(within(transferGroup).getByRole('button', { name: '转交待办 6.8批次，鹰嘴豆奶(1)' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/cases/case-1/assignee',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ authUserId: 'auth-user-2' }),
      }),
    ))
    expect(await within(inbox).findByText('暂无待办用印任务')).toBeInTheDocument()
  })

  it('shows every attachment and batch closing while transferring the entire batch', async () => {
    const firstAttachment = {
      ...draftCase,
      title: '多附件采购协议',
      status: 'ready' as const,
      source: 'feishu' as const,
      feishuBatchId: 'batch-multi-transfer',
      sourceFileName: '多附件采购协议-1.pdf',
    }
    const secondAttachment = {
      ...firstAttachment,
      id: 'case-multi-2',
      sourceFileName: '多附件采购协议-2.pdf',
    }
    const operatorBootstrap: BootstrapPayload = {
      ...bootstrap,
      currentUser: {
        authUserId: 'auth-user-1',
        username: 'junyu',
        displayName: 'Junyu',
        role: 'operator',
      },
      manualCaseCreationEnabled: false,
      sealUsers: [
        { authUserId: 'auth-user-1', displayName: 'Junyu' },
        { authUserId: 'auth-user-2', displayName: '同事小王' },
      ],
      cases: [firstAttachment, secondAttachment],
    }
    const refreshedBootstrap: BootstrapPayload = {
      ...operatorBootstrap,
      cases: operatorBootstrap.cases.map((record) => ({
        ...record,
        operatorAuthUserId: 'auth-user-2',
        operatorUsername: 'colleague',
        operatorDisplayName: '同事小王',
      })),
    }
    let bootstrapReads = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        bootstrapReads += 1
        return jsonResponse(bootstrapReads === 1 ? operatorBootstrap : refreshedBootstrap)
      }
      if (path.endsWith('/api/cases/case-1/assignee') && init?.method === 'PATCH') {
        return jsonResponse({ case: refreshedBootstrap.cases[0] })
      }
      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    const inbox = await screen.findByRole('region', { name: /^收件箱/ })
    expect(within(inbox).getByRole('button', { name: '关闭任务 多附件采购协议' })).toBeInTheDocument()
    expect(within(inbox).getByText('多附件采购协议-1.pdf')).toBeInTheDocument()
    expect(within(inbox).getByText('多附件采购协议-2.pdf')).toBeInTheDocument()
    const transferGroup = within(inbox).getByRole('group', { name: '转交整个附件批次 多附件采购协议' })
    expect(within(transferGroup).getByRole('button', { name: '转交整个附件批次 多附件采购协议' })).toHaveTextContent('转交整个批次')
    fireEvent.click(within(transferGroup).getByRole('combobox', { name: '选择 多附件采购协议 整个附件批次的接收同事' }))
    fireEvent.click(await screen.findByRole('option', { name: '同事小王' }))
    fireEvent.click(within(transferGroup).getByRole('button', { name: '转交整个附件批次 多附件采购协议' }))

    const confirmDialog = await screen.findByRole('dialog', { name: '转交整个附件批次' })
    expect(within(confirmDialog).getByText(/2 个附件整体转交给同事小王/)).toBeInTheDocument()
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '转交整个批次' }))

    await waitFor(() => expect(fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/api/bootstrap'))).toHaveLength(2))
    expect(await within(inbox).findByText('暂无待办用印任务')).toBeInTheDocument()
  })

  it('shows an admin only their own inbox until they explicitly open every inbox', async () => {
    const ownTask = {
      ...draftCase,
      status: 'ready' as const,
      source: 'feishu' as const,
      sourceFileName: '采购合同.pdf',
    }
    const colleagueTask = {
      ...ownTask,
      id: 'case-2',
      title: '同事的采购合同',
      operatorAuthUserId: 'auth-user-2',
      operatorUsername: 'colleague',
      operatorDisplayName: '同事小王',
    }
    const adminBootstrap: BootstrapPayload = {
      ...bootstrap,
      currentUser: {
        ...bootstrap.currentUser,
        effectivePermissionKeys: ['page.workbench', 'page.drafts', 'case.update'],
      },
      manualCaseCreationEnabled: false,
      sealUsers: [
        { authUserId: 'auth-user-1', displayName: 'Junyu' },
        { authUserId: 'auth-user-2', displayName: '同事小王' },
      ],
      cases: [ownTask, colleagueTask],
    }
    const transferredTask = {
      ...ownTask,
      operatorAuthUserId: 'auth-user-2',
      operatorUsername: 'colleague',
      operatorDisplayName: '同事小王',
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) return jsonResponse(adminBootstrap)
      if (path.endsWith('/api/cases/case-1/assignee') && init?.method === 'PATCH') {
        return jsonResponse({ case: transferredTask })
      }
      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    const inbox = await screen.findByRole('region', { name: /^收件箱/ })
    expect(within(inbox).getByRole('button', { name: '开始用印 6.8批次，鹰嘴豆奶(1)' })).toBeInTheDocument()
    expect(within(inbox).queryByText('同事的采购合同')).not.toBeInTheDocument()
    expect(within(inbox).queryByRole('region', { name: '全员收件箱' })).not.toBeInTheDocument()

    fireEvent.click(within(inbox).getByRole('button', { name: '查看其他人的收件箱' }))

    const board = await screen.findByRole('region', { name: '全员收件箱' })
    const sourceInbox = within(board).getByRole('region', { name: 'Junyu的收件箱' })
    const targetInbox = within(board).getByRole('region', { name: '同事小王的收件箱' })
    const task = within(sourceInbox).getByRole('article', { name: '待办 6.8批次，鹰嘴豆奶(1)' })
    const transferredData = new Map<string, string>()
    const dataTransfer = {
      dropEffect: 'none',
      effectAllowed: 'none',
      getData: (type: string) => transferredData.get(type) ?? '',
      setData: (type: string, value: string) => transferredData.set(type, value),
    }

    fireEvent.dragStart(task, { dataTransfer })
    fireEvent.dragOver(targetInbox, { dataTransfer })
    fireEvent.drop(targetInbox, { dataTransfer })

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/cases/case-1/assignee',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ authUserId: 'auth-user-2' }),
      }),
    ))
    expect(await within(targetInbox).findByRole('article', { name: '待办 6.8批次，鹰嘴豆奶(1)' })).toBeInTheDocument()

    fireEvent.click(within(inbox).getByRole('button', { name: '返回我的收件箱' }))
    expect(within(inbox).queryByRole('region', { name: '全员收件箱' })).not.toBeInTheDocument()
    expect(within(inbox).queryByText('同事的采购合同')).not.toBeInTheDocument()
  })

  it('shows the close action to an admin for another users inbox task', async () => {
    const colleagueTask = {
      ...draftCase,
      status: 'ready' as const,
      source: 'feishu' as const,
      sourceFileName: '采购合同.pdf',
      operatorAuthUserId: 'auth-user-2',
      operatorUsername: 'colleague',
      operatorDisplayName: '同事小王',
    }
    const adminBootstrap: BootstrapPayload = {
      ...bootstrap,
      currentUser: {
        ...bootstrap.currentUser,
        effectivePermissionKeys: ['page.workbench', 'page.drafts', 'case.delete_draft'],
      },
      manualCaseCreationEnabled: false,
      sealUsers: [
        { authUserId: 'auth-user-1', displayName: 'Junyu' },
        { authUserId: 'auth-user-2', displayName: '同事小王' },
      ],
      cases: [colleagueTask],
    }
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(adminBootstrap)))
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '查看其他人的收件箱' }))
    const board = await screen.findByRole('region', { name: '全员收件箱' })
    const colleagueInbox = within(board).getByRole('region', { name: '同事小王的收件箱' })
    expect(within(colleagueInbox).getByRole('button', {
      name: '关闭任务 6.8批次，鹰嘴豆奶(1)',
    })).toBeInTheDocument()
  })
})
