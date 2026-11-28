import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./components/PdfWorkspace', () => ({
  PdfWorkspace: (props: {
    layers: Array<{ id: string; xRatio: number }>
    onChangeLayer: (id: string, patch: { xRatio: number }) => void
    onPageSizesChange: (pageSizes: Array<{ widthMm: number; heightMm: number }>) => void
    pdfUrl: string
  }) => {
    const { pdfUrl, onPageSizesChange } = props
    useEffect(() => {
      let cancelled = false
      if (pdfUrl) void Promise.resolve().then(() => {
        if (!cancelled) onPageSizesChange([{ widthMm: 210, heightMm: 297 }])
      })
      return () => { cancelled = true }
    }, [pdfUrl, onPageSizesChange])
    return (
      <div aria-label="PDF 用印预览">
        <span aria-label="图层数量">{props.layers.length}</span>
        {props.layers[0] ? (
          <button type="button" onClick={() => props.onChangeLayer(props.layers[0].id, { xRatio: 0.68 })}>
            移动第一个印章
          </button>
        ) : null}
      </div>
    )
  },
}))

import App from './App'
import type { SealCaseRecord } from '../shared/types'
import { createBootstrap, jsonResponse } from '../tests/fixtures/appTestFixtures'

function makeArchivedCase(overrides: Partial<SealCaseRecord>): SealCaseRecord {
  const base = createBootstrap().cases[0]
  return {
    ...base,
    status: 'archived',
    archivedPdfPath: '/archive/sample.pdf',
    archivedAt: '2026-11-20T08:00:00.000Z',
    updatedAt: '2026-11-20T08:00:00.000Z',
    layersRevision: 2,
    ...overrides,
  }
}

describe('Seal archived history re-edit workflow', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/trada/seal/?view=archive')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('shows re-edit action only for the current user latest 3 archived records and re-exports without file upload controls', async () => {
    const baseBootstrap = createBootstrap()
    const ownLatest1 = makeArchivedCase({ id: 'case-own-1', title: '本人合同1', sealReason: '本人合同1', archivedAt: '2026-11-24T10:00:00.000Z', canReeditArchived: true })
    const ownLatest2 = makeArchivedCase({ id: 'case-own-2', title: '本人合同2', sealReason: '本人合同2', archivedAt: '2026-11-23T10:00:00.000Z', canReeditArchived: true })
    const ownLatest3 = makeArchivedCase({ id: 'case-own-3', title: '本人合同3', sealReason: '本人合同3', archivedAt: '2026-11-22T10:00:00.000Z', canReeditArchived: true })
    const ownFourth = makeArchivedCase({ id: 'case-own-4', title: '本人合同4', sealReason: '本人合同4', archivedAt: '2026-11-21T10:00:00.000Z', canReeditArchived: false })
    const otherUserCase = makeArchivedCase({
      id: 'case-other-1',
      title: '他人合同',
      sealReason: '他人合同',
      operatorAuthUserId: 'auth-other',
      operatorUsername: 'other',
      operatorDisplayName: '其他同事',
      archivedAt: '2026-11-25T10:00:00.000Z',
      canReeditArchived: false,
    })

    const payload = {
      ...baseBootstrap,
      currentUser: { ...baseBootstrap.currentUser, role: 'admin' as const, isPlatformAdmin: true },
      cases: [otherUserCase, ownLatest1, ownLatest2, ownLatest3, ownFourth],
    }

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/cases/case-own-1/reexport')) {
        const body = JSON.parse(String(init?.body))
        return jsonResponse({
          case: {
            ...ownLatest1,
            layers: body.layers,
            layersRevision: 3,
            updatedAt: '2026-11-28T10:00:00.000Z',
            canReeditArchived: true,
          },
        })
      }
      return jsonResponse(payload)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    await screen.findByText('本人合同1')
    expect(screen.getByRole('button', { name: '调整盖章 本人合同1' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '调整盖章 本人合同2' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '调整盖章 本人合同3' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '调整盖章 本人合同4' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '调整盖章 他人合同' })).not.toBeInTheDocument()

    // Enter re-edit mode for ownLatest1.
    fireEvent.click(screen.getByRole('button', { name: '调整盖章 本人合同1' }))

    expect(await screen.findByRole('heading', { name: '调整盖章位置' })).toBeInTheDocument()
    expect(await screen.findByText('历史记录重调模式：基于原文件调整盖章位置，不允许上传或替换文件')).toBeInTheDocument()
    expect(screen.queryByLabelText('合同文件')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除当前合同' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('OA 审批截图')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('用印标题与事由')).not.toBeInTheDocument()

    // Move stamp and re-export.
    fireEvent.click(await screen.findByRole('button', { name: '移动第一个印章' }))
    fireEvent.click(screen.getByRole('button', { name: /保存并重新导出 PDF/ }))

    await waitFor(() => {
      const reexportCall = fetchMock.mock.calls.find(([input]) => String(input).endsWith('/api/cases/case-own-1/reexport'))
      expect(reexportCall).toBeTruthy()
      const body = JSON.parse(String(reexportCall?.[1]?.body))
      expect(body.expectedLayersRevision).toBe(2)
      expect(body.layers[0].xRatio).toBe(0.68)
    })

    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/source-file'))).toBe(false)
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/approval-proof'))).toBe(false)
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/layers'))).toBe(false)

    const dialog = await screen.findByRole('dialog', { name: '重新导出成功' })
    const downloadLink = within(dialog).getByRole('link', { name: '下载 PDF' })
    expect(downloadLink).toHaveAttribute('href', expect.stringContaining('/api/cases/case-own-1/sealed-pdf?v='))
  })
})
