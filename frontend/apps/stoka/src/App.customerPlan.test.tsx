import { cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { render, installAppTestEnvironment, createAdminUser, createInitialUsers, rowsResponse, jsonResponse } from '../tests/fixtures/appTestFixtures'

describe('App account management', () => {
  let adminUser: ReturnType<typeof createAdminUser>
  let initialUsers: ReturnType<typeof createInitialUsers>
  let resizeObserverFixture: ReturnType<typeof installAppTestEnvironment>
  beforeEach(() => {
    resizeObserverFixture = installAppTestEnvironment()
    adminUser = createAdminUser()
    initialUsers = createInitialUsers()
  })

  afterEach(() => {
    try {
      cleanup()
      expect(resizeObserverFixture.activeTargets()).toHaveLength(0)
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
      window.localStorage.clear()
    }
  })

  it('shows customer supplied products without binding status or customer status clutter', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'customer_workbench')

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
	            status: 'inactive',
	          },
        ])
      }

      if (url === '/api/customers') {
        return rowsResponse([
          {
            id: 'CUST-001',
            customer_code: 'CUST-001',
	            customer_name: '塔斯汀',
	          },
	        ])
	      }

	      if (url === '/api/product-customer-bindings') {
	        return rowsResponse([
	          { id: 'PCB-ACTIVE', product_id: 'SKU-001', customer_id: 'CUST-001' },
	          { id: 'PCB-STOPPED-PRODUCT', product_id: 'SKU-002', customer_id: 'CUST-001' },
	        ])
	      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '往来集团' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('土维艺起酥油')).toBeChecked())
    expect(screen.queryByLabelText('紫维艺起酥油')).not.toBeInTheDocument()
    expect(screen.queryByText('绑定产品')).not.toBeInTheDocument()
    expect(screen.queryByText('新增供应 SKU')).not.toBeInTheDocument()
    expect(screen.queryByText('启用产品')).not.toBeInTheDocument()
    expect(screen.queryByText('客户状态')).not.toBeInTheDocument()
    expect(screen.queryByText('绑定状态')).not.toBeInTheDocument()
    expect(screen.queryByText('停用')).not.toBeInTheDocument()
  })

  it('does not load retired customer split templates from the shared bootstrap', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'customer_workbench')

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

      if (url === '/api/customer-plan-split-templates') {
        return rowsResponse([
          {
            id: 'TPL-001',
            customerId: 'CUST-001',
            templateName: '默认模板',
            seasonLabel: null,
            status: 'active',
            lines: [{ warehouseId: 'WH-001', splitRatioPct: '33.33' }],
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '往来集团' })).toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes('/api/customer-plan-split-templates'))).toBe(false)
    expect(screen.queryByRole('row', { name: /默认模板/ })).not.toBeInTheDocument()
  })

  it('removes local plan management while preserving customer scope and the saved-plan view', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'demands')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/customers') {
        return rowsResponse([
          {
            id: 'CUST-001',
            customer_code: 'CUST-001',
            customer_name: '塔斯汀',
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
        return rowsResponse([{ id: 'PCB-TST', product_id: 'SKU-001', customer_id: 'CUST-001' }])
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

      if (url === '/api/customer-plan-split-templates') {
        return rowsResponse([
          {
            id: 'TPL-TST',
            customerId: 'CUST-001',
            templateName: '默认模板',
            seasonLabel: null,
            status: 'active',
            lines: [{ warehouseId: 'WH-001', splitRatioPct: '100.00' }],
          },
        ])
      }

      if (url.startsWith('/api/customer-plan-matrix')) {
        return jsonResponse({
          today: '2026-06-09',
          currentMonth: '2026-06',
          permissions: { canReadPlans: true, canWritePlans: true },
          customer: { id: 'CUST-001', customerCode: 'CUST-001', customerName: '塔斯汀' },
          products: [{
            productId: 'SKU-001',
            productCode: 'SKU-001',
            productName: '土维艺起酥油',
            productFamily: '起酥油系列',
            specification: '16kg/箱',
            packageUnit: '箱',
            boxWeightKg: '16.000',
            matrixVersion: 'v1',
            nonMonthlyPlanCount: 0,
            lockedMonths: {},
            months: [{ key: '2026-06', year: 2026, month: 6, startDate: '2026-06-01', endDate: '2026-06-30' }],
            rows: [{
              warehouseId: 'WH-001',
              warehouseCode: 'WH-001',
              warehouseName: '上海仓',
              portName: '上海',
              cellsByMonth: { '2026-06': { boxQty: 6250, qtyTon: '100.000' } },
            }],
          }],
          availableWarehouses: [],
        })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { level: 1, name: '客户计划' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '操作客户' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: '客户' })).getByRole('button', { name: '塔斯汀' })).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByRole('table', { name: '塔斯汀 土维艺起酥油 自然月计划矩阵' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2, name: '已保存计划' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^(新增计划|编辑计划|管理分摊模板|批量操作)$/ })).not.toBeInTheDocument()
  })

  it('keeps shared plan settings global and discards obsolete personal ratios without losing other navigation state', async () => {
    window.history.replaceState(null, '', '/?view=demands&keep=yes&planScenario=%7B%22CUST-001%22%3A%22150%22%7D#anchor')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      if (url === '/api/customers') return rowsResponse([{ id: 'CUST-001', customer_code: 'CUST-001', customer_name: '全局示例客户' }])
      return rowsResponse()
    })
    render(<App />)
    await screen.findByRole('heading', { level: 1, name: '客户计划' })
    expect(screen.getByLabelText('全局计划工具')).toBeInTheDocument()
    expect(within(screen.getByLabelText('全局计划工具')).getByRole('button', { name: '计划放大' })).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: '计划放大' }))
    expect(await screen.findByRole('dialog', { name: '计划放大设置' })).toBeInTheDocument()
    expect(screen.getAllByRole('dialog', { name: '计划放大设置' })).toHaveLength(1)
    await userEvent.setup().click(screen.getByRole('button', { name: '关闭弹窗' }))
    await userEvent.setup().click(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: 'Stoka 设置' }))
    await screen.findByRole('heading', { level: 1, name: 'Stoka 设置' })
    expect(within(screen.getByLabelText('全局计划工具')).getByRole('button', { name: '计划放大' })).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).has('planScenario')).toBe(false)
    expect(new URLSearchParams(window.location.search).get('keep')).toBe('yes')
    expect(window.location.hash).toBe('#anchor')
  })

  it('opens the read-only customer orders workspace from the legacy order bookmark', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'outbound_registration')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      if (url.startsWith('/api/customer-orders/overview')) {
        return jsonResponse({
          period: { startDate: '2026-11-01', endDate: '2026-11-30' },
          source: 'pacta',
          summary: {
            contractCount: 0,
            frameworkContractCount: 0,
            totalContractAgreedTon: null,
            periodOrderedBoxQty: 0,
            periodOrderedTon: '0.000',
            periodPendingPickupBoxQty: 0,
            periodPendingPickupTon: '0.000',
            periodPickedUpInTransitBoxQty: 0,
            periodPickedUpInTransitTon: '0.000',
            periodReceivedBoxQty: 0,
            periodReceivedTon: '0.000',
            periodPlanTon: '0.000',
            orderCount: 0,
          },
          contractProgressRows: [],
          orders: [],
        })
      }
      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { level: 1, name: '客户订单' })).toBeInTheDocument()
    expect(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: '客户订单' })).toHaveClass('nav-item--active')
    expect(await screen.findByRole('heading', { name: '客户订单履约明细' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '订单录入' })).not.toBeInTheDocument()
  })

  it('keeps Feishu plan records readable without restoring local plan editing', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'demands')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/customers') {
        return rowsResponse([
          {
            id: 'CUST-001',
            customer_code: 'CUST-001',
            customer_name: '塔斯汀',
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
          {
            id: 'SKU-003',
            product_code: 'SKU-003',
            product_name: '同系列不可替代起酥油',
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
          { id: 'PCB-TST-TWY', product_id: 'SKU-001', customer_id: 'CUST-001', substitute_product_ids: ['SKU-002'] },
          { id: 'PCB-TST-ZWY', product_id: 'SKU-002', customer_id: 'CUST-001', substitute_product_ids: [] },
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

      if (url === '/api/plan-amplifications') {
        return rowsResponse([
          {
            id: 'PLAN-TST',
            customerId: 'CUST-001',
            productId: 'SKU-001',
            planStartDate: '2026-06-01',
            planEndDate: '2026-06-30',
            totalQtyTon: '100.000',
            totalBoxQty: 6250,
            source: 'feishu_bitable',
            status: 'active',
            createdBy: null,
            createdAt: '2026-06-09T00:00:00.000Z',
            updatedAt: '2026-06-09T00:00:00.000Z',
            splits: [{
              id: 'SPLIT-TST',
              planId: 'PLAN-TST',
              customerId: 'CUST-001',
              productId: 'SKU-001',
              mappedWarehouseId: 'WH-001',
              warehouseId: 'WH-001',
              splitQtyTon: '100.000',
              splitBoxQty: 6250,
            }],
          },
        ])
      }

      if (url.startsWith('/api/customer-plan-matrix')) {
        return jsonResponse({
          today: '2026-06-09',
          currentMonth: '2026-06',
          permissions: { canReadPlans: true, canWritePlans: true },
          customer: { id: 'CUST-001', customerCode: 'CUST-001', customerName: '塔斯汀' },
          products: [{
            productId: 'SKU-001',
            productCode: 'SKU-001',
            productName: '土维艺起酥油',
            productFamily: '起酥油系列',
            specification: '16kg/箱',
            packageUnit: '箱',
            boxWeightKg: '16.000',
            matrixVersion: 'v1',
            nonMonthlyPlanCount: 0,
            lockedMonths: {},
            months: [{ key: '2026-06', year: 2026, month: 6, startDate: '2026-06-01', endDate: '2026-06-30' }],
            rows: [{
              warehouseId: 'WH-001',
              warehouseCode: 'WH-001',
              warehouseName: '上海仓',
              portName: '上海',
              cellsByMonth: { '2026-06': { boxQty: 6250, qtyTon: '100.000' } },
            }],
          }],
          availableWarehouses: [],
        })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { level: 1, name: '客户计划' })).toBeInTheDocument()
    const planTable = await screen.findByRole('table', { name: '塔斯汀 土维艺起酥油 自然月计划矩阵' })
    expect(within(planTable).getByDisplayValue('100')).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: '已保存计划' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^(新增计划|编辑计划|管理分摊模板|批量操作)$/ })).not.toBeInTheDocument()
  })

  it('uses direct customer tabs and removes legacy demand mode labels', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'customer_workbench')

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
            status: 'active',
          },
          {
            id: 'CUST-002',
            customer_code: 'CUST-002',
            customer_name: '正新鸡排',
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
	          { id: 'PCB-TST', product_id: 'SKU-001', customer_id: 'CUST-001' },
	          { id: 'PCB-ZX', product_id: 'SKU-001', customer_id: 'CUST-002' },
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

      if (url === '/api/customer-plan-split-templates') {
        return rowsResponse([
          {
            id: 'TPL-TST',
            customerId: 'CUST-001',
            templateName: '默认模板',
            seasonLabel: null,
            status: 'active',
            lines: [{ warehouseId: 'WH-001', splitRatioPct: '50.00' }],
          },
          {
            id: 'TPL-ZX',
            customerId: 'CUST-002',
            templateName: '默认模板',
            seasonLabel: null,
            status: 'active',
            lines: [{ warehouseId: 'WH-001', splitRatioPct: '100.00' }],
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '往来集团' })).toBeInTheDocument()
    const customerSelector = await screen.findByRole('combobox', { name: '当前往来集团' })
    const selectedCustomerHeading = await screen.findByRole('heading', { name: '塔斯汀' })
    const selectedProductsHeading = await screen.findByRole('heading', { name: '供应产品' })

    expect(screen.queryByRole('heading', { name: '切换客户' })).not.toBeInTheDocument()
    expect(screen.queryByText('需求模式')).not.toBeInTheDocument()
    expect(screen.queryByText('预估 + 精确')).not.toBeInTheDocument()
    expect(screen.queryByText('历史预测 + 人工调整')).not.toBeInTheDocument()
    expect(screen.queryByText(/客户 DC/)).not.toBeInTheDocument()
    expect(screen.queryByText(/启用 DC/)).not.toBeInTheDocument()
    expect(customerSelector).toHaveTextContent(/塔斯汀（\d+ SKU）/)
    expect(screen.queryByRole('group', { name: '当前往来集团' })).not.toBeInTheDocument()
    expect(selectedCustomerHeading).toBeInTheDocument()
    expect(selectedProductsHeading).toBeInTheDocument()

    expect(screen.queryByRole('list', { name: '客户列表' })).not.toBeInTheDocument()
    await userEvent.click(customerSelector)
    await userEvent.click(screen.getByRole('option', { name: /正新鸡排/ }))

    expect(await screen.findByRole('heading', { name: '正新鸡排' })).toBeInTheDocument()
    expect(customerSelector).toHaveTextContent(/正新鸡排（\d+ SKU）/)
    expect(screen.queryByRole('tab', { name: '分摊模板' })).not.toBeInTheDocument()
  })

})
