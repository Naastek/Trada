import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Download } from 'lucide-react'
import { MicroStatus, type StatusBadgeTone } from '@trada/ui/states'
import type { AppData, CustomerPlanRow, User } from '../../types'
import { Button, DataTable, PageActions, Panel, SearchField, TableFilterSelect, TableFilterNumber, TableControlSummary, type TableFilterChip, type DataTableColumn } from '../../components/Primitives'
import { formatPlanPeriod, PLAN_TABLE_PANEL_ID, planRowsForCustomerScope } from '../../demandOrderWorkspace'
import { percent, productName, todayLocalDate, ton, tonWithUnit, warehouseName } from '../../utils/format'
import { createPlanAchievementReader, type PlanAchievement } from './planAchievement'
import { filterAndSortPlanRows, planTableStateUpdates, readPlanTableState, type PlanTableFilters, type PlanTableRow, type PlanTableSortField } from '../../planTableControls'
import { replaceSearchParams } from '@trada/shared/navigationState'
import { createTableSortChips, moveTableSort, nextTableSort, removeTableSort, tableSortLabelFromColumns } from '../../tableControls'

function quantity(value: unknown): number | null {
  if (value === null || value === undefined || String(value).trim() === '') return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

function displayQuantity(value: number | null) {
  return value === null ? '待确认' : ton(value)
}

function lifecycleLabel(status: string) {
  return ({ not_started: '未开始', in_progress: '进行中', superseded: '已落实', expired: '已过期' } as Record<string, string>)[status] ?? '待确认'
}

function validPeriod(plan: CustomerPlanRow) {
  return [plan.planStartDate, plan.planEndDate].every((value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
    const date = new Date(`${value}T00:00:00Z`)
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  }) && plan.planStartDate <= plan.planEndDate
}

function expired(plan: CustomerPlanRow, today: string) {
  return validPeriod(plan) && plan.planEndDate < today
}

function displayPeriod(plan: CustomerPlanRow) {
  return validPeriod(plan) ? formatPlanPeriod(plan.planStartDate, plan.planEndDate) : '待确认'
}

function achievementLabel(value: PlanAchievement) {
  if (value.reason === 'orders_permission') return '需要订单查看权限'
  if (value.reason || value.originalQtyTon === null) return '待确认'
  if (value.originalQtyTon === 0) return '无计划基数'
  return value.ratePct === null ? '待确认' : `${value.ratePct}%`
}

function fulfillmentLabel(value: PlanAchievement) {
  if (value.reason === 'orders_permission') return '需要订单查看权限'
  if (value.reason || value.originalQtyTon === null || value.orderedQtyTon === null) return '待确认'
  if (value.originalQtyTon === 0) return '无计划基数'
  const variance = Number((value.orderedQtyTon - value.originalQtyTon).toFixed(6))
  if (variance === 0) return '正好'
  return `${variance > 0 ? '超出' : '不足'} ${tonWithUnit(Math.abs(variance))}`
}

function Achievement({ value, ended = false }: { value: PlanAchievement; ended?: boolean }) {
  const label = achievementLabel(value)
  const fulfillment = fulfillmentLabel(value)
  const tone = ended ? value.ratePct !== null && value.ratePct >= 100 ? 'complete' : 'ended' : 'current'
  return <div className={`plan-achievement plan-achievement--${tone}`}>
    {value.ratePct === null ? <span className="plan-achievement__unknown">{label}</span> : (
      <div className="plan-achievement__bar" role="progressbar" aria-label="计划落实达成率" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, value.ratePct)} aria-valuetext={`${fulfillment}，${label}`}>
        <span className="plan-achievement__fill" style={{ width: `${Math.min(100, value.ratePct)}%` }} />
        <strong>{label}</strong>
      </div>
    )}
    <small>{ended ? '全周期' : '截至目前'}，{fulfillment}</small>
  </div>
}

