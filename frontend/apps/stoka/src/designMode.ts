import type { AppData, User, WarehouseInventoryOverview } from './types'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { fallbackUnconfiguredStatus, ORDER_MAPPING_FIELDS, PLAN_MAPPING_FIELDS } from './feishuBitable'

type DesignModeEnv = {
  DEV?: boolean
  VITE_DESIGN_MODE?: string
}

const now = '2026-06-18T09:00:00.000+08:00'
const designUser: User = {
  id: 'DESIGN-STOKA-USER',
  username: 'design.stoka',
  displayName: '设计模式调度员',
  role: 'admin',
  roleLabel: '设计管理员',
  defaultPlanModel: 'iso_week_linear',
  defaultManagedCustomerIds: ['DESIGN-STOKA-CUSTOMER'],
  defaultManagedCustomers: [{ customerId: 'DESIGN-STOKA-CUSTOMER', customerName: '黄油鸡排客户' }],
}

const designAppData: AppData = {
  products: [
    {
      id: 'DESIGN-STOKA-SKU',
      product_code: 'DS-SKU-001',
      product_name: '设计模式黄油鸡排',
      product_family: '黄油鸡排',
      specification: '10kg/箱',
      box_weight_kg: '10.000',
      box_conversion_rate: '100.000',
      shelf_life_days: 365,
      min_production_qty: '20.000',
      status: 'active',
    },
  ],
  customers: [
    {
      id: 'DESIGN-STOKA-CUSTOMER',
      customer_code: 'DS-CUST-001',
      customer_name: '黄油鸡排客户',
    },
  ],
  warehouses: [
    {
      id: 'DESIGN-STOKA-WAREHOUSE',
      warehouse_code: 'DS-WH-001',
      warehouse_name: '上海港一仓',
      port_name: '上海港',
      region: '华东',
      warehouse_type: '星双耀港口大仓',
      status: 'active',
    },
    {
      id: 'DESIGN-STOKA-WAREHOUSE-2',
      warehouse_code: 'DS-WH-002',
      warehouse_name: '武汉港仓',
      port_name: '武汉港',
      region: '华中',
      warehouse_type: '星双耀港口大仓',
      status: 'active',
    },
  ],
  bindings: [
    {
      id: 'DESIGN-STOKA-BINDING',
      product_id: 'DESIGN-STOKA-SKU',
      customer_id: 'DESIGN-STOKA-CUSTOMER',
      substitute_product_ids: [],
    },
  ],
  parameters: [
    {
      key: 'design-mode-horizon',
      value_json: { weeks: 6 },
      label: '设计模式观察周期',
      category: 'design',
      updated_at: now,
    },
  ],
  customerPlans: [
    {
      id: 'DESIGN-STOKA-PLAN',
      customerId: 'DESIGN-STOKA-CUSTOMER',
      productId: 'DESIGN-STOKA-SKU',
      planStartDate: '2026-06-15',
      planEndDate: '2026-07-12',
      totalQtyTon: '360.000',
      totalBoxQty: 36000,
      source: 'manual',
      status: 'active',
      lifecycleStatus: 'in_progress',
      orderedQtyTon: '80.000',
      createdBy: 'design.stoka',
      createdAt: now,
      updatedAt: now,
      splits: [
        {
          id: 'DESIGN-STOKA-SPLIT',
          planId: 'DESIGN-STOKA-PLAN',
          customerId: 'DESIGN-STOKA-CUSTOMER',
          productId: 'DESIGN-STOKA-SKU',
          mappedWarehouseId: 'DESIGN-STOKA-WAREHOUSE',
          warehouseId: 'DESIGN-STOKA-WAREHOUSE',
          splitQtyTon: '360.000',
          splitBoxQty: 36000,
        },
      ],
    },
  ],
  actualPickups: [
    {
      id: 'DESIGN-STOKA-ORDER',
      customerId: 'DESIGN-STOKA-CUSTOMER',
      warehouseId: 'DESIGN-STOKA-WAREHOUSE',
      productId: 'DESIGN-STOKA-SKU',
      outboundDate: '2026-06-20',
      qtyTon: '80.000',
      boxQty: 8000,
      status: 'posted',
      source: 'manual',
      createdBy: 'design.stoka',
      createdAt: now,
      cancelledBy: null,
      cancelledAt: null,
      remark: '设计模式客户订单',
    },
  ],
  inventories: [
    {
      id: 'DESIGN-STOKA-INVENTORY',
      warehouse_id: 'DESIGN-STOKA-WAREHOUSE',
      product_id: 'DESIGN-STOKA-SKU',
      on_hand_qty_ton: '180.000',
      balance_date: '2026-06-18',
      update_source: 'design-mode',
      update_time: now,
      status: 'normal',
      warehouse_name: '上海港一仓',
      product_name: '设计模式黄油鸡排',
    },
    {
      id: 'DESIGN-STOKA-INVENTORY-2',
      warehouse_id: 'DESIGN-STOKA-WAREHOUSE-2',
      product_id: 'DESIGN-STOKA-SKU',
      on_hand_qty_ton: '70.000',
      balance_date: '2026-06-18',
      update_source: 'design-mode',
      update_time: now,
      status: 'normal',
      warehouse_name: '武汉港仓',
      product_name: '设计模式黄油鸡排',
    },
  ],
  shipments: [
    {
      id: 'DESIGN-STOKA-SHIPMENT',
      snapshot_id: 'DESIGN-STOKA-SHIPMENT-SNAPSHOT',
      product_id: 'DESIGN-STOKA-SKU',
      target_warehouse_id: 'DESIGN-STOKA-WAREHOUSE',
      quantity_ton: '240.000',
      schedule_year: 2026,
      schedule_week: 27,
      available_date: '2026-07-05',
      product_name: '设计模式黄油鸡排',
      warehouse_name: '上海港一仓',
      snapshot_date: '2026-06-18',
    },
    {
      id: 'DESIGN-STOKA-SHIPMENT-2',
      snapshot_id: 'DESIGN-STOKA-SHIPMENT-SNAPSHOT',
      product_id: 'DESIGN-STOKA-SKU',
      target_warehouse_id: 'DESIGN-STOKA-WAREHOUSE-2',
      quantity_ton: '60.000',
      schedule_year: 2026,
      schedule_week: 28,
      available_date: '2026-07-12',
      product_name: '设计模式黄油鸡排',
      warehouse_name: '武汉港仓',
      snapshot_date: '2026-06-18',
    },
  ],
  backups: [
    {
      id: 'DESIGN-STOKA-BACKUP',
      file_name: 'design-mode-backup.sqlite',
      file_size_bytes: '1024',
      backup_type: 'manual',
      status: 'completed',
      created_at: now,
      completed_at: now,
      message: 'Design Mode placeholder',
    },
  ],
  logs: [
    {
      id: 'DESIGN-STOKA-LOG',
      username: 'design.stoka',
      display_name: '设计模式调度员',
      action_type: 'design_mode_view',
      object_type: 'fixture',
      object_id: 'DESIGN-STOKA',
      reason: 'Claude Design Mode synthetic data',
      created_at: now,
    },
  ],
}

