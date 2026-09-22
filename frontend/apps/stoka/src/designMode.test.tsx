import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { createStokaDesignModeFetch, isStokaDesignModeEnabled, setupStokaDesignMode } from './designMode'

async function findLazyPageHeading(name: string) {
  return screen.findByRole('heading', { name }, { timeout: 5000 })
}

describe('Stoka Design Mode', () => {
  beforeEach(() => {
    const localStorageData = new Map<string, string>()
    const localStorageMock = {
      getItem: vi.fn((key: string) => localStorageData.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        localStorageData.set(key, value)
      }),
      removeItem: vi.fn((key: string) => {
        localStorageData.delete(key)
      }),
      clear: vi.fn(() => {
        localStorageData.clear()
      }),
    }

    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: localStorageMock,
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.localStorage.clear()
    window.history.replaceState(null, '', '/trada/stoka/')
  })

  it('only enables fixtures for development design mode', () => {
    expect(isStokaDesignModeEnabled({ DEV: true, VITE_DESIGN_MODE: 'true' })).toBe(true)
    expect(isStokaDesignModeEnabled({ DEV: true, VITE_DESIGN_MODE: 'false' })).toBe(false)
    expect(isStokaDesignModeEnabled({ DEV: false, VITE_DESIGN_MODE: 'true' })).toBe(false)
  })

  it('does not install fixtures outside development design mode', () => {
    const productionFetch = vi.fn()

    vi.stubGlobal('fetch', productionFetch)
    setupStokaDesignMode({ DEV: false, VITE_DESIGN_MODE: 'true' })

    expect(globalThis.fetch).toBe(productionFetch)
  })

  it('does not claim shared plan settings were saved by the static design fixture', async () => {
    const response = await createStokaDesignModeFetch()('/api/plan-amplifications', { method: 'PATCH' })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ message: expect.stringContaining('静态计划') })
  })

  it('serves an honest Feishu Bitable fixture that is never marked connected', async () => {
    const designFetch = createStokaDesignModeFetch()
    const status = await designFetch('/api/feishu-bitable/status').then((response) => response.json())
    expect(status).toMatchObject({
      capabilityStatus: 'unconfigured',
      mode: 'mock',
    })
    expect(status.notes.join('\n')).toMatch(/不是真实飞书接入/)

    const probed = await designFetch('/api/feishu-bitable/probe', { method: 'POST' }).then((response) => response.json())
    expect(probed.capabilityStatus).toBe('pending_verification')
    expect(probed.mapping.plans.customer ?? '').toBe('')
    expect(probed.discoveredTables).toEqual(expect.arrayContaining([
      expect.objectContaining({
        tableId: 'tblDesignPlans',
        fieldNames: expect.arrayContaining(['客户', '产品']),
      }),
    ]))

    const loginSync = await designFetch('/api/feishu-bitable/login-sync', { method: 'POST' }).then((response) => response.json())
    expect(loginSync).toEqual({ performed: false, outcome: 'skipped' })
  })

  it.each([
    ['/api/inventories', 'POST'],
    ['/api/inventories/old-row', 'PATCH'],
    ['/api/inventories/old-row', 'DELETE'],
    ['/api/inventories/bulk-update', 'POST'],
    ['/api/inventories/import/preview', 'POST'],
    ['/api/inventory-transit/import/confirm', 'POST'],
    ['/api/inventory-import-templates', 'GET'],
    ['/api/inventory-import-templates/import/preview', 'POST'],
    ['/api/customer-plan-split-templates', 'GET'],
    ['/api/customer-plan-split-templates/template', 'GET'],
    ['/api/customer-plan-split-templates/import/preview', 'POST'],
    ['/api/customer-plan-split-templates/import/confirm', 'POST'],
    ['/api/customer-plan-split-templates/old-template', 'DELETE'],
    ['/api/customer-plans', 'POST'],
    ['/api/customer-plans/old-plan', 'PATCH'],
    ['/api/customer-plans/old-plan', 'DELETE'],
    ['/api/customer-plans/bulk-update', 'POST'],
    ['/api/customer-plans/bulk-delete', 'POST'],
    ['/api/customer-orders', 'POST'],
    ['/api/customer-orders/old-order', 'PATCH'],
    ['/api/customer-orders/old-order', 'DELETE'],
    ['/api/customer-orders/bulk-update', 'POST'],
    ['/api/customer-orders/bulk-delete', 'POST'],
    ['/api/customer-orders/feasibility', 'POST'],
    ['/api/customer-orders/template', 'GET'],
    ['/api/customer-orders/import/preview', 'POST'],
    ['/api/customer-orders/import/confirm', 'POST'],
    ['/api/shipments', 'POST'],
    ['/api/shipments/old-shipment', 'PATCH'],
    ['/api/shipments/import/templates', 'GET'],
    ['/api/shipments/import/preview', 'POST'],
    ['/api/shipments/import/confirm', 'POST'],
    ['/trada/stoka/api/inventories/?keep=yes', 'POST'],
    ['/stoka/api/customer-plan-split-templates/', 'GET'],
  ])('keeps retired endpoint %s (%s) unavailable in design mode', async (path, method) => {
    const response = await createStokaDesignModeFetch()(path, { method })
    expect(response.status).toBe(410)
    const body = await response.json()
    expect(body.message).toEqual(expect.stringContaining('飞书'))
    expect(body).not.toHaveProperty('ok')
    expect(body).not.toHaveProperty('confirmationToken')
    expect(body).not.toHaveProperty('calculation')
  })

  it.each([
    '/api/inventories', '/api/customer-plans', '/api/customer-orders',
    '/api/shipments', '/api/shipments/snapshots', '/api/plan-amplifications',
    '/trada/stoka/api/inventories/?keep=yes',
  ])('preserves the current read endpoint %s', async (path) => {
    const response = await createStokaDesignModeFetch()(path)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ rows: expect.any(Array) })
  })

  it('honors Request methods and an explicit init override', async () => {
    const designFetch = createStokaDesignModeFetch()
    const request = new Request('http://127.0.0.1/trada/stoka/api/inventories', { method: 'POST' })
    expect((await designFetch(request)).status).toBe(410)
    expect((await designFetch(request, { method: 'GET' })).status).toBe(200)
  })

  it('renders full matrix by default with workbench tabs and shipment pages without backend services', async () => {
    vi.stubGlobal('fetch', createStokaDesignModeFetch())
    window.history.replaceState(null, '', '/trada/stoka/')

    render(<App />)

    expect(await findLazyPageHeading('全盘透视')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '全盘透视', level: 1 })).toHaveClass('sr-only')
    const toolbar = screen.getByRole('toolbar', { name: '工作台视角切换' })
    expect(within(toolbar).getByRole('tablist', { name: '工作台视角' })).toBeInTheDocument()
    await waitFor(() => {
      expect(within(screen.getByRole('group', { name: '数据时效' })).getByRole('status', { name: '数据读取状态' })).toHaveTextContent('数据读取')
    })
    expect(screen.getByRole('tab', { name: '总览' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '矩阵' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tab', { name: '补货处理' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '仓库产品池' })).not.toBeInTheDocument()
    const mainNav = screen.getByRole('navigation', { name: '主导航' })
    expect(within(mainNav).queryByRole('button', { name: '供货总览' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '补货队列' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByText('库存信息')).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '库存走势' })).not.toBeInTheDocument()
    expect((await screen.findAllByText(/上海港一仓/)).length).toBeGreaterThan(0)

    await userEvent.click(screen.getByRole('tab', { name: '总览' }))
    expect(await findLazyPageHeading('全盘透视')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '总览', level: 1 })).not.toBeInTheDocument()
    expect(screen.queryByText(/总览：结论\/摘要/)).not.toBeInTheDocument()
    await waitFor(() => {
      expect(within(screen.getByRole('group', { name: '数据时效' })).getByRole('status', { name: '数据读取状态' })).toHaveTextContent('数据读取')
    })
    expect((await screen.findAllByText(/黄油鸡排客户/)).length).toBeGreaterThan(0)

    await userEvent.click(screen.getByRole('tab', { name: '矩阵' }))
    expect(await findLazyPageHeading('全盘透视')).toBeInTheDocument()
    expect(screen.queryByText(/矩阵：SKU x 大仓 x 周期 明细/)).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: '总览' }))
    expect(await screen.findByRole('heading', { name: '仓库缺口与待确认' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '仓库产品池风险' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '查询条件' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '本周 · 下周 · 本月 · 下月' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(within(await screen.findByRole('table', { name: '客户缺口' })).getAllByRole('row')[1])
    expect(await screen.findByRole('table', { name: '补货优先级' })).toBeInTheDocument()

    await userEvent.click(within(mainNav).getByRole('button', { name: '库存与在途' }))
    expect(await findLazyPageHeading('库存与在途')).toHaveClass('sr-only')
    expect((await screen.findAllByText('设计模式黄油鸡排')).length).toBeGreaterThan(0)
    expect(screen.getByRole('columnheader', { name: /到港周/ })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: /可入仓日期/ })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '延迟天数' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'ETD POL' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '船期默认天数设置' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'XSY 映射设置' })).not.toBeInTheDocument()
  })
})
