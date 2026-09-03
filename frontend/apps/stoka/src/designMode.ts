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
      key: 'arrival_delay_days',
      value_json: 0,
      label: '可能延迟到港天数',
      category: 'time',
      updated_at: now,
    },
    {
      key: 'customs_inspection_days',
      value_json: 0,
      label: '海关抽检查验天数',
      category: 'time',
      updated_at: now,
    },
    {
      key: 'customs_days',
      value_json: 2,
      label: '清关时间天数',
      category: 'time',
      updated_at: now,
    },
    {
      key: 'ciq_days',
      value_json: 1,
      label: 'CIQ 发证过程天数',
      category: 'time',
      updated_at: now,
    },
    {
      key: 'port_to_warehouse_days',
      value_json: 1,
      label: '港口运输入仓天数',
      category: 'time',
      updated_at: now,
    },
    {
      key: 'design-mode-horizon',
      value_json: { weeks: 6 },
      label: '设计模式观察周期',
      category: 'design',
      updated_at: now,
    },
  ],
  planSplitTemplates: [
    {
      id: 'DESIGN-STOKA-TEMPLATE',
      customerId: 'DESIGN-STOKA-CUSTOMER',
      templateName: '设计模式默认拆仓',
      seasonLabel: '常规',
      status: 'active',
      createdBy: 'design.stoka',
      createdAt: now,
      updatedAt: now,
      lines: [
        {
          id: 'DESIGN-STOKA-TEMPLATE-LINE',
          templateId: 'DESIGN-STOKA-TEMPLATE',
          customerId: 'DESIGN-STOKA-CUSTOMER',
          warehouseId: 'DESIGN-STOKA-WAREHOUSE',
          warehouseName: '上海港一仓',
          splitRatioPct: '100.000',
        },
      ],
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
      planningBufferPct: '120.00',
      totalBufferedQtyTon: '396.000',
      totalBufferExtraQtyTon: '36.000',
      source: 'manual',
      status: 'active',
      lifecycleStatus: 'in_progress',
      orderHorizon: 'current',
      orderedQtyTon: '80.000',
      orderFillRatePct: 22.2,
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
          bufferedQtyTon: '396.000',
          bufferedBoxQty: 39600,
          bufferExtraQtyTon: '36.000',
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
      available_qty_ton: '160.000',
      allocated_qty_ton: '20.000',
      frozen_qty_ton: '0.000',
      safety_stock_qty_ton: '40.000',
      daily_consumption_ton: '18.000',
      runway_days: '8.9',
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
      available_qty_ton: '60.000',
      allocated_qty_ton: '10.000',
      frozen_qty_ton: '0.000',
      safety_stock_qty_ton: '20.000',
      daily_consumption_ton: '8.000',
      runway_days: '7.5',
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
      reason: '当前可用库存不足',
      suggestedAction: '优先确认 DESIGN-SHIP-001 入仓时间',
      status: 'open',
      rowKey: 'DESIGN-STOKA-CUSTOMER::DESIGN-STOKA-SKU',
    },
  ],
}

