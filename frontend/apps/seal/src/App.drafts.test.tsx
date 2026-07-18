import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
    fireEvent.click(within(deleteDialog).getByRole('button', { name: '删除草稿' }))

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/seal/api/cases/case-1',
        expect.objectContaining({ method: 'DELETE' }),
      ),
    )
    expect(await within(draftBox).findByText('暂无草稿')).toBeInTheDocument()
  })

  it('allows deleting an imported Feishu task from the inbox', async () => {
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
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) return jsonResponse(feishuBootstrap)
      if (path.endsWith('/api/cases/case-1') && init?.method === 'DELETE') {
        return jsonResponse({ deletedCaseId: 'case-1' })
      }
      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    const inbox = await screen.findByRole('region', { name: '收件箱' })
    fireEvent.click(within(inbox).getByRole('button', { name: '删除待办 6.8批次，鹰嘴豆奶(1)' }))
    const deleteDialog = await screen.findByRole('dialog', { name: '彻底删除待办' })
    expect(within(deleteDialog).getByText(/飞书待办记录、合同文件和已放置的用印图层都会被清除/)).toBeInTheDocument()
    fireEvent.click(within(deleteDialog).getByRole('button', { name: '删除待办' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/cases/case-1',
      expect.objectContaining({ method: 'DELETE' }),
    ))
    expect(await within(inbox).findByText('暂无待办用印任务')).toBeInTheDocument()
  })
})