const coveragePeriod = { key: 'this_week', label: '本周 (06/15-06/21)', start: '2026-06-15', end: '2026-06-21' }
const coverageNextPeriod = { key: 'next_week', label: '下周 (06/22-06/28)', start: '2026-06-22', end: '2026-06-28' }
const coverageOverview = {
  calculationRunId: 'DESIGN-STOKA-CALC',
  planModel: 'iso_week_linear',
  planModelLabel: '周线性',
  periods: [coveragePeriod, coverageNextPeriod],
  rows: [
    {
      rowKey: 'DESIGN-STOKA-WAREHOUSE::DESIGN-STOKA-SKU',
      warehouseId: 'DESIGN-STOKA-WAREHOUSE',
      productId: 'DESIGN-STOKA-SKU',
      labelPrimary: '上海港一仓',
      labelSecondary: '设计模式黄油鸡排',
      cells: {
        this_week: {
          periodKey: coveragePeriod.key,
          periodLabel: coveragePeriod.label,
          periodStart: coveragePeriod.start,
          periodEnd: coveragePeriod.end,
          lens: 'warehouse_product',
          rowKey: 'DESIGN-STOKA-WAREHOUSE::DESIGN-STOKA-SKU',
          warehouseId: 'DESIGN-STOKA-WAREHOUSE',
          productId: 'DESIGN-STOKA-SKU',
          requiredQtyTon: '220.000',
          allocatedQtyTon: '160.000',
          shortageQtyTon: '60.000',
          coveragePercent: '72.7',
          openAlertCount: 1,
          totalAlertCount: 1,
          status: 'risk',
        },
        next_week: {
          periodKey: coverageNextPeriod.key,
          periodLabel: coverageNextPeriod.label,
          periodStart: coverageNextPeriod.start,
          periodEnd: coverageNextPeriod.end,
          lens: 'warehouse_product',
          rowKey: 'DESIGN-STOKA-WAREHOUSE::DESIGN-STOKA-SKU',
          warehouseId: 'DESIGN-STOKA-WAREHOUSE',
          productId: 'DESIGN-STOKA-SKU',
          requiredQtyTon: '140.000',
          allocatedQtyTon: '140.000',
          shortageQtyTon: '0.000',
          coveragePercent: '100.0',
          openAlertCount: 0,
          totalAlertCount: 0,
          status: 'covered',
        },
      },
    },
  ],
}

