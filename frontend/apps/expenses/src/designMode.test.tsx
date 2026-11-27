// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { createExpensesDesignModeFetch, isExpensesDesignModeEnabled, setupExpensesDesignMode } from './designMode'

describe('Expenses Design Mode', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/trada/expenses/')
  })

  it('only enables fixtures for development design mode', () => {
    expect(isExpensesDesignModeEnabled({ DEV: true, VITE_DESIGN_MODE: 'true' })).toBe(true)
    expect(isExpensesDesignModeEnabled({ DEV: true, VITE_DESIGN_MODE: 'false' })).toBe(false)
    expect(isExpensesDesignModeEnabled({ DEV: false, VITE_DESIGN_MODE: 'true' })).toBe(false)
  })

  it('does not install fixtures outside development design mode', () => {
    const productionFetch = vi.fn()

    vi.stubGlobal('fetch', productionFetch)
    setupExpensesDesignMode({ DEV: false, VITE_DESIGN_MODE: 'true' })

    expect(globalThis.fetch).toBe(productionFetch)
  })

  it('serves local and deployed Expenses API paths with app-local fixtures', async () => {
    const designFetch = createExpensesDesignModeFetch()
    const [stateResponse, accountResponse, missingResponse] = await Promise.all([
      designFetch('/api/rules/state'),
      designFetch('/trada/passauth/api/auth/me'),
      designFetch('/api/not-a-real-expenses-endpoint'),
    ])

    expect(await stateResponse.json()).toMatchObject({
      categories: expect.arrayContaining([expect.objectContaining({ name: '交通费' })]),
      item_types: expect.arrayContaining([expect.objectContaining({ key: '出租车' })]),
    })
    expect(await accountResponse.json()).toEqual({
      account: expect.objectContaining({ id: 'DESIGN-EXPENSES-ADMIN', isPlatformAdmin: true }),
    })
    expect(missingResponse.status).toBe(404)
  })

  it('uses Fetch method precedence and rejects unsupported methods', async () => {
    const designFetch = createExpensesDesignModeFetch()
    const request = new Request('http://127.0.0.1/api/rules/state', { method: 'POST' })

    const requestMethodResponse = await designFetch(request)
    const initOverrideResponse = await designFetch(request, { method: 'GET' })
    const mutationMethodResponse = await designFetch('/api/rules/categories', { method: 'GET' })

    expect(requestMethodResponse.status).toBe(405)
    expect(requestMethodResponse.headers.get('Allow')).toBe('GET')
    expect(initOverrideResponse.status).toBe(200)
    expect(mutationMethodResponse.status).toBe(405)
    expect(mutationMethodResponse.headers.get('Allow')).toBe('PUT')
  })

  it('serves export fixtures with their binary content and MIME types', async () => {
    const designFetch = createExpensesDesignModeFetch()
    const [xlsxResponse, pdfResponse, jsonResponse] = await Promise.all([
      designFetch('/api/batches/DESIGN-EXPENSES-BATCH/export.xlsx'),
      designFetch('/api/batches/DESIGN-EXPENSES-BATCH/export.pdf'),
      designFetch('/api/rules/export/current'),
    ])

    expect(xlsxResponse.headers.get('Content-Type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    await expect(xlsxResponse.blob().then((blob) => blob.text())).resolves.toBe('Design Mode Expenses export')
    expect(pdfResponse.headers.get('Content-Type')).toBe('application/pdf')
    await expect(pdfResponse.arrayBuffer().then((bytes) => new TextDecoder().decode(new Uint8Array(bytes, 0, 5)))).resolves.toBe('%PDF-')
    expect(jsonResponse.headers.get('Content-Type')).toBe('application/json')
    await expect(jsonResponse.blob().then((blob) => blob.text())).resolves.toContain('设计模式费用报销管理办法')
  })

  it('models the supported text Feishu account binding and rejects a stale submit', async () => {
    const designFetch = createExpensesDesignModeFetch()
    const [statusResponse, optionsResponse, definitionResponse, previewResponse] = await Promise.all([
      designFetch('/api/feishu/status'),
      designFetch('/api/feishu/options'),
      designFetch('/api/feishu/definition/read', { method: 'POST' }),
      designFetch('/api/batches/DESIGN-EXPENSES-BATCH/feishu/preview'),
    ])
    const preview = await previewResponse.json() as Record<string, unknown>

    expect(await statusResponse.json()).toMatchObject({ identities: expect.arrayContaining([expect.objectContaining({ accountOptionId: '' })]), defaultConnectionId: expect.any(String) })
    expect(await optionsResponse.json()).toMatchObject({ accountWidgetType: 'textarea', accountOptions: [] })
    expect(await definitionResponse.json()).toMatchObject({
      accountWidgetType: 'textarea',
      accountChoices: [],
      fields: { company: 'field_company' },
      companyChoices: expect.arrayContaining([expect.objectContaining({ value: 'company-hengwei' })]),
      companyWidgetType: 'radioV2',
    })
    expect(preview).toMatchObject({
      accountOptionId: '',
      accountBindingKey: 'design-expenses-text-account-v1',
      companyField: { required: true, options: expect.arrayContaining([expect.objectContaining({ value: 'company-hengwei' })]) },
    })
    const secondaryPreview = await designFetch('/api/batches/DESIGN-EXPENSES-BATCH/feishu/preview?connectionId=DESIGN-EXPENSES-FEISHU-CONNECTION-ALT')
    const secondary = await secondaryPreview.json()
    expect(secondary).toMatchObject({ connectionName: '华东飞书' })
    expect(secondary).not.toHaveProperty('companyField')

    const accepted = await designFetch('/api/batches/DESIGN-EXPENSES-BATCH/feishu/submit', {
      method: 'POST',
      body: JSON.stringify({ ...preview, companyOptionId: 'company-hengwei' }),
    })
    const stale = await designFetch('/api/batches/DESIGN-EXPENSES-BATCH/feishu/submit', {
      method: 'POST',
      body: JSON.stringify({ ...preview, accountBindingKey: 'stale-binding' }),
    })

    expect(accepted.status).toBe(200)
    expect(stale.status).toBe(409)
    await expect(stale.json()).resolves.toMatchObject({ message: expect.stringContaining('收款账户已变化') })
  })

  it('renders the Expenses workbench without backend services', async () => {
    vi.stubGlobal('fetch', createExpensesDesignModeFetch())

    render(<App />)

    expect(await screen.findByRole('heading', { name: '上传发票与其他附件' })).toBeInTheDocument()
    expect(screen.getByText('设计模式报销管理员')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '我的飞书' })).not.toBeInTheDocument()
    cleanup()
    window.history.replaceState(null, '', '/trada/expenses/?view=feishu&integrationEmbed=1')
    render(<App />)
    await screen.findByRole('heading', { name: 'Expenses 飞书集成' })
    await userEvent.click(await screen.findByRole('button', { name: '编辑配置' }))
    expect(await screen.findByLabelText('连接名称')).toHaveValue('总部飞书')
  })
})
