import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'

const appStyles = readFileSync(resolve(__dirname, 'App.css'), 'utf8')

const adminUser = {
  id: 'USER-ADMIN',
  username: 'admin',
  displayName: '管理员',
  role: 'admin',
}

const initialUsers = [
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

function rowsResponse(rows: unknown[] = []) {
  return new Response(JSON.stringify({ rows }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('App account management', () => {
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
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'users')
    vi.spyOn(window, 'confirm').mockReturnValue(true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    window.localStorage.clear()
    document.documentElement.removeAttribute('data-theme')
  })

  it('routes unauthenticated users to PassAuth without local login', async () => {
    const requests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      requests.push(url)

      if (url === '/api/me') {
        return jsonResponse({ message: '请先登录 PassAuth' }, 401)
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '使用 PassAuth 登录' })).toHaveAttribute('href', '/login?next=/stoka/')
    expect(screen.queryByRole('button', { name: '登录' })).not.toBeInTheDocument()
    expect(requests).toEqual(['/api/me'])
  })

  it('shows access denied instead of redirecting when PassAuth denies Stoka access', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/me') {
        return jsonResponse({ message: 'Stoka module access denied' }, 403)
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: 'Stoka access denied' })).toBeInTheDocument()
    expect(screen.getByText('Stoka module access denied')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '使用 PassAuth 登录' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '登录' })).not.toBeInTheDocument()
  })

  it('logs out of PassAuth when leaving Stoka', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      requests.push({ url, init })

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/auth/logout' || url === '/passauth/api/auth/logout') {
        return jsonResponse({ ok: true })
      }

      if (url === '/api/users') {
        return rowsResponse(initialUsers)
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '账号管理' })).toBeInTheDocument()
    await userEvent.click(screen.getByTitle('退出'))

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(requests).toContainEqual(
      expect.objectContaining({
        url: '/passauth/api/auth/logout',
        init: expect.objectContaining({ credentials: 'include', method: 'POST' }),
      }),
    )
  })

  it('labels software switch choices by what each platform does', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/users') {
        return rowsResponse(initialUsers)
      }

      return rowsResponse()
    })

    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '账号管理' })).toBeInTheDocument()

    const switcher = container.querySelector('.sidebar-app-switch')
    expect(switcher).not.toBeNull()
    const switcherScope = within(switcher as HTMLElement)

    expect(switcherScope.getByText('Stoka')).toBeInTheDocument()
    expect(switcherScope.getByText('计划')).toBeInTheDocument()
    expect(switcherScope.getByText('FormDesk')).toBeInTheDocument()
    expect(switcherScope.getByText('制单')).toBeInTheDocument()
    expect(switcherScope.getByText('PassAuth')).toBeInTheDocument()
    expect(switcherScope.getByText('账号')).toBeInTheDocument()
    expect(switcherScope.queryByText('当前')).not.toBeInTheDocument()
    expect(switcherScope.queryByText('进入')).not.toBeInTheDocument()
    expect(switcherScope.queryByText('管理')).not.toBeInTheDocument()
  })

  it('lets admins edit and permanently delete existing Stoka accounts', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = []
    let users = initialUsers.map((user) => ({ ...user }))

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      requests.push({ url, init })

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/users/USER-JESSIE' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body))
        users = users.map((user) =>
          user.id === 'USER-JESSIE'
            ? {
                id: user.id,
                username: body.username,
                display_name: body.displayName,
                role: body.role,
                status: body.status,
              }
            : user,
        )
        return jsonResponse({
          row: users.find((user) => user.id === 'USER-JESSIE'),
        })
      }

      if (url === '/api/users/USER-JESSIE' && init?.method === 'DELETE') {
        users = users.filter((user) => user.id !== 'USER-JESSIE')
        return jsonResponse({
          row: { id: 'USER-JESSIE', deleted: true },
        })
      }

      if (url === '/api/users') {
        return rowsResponse(users)
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '账号管理' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '编辑账号 jessie' }))
    await userEvent.clear(screen.getByLabelText('编辑用户名'))
    await userEvent.type(screen.getByLabelText('编辑用户名'), 'jessie.ops')
    await userEvent.clear(screen.getByLabelText('编辑显示名'))
    await userEvent.type(screen.getByLabelText('编辑显示名'), 'Jessie Ops')
    await userEvent.selectOptions(screen.getByLabelText('编辑角色'), 'dashboard_viewer')
    await userEvent.click(screen.getByRole('button', { name: '保存账号 jessie' }))

    await waitFor(() => {
      expect(requests).toContainEqual(
        expect.objectContaining({
          url: '/api/users/USER-JESSIE',
          init: expect.objectContaining({ method: 'PUT' }),
        }),
      )
    })
    expect(requests.find((request) => request.init?.method === 'PUT')?.init?.body).toBe(
      JSON.stringify({
        username: 'jessie.ops',
        displayName: 'Jessie Ops',
        role: 'dashboard_viewer',
        status: 'active',
      }),
    )

    await userEvent.click(screen.getByRole('button', { name: '删除账号 jessie.ops' }))

    await waitFor(() => {
      expect(requests).toContainEqual(
        expect.objectContaining({
          url: '/api/users/USER-JESSIE',
          init: expect.objectContaining({ method: 'DELETE' }),
        }),
      )
    })
    await waitFor(() => {
      expect(screen.queryByText('jessie.ops')).not.toBeInTheDocument()
    })
  })

  it('splits business parameters from system settings and removes the footer theme toggle', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'parameters')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/users') {
        return rowsResponse(initialUsers)
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '参数管理' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '参数管理' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '系统设置' })).toBeInTheDocument()
    expect(screen.queryByText('界面设置')).not.toBeInTheDocument()
    expect(screen.queryByTitle('切换主题')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '系统设置' }))

    expect(screen.getByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '主题' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '松石绿' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '海港蓝' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '暖陶土' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '暗夜' })).not.toBeInTheDocument()
    expect(screen.getByText('主题会按当前账号保存。')).toBeInTheDocument()
    expect(screen.queryByText('业务参数')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '海港蓝' }))

    expect(document.documentElement).toHaveAttribute('data-theme', 'blue')
    expect(window.localStorage.setItem).toHaveBeenCalledWith('stoka-theme:USER-ADMIN', 'blue')
    expect(appStyles).toContain(":root[data-theme='blue']")
    expect(appStyles).toContain(":root[data-theme='clay']")
    expect(appStyles).not.toContain(":root[data-theme='dark']")
  })

  it('keeps backup management inside system settings and uses distinct SVG navigation icons', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'settings')
    const requests: Array<{ url: string; init?: RequestInit }> = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      requests.push({ url, init })

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/users') {
        return rowsResponse(initialUsers)
      }

      if (url === '/api/backups') {
        if (init?.method === 'POST') {
          return jsonResponse({ row: { id: 'BACKUP-NEW', status: 'completed' } }, 201)
        }
        return rowsResponse([
          {
            id: 'BACKUP-1',
            file_name: 'stoka-backup.json',
            file_size_bytes: '2048',
            backup_type: 'manual',
            status: 'completed',
            created_at: '2026-05-01T08:00:00.000Z',
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '备份管理' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '备份管理' })).toBeInTheDocument()
    expect(screen.getByText('stoka-backup.json')).toBeInTheDocument()

    expect(screen.getByRole('button', { name: '参数管理' }).querySelector('svg')).toHaveClass('lucide-sliders-horizontal')
    expect(screen.getByRole('button', { name: '系统设置' }).querySelector('svg')).toHaveClass('lucide-cog')

    await userEvent.click(screen.getByRole('button', { name: '立即备份' }))

    await waitFor(() => {
      expect(requests).toContainEqual(
        expect.objectContaining({
          url: '/api/backups',
          init: expect.objectContaining({ method: 'POST' }),
        }),
      )
    })
  })

  it('requires typed confirmation before restoring a backup from settings', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'settings')
    const requests: Array<{ url: string; init?: RequestInit }> = []
    const prompt = vi.spyOn(window, 'prompt')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      requests.push({ url, init })

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/users') {
        return rowsResponse(initialUsers)
      }

      if (url === '/api/backups/BACKUP-1/restore' && init?.method === 'POST') {
        return jsonResponse({ row: { id: 'RESTORE-1', status: 'completed' } })
      }

      if (url === '/api/backups') {
        return rowsResponse([
          {
            id: 'BACKUP-1',
            file_name: 'stoka-backup.json',
            file_size_bytes: '2048',
            backup_type: 'manual',
            status: 'completed',
            created_at: '2026-05-01T08:00:00.000Z',
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '系统设置' })).toBeInTheDocument()
    prompt.mockReturnValueOnce('取消')
    await userEvent.click(screen.getByRole('button', { name: '恢复' }))

    expect(prompt).toHaveBeenCalledWith(expect.stringContaining('确认恢复'), '')
    expect(requests.some((request) => request.url === '/api/backups/BACKUP-1/restore')).toBe(false)

    prompt.mockReturnValueOnce('确认恢复')
    await userEvent.click(screen.getByRole('button', { name: '恢复' }))

    await waitFor(() => {
      expect(requests).toContainEqual(
        expect.objectContaining({
          url: '/api/backups/BACKUP-1/restore',
          init: expect.objectContaining({
            body: JSON.stringify({ confirmation: '确认恢复' }),
            method: 'POST',
          }),
        }),
      )
    })
  })

  it('keeps inactive customer bindings deletable as real records', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'customers')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/users') {
        return rowsResponse(initialUsers)
      }

      if (url === '/api/products') {
        return rowsResponse([
          {
            id: 'SKU-001',
            product_code: 'SKU-001',
            product_name: '土维艺起酥油',
            product_family: '起酥油系列',
            specification: '16kg/箱',
            box_weight_kg: '16.000',
            box_conversion_rate: '62.500',
            shelf_life_days: null,
            min_production_qty: null,
            status: 'active',
          },
          {
            id: 'SKU-002',
            product_code: 'SKU-002',
            product_name: '紫维艺起酥油',
            product_family: '起酥油系列',
            specification: '16kg/箱',
            box_weight_kg: '16.000',
            box_conversion_rate: '62.500',
            shelf_life_days: null,
            min_production_qty: null,
            status: 'active',
          },
        ])
      }

      if (url === '/api/customers') {
        return rowsResponse([
          {
            id: 'CUST-001',
            customer_code: 'CUST-001',
            customer_name: '塔斯汀',
            demand_mode: 'estimated_precise',
            default_forecast_method: null,
            status: 'active',
          },
        ])
      }

      if (url === '/api/product-customer-bindings') {
        return rowsResponse([
          { id: 'PCB-ACTIVE', product_id: 'SKU-001', customer_id: 'CUST-001', status: 'active' },
          { id: 'PCB-INACTIVE', product_id: 'SKU-002', customer_id: 'CUST-001', status: 'inactive' },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '客户中心' })).toBeInTheDocument()
    const activeRow = screen.getByRole('row', { name: /土维艺起酥油/ })
    const inactiveRow = screen.getByRole('row', { name: /紫维艺起酥油/ })

    expect(within(activeRow).getByText('启用')).toBeInTheDocument()
    expect(within(activeRow).getByRole('button', { name: '删除' })).toBeInTheDocument()
    expect(within(inactiveRow).getByText('停用')).toBeInTheDocument()
    expect(within(inactiveRow).getByRole('button', { name: '删除' })).toBeInTheDocument()
    expect(within(inactiveRow).queryByText('inactive')).not.toBeInTheDocument()
  })

  it('keeps decimal precision for customer DC percentage fields', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'customers')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/users') {
        return rowsResponse(initialUsers)
      }

      if (url === '/api/customers') {
        return rowsResponse([
          {
            id: 'CUST-001',
            customer_code: 'CUST-001',
            customer_name: '塔斯汀',
            demand_mode: 'estimated_precise',
            default_forecast_method: null,
            status: 'active',
          },
        ])
      }

      if (url === '/api/customer-dcs') {
        return rowsResponse([
          {
            id: 'DC-001',
            customer_id: 'CUST-001',
            dc_code: 'DC-001',
            dc_name: '塔斯汀 华东 DC',
            region: '华东',
            safety_stock_ratio: '0.10',
            demand_split_ratio: '33.33',
            status: 'active',
          },
        ])
      }

      if (url === '/api/warehouses') {
        return rowsResponse([
          {
            id: 'WH-001',
            warehouse_code: 'WH-001',
            warehouse_name: '上海仓',
            port_name: '上海',
            region: '华东',
            warehouse_type: '我方仓库',
            status: 'active',
          },
        ])
      }

      if (url === '/api/customer-dc-warehouse-routes') {
        return rowsResponse([
          {
            id: 'ROUTE-001',
            customer_id: 'CUST-001',
            dc_id: 'DC-001',
            warehouse_id: 'WH-001',
            route_role: 'default',
            priority: 1,
            transport_days: 2,
            status: 'active',
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '客户中心' })).toBeInTheDocument()
    const dcRow = screen.getAllByRole('row', { name: /华东/ })[0]

    expect(within(dcRow).getByText('0.1')).toBeInTheDocument()
    expect(within(dcRow).getByText('33.33')).toBeInTheDocument()
    expect(within(dcRow).queryByText('33')).not.toBeInTheDocument()
  })

  it('orders the customer center as list, switcher, then selected customer details', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'customers')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/users') {
        return rowsResponse(initialUsers)
      }

      if (url === '/api/customers') {
        return rowsResponse([
          {
            id: 'CUST-001',
            customer_code: 'CUST-001',
            customer_name: '塔斯汀',
            demand_mode: 'estimated_precise',
            default_forecast_method: null,
            status: 'active',
          },
          {
            id: 'CUST-002',
            customer_code: 'CUST-002',
            customer_name: '正新鸡排',
            demand_mode: 'historical_manual',
            default_forecast_method: null,
            status: 'active',
          },
        ])
      }

      if (url === '/api/products') {
        return rowsResponse([
          {
            id: 'SKU-001',
            product_code: 'SKU-001',
            product_name: '土维艺起酥油',
            product_family: '起酥油系列',
            specification: '16kg/箱',
            box_weight_kg: '16.000',
            box_conversion_rate: '62.500',
            shelf_life_days: null,
            min_production_qty: null,
            status: 'active',
          },
        ])
      }

      if (url === '/api/product-customer-bindings') {
        return rowsResponse([
          { id: 'PCB-TST', product_id: 'SKU-001', customer_id: 'CUST-001', status: 'active' },
          { id: 'PCB-ZX', product_id: 'SKU-001', customer_id: 'CUST-002', status: 'active' },
        ])
      }

      if (url === '/api/customer-dcs') {
        return rowsResponse([
          {
            id: 'TST-DC-001',
            customer_id: 'CUST-001',
            dc_code: 'TST-DC-001',
            dc_name: '塔斯汀华东 DC',
            region: '华东',
            safety_stock_ratio: '0.10',
            demand_split_ratio: '50',
            status: 'active',
          },
          {
            id: 'ZX-DC-001',
            customer_id: 'CUST-002',
            dc_code: 'ZX-DC-001',
            dc_name: '正新鸡排华东 DC',
            region: '华东',
            safety_stock_ratio: '0.20',
            demand_split_ratio: '100',
            status: 'active',
          },
        ])
      }

      if (url === '/api/warehouses') {
        return rowsResponse([
          {
            id: 'WH-001',
            warehouse_code: 'WH-001',
            warehouse_name: '上海仓',
            port_name: '上海',
            region: '华东',
            warehouse_type: '我方仓库',
            status: 'active',
          },
        ])
      }

      if (url === '/api/customer-dc-warehouse-routes') {
        return rowsResponse([
          {
            id: 'ROUTE-TST',
            customer_id: 'CUST-001',
            dc_id: 'TST-DC-001',
            warehouse_id: 'WH-001',
            route_role: 'default',
            priority: 1,
            transport_days: 2,
            status: 'active',
          },
          {
            id: 'ROUTE-ZX',
            customer_id: 'CUST-002',
            dc_id: 'ZX-DC-001',
            warehouse_id: 'WH-001',
            route_role: 'default',
            priority: 1,
            transport_days: 3,
            status: 'active',
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '客户中心' })).toBeInTheDocument()
    const customerListHeading = await screen.findByRole('heading', { name: '客户列表' })
    const switchHeading = screen.getByRole('heading', { name: '切换客户' })
    const selectedConfigHeading = await screen.findByRole('heading', { name: '塔斯汀 配置' })
    const mappingHeading = screen.getByRole('heading', { name: '客户 DC 与默认供应商映射' })
    const isBefore = (first: HTMLElement, second: HTMLElement) =>
      Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)

    expect(isBefore(customerListHeading, switchHeading)).toBe(true)
    expect(isBefore(switchHeading, selectedConfigHeading)).toBe(true)
    expect(isBefore(selectedConfigHeading, mappingHeading)).toBe(true)

    const zhengxinSwitch = screen.getByRole('button', { name: '切换客户到 正新鸡排' })
    await userEvent.click(zhengxinSwitch)

    expect(await screen.findByRole('heading', { name: '正新鸡排 配置' })).toBeInTheDocument()
    expect(zhengxinSwitch).toHaveAttribute('aria-pressed', 'true')
  })

  it('uses the normal product delete action for permanent SKU deletion', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'master')
    const requests: Array<{ url: string; init?: RequestInit }> = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      requests.push({ url, init })

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/users') {
        return rowsResponse(initialUsers)
      }

      if (url === '/api/products/SKU-HARD-UI' && init?.method === 'DELETE') {
        return jsonResponse({ row: { id: 'SKU-HARD-UI', deleted: true } })
      }

      if (url === '/api/products') {
        return rowsResponse([
          {
            id: 'SKU-HARD-UI',
            product_code: 'SKU-HARD-UI',
            product_name: '待彻底删除产品',
            product_family: '起酥油系列',
            specification: '16kg/箱',
            box_weight_kg: '16.000',
            box_conversion_rate: '62.500',
            shelf_life_days: null,
            min_production_qty: null,
            status: 'active',
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '产品与仓库' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '产品规格列表' }))
    const productRow = screen.getByRole('row', { name: /待彻底删除产品/ })

    expect(within(productRow).getByText('62.5')).toBeInTheDocument()
    expect(within(productRow).queryByText('63')).not.toBeInTheDocument()
    await userEvent.click(within(productRow).getByRole('button', { name: '删除' }))

    await waitFor(() => {
      expect(requests).toContainEqual(
        expect.objectContaining({
          url: '/api/products/SKU-HARD-UI',
          init: expect.objectContaining({ method: 'DELETE' }),
        }),
      )
    })
  })
})