const shortageWorklist = {
  planModel: 'iso_week_linear',
  planModelLabel: '周线性',
  rows: [
    {
      id: 'DESIGN-STOKA-SHORTAGE',
      demandId: 'DESIGN-STOKA-PLAN',
      customerId: 'DESIGN-STOKA-CUSTOMER',
      warehouseId: 'DESIGN-STOKA-WAREHOUSE',
      productId: 'DESIGN-STOKA-SKU',
      customerName: '黄油鸡排客户',
      warehouseName: '上海港一仓',
      productName: '设计模式黄油鸡排',
      demandDate: '2026-06-20',
      requiredQtyTon: '220.000',
      allocatedQtyTon: '160.000',
      shortageQtyTon: '60.000',
      riskLevel: 'P1',
      reason: '当前库存不足',
      suggestedAction: '优先确认 DESIGN-SHIP-001 入仓时间',
      status: 'open',
      rowKey: 'DESIGN-STOKA-CUSTOMER::DESIGN-STOKA-SKU',
    },
  ],
}

const matrixPeriod = { key: '2026-06-15', label: 'W25 06-15~06-21', start: '2026-06-15', end: '2026-06-21' }
const fullMatrix = {
  progressMonth: '2026-06',
  monthElapsedPct: 86.7,
  from: '2026-06-15',
  to: '2026-06-21',
  grain: 'week',
  planModel: 'iso_week_linear',
  planModelLabel: '周线性',
  planPostingMode: 'iso_week_linear',
  calculationRunId: 'DESIGN-STOKA-CALC',
  asOf: now,
  periods: [matrixPeriod],
  summary: {
    comboCount: 1,
    totalRowCount: 1,
    riskComboCount: 1,
    p0p1ComboCount: 1,
    openAlertCount: 1,
    lowestProjectedBalanceQtyTon: '-60.000',
    earliestStockoutDate: '2026-06-20',
  },
  rows: [
    {
      rowKey: 'DESIGN-STOKA-SKU::DESIGN-STOKA-WAREHOUSE',
      productId: 'DESIGN-STOKA-SKU',
      productCode: 'DS-SKU-001',
      productName: '设计模式黄油鸡排',
      warehouseId: 'DESIGN-STOKA-WAREHOUSE',
      warehouseCode: 'DS-WH-001',
      warehouseName: '上海港一仓',
      currentInventoryQtyTon: '180.000',
      dailyConsumptionQtyTon: '18.000',
      currentRunwayDays: 8.9,
      lowestProjectedBalanceQtyTon: '-60.000',
      earliestRiskDate: '2026-06-20',
      nearestRiskLevel: 'P1',
      hasRisk: true,
      cells: {
        '2026-06-15': {
          periodKey: matrixPeriod.key,
          periodLabel: matrixPeriod.label,
          periodStart: matrixPeriod.start,
          periodEnd: matrixPeriod.end,
          planProgress: { planQtyTon: 256, orderQtyTon: 80, achievementPct: 31.3, status: 'ready' },
          openingBalanceQtyTon: '180.000',
          inboundQtyTon: '0.000',
          inboundEvents: [],
          intraPeriodLowestBalanceQtyTon: '-60.000',
          intraPeriodStockoutDate: '2026-06-20',
          intraPeriodStockoutGapQtyTon: '60.000',
          customerOrderQtyTon: '80.000',
          actualPickupQtyTon: '80.000',
          plannedQtyTon: '160.000',
          bufferedPlannedQtyTon: '176.000',
          uncoveredPlannedQtyTon: '60.000',
          projectedDemandQtyTon: '240.000',
          shortageQtyTon: '60.000',
          openAlertCount: 1,
          alertRiskLevel: 'P1',
          riskLevel: 'P1',
          status: 'missing',
          netChangeQtyTon: '-240.000',
          projectedBalanceQtyTon: '-60.000',
          runwayDays: 0,
        },
      },
    },
  ],
  truncated: false,
  totalRowCount: 1,
}

