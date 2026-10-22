import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { emptyData } from '../../src/types'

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

export const redesignStyles = readFileSync(resolve(__dirname, '../../src/styles/trada-redesign.css'), 'utf8')
export const appStyles = readCssWithImports(resolve(__dirname, '../../src/App.css'))

export function lastCssRule(selector: string) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const matches = [...redesignStyles.matchAll(new RegExp(`${escapedSelector} \\{[^}]+\\}`, 'g'))]
  return matches.at(-1)?.[0] ?? ''
}

export function firstCssRule(selector: string) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return redesignStyles.match(new RegExp(`${escapedSelector} \\{[^}]+\\}`, 'g'))?.[0] ?? ''
}

export function appCssRules(selector: string) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return [...appStyles.matchAll(new RegExp(`${escapedSelector} \\{[^}]+\\}`, 'g'))].map((match) => match[0])
}

export function appCssRuleContaining(selector: string, declaration: string) {
  return appCssRules(selector).find((rule) => rule.includes(declaration)) ?? ''
}

export function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

export function createFullMatrixFixtures() {
  const data = {
    ...emptyData,
    customers: [{ id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀' }],
    products: [{
      id: 'SKU-001',
      product_code: 'SKU-001',
      product_name: '起酥油',
      product_family: '起酥油',
      specification: '16kg',
      box_weight_kg: '16.000',
      box_conversion_rate: '62.500',
      shelf_life_days: null,
      min_production_qty: null,
      status: 'active',
    }],
    warehouses: [{
      id: 'WH-001',
      warehouse_code: 'WH-001',
      warehouse_name: '南沙仓',
      port_name: '南沙',
      region: '华南',
      warehouse_type: '星双耀港口大仓',
      status: 'active',
    }],
    bindings: [{ id: 'BIND-001', product_id: 'SKU-001', customer_id: 'CUST-001' }],
  }

  const matrixResponse = {
    from: '2026-06-01',
    to: '2026-06-07',
    grain: 'week',
    planPostingMode: 'linear',
    calculationRunId: null,
    asOf: null,
    periods: [{ key: '2026-06-01', label: 'W23 06-01~06-07', start: '2026-06-01', end: '2026-06-07' }],
    summary: {
      comboCount: 1,
      totalRowCount: 1,
      riskComboCount: 1,
      p0p1ComboCount: 1,
      openAlertCount: 0,
      lowestProjectedBalanceQtyTon: '-100.000',
      earliestStockoutDate: '2026-06-01',
    },
    rows: [{
      rowKey: 'SKU-001::WH-001',
      productId: 'SKU-001',
      productCode: 'SKU-001',
      productName: '起酥油',
      warehouseId: 'WH-001',
      warehouseCode: 'WH-001',
      warehouseName: '南沙仓',
      currentInventoryQtyTon: '200.000',
      dailyConsumptionQtyTon: '30.000',
      currentRunwayDays: 6.7,
      lowestProjectedBalanceQtyTon: '-100.000',
      earliestRiskDate: '2026-06-01',
      nearestRiskLevel: 'P1',
      hasRisk: true,
      cells: {
        '2026-06-01': {
          periodKey: '2026-06-01',
          periodLabel: 'W23 06-01~06-07',
          periodStart: '2026-06-01',
          periodEnd: '2026-06-07',
          openingBalanceQtyTon: '200.000',
          inboundQtyTon: '0.000',
          customerOrderQtyTon: '80.000',
          actualPickupQtyTon: '80.000',
          plannedQtyTon: '300.000',
          bufferedPlannedQtyTon: '360.000',
          uncoveredPlannedQtyTon: '220.000',
          projectedDemandQtyTon: '300.000',
          shortageQtyTon: '40.000',
          openAlertCount: 0,
          alertRiskLevel: null,
          riskLevel: 'P1',
          status: 'missing',
          netChangeQtyTon: '-300.000',
          projectedBalanceQtyTon: '-100.000',
          runwayDays: -3.3,
        },
      },
    }],
    truncated: false,
    totalRowCount: 1,
  }

  const detailResponse = {
    context: {
      customerId: null,
      productId: 'SKU-001',
      warehouseId: 'WH-001',
      from: '2026-06-01',
      to: '2026-06-07',
      today: '2026-06-01',
    },
    orders: [{
      id: 'PICK-FULL-MATRIX-DETAIL',
      customerId: 'CUST-001',
      customerName: '塔斯汀',
      outboundDate: '2026-06-02',
      qtyTon: '50.000',
      boxQty: 50,
      status: 'posted',
      source: 'manual',
      remark: '门店补货',
      createdAt: '2026-06-01T08:00:00.000Z',
    }],
    plans: [{
      splitId: 'SPLIT-FULL-MATRIX-DETAIL',
      planId: 'PLAN-FULL-MATRIX-DETAIL',
      customerId: 'CUST-001',
      customerName: '塔斯汀',
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      planStartDate: '2026-06-01',
      planEndDate: '2026-06-30',
      lifecycleStatus: 'in_progress',
      remainingStartDate: '2026-06-03',
      remainingEndDate: '2026-06-30',
      periodStart: '2026-06-03',
      periodEnd: '2026-06-07',
      periodPlannedQtyTon: '50.000',
      periodBufferedQtyTon: '50.000',
      splitQtyTon: '300.000',
      bufferedQtyTon: '300.000',
    }],
    inventories: [{
      id: 'INV-FULL-MATRIX-DETAIL',
      onHandQtyTon: '200.000',
      balanceDate: '2026-06-01',
      updateSource: 'manual',
      updateTime: '2026-06-01T08:00:00.000Z',
      status: 'normal',
    }],
    shipments: [{
      id: 'SHIP-FULL-MATRIX-DETAIL',
      shipmentCode: 'SHIP-DETAIL-001',
      inboundDate: '2026-06-05',
      quantityTon: '80.000',
      eta: '2026-06-03',
      expectedWarehouseDate: '2026-06-05',
      expectedAvailableDate: '2026-06-05',
      status: 'planned',
      remark: '已订舱',
      updatedAt: '2026-06-01T08:00:00.000Z',
    }],
  }
  return { data, matrixResponse, detailResponse }
}