const matrixPeriod = { key: '2026-06-15', label: 'W25 06-15~06-21', start: '2026-06-15', end: '2026-06-21' }
const fullMatrix = {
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
      orderHorizon: 'current',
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
      availableQtyTon: '160.000',
      allocatedQtyTon: '20.000',
      frozenQtyTon: '0.000',
      safetyStockQtyTon: '40.000',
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
      currentOnHandQtyTon: '180.000',
      currentAvailableQtyTon: '160.000',
      currentAllocatedQtyTon: '20.000',
      frozenQtyTon: '0.000',
      safetyStockQtyTon: '40.000',
      futureInboundQtyTon: '240.000',
      currentShortageQtyTon: '60.000',
      futureShortageQtyTon: '0.000',
      nearestShortageDate: '2026-06-20',
      nearestShortageCustomerId: 'DESIGN-STOKA-CUSTOMER',
      nearestShortageCustomerName: '黄油鸡排客户',
      riskLevel: 'critical',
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

function blobResponse() {
  return new Response(new TextEncoder().encode('design-mode-xlsx'), {
    status: 200,
    headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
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

function rowPayload(pathname: string) {
  const rowsByPath: Record<string, unknown[]> = {
    '/api/products': designAppData.products,
    '/api/customers': designAppData.customers,
    '/api/warehouses': designAppData.warehouses,
    '/api/product-customer-bindings': designAppData.bindings,
    '/api/parameters': designAppData.parameters,
    '/api/customer-plan-split-templates': designAppData.planSplitTemplates,
    '/api/customer-plans': designAppData.customerPlans,
    '/api/customer-orders': designAppData.actualPickups,
    '/api/inventories': designAppData.inventories,
    '/api/shipments': designAppData.shipments,
    '/api/shipments/snapshots': [{
      id: 'DESIGN-STOKA-SHIPMENT-SNAPSHOT', snapshot_date: '2026-06-18', schedule_year: 2026,
      template_id: 'DESIGN-TEMPLATE', template_name: '设计模式周度模板', is_current: true,
      confirmed_by: 'DESIGN-STOKA-USER', confirmed_at: now, line_count: 2, total_quantity_ton: '300.000',
    }],
    '/api/shipments/import/templates': [{ id: 'DESIGN-TEMPLATE', name: '设计模式周度模板', isDefault: true }],
    '/api/inventory-transit/import/templates': [{ id: 'DESIGN-INV-TPL', name: '设计模式货代模板', isDefault: true }],
    '/api/backups': designAppData.backups,
    '/api/operation-logs': designAppData.logs,
  }

  return rowsByPath[pathname]
}

function designCalculation() {
  return { calculation: { calculationRunId: 'DESIGN-STOKA-CALC' } }
}

const designInventoryTransitImportPreview = {
  summary: {
    totalRows: 2,
    updateRows: 1,
    arrivalRows: 1,
    zeroRows: 0,
    zeroCells: 0,
    errorRows: 0,
    replacedRows: 2,
    totalInventoryTon: '1000.000',
    totalTransitTon: '8.000',
  },
  errors: [],
  confirmationToken: 'DESIGN-INV-TRANSIT-TOKEN',
}

const designPlanSplitTemplateImportPreview = {
  summary: { totalRows: 2, templateRows: 2, templateCount: 1, overwriteTemplates: 0, errorRows: 0 },
  errors: [],
  confirmationToken: 'DESIGN-PLAN-TEMPLATE-TOKEN',
}

const designCustomerOrderImportPreview = {
  summary: { totalRows: 1, importRows: 1, overwriteRows: 0, skippedRows: 0, errorRows: 0 },
  errors: [],
  confirmationToken: 'DESIGN-ORDER-IMPORT-TOKEN',
}

const designShipmentImportPreview = {
  summary: { totalRows: 560, importRows: 0, createRows: 0, updateRows: 0, skippedRows: 560, errorRows: 4 },
  blockingRows: 4,
  warningCount: 869,
  errors: [
    { sourceRow: 285, message: 'PRODUCT「WEI YI WHITE (SMP 41-43) BK」尚未映射到 Stoka 产品，也未标记为不导入' },
    { sourceRow: 285, message: 'Port of Discharge「CHONGQING」尚未映射到 Stoka 仓库，也未标记为不导入' },
    { sourceRow: 303, message: 'PRODUCT「WEI YI PURPLE (41-43)」尚未映射到 Stoka 产品，也未标记为不导入' },
    { sourceRow: 303, message: 'Port of Discharge「CHONGQING」尚未映射到 Stoka 仓库，也未标记为不导入' },
  ],
  warnings: Array.from({ length: 10 }, (_, index) => ({
    sourceRow: 378 + index,
    message: 'Quantity (MT) 与 Directory (2) 回算结果不一致，已保留表中数值，请核对源表',
  })),
  source: {
    kind: 'xsy',
    sheetName: 'XSY 2026',
    mappingRevision: 1,
    businessDate: '2026-07-24',
    formula: { recalculatedRows: 560, validRows: 560, missingRows: 0 },
    scope: { todayOrFutureRows: 146, historicalRows: 386, invalidEtaRows: 28, blockingRows: 4 },
    productMappings: [],
    portMappings: [],
  },
  rows: [
    {
      sourceRow: 50,
      bookingNo: 'GOSUSUB8102813',
      productName: 'WEI YU GREEN (人造奶油) WHITE MARGARINE SMP 38-42',
      eta: '2026-02-14',
      disposition: 'out_of_scope',
      reason: 'historical_eta',
      issueCodes: [],
    },
    {
      sourceRow: 51,
      bookingNo: 'ID01013389',
      productName: 'WEI YU BLUE (51-53)',
      eta: '2026-02-13',
      disposition: 'out_of_scope',
      reason: 'historical_eta',
      issueCodes: [],
    },
  ],
}

const designShipmentImportMappings = {
  mappingRevision: 3,
  mappings: [
    {
      kind: 'product',
      sourceValue: 'WEI YU GREEN',
      resolution: 'mapped',
      targetId: 'DESIGN-STOKA-SKU',
      targetLabel: '设计模式黄油鸡排',
      updatedAt: '2026-07-23T08:30:00Z',
    },
    {
      kind: 'port',
      sourceValue: 'CHONGQING',
      resolution: 'stale',
      targetId: null,
      targetLabel: null,
      updatedAt: '2026-07-20T08:30:00Z',
    },
  ],
}

export function isStokaDesignModeEnabled(env: DesignModeEnv) {
  return env.DEV === true && env.VITE_DESIGN_MODE === 'true'
}

export function createStokaDesignModeFetch(): typeof fetch {
  return async (input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase()
    const path = requestPath(input)
    const { pathname } = new URL(path, 'http://127.0.0.1')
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
          reason: '当前可用库存不足',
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
          reason: '当前可用库存不足',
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

    if (pathname.endsWith('/template')) {
      return blobResponse()
    }

    if (pathname === '/api/shipments/import/mappings' && method === 'GET') {
      return jsonResponse(designShipmentImportMappings)
    }

    if (pathname === '/api/shipments/import/preview' && method === 'POST') {
      return jsonResponse(designShipmentImportPreview)
    }

    if (pathname === '/api/inventory-transit/import/preview' && method === 'POST') {
      return jsonResponse(designInventoryTransitImportPreview)
    }

    if (pathname === '/api/customer-plan-split-templates/import/preview' && method === 'POST') {
      return jsonResponse(designPlanSplitTemplateImportPreview)
    }

    if (pathname === '/api/customer-orders/import/preview' && method === 'POST') {
      return jsonResponse(designCustomerOrderImportPreview)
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