const detailPayload = {
  context: {
    customerId: null,
    productId: 'DESIGN-STOKA-SKU',
    warehouseId: 'DESIGN-STOKA-WAREHOUSE',
    from: '2026-06-15',
    to: '2026-06-21',
    today: '2026-06-18',
    planModel: 'iso_week_linear',
    planModelLabel: '周线性',
  },
  orders: [
    {
      id: 'DESIGN-STOKA-ORDER',
      customerId: 'DESIGN-STOKA-CUSTOMER',
      customerName: '黄油鸡排客户',
      outboundDate: '2026-06-20',
      qtyTon: '80.000',
      boxQty: 8000,
      status: 'posted',
      source: 'manual',
      remark: '设计模式客户订单',
      createdAt: now,
    },
  ],
  plans: [
    {
      splitId: 'DESIGN-STOKA-SPLIT',
      planId: 'DESIGN-STOKA-PLAN',
      planModel: 'iso_week_linear',
      customerId: 'DESIGN-STOKA-CUSTOMER',
      customerName: '黄油鸡排客户',
      warehouseId: 'DESIGN-STOKA-WAREHOUSE',
      productId: 'DESIGN-STOKA-SKU',
      planStartDate: '2026-06-15',
      planEndDate: '2026-07-12',
      lifecycleStatus: 'in_progress',
      remainingStartDate: '2026-06-18',
      remainingEndDate: '2026-06-21',
      periodStart: '2026-06-15',
      periodEnd: '2026-06-21',
      periodPlannedQtyTon: '160.000',
      periodBufferedQtyTon: '176.000',
      splitQtyTon: '360.000',
      bufferedQtyTon: '396.000',
    },
  ],
  inventories: [
    {
      id: 'DESIGN-STOKA-INVENTORY',
      onHandQtyTon: '180.000',
      balanceDate: '2026-06-18',
      updateSource: 'design-mode',
      updateTime: now,
      status: 'normal',
    },
  ],
  shipments: [
    {
      id: 'DESIGN-STOKA-SHIPMENT',
      shipmentCode: 'DESIGN-SHIP-001',
      inboundDate: '2026-06-28',
      quantityTon: '240.000',
      eta: '2026-06-24',
      expectedWarehouseDate: '2026-06-28',
      expectedAvailableDate: '2026-06-29',
      status: 'planned',
      remark: '设计模式船期',
      updatedAt: now,
    },
  ],
}

const skuTrend = {
  productId: 'DESIGN-STOKA-SKU',
  customerId: null,
  warehouseId: 'DESIGN-STOKA-WAREHOUSE',
  planModel: 'iso_week_linear',
  planModelLabel: '周线性',
  from: '2026-06-15',
  to: '2026-06-28',
  openingInventoryQtyTon: '180.000',
  openingInventoryWarning: null,
  points: [
    {
      date: '2026-06-15',
      openingBalanceQtyTon: '180.000',
      plannedQtyTon: '28.000',
      bufferedPlannedQtyTon: '30.800',
      customerOrderQtyTon: '0.000',
      inboundQtyTon: '0.000',
      inventoryBalanceQtyTon: '152.000',
    },
    {
      date: '2026-06-18',
      openingBalanceQtyTon: '152.000',
      plannedQtyTon: '42.000',
      bufferedPlannedQtyTon: '46.200',
      customerOrderQtyTon: '0.000',
      inboundQtyTon: '0.000',
      inventoryBalanceQtyTon: '110.000',
    },
    {
      date: '2026-06-20',
      openingBalanceQtyTon: '110.000',
      plannedQtyTon: '30.000',
      bufferedPlannedQtyTon: '33.000',
      customerOrderQtyTon: '80.000',
      inboundQtyTon: '0.000',
      inventoryBalanceQtyTon: '-60.000',
    },
    {
      date: '2026-06-24',
      openingBalanceQtyTon: '-60.000',
      plannedQtyTon: '36.000',
      bufferedPlannedQtyTon: '39.600',
      customerOrderQtyTon: '0.000',
      inboundQtyTon: '0.000',
      inventoryBalanceQtyTon: '-96.000',
    },
    {
      date: '2026-06-28',
      openingBalanceQtyTon: '-96.000',
      plannedQtyTon: '24.000',
      bufferedPlannedQtyTon: '26.400',
      customerOrderQtyTon: '0.000',
      inboundQtyTon: '240.000',
      inventoryBalanceQtyTon: '120.000',
    },
  ],
}