export function PlanEntrySection({
  data,
  customerId,
  canReadOrders = false,
  onHeaderActions,
}: {
  data: AppData
  reload: () => Promise<void>
  user?: User
  customerId: string
  canEdit?: boolean
  canReadOrders?: boolean
  onHeaderActions?: (actions: ReactNode) => void
  onOpenPlanAmplification?: (target: { planId?: string; customerId?: string }) => void
}) {
  const today = todayLocalDate()
  const [query, setQuery] = useState('')
  const [controls, setControls] = useState<ReturnType<typeof readPlanTableState>>(() => {
    const state = readPlanTableState()
    return { ...state, filters: { ...state.filters, customerIds: [] }, sort: state.sort.length ? state.sort : [{ field: 'month' as const, direction: 'asc' as const }] }
  })
  const reader = useMemo(() => createPlanAchievementReader(data.actualPickups, canReadOrders), [data.actualPickups, canReadOrders])
  const rows = useMemo<PlanTableRow[]>(() => planRowsForCustomerScope(data.customerPlans, customerId)
    .filter((plan) => plan.status === 'active' || plan.status === 'confirmed').flatMap((plan) => {
      const splits = plan.splits.length ? plan.splits : [null]
      return splits.map((split) => {
        const achievement = reader.forSplit(plan, split)
        return {
          id: `${plan.id}:${split?.id ?? 'unassigned'}`, planId: plan.id, plan, split, isPlanFirstRow: true,
          customerName: plan.folioSnapshot ? plan.folioSnapshot.customerName ?? '当时名称未记录' : data.customers.find((row) => row.id === plan.customerId)?.customer_name ?? '客户待确认',
          productName: plan.folioSnapshot ? plan.folioSnapshot.productName ?? '当时名称未记录' : productName(data, plan.productId),
          warehouseName: split?.folioSnapshot ? split.folioSnapshot.warehouseName ?? '当时名称未记录' : split ? warehouseName(data, split.warehouseId) : '待确认',
          lifecycleStatus: !validPeriod(plan) ? 'unknown' : expired(plan, today) ? 'expired' : plan.lifecycleStatus ?? 'unknown',
          originalQtyTon: quantity(split?.splitQtyTon ?? plan.totalQtyTon),
          remainingQtyTon: quantity(split?.remainingQtyTon),
          adjustedQtyTon: quantity(split?.adjustedQtyTon),
          extraQtyTon: quantity(split?.extraQtyTon),
          amplificationPct: quantity(plan.amplificationPct),
          achievementOriginalQtyTon: achievement.originalQtyTon,
          achievementOrderedQtyTon: achievement.orderedQtyTon,
          achievementRatePct: achievement.ratePct,
        }
      })
    }), [customerId, data, reader, today])
  const visibleRows = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase('zh-CN')
    const searched = rows.filter((row) => !keyword || [row.customerName, row.productName, row.warehouseName, displayPeriod(row.plan), lifecycleLabel(row.lifecycleStatus)].join(' ').toLocaleLowerCase('zh-CN').includes(keyword))
    // Past plans always remain after live plans, including with an explicit sort.
    return filterAndSortPlanRows(searched, { ...controls, sort: controls.sort.length ? controls.sort : [{ field: 'month', direction: 'asc' }] }).sort((left, right) => Number(expired(left.plan, today)) - Number(expired(right.plan, today)))
  }, [controls, query, rows, today])
  const effectiveSort = controls.sort.length ? controls.sort : [{ field: 'month' as const, direction: 'asc' as const }]
  const currentRows = visibleRows.filter((row) => !expired(row.plan, today))
  const totals = reader.summary(currentRows)
  function sum(field: 'originalQtyTon' | 'remainingQtyTon' | 'adjustedQtyTon' | 'extraQtyTon') {
    if (!currentRows.length) return '—'
    const values = currentRows.map((row) => row[field])
    return values.some((value) => value === null) ? '待确认' : tonWithUnit(values.reduce<number>((total, value) => total + (value ?? 0), 0))
  }
  const options = (key: 'product' | 'month' | 'warehouse') => [...new Map(rows.map((row) => key === 'product' ? [row.plan.productId, row.productName] : key === 'warehouse' ? [row.split?.warehouseId ?? 'unassigned', row.warehouseName] : [row.plan.planStartDate.slice(0, 7), row.plan.planStartDate.slice(0, 7)])).entries()].map(([value, label]) => ({ value, label }))

  useEffect(() => { onHeaderActions?.(null) }, [onHeaderActions])
  useEffect(() => { replaceSearchParams(planTableStateUpdates(controls.filters, controls.sort)) }, [controls])

  const columns: Array<DataTableColumn<PlanTableRow>> = [
    { key: 'customer', title: '客户', width: 'identity', sortField: 'customer', footer: '合计', render: (row) => row.customerName },
    { key: 'lifecycle', title: '状态', width: 'status', sortField: 'lifecycle', render: (row) => {
      const tone: StatusBadgeTone = row.lifecycleStatus === 'in_progress' ? 'ok' : row.lifecycleStatus === 'superseded' ? 'info' : 'neutral'
      return <MicroStatus tone={tone}>{lifecycleLabel(row.lifecycleStatus)}</MicroStatus>
    } },
    { key: 'month', title: '月份', width: 'date', sortField: 'month', filterActive: controls.filters.months.length > 0, filterControl: <TableFilterSelect label="筛选月份" value={controls.filters.months} onChange={(months) => setControls((state) => ({ ...state, filters: { ...state.filters, months } }))} options={options('month')} allLabel="全部月份" allowMultiSelect />, render: (row) => displayPeriod(row.plan) },
    { key: 'product', title: 'SKU', width: 'identity', filterActive: controls.filters.productIds.length > 0, filterControl: <TableFilterSelect label="筛选 SKU" value={controls.filters.productIds} onChange={(productIds) => setControls((state) => ({ ...state, filters: { ...state.filters, productIds } }))} options={options('product')} allLabel="全部 SKU" allowMultiSelect />, render: (row) => row.productName },
    { key: 'warehouse', title: '港口大仓', width: 'identity', sortField: 'warehouse', filterActive: controls.filters.warehouseIds.length > 0, filterControl: <TableFilterSelect label="筛选港口大仓" value={controls.filters.warehouseIds} onChange={(warehouseIds) => setControls((state) => ({ ...state, filters: { ...state.filters, warehouseIds } }))} options={options('warehouse')} allLabel="全部港口大仓" allowMultiSelect />, render: (row) => row.warehouseName },
    { key: 'original', title: '原始计划（吨）', width: 'quantity', sortField: 'original', footer: sum('originalQtyTon'), render: (row) => displayQuantity(row.originalQtyTon) },
    { key: 'achievement', title: '计划落实（达成率）', width: 'content', sortField: 'achievement', footer: currentRows.length ? <Achievement value={totals} /> : '—', render: (row) => <Achievement value={reader.forSplit(row.plan, row.split)} ended={expired(row.plan, today)} /> },
    { key: 'remaining', title: '剩余计划（吨）', width: 'quantity', sortField: 'remaining', footer: sum('remainingQtyTon'), render: (row) => displayQuantity(row.remainingQtyTon) },
    { key: 'amplification', title: '放大比例', width: 'quantity', sortField: 'amplification', render: (row) => row.amplificationPct === null ? '待确认' : percent(row.amplificationPct, 2) },
    { key: 'adjusted', title: '调整后剩余（吨）', width: 'quantity', sortField: 'adjusted', footer: sum('adjustedQtyTon'), render: (row) => displayQuantity(row.adjustedQtyTon) },
    { key: 'extra', title: '放大新增（吨）', width: 'quantity', sortField: 'extra', footer: sum('extraQtyTon'), render: (row) => row.extraQtyTon === null ? '待确认' : `+${ton(row.extraQtyTon)}` },
  ]

  const numericFilters = {
    original: 'originalQtyTon', remaining: 'remainingQtyTon', amplification: 'amplificationPct',
    adjusted: 'adjustedQtyTon', extra: 'extraQtyTon', achievement: 'achievementRatePct',
  } as const
  const filterChips: TableFilterChip[] = []
  function clearFilter(key: keyof PlanTableFilters) {
    setControls((state) => ({ ...state, filters: { ...state.filters, [key]: Array.isArray(state.filters[key]) ? [] : null } }))
  }
  for (const column of columns) {
    const key = numericFilters[column.key as keyof typeof numericFilters]
    if (!key) continue
    const value = controls.filters[key]
    column.filterActive = value !== null
    column.filterControl = <TableFilterNumber value={value} onChange={(next) => setControls((state) => ({ ...state, filters: { ...state.filters, [key]: next } }))} />
    if (value) {
      const label = value.op === 'empty' ? '为空' : value.op === 'between' ? `${value.min || '不限'} 至 ${value.max || '不限'}` : `${value.op === 'gte' ? '≥' : value.op === 'lte' ? '≤' : '='}${value.value}`
      filterChips.push({ key, label: `${column.title}：${label}`, onClear: () => clearFilter(key) })
    }
  }
  const lifecycleColumn = columns.find((column) => column.key === 'lifecycle')!
  lifecycleColumn.filterActive = controls.filters.lifecycleStatuses.length > 0
  lifecycleColumn.filterControl = <TableFilterSelect label="筛选状态" value={controls.filters.lifecycleStatuses} onChange={(lifecycleStatuses) => setControls((state) => ({ ...state, filters: { ...state.filters, lifecycleStatuses } }))} options={['not_started', 'in_progress', 'superseded', 'expired', 'unknown'].map((value) => ({ value, label: lifecycleLabel(value) }))} allLabel="全部状态" allowMultiSelect />
  for (const [key, label, choices] of [
    ['months', '月份', options('month')], ['productIds', 'SKU', options('product')],
    ['warehouseIds', '港口大仓', options('warehouse')],
    ['lifecycleStatuses', '状态', controls.filters.lifecycleStatuses.map((value) => ({ value, label: lifecycleLabel(value) }))],
  ] as const) {
    if (controls.filters[key].length) filterChips.push({ key, label: `${label}：${controls.filters[key].map((value) => choices.find((option) => option.value === value)?.label ?? value).join('、')}`, onClear: () => clearFilter(key) })
  }

  function downloadPlans() {
    const headings = columns.map((column) => column.title)
    const values = visibleRows.map((row) => [row.customerName, lifecycleLabel(row.lifecycleStatus), displayPeriod(row.plan), row.productName, row.warehouseName, displayQuantity(row.originalQtyTon), achievementLabel(reader.forSplit(row.plan, row.split)), displayQuantity(row.remainingQtyTon), row.amplificationPct === null ? '待确认' : `${row.amplificationPct}%`, displayQuantity(row.adjustedQtyTon), displayQuantity(row.extraQtyTon)])
    const csv = [headings, ...values].map((line) => line.map((value) => {
      const safeValue = /^[\s]*[=+@-]|^[\t\r\n]/.test(value) ? `'${value}` : value
      return `"${safeValue.replaceAll('"', '""')}"`
    }).join(',')).join('\n')
    const url = URL.createObjectURL(new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'stoka-customer-plans.csv'
    link.click()
    URL.revokeObjectURL(url)
  }

  return <div id={PLAN_TABLE_PANEL_ID} className="plan-saved-records">
    <Panel title="已保存计划" actions={<PageActions><SearchField ariaLabel="搜索客户计划" placeholder="搜索客户 / SKU / 港口大仓" size="compact" value={query} onValueChange={setQuery} /><Button onClick={() => { setQuery(''); setControls(readPlanTableState('')) }}>清除筛选</Button><Button icon={<Download size={15} />} disabled={!visibleRows.length} onClick={downloadPlans}>导出 CSV</Button></PageActions>}>
      <DataTable tableId="stoka.demands.plans" viewMode="full" resizable ariaLabel="已保存计划" rows={visibleRows} columns={columns as unknown as DataTableColumn<Record<string, unknown>>[]} sort={effectiveSort} controlsPosition="bottom" controlSummary={<TableControlSummary sortLabel={tableSortLabelFromColumns(effectiveSort, columns)} sortChips={createTableSortChips(effectiveSort, columns, (field) => setControls((state) => ({ ...state, sort: removeTableSort(effectiveSort, field) })))} onSortReorder={(from, to) => setControls((state) => ({ ...state, sort: moveTableSort(effectiveSort, from, to) }))} filters={filterChips} />} onSort={(field) => setControls((state) => ({ ...state, sort: nextTableSort(effectiveSort, field as PlanTableSortField) }))} rowClassName={(row) => expired((row as PlanTableRow).plan, today) ? 'plan-record--expired' : undefined} emptyTitle="当前筛选下没有客户计划。" />
    </Panel>
  </div>
}
