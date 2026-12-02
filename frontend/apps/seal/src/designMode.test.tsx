import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useEffect } from 'react'

vi.mock('./components/PdfWorkspace', () => ({
  PdfWorkspace: (props: { pdfUrl: string; onPageSizesChange: (sizes: Array<{ widthMm: number; heightMm: number }>) => void }) => {
    const { pdfUrl, onPageSizesChange } = props
    useEffect(() => {
      let cancelled = false
      if (pdfUrl) void Promise.resolve().then(() => { if (!cancelled) onPageSizesChange([{ widthMm: 210, heightMm: 297 }]) })
      return () => { cancelled = true }
    }, [pdfUrl, onPageSizesChange])
    return <div aria-label="PDF 用印预览" />
  },
}))

import App from './App'
import { createSealDesignModeFetch, isSealDesignModeEnabled, setupSealDesignMode } from './designMode'
import { assetImageUrl, caseApprovalProofUrl, casePdfUrl } from './api/client'

describe('Seal Design Mode', () => {
  afterEach(() => {
    setupSealDesignMode({ DEV: false, VITE_DESIGN_MODE: 'false' })
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/trada/seal/')
  })

  it('only enables fixtures for development design mode', () => {
    expect(isSealDesignModeEnabled({ DEV: true, VITE_DESIGN_MODE: 'true' })).toBe(true)
    expect(isSealDesignModeEnabled({ DEV: true, VITE_DESIGN_MODE: 'false' })).toBe(false)
    expect(isSealDesignModeEnabled({ DEV: false, VITE_DESIGN_MODE: 'true' })).toBe(false)
  })

  it('does not install fixtures outside development design mode', () => {
    const productionFetch = vi.fn()

    vi.stubGlobal('fetch', productionFetch)
    setupSealDesignMode({ DEV: false, VITE_DESIGN_MODE: 'true' })

    expect(globalThis.fetch).toBe(productionFetch)
  })

  it('installs app-local preview URLs only while Design Mode is active', () => {
    setupSealDesignMode({ DEV: true, VITE_DESIGN_MODE: 'true' })

    expect(assetImageUrl('DESIGN-SEAL-STAMP-V1')).toMatch(/^data:image\/svg\+xml,/)
    expect(casePdfUrl('DESIGN-SEAL-CASE-001', 'v1')).toMatch(/^data:application\/pdf;base64,/)
    expect(caseApprovalProofUrl('DESIGN-SEAL-CASE-001', 'v1')).toMatch(/^data:image\/svg\+xml,/)

    setupSealDesignMode({ DEV: false, VITE_DESIGN_MODE: 'false' })
    expect(assetImageUrl('DESIGN-SEAL-STAMP-V1')).toBe('/trada/seal/api/assets/DESIGN-SEAL-STAMP-V1/image')
  })

  it('serves the PDF fixture with its binary content and MIME type', async () => {
    const response = await createSealDesignModeFetch()('/api/cases/DESIGN-SEAL-CASE-001/pdf')

    expect(response.headers.get('Content-Type')).toBe('application/pdf')
    const blob = await response.blob()
    expect(blob.type).toBe('application/pdf')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe('%PDF-')
  })

  it('renders document workspace, drafts, archive, and asset library without backend services', async () => {
    vi.stubGlobal('fetch', createSealDesignModeFetch())
    window.history.replaceState(null, '', '/trada/seal/')

    render(<App />)

    expect(await screen.findByRole('heading', { name: '工作台' })).toBeInTheDocument()
    expect(await screen.findByRole('dialog', { name: '飞书账号绑定' })).toBeInTheDocument()
    await userEvent.click(screen.getAllByRole('button', { name: '不绑定' })[0])
    await userEvent.click(screen.getByRole('button', { name: '不绑定' }))
    expect(screen.queryByRole('dialog', { name: '飞书账号绑定' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('PDF 用印预览')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: '合同文件上传区' })).toHaveAttribute('title', '尚未选择合同文件')
    expect(screen.queryByText('设计模式合同.pdf')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '草稿箱' }))
    expect(await screen.findByRole('heading', { name: '草稿箱' })).toBeInTheDocument()
    expect(await screen.findByText('设计模式待盖章合同')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '继续编辑 设计模式待盖章合同' }))
    await userEvent.click(await screen.findByRole('button', { name: '正式提交并归档' }))
    expect(await screen.findByRole('dialog', { name: '正式提交成功' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '稍后下载' }))

    await userEvent.click(screen.getByRole('button', { name: '用印归档' }))
    expect(await screen.findByRole('heading', { name: '用印归档' })).toBeInTheDocument()
    expect(screen.getAllByText('设计模式归档样例。').find((el) => !el.closest('[hidden]'))).toBeInTheDocument()
    expect(screen.queryByText('设计模式已归档合同')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '印章与签名' }))
    expect(await screen.findByRole('heading', { name: '印章与签名' })).toBeInTheDocument()
    expect(await screen.findByText('设计模式合同章')).toBeInTheDocument()
  })

  it('runs the Feishu attachment selector through completion and separate batch outputs', async () => {
    const fetchMock = vi.fn(createSealDesignModeFetch())
    vi.stubGlobal('fetch', fetchMock)
    window.history.replaceState(null, '', '/trada/seal/?case=DESIGN-SEAL-CASE-FEISHU-2&source=design')

    render(<App />)

    expect(await screen.findByRole('dialog', { name: '飞书账号绑定' })).toBeInTheDocument()
    await userEvent.click(screen.getAllByRole('button', { name: '不绑定' })[0])
    await userEvent.click(screen.getByRole('button', { name: '不绑定' }))

    expect(await screen.findByRole('tab', { name: /附件 2.*补充协议/ })).toHaveAttribute('aria-selected', 'true')
    await userEvent.click(screen.getByRole('button', { name: '添加普通章 设计模式合同章' }))
    await userEvent.click(screen.getByRole('button', { name: '完成当前附件并继续' }))

    await waitFor(() => expect(screen.getByRole('button', { name: '批量归档并输出 3 个 PDF' })).toBeEnabled())
    await userEvent.click(screen.getByRole('tab', { name: /附件 1.*经销协议/ }))
    await userEvent.click(screen.getByRole('button', { name: '添加普通章 设计模式合同章' }))
    expect(screen.getByRole('button', { name: '批量归档并输出 3 个 PDF' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: '保存当前附件' }))
    await waitFor(() => expect(screen.getAllByText('已完成 2 / 3 个附件').length).toBeGreaterThan(0))
    await userEvent.click(screen.getByRole('button', { name: '完成当前附件并继续' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '批量归档并输出 3 个 PDF' })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: '批量归档并输出 3 个 PDF' }))

    const dialog = await screen.findByRole('dialog', { name: '批量归档完成' })
    const downloadNames = within(dialog).getAllByRole('link', { name: /下载 .*已盖章\.pdf/ }).map((link) => link.getAttribute('aria-label'))
    expect(downloadNames).toHaveLength(3)
    expect(new Set(downloadNames).size).toBe(3)
    expect(fetchMock.mock.calls.filter(([input, init]) => String(input).includes('/api/feishu/batches/') && init?.method === 'POST')).toHaveLength(1)
    expect(new URLSearchParams(window.location.search).get('source')).toBe('design')
    expect(new URLSearchParams(window.location.search).has('case')).toBe(false)
  })

  it('clears a stale attachment query instead of forcing the workbench from another view', async () => {
    vi.stubGlobal('fetch', createSealDesignModeFetch())
    window.history.replaceState(null, '', '/trada/seal/?view=archive&case=DESIGN-SEAL-CASE-FEISHU-2&source=design#keep')

    render(<App />)

    expect(await screen.findByRole('heading', { name: '用印归档' })).toBeInTheDocument()
    await waitFor(() => expect(window.location.search).toBe('?view=archive&source=design'))
    expect(window.location.hash).toBe('#keep')
  })
})