const warehouseInventoryOverview: WarehouseInventoryOverview = {
  transitSnapshotAvailable: true,
  today: '2026-06-18',
  horizonEnd: '2026-07-18',
  planModel: 'iso_week_linear',
  planModelLabel: '周线性',
  summary: {
    currentShortageCount: 1,
    futureShortageCount: 1,
    okCount: 0,
    currentShortageQtyTon: '60.000',
    futureShortageQtyTon: '0.000',
    earliestShortageDate: '2026-06-20',
    affectedCustomerCount: 1,
  },
  pools: [],
  rows: [
    {
      warehouseId: 'DESIGN-STOKA-WAREHOUSE',
      warehouseCode: 'DS-WH-001',
      warehouseName: '上海港一仓',
      productId: 'DESIGN-STOKA-SKU',
      productCode: 'DS-SKU-001',
      productName: '设计模式黄油鸡排',
      productFamily: '黄油鸡排',
      currentInventoryQtyTon: '180.000',
      futureInboundQtyTon: '240.000',
      currentShortageQtyTon: '60.000',
      futureShortageQtyTon: '0.000',
      nearestShortageDate: '2026-06-20',
      nearestShortageCustomerId: 'DESIGN-STOKA-CUSTOMER',
      nearestShortageCustomerName: '黄油鸡排客户',
      riskLevel: 'critical',
      forecastKnown: true,
      acceptedCustomers: [{ customerId: 'DESIGN-STOKA-CUSTOMER', customerName: '黄油鸡排客户' }],
      demandCustomers: [
        {
          customerId: 'DESIGN-STOKA-CUSTOMER',
          customerName: '黄油鸡排客户',
          requiredQtyTon: '220.000',
          allocatedQtyTon: '160.000',
          shortageQtyTon: '60.000',
          nearestShortageDate: '2026-06-20',
          acceptedProductIds: ['DESIGN-STOKA-SKU'],
        },
      ],
      suggestedAction: '优先确认 DESIGN-SHIP-001 入仓时间',
    },
  ],
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function requestPath(input: RequestInfo | URL) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  const url = new URL(raw, 'http://127.0.0.1')
  const pathname = [
    [TRADA_API_BASE_PATHS.stoka, '/api'],
    [TRADA_API_BASE_PATHS.passauth, '/passauth/api'],
    ['/stoka/api', '/api'],
  ].reduce((currentPathname, [prefix, target]) => replaceApiPrefix(currentPathname, prefix, target), url.pathname)

  return `${pathname}${url.search}`
}

function replaceApiPrefix(pathname: string, prefix: string, target: string) {
  if (pathname === prefix) {
    return target
  }

  return pathname.startsWith(`${prefix}/`) ? `${target}${pathname.slice(prefix.length)}` : pathname
}

function retiredSourceEndpointResponse(pathname: string, method: string) {
  const matches = (root: string) => pathname === root || pathname.startsWith(`${root}/`)
  const isRead = method === 'GET'
  if (matches('/api/inventory-import-templates') || matches('/api/inventory-transit/import')
    || (matches('/api/inventories') && !(isRead && pathname === '/api/inventories'))
    || (matches('/api/shipments') && !(isRead && ['/api/shipments', '/api/shipments/snapshots'].includes(pathname)))) {
    return jsonResponse({ code: 'FEISHU_SOURCE_ONLY', message: '库存与在途仅从飞书表格同步，请在飞书修改后重新同步' }, 410)
  }
  if (matches('/api/customer-plan-split-templates')) {
    return jsonResponse({ message: '客户计划分摊模板及 Excel 导入已退役；请在飞书多维表格中维护每条计划的港口大仓' }, 410)
  }
  for (const [root, label] of [['/api/customer-plans', '客户计划'], ['/api/customer-orders', '客户订单']]) {
    if (matches(root) && !(isRead && pathname === root)) {
      return jsonResponse({ message: `${label}仅以当前飞书多维表格为准；手工新增、编辑、批量编辑和旧导入接口均已退役` }, 410)
    }
  }
  return null
}

