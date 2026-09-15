import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { createFormDeskDesignModeFetch, isFormDeskDesignModeEnabled, setupFormDeskDesignMode } from './designMode'

describe('FormDesk Design Mode', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/trada/formdesk/')
  })

  it('only enables fixtures for development design mode', () => {
    expect(isFormDeskDesignModeEnabled({ DEV: true, VITE_DESIGN_MODE: 'true' })).toBe(true)
    expect(isFormDeskDesignModeEnabled({ DEV: true, VITE_DESIGN_MODE: 'false' })).toBe(false)
    expect(isFormDeskDesignModeEnabled({ DEV: false, VITE_DESIGN_MODE: 'true' })).toBe(false)
  })

  it('does not install fixtures outside development design mode', () => {
    const productionFetch = vi.fn()

    vi.stubGlobal('fetch', productionFetch)
    setupFormDeskDesignMode({ DEV: false, VITE_DESIGN_MODE: 'true' })

    expect(globalThis.fetch).toBe(productionFetch)
  })

  it('renders the draft workbench and account profile without backend services', async () => {
    vi.stubGlobal('fetch', createFormDeskDesignModeFetch())
    window.history.replaceState(null, '', '/trada/formdesk/')

    render(<App />)

    expect(await screen.findByRole('heading', { name: '制单台' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '提货单信息' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '送货单信息' })).toBeInTheDocument()
    expect(screen.getAllByText(/提货委托书/).length).toBeGreaterThan(0)

    await userEvent.click(screen.getByRole('button', { name: '账号' }))

    expect(await screen.findByRole('heading', { name: '账号' })).toBeInTheDocument()
    expect(screen.getAllByText('设计模式制单员').length).toBeGreaterThan(0)
  })

  it('shows Folio customer fields, the change inbox, and in-app create without a backend', async () => {
    vi.stubGlobal('fetch', createFormDeskDesignModeFetch())
    window.history.replaceState(null, '', '/trada/formdesk/')

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '资料变更通知' }))
    expect(screen.getByRole('dialog', { name: '资料变更通知' })).toBeInTheDocument()
    expect(screen.getByText('FP-DESIGN · 设计模式冷冻鸡排')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '恢复资料' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '客户' }))
    expect(await screen.findByRole('heading', { name: '客户' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '单位名称' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '税号' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '在 Folio 查看' })).toHaveAttribute(
      'href',
      '/trada/richer/?view=masterData&subview=parties',
    )
    expect(screen.queryByRole('button', { name: '选用 Folio 客户' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '新建客户' }))
    expect(screen.getByRole('dialog', { name: '新建客户' })).toBeInTheDocument()
    expect(screen.getByLabelText('单位名称')).toBeInTheDocument()
  })

  it('provides an index-confirmed PDF fixture for multi-vehicle export', async () => {
    const designFetch = createFormDeskDesignModeFetch()
    const response = await designFetch('/trada/formdesk/api/document-export/pdf/delivery', {
      method: 'POST',
      body: JSON.stringify({ deliveryIndex: 2 }),
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('application/pdf')
    expect(response.headers.get('X-Formdesk-Delivery-Index')).toBe('2')
    expect(response.headers.get('Content-Disposition')).toContain('design-delivery-3.pdf')

    const pdf = await response.blob()
    expect(pdf.type).toBe('application/pdf')
    expect(await pdf.text()).toContain('%PDF-1.4')
  })

  it('maps design-mode customer and visibility assignments by record id', async () => {
    const designFetch = createFormDeskDesignModeFetch()
    const customerAssignments = await (await designFetch('/trada/formdesk/api/customer-assignments')).json() as {
      assignments: Record<string, string[]>
    }
    const productVisibility = await (await designFetch('/trada/formdesk/api/master-data-visibility/products')).json() as {
      assignments: Record<string, string[]>
    }

    expect(customerAssignments.assignments['DESIGN-FORMDESK-CUSTOMER']).toEqual(['DESIGN-FORMDESK-USER'])
    expect(productVisibility.assignments['DESIGN-FORMDESK-PRODUCT']).toEqual(['DESIGN-FORMDESK-USER'])
  })
})
