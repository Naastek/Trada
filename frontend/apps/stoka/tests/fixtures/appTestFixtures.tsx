import { render as renderWithTestingLibrary, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { expect, vi } from 'vitest'
import { STOKA_TOAST_EVENT } from '../../src/components/toastEvents'
import { ToastProvider } from '@trada/ui/toast'
import { installResizeObserverFixture } from '../../src/test/resizeObserverFixture'

function resolveCssImport(fromFile: string, importPath: string): string {
  if (importPath.startsWith('@trada/ui/')) {
    return resolve(__dirname, '../../../../../trada/design-system/src', importPath.slice('@trada/ui/'.length))
  }
  return resolve(dirname(fromFile), importPath)
}

function readCssWithImports(filePath: string, visited = new Set<string>()): string {
  if (visited.has(filePath)) return ''
  visited.add(filePath)
  const css = readFileSync(filePath, 'utf8')
  return css.replace(/@import ['"](.+)['"];/g, (_statement, importPath: string) =>
    readCssWithImports(resolveCssImport(filePath, importPath), visited),
  )
}

export const appStyles = readCssWithImports(resolve(__dirname, '../../src/App.css'))
export const appSource = readFileSync(resolve(__dirname, '../../src/App.tsx'), 'utf8')
export const operationGuideSource = readFileSync(resolve(__dirname, '../../src/pages/system/StokaOperationGuide.tsx'), 'utf8')

export function render(
  ui: Parameters<typeof renderWithTestingLibrary>[0],
  options?: Parameters<typeof renderWithTestingLibrary>[1],
) {
  return renderWithTestingLibrary(
    <ToastProvider eventName={STOKA_TOAST_EVENT}>{ui}</ToastProvider>,
    options,
  )
}

export function createAdminUser() {
  return {
  id: 'USER-ADMIN',
  username: 'admin',
  displayName: '管理员',
  role: 'admin',
}
}

export function createPlannerUser() {
  return {
  id: 'USER-PLANNER',
  username: 'planner',
  displayName: '计划员',
  role: 'planner',
}
}

export function createDashboardViewerUser() {
  return {
  id: 'USER-DASHBOARD',
  username: 'viewer',
  displayName: '看板账号',
  role: 'dashboard_viewer',
}
}

export function createInitialUsers() {
  return [
  {
    id: 'USER-ADMIN',
    username: 'admin',
    display_name: '管理员',
    role: 'admin',
    status: 'active',
  },
  {
    id: 'USER-JESSIE',
    username: 'jessie',
    display_name: '金洁华',
    role: 'planner',
    status: 'active',
  },
]
}

export function rowsResponse(rows: unknown[] = []) {
  return jsonResponse({ rows, records: [], pagination: { page: 1, pageSize: 50, total: rows.length, totalPages: 1 } })
}

export function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

export function appFetchFallback(url: string) {
  if (url === '/api/inventory-matrix' || url.startsWith('/api/inventory-matrix?')) {
    return jsonResponse({
      today: '2026-11-26',
      snapshot: null,
      permissions: {
        canReadInventory: true,
        canWriteInventory: true,
        canReadShipments: true,
        canWriteShipments: true,
      },
      products: [],
      availableWarehouses: [],
    })
  }
  return rowsResponse()
}

export function isWarehouseProductOverviewUrl(url: string) {
  return url.startsWith('/api/coverage/overview?lens=warehouse_product')
}

export function isShortageWorklistListUrl(url: string) {
  return url === '/api/shortage-worklist' || url.startsWith('/api/shortage-worklist?')
}

export async function openWorkbenchOverviewTab() {
  expect(await screen.findByRole('heading', { name: '全盘透视', level: 1 })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('tab', { name: '总览' }))
  expect(screen.getByRole('tab', { name: '总览' })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('heading', { name: '全盘透视', level: 1 })).toHaveClass('sr-only')
  expect(screen.queryByRole('heading', { name: '总览', level: 1 })).not.toBeInTheDocument()
  expect(screen.getByRole('toolbar', { name: '工作台视角切换' })).toBeInTheDocument()
  expect(screen.queryByRole('group', { name: '数据时效' })).not.toBeInTheDocument()
  expect(screen.queryByText(/总览：结论\/摘要/)).not.toBeInTheDocument()
  await screen.findByRole('group', { name: '供货概况' })
}

export async function expectWorkbenchToolbarSyncStatus() {
  const toolbar = screen.getByRole('toolbar', { name: '工作台视角切换' })
  expect(within(toolbar).getByRole('tablist', { name: '工作台视角' })).toBeInTheDocument()
  expect(within(toolbar).queryByRole('status')).not.toBeInTheDocument()
  expect(within(screen.getByRole('group', { name: '数据时效' })).queryByRole('status', { name: '飞书拉取状态' })).not.toBeInTheDocument()
  await waitFor(() => {
    expect(within(screen.getByRole('group', { name: '数据时效' })).getByRole('status', { name: '数据读取状态' })).toHaveTextContent('数据读取')
  })
}

export function installAppTestEnvironment() {
    const resizeObserverFixture = installResizeObserverFixture()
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
    window.history.replaceState(null, '', '/trada/stoka/')
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'full_matrix')
    vi.spyOn(window, 'confirm').mockReturnValue(true)
  return resizeObserverFixture
}