function rowPayload(pathname: string) {
  const rowsByPath: Record<string, unknown[]> = {
    '/api/products': designAppData.products,
    '/api/customers': designAppData.customers,
    '/api/warehouses': designAppData.warehouses,
    '/api/product-customer-bindings': designAppData.bindings,
    '/api/parameters': designAppData.parameters,
    '/api/customer-plans': designAppData.customerPlans,
    '/api/plan-amplifications': designAppData.customerPlans,
    '/api/customer-orders': designAppData.actualPickups,
    '/api/inventories': designAppData.inventories,
    '/api/shipments': designAppData.shipments,
    '/api/shipments/snapshots': [{
      id: 'DESIGN-STOKA-SHIPMENT-SNAPSHOT', snapshot_date: '2026-06-18', schedule_year: 2026,
      template_id: 'DESIGN-TEMPLATE', template_name: '设计模式周度模板', is_current: true,
      confirmed_by: 'DESIGN-STOKA-USER', confirmed_at: now, line_count: 2, total_quantity_ton: '300.000',
    }],
    '/api/backups': designAppData.backups,
    '/api/operation-logs': designAppData.logs,
  }

  return rowsByPath[pathname]
}

function designCalculation() {
  return { calculation: { calculationRunId: 'DESIGN-STOKA-CALC' } }
}

export function isStokaDesignModeEnabled(env: DesignModeEnv) {
  return env.DEV === true && env.VITE_DESIGN_MODE === 'true'
}

