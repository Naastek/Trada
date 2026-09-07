import type { Request, Response } from 'express'
import ExcelJS from 'exceljs'
import { z } from 'zod'
import { badRequest } from '../../shared/errors.js'
import { supplyDemandOffset, type SupplyDemandSession } from './supplyDemandSession.js'
import { supplyDemandDisplayLabel, supplyDemandFields, supplyDemandItems } from './supplyDemandQuery.js'
import type { SupplyDemandField, SupplyDemandItem, TableScalar, TableValue } from './supplyDemandTypes.js'

const exportSchema = z.object({
  queryId: z.string(), format: z.enum(['xlsx', 'csv']), scope: z.enum(['all', 'page']).default('all'),
  fields: z.array(z.string().max(150)).min(1).max(6000).optional(), cursor: z.string().max(256).optional(),
}).strict()

/** Text only: never convert genuine negative numeric values into strings. */
export function supplyDemandSafeText(value: string): string {
  let offset = 0
  while (offset < value.length && (value.charCodeAt(offset) <= 32 || /\s/.test(value[offset]))) offset++
  return /^[=+\-@]/.test(value.slice(offset)) ? `'${value}` : value
}

function printable(column: SupplyDemandField, value: TableValue | undefined): TableScalar {
  if (value === null || value === undefined) return null
  if (Array.isArray(value)) return supplyDemandSafeText(value.map((entry) => supplyDemandDisplayLabel(column.key, entry)).join('、'))
  if (typeof value === 'number') return value
  if (typeof value === 'boolean') return value ? '是' : '否'
  return supplyDemandSafeText(column.kind === 'enum' ? supplyDemandDisplayLabel(column.key, value) : value)
}

function csvCell(value: TableScalar): string {
  if (value === null) return ''
  return `"${String(value).replaceAll('"', '""')}"`
}

type Selection = { fields: SupplyDemandField[]; items: SupplyDemandItem[] }
export function selectSupplyDemandExport(session: SupplyDemandSession, raw: unknown): Selection & { format: 'xlsx' | 'csv'; scope: 'all' | 'page' } {
  const parsed = exportSchema.safeParse(raw)
  if (!parsed.success) badRequest('导出设置不正确')
  const options = parsed.data
  const selected = new Set(options.fields ?? session.fields.map((column) => column.key))
  if ([...selected].some((key) => !session.fields.some((column) => column.key === key))) badRequest('导出列已失效，请刷新表格')
  const offset = options.scope === 'page' ? supplyDemandOffset(session, options.cursor) : 0
  let items = options.scope === 'page' ? session.items.slice(offset, offset + session.query.pageSize) : session.items
  let fields = session.fields.filter((column) => selected.has(column.key))
  if (options.format === 'csv' && session.query.layout === 'wide') {
    const rowsByKey = new Map(session.dataset.rows.map((row) => [row.rowKey, row]))
    const dataset = { ...session.dataset, rows: items.map((item) => rowsByKey.get(item.rowKey)!) }
    const allFields = supplyDemandFields(dataset, 'long')
    const metrics = new Set(session.fields.filter((column) => column.periodKey && selected.has(column.key)).map((column) => `cell:${column.key.slice(column.key.lastIndexOf(':') + 1)}`))
    const selectedPeriods = new Set(session.fields.filter((column) => column.periodKey && selected.has(column.key)).map((column) => column.periodKey))
    fields = allFields.filter((column) => selected.has(column.key) || metrics.has(column.key) || ['periodLabel', 'periodStart', 'periodEnd'].includes(column.key))
    items = supplyDemandItems(dataset, { ...session.query, layout: 'long', filter: null, periodFilter: null, sort: [], groupBy: [] }, allFields)
      .filter((item) => !selectedPeriods.size || selectedPeriods.has(item.periodKey ?? undefined))
  }
  return { fields, items, format: options.format, scope: options.scope }
}

function contextRows(session: SupplyDemandSession, count: number): Array<[string, string | number]> {
  return [
    ['说明', '当前授权范围与筛选结果；数量统计不代表不同产品可相互替代。'],
    ['业务基准日', session.dataset.businessDate], ['数据读取时间', session.dataset.readAt],
    ['观察开始', session.query.from], ['观察结束', session.query.to],
    ['计划口径', session.dataset.planModel === 'daily_linear' ? '日线性' : '周线性'],
    ['预警计算时间', session.dataset.calculatedAt ?? '未计算'],
    ['预警时效', ({ current: '当前', stale: '已过期', missing: '未计算' })[session.dataset.calculationFreshness.status]],
    ['匹配组合数', session.summary.comboCount], ['匹配记录数', session.items.length], ['导出记录数', count],
    ['实盘库存', '实盘可用库存=账面在库-已分配-冻结；有效日表示该日结束盘点的库存，不是读取时点的实盘。'],
    ['库存推演', '有效日及之前不再扣加需求与入仓；从次日起逐日加船期可入仓、减订单及未接管计划，先推演至预测起算点；不改写原实盘。'],
    ['预测余量', '期初+预计入仓-订单需求-未接管计划；不同日期的余量不可相加。'],
    ['日终基线例外', '包含日终盘点基线的周期：盘点当日期初未知，以日终实盘作为次日起点；盘点日及之前的需求和入仓不重复计入。'],
    ['实盘可撑天数', '（实盘账面在库-冻结）/回看日均消耗；分配量估算不代表实际销量；回看无消耗不排除未来断货。'],
    ['推演可用量可撑天数', '推演期初可用量/回看日均消耗；与基于实盘账面量的可撑天数分开显示。'],
    ['缺失值', '空白表示缺失或不可估；数字0是已知的零值。'],
    ['日期待确认预警', '单独计入行级预警，不分摊到日期段。'],
    ['筛选配置', JSON.stringify(session.query.filter)], ['日期筛选配置', JSON.stringify(session.query.periodFilter)],
    ['排序配置', JSON.stringify(session.query.sort)], ['分组配置', JSON.stringify(session.query.groupBy)],
  ]
}

