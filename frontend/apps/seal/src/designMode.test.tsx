import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./components/PdfWorkspace', () => ({
  PdfWorkspace: () => <div aria-label="PDF 用印预览" />,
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
    expect(await screen.findByRole('dialog', { name: '绑定飞书账号' })).toBeInTheDocument()
    await userEvent.click(screen.getAllByRole('button', { name: '不绑定' })[0])
    await userEvent.click(screen.getByRole('button', { name: '不绑定' }))
    expect(screen.queryByRole('dialog', { name: '绑定飞书账号' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('PDF 用印预览')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: '合同文件上传区' })).toHaveAttribute('title', '尚未选择合同文件')
    expect(screen.queryByText('设计模式合同.pdf')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '草稿箱' }))
    expect(await screen.findByRole('heading', { name: '草稿箱' })).toBeInTheDocument()
    expect(screen.getByText('设计模式待盖章合同')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '继续编辑 设计模式待盖章合同' }))
    await userEvent.click(await screen.findByRole('button', { name: '正式提交并归档' }))
    expect(await screen.findByRole('dialog', { name: '正式提交成功' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '稍后下载' }))

    await userEvent.click(screen.getByRole('button', { name: '操作日志' }))
    expect(await screen.findByRole('heading', { name: '操作日志' })).toBeInTheDocument()
    expect(screen.getByText('设计模式归档样例。')).toBeInTheDocument()
    expect(screen.queryByText('设计模式已归档合同')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '印章库' }))
    expect(await screen.findByRole('heading', { name: '印章库' })).toBeInTheDocument()
    expect(screen.getByText('设计模式合同章')).toBeInTheDocument()
  })
})