export function createStokaDesignModeFetch(): typeof fetch {
  return async (input, init) => {
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    const path = requestPath(input)
    const pathname = new URL(path, 'http://127.0.0.1').pathname.replace(/\/+$/, '')
    const retiredResponse = retiredSourceEndpointResponse(pathname, method)
    if (retiredResponse) return retiredResponse
    const rows = rowPayload(pathname)

    if (pathname === '/api/me') {
      return jsonResponse({ user: designUser })
    }

    if (pathname === '/api/auth/logout' || pathname === '/passauth/api/auth/logout') {
      return jsonResponse({ ok: true })
    }

    if (rows && method === 'GET') {
      return jsonResponse({ rows })
    }

    if (pathname === '/api/plan-amplifications/publication' && method === 'GET') {
      return jsonResponse({ version: 0, publication: null })
    }

    if (pathname.startsWith('/api/plan-amplifications') && method !== 'GET') {
      return jsonResponse({ message: '设计模式只展示静态计划。请使用本地共享计划演示服务验收保存与跨账号读取。' }, 409)
    }

    if (pathname === '/api/coverage/overview') {
      return jsonResponse(coverageOverview)
    }

    if (pathname === '/api/shortage-worklist') {
      return jsonResponse(shortageWorklist)
    }

    if (pathname === '/api/coverage/drill' || pathname === '/api/coverage/period-detail') {
      return jsonResponse({
        lens: 'warehouse_product',
        period: coveragePeriod,
        context: {
          customerId: null,
          customerName: null,
          warehouseId: 'DESIGN-STOKA-WAREHOUSE',
          warehouseName: '上海港一仓',
          productId: 'DESIGN-STOKA-SKU',
          productName: '设计模式黄油鸡排',
        },
        demands: [{
          demand_date: '2026-06-20',
          customer_name: '黄油鸡排客户',
          product_name: '设计模式黄油鸡排',
          warehouse_name: '上海港一仓',
          quantity_ton: '220.000',
        }],
        allocations: [{
          warehouse_name: '上海港一仓',
          available_date: '2026-06-18',
          allocated_qty_ton: '160.000',
          source_type: 'inventory',
        }],
        shortages: [{
          demand_date: '2026-06-20',
          customer_name: '黄油鸡排客户',
          product_name: '设计模式黄油鸡排',
          warehouse_name: '上海港一仓',
          shortage_qty_ton: '60.000',
          reason: '当前库存不足',
        }],
        replenishmentRequirements: [{
          warehouse_name: '上海港一仓',
          customer_name: '黄油鸡排客户',
          product_name: '设计模式黄油鸡排',
          period_start: '2026-06-15',
          period_end: '2026-06-21',
          required_qty_ton: '220.000',
          shortage_qty_ton: '60.000',
        }],
        alerts: [{
          alert_type: 'shortage',
          affected_date: '2026-06-20',
          customer_name: '黄油鸡排客户',
          product_name: '设计模式黄油鸡排',
          warehouse_name: '上海港一仓',
          affected_qty_ton: '60.000',
          reason: '当前库存不足',
        }],
      })
    }

    if (pathname === '/api/inspection/full-matrix') {
      return jsonResponse(fullMatrix)
    }

    if (pathname === '/api/inspection/full-matrix-detail') {
      return jsonResponse(detailPayload)
    }

    if (pathname === '/api/warehouse-inventory/overview') {
      return jsonResponse(warehouseInventoryOverview)
    }

    if (pathname === '/api/inspection/sku-trend') {
      return jsonResponse(skuTrend)
    }

    if (pathname === '/api/user-preferences/default-plan-model') {
      return jsonResponse({
        defaultPlanModel: 'iso_week_linear',
        defaultManagedCustomerIds: ['DESIGN-STOKA-CUSTOMER'],
        defaultManagedCustomers: [{ customerId: 'DESIGN-STOKA-CUSTOMER', customerName: '黄油鸡排客户' }],
      })
    }

    if (pathname === '/api/feishu-bitable/status' && method === 'GET') {
      return jsonResponse({
        ...fallbackUnconfiguredStatus(),
        mode: 'mock',
        credentialsConfigured: true,
        notes: ['当前为本地设计模式 Mock，不是真实飞书接入。界面不得显示为已接入。'],
      })
    }

    if (pathname === '/api/feishu-bitable/settings' && method === 'PUT') {
      return jsonResponse({
        ...fallbackUnconfiguredStatus(),
        mode: 'mock',
        credentialsConfigured: true,
        notes: ['当前为本地设计模式 Mock，不是真实飞书接入。界面不得显示为已接入。'],
      })
    }

    if (pathname === '/api/feishu-bitable/probe' && method === 'POST') {
      const unconfigured = fallbackUnconfiguredStatus()
      return jsonResponse({
        ...unconfigured,
        mode: 'mock',
        capabilityStatus: 'pending_verification',
        credentialsConfigured: true,
        tables: {
          plans: {
            ...unconfigured.tables.plans,
            configured: true,
            tableId: 'tblDesignPlans',
            tableName: '设计模式计划表',
            capabilityStatus: 'pending_verification',
          },
          orders: {
            ...unconfigured.tables.orders,
            configured: true,
            tableId: 'tblDesignOrders',
            tableName: '设计模式订单表',
            capabilityStatus: 'pending_verification',
          },
        },
        discoveredTables: [
          {
            tableId: 'tblDesignPlans',
            tableName: '设计模式计划表',
            fieldNames: PLAN_MAPPING_FIELDS.map((field) => field.title),
          },
          {
            tableId: 'tblDesignOrders',
            tableName: '设计模式订单表',
            fieldNames: ORDER_MAPPING_FIELDS.map((field) => field.title),
          },
        ],
        lastProbeAt: now,
        lastProbeStatus: 'pending_verification',
        notes: ['当前为本地设计模式 Mock，不是真实飞书接入。界面不得显示为已接入。'],
      })
    }

    if (pathname === '/api/feishu-bitable/login-sync' && method === 'POST') {
      // Design mode never reads or writes a real connector.  Keep its entry
      // refresh visibly skipped instead of claiming a live synchronization.
      return jsonResponse({ performed: false, outcome: 'skipped' })
    }

    if (pathname === '/api/feishu-bitable/sync' && method === 'POST') {
      return jsonResponse({
        status: {
          ...fallbackUnconfiguredStatus(),
          mode: 'mock',
          capabilityStatus: 'pending_verification',
          credentialsConfigured: true,
          notes: ['当前为本地设计模式 Mock，不是真实飞书接入。界面不得显示为已接入。'],
        },
        summary: {
          plansRead: 0,
          plansUpserted: 0,
          plansRemoved: 0,
          ordersRead: 0,
          ordersUpserted: 0,
          ordersRemoved: 0,
          mappingIssues: [],
        },
      })
    }

    if (method !== 'GET') {
      return jsonResponse({ ok: true, ...designCalculation() })
    }

    return jsonResponse({ message: `Design Mode fixture missing: ${pathname}` }, 404)
  }
}

export function setupStokaDesignMode(env: DesignModeEnv = import.meta.env) {
  if (!isStokaDesignModeEnabled(env) || typeof window === 'undefined') {
    return
  }

  globalThis.fetch = createStokaDesignModeFetch()
}