export async function sendSupplyDemandExport(request: Request, response: Response, session: SupplyDemandSession): Promise<void> {
  const selected = selectSupplyDemandExport(session, request.body)
  const filename = `supply-demand-${session.dataset.businessDate}.${selected.format}`
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
  response.setHeader('X-Export-Record-Count', String(selected.items.length))
  let aborted = false
  let abortWorkbook: (() => void) | undefined
  const onClose = () => { if (!response.writableFinished) { aborted = true; abortWorkbook?.() } }
  response.on('close', onClose)
  const yieldTurn = () => new Promise<void>((resolve) => setImmediate(resolve))
  const write = async (value: string) => {
    if (aborted || response.destroyed) return
    if (!response.write(value)) await new Promise<void>((resolve) => {
      const finish = () => { response.off('drain', finish); response.off('close', finish); resolve() }
      response.once('drain', finish); response.once('close', finish)
    })
  }
  try {
    if (selected.format === 'csv') {
      response.setHeader('Content-Type', 'text/csv; charset=utf-8')
      const metadataHeaders = ['业务基准日', '数据读取时间', '观察开始', '观察结束', '计划口径', '导出记录总数']
      await write('\uFEFF' + [...selected.fields.map((column) => column.label + (column.unit ? `（${column.unit}）` : '')), ...metadataHeaders].map(csvCell).join(',') + '\r\n')
      for (let index = 0; index < selected.items.length; index++) {
        if (aborted) return
        const item = selected.items[index]
        const values: TableScalar[] = selected.fields.map((column) => printable(column, item.values[column.key]))
        values.push(session.dataset.businessDate, session.dataset.readAt, session.query.from, session.query.to,
          session.dataset.planModel === 'daily_linear' ? '日线性' : '周线性', selected.items.length)
        await write(values.map(csvCell).join(',') + '\r\n')
        if (index % 250 === 0) await yieldTurn()
      }
      if (!aborted) response.end()
      return
    }
    response.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: response, useStyles: true, useSharedStrings: false })
    // ExcelJS exposes its archiver at runtime but omits it from the writer type.
    // Stop queued zip work as well as our row loop when a download is cancelled.
    const archive = (workbook as unknown as { zip: { abort: () => void } }).zip
    abortWorkbook = () => archive.abort()
    const metadata = workbook.addWorksheet('口径说明')
    metadata.columns = [{ width: 22 }, { width: 100 }]
    for (const pair of contextRows(session, selected.items.length)) metadata.addRow(pair).commit()
    metadata.commit()
    let sheetIndex = 0, count = 0
    const newSheet = () => {
      const sheet = workbook.addWorksheet(`供需明细${++sheetIndex}`, { views: [{ state: 'frozen', ySplit: 1, xSplit: Math.min(2, selected.fields.length) }] })
      sheet.columns = selected.fields.map((column) => ({ header: `${column.periodKey ? column.group + ' · ' : ''}${column.label}${column.unit ? `（${column.unit}）` : ''}`, width: column.kind === 'number' ? 18 : 24 }))
      sheet.getRow(1).font = { bold: true }; sheet.getRow(1).commit()
      count = 0
      return sheet
    }
    let sheet = newSheet()
    for (const item of selected.items) {
      if (aborted) return
      if (count >= 1_000_000) { sheet.commit(); sheet = newSheet() }
      sheet.addRow(selected.fields.map((column) => printable(column, item.values[column.key]))).commit()
      if (++count % 250 === 0) await yieldTurn()
    }
    sheet.commit()
    const rowKeys = new Set(selected.items.map((item) => item.rowKey))
    const matchedPeriods = new Map<string, Set<string>>()
    for (const item of selected.items) {
      if (!item.periodKey) continue
      if (!matchedPeriods.has(item.rowKey)) matchedPeriods.set(item.rowKey, new Set())
      matchedPeriods.get(item.rowKey)!.add(item.periodKey)
    }
    const rowsByKey = new Map(session.dataset.rows.map((row) => [row.rowKey, row]))
    const warnings = workbook.addWorksheet('预警明细')
    warnings.addRow(['仓库', '产品', '客户', '预警类型', '严重程度', '处理状态', '影响日期', '影响数量（吨）', '原因', '建议动作', '负责人']).commit()
    let warningCount = 0
    for (const alert of session.dataset.alerts) {
      if (aborted) return
      if (!rowKeys.has(alert.rowKey)) continue
      const periods = matchedPeriods.get(alert.rowKey)
      if (periods && alert.affectedDate && !session.dataset.periods.some((period) => periods.has(period.key) && alert.affectedDate! >= period.start && alert.affectedDate! <= period.end)) continue
      const row = rowsByKey.get(alert.rowKey)!
      warnings.addRow([row.warehouseName, row.productName, alert.customerName, supplyDemandDisplayLabel('alertTypes', alert.type), alert.riskLevel,
        supplyDemandDisplayLabel('alertStatuses', alert.status), alert.affectedDate, alert.qtyTon, alert.reason, alert.suggestedAction, alert.owner,
      ].map((value) => typeof value === 'string' ? supplyDemandSafeText(value) : value)).commit()
      if (++warningCount % 250 === 0) await yieldTurn()
    }
    warnings.commit()
    if (!aborted) await workbook.commit()
  } finally { if (aborted) abortWorkbook?.(); response.off('close', onClose) }
}
