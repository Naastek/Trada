import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, CalendarDays, Columns3, Download, Filter, FolderTree, Grid2X2, Plus, RefreshCw, Save, Settings2, Table2, Users, Warehouse, X } from 'lucide-react'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { requestErrorStatus, requestJson, SESSION_EXPIRED_EVENT, STOKA_DATA_CHANGED_EVENT, type StokaDataChangedEventDetail } from '../../api/client'
import { Button, ChoiceSelectControl, ChoiceSelectField, DataTable, DataSyncStatus, defaultTableColumnWidth, Field, HelpTip, Modal, ModalActions, Page, PageActions, SearchField, SegmentedControl, Stack, TableColumnSettings, TableControlSummary, TableFilterNumber, TableFilterSelect, type DataTableColumn, type TableFilterChip } from '../../components/Primitives'
import { hasStokaPermission } from '../../navigation'
import { isNumberFilterActive } from '../../tableColumnFilters'
import { planningProducts, todayLocalDate } from '../../utils/format'
import type { AppData, User } from '../../types'
import { atomKey, buildPivot, csvCell, defaultView, dimensionKey, dimensionLabels, dimensions, dimensionText, filterCount, filterRows, groupKey, groupSummaries, loadViews, metricLabels, metrics, normalizeResponse, numberText, presets, rangeError, readAnalysisUrl, sortRows, statusLabels, summarize, viewStorageKey, writeAnalysisUrl, type AnalysisTotals, type AnalysisView, type Dimension, type Metric, type PlanAnalysisPayload, type PlanAnalysisResponse, type PlanAnalysisRow, type ViewState } from './planAnalysisModel'
import './PlanAnalysisPage.css'

const displayMetrics: Metric[] = ['planQtyTon', 'orderQtyTon', 'attainmentRatePct', 'accuracyRatePct', 'varianceQtyTon', 'absoluteErrorQtyTon']
const dimensionWidths = { customer: 120, product: 140, warehouse: 112, month: 96 }
const roles = ['admin', 'planner', 'sales_assistant', 'key_account']
const baselineLabels = { frozen_month_start: '月初冻结', latest_plan_fallback: '最新计划' }
const periodLabels = { closed: '全周期', in_progress: '截至目前', future: '截至目前' }
const viewIcons = { customers: Users, products: Table2, warehouses: Warehouse, months: CalendarDays, pivot: Grid2X2 }
const sortOptions = [...dimensions.map((field) => ({ value: field, label: dimensionLabels[field] })), ...metrics.map((field) => ({ value: field, label: metricLabels[field] }))]
const metricHelp = '计划落实用原始计划与已登记订单比较，差额量为订单量减计划量：正数表示超出，负数表示不足。订单按预计到货日期登记，不代表实际发货。未结束月份显示截至目前，准确率仅评价已结束月份；达成率＝订单量÷计划量，可超过100%。准确率先按客户、产品、仓库、月份累计绝对偏差，再用1减去偏差占计划量的比例，最低为0；计划基数为0时不计算百分比。'
type DetailSelection = Partial<Record<Dimension, string>>
type DisplayRow = PlanAnalysisRow & Record<string, unknown>
function readDetail(): DetailSelection | null {
  try {
    const raw: unknown = JSON.parse(new URLSearchParams(window.location.search).get('paDetail') ?? 'null')
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const fields = Object.fromEntries(dimensions.flatMap((key) => typeof (raw as DetailSelection)[key] === 'string' ? [[key, (raw as DetailSelection)[key]]] : []))
    return Object.keys(fields).length ? fields : null
  } catch { return null }
}
function metricText(totals: AnalysisTotals | PlanAnalysisRow, key: Metric) { return numberText(totals[key], key.endsWith('Pct')) }
function NumberCell({ value, metric, onClick }: { value: number | null; metric: Metric; onClick?: () => void }) {
  const text = metric === 'varianceQtyTon' && value !== null && value > 0 ? `+${numberText(value)}` : numberText(value, metric.endsWith('Pct'))
  const className = `plan-analysis-number${metric === 'varianceQtyTon' && value !== null && value < 0 ? ' plan-analysis-number--negative' : ''}`
  return onClick ? <button type="button" className={`${className} plan-analysis-cell-link`} onClick={onClick}>{text}</button> : <span className={className}>{text}</span>
}

export function PlanAnalysisPage({ user, data: referenceData }: { user: User; data?: Pick<AppData, 'customers' | 'products' | 'warehouses'> }) {
  const allowed = hasStokaPermission(user, 'entry.demands.read', roles) && hasStokaPermission(user, 'entry.outbound_registration.read', roles)
  if (!allowed) return <Page title="计划分析"><EmptyState title="需要计划和订单查看权限" message="请联系管理员开通两侧查看权限后再进行对比。" /></Page>
  // A scope/account change must discard previously authorized responses immediately.
  return <PlanAnalysisWorkspace key={`${user.id}:${JSON.stringify(user.customerScope)}:${JSON.stringify(user.modulePermissions)}`} user={user} referenceData={referenceData} />
}

function PlanAnalysisWorkspace({ user, referenceData }: { user: User; referenceData?: Pick<AppData, 'customers' | 'products' | 'warehouses'> }) {
  const [fallback] = useState(() => defaultView(todayLocalDate().slice(0, 7)))
  const [views, setViews] = useState(() => loadViews(user.id, fallback))
  const [viewId, setViewId] = useState(() => {
    const value = new URLSearchParams(window.location.search).get('paView')
    return presets.some((entry) => entry.id === value) || views.some((entry) => entry.id === value) ? value! : presets[0].id
  })
  const [state, setState] = useState<ViewState>(() => readAnalysisUrl(views.find((entry) => entry.id === viewId)?.state ?? defaultView(fallback.toMonth, presets.find((entry) => entry.id === viewId))))
  const drafts = useRef(new Map<string, ViewState>())
  const [response, setResponse] = useState<{ key: string; data: PlanAnalysisResponse; readAt: Date } | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<{ key: string; message: string } | null>(null)
  const [nonce, setNonce] = useState(0)
  const [tool, setTool] = useState<'filter' | 'group' | 'sort' | null>(null)
  const [columnsOpen, setColumnsOpen] = useState(false)
  const [viewsOpen, setViewsOpen] = useState(false)
  const [viewName, setViewName] = useState('')
  const [renameId, setRenameId] = useState<string | null>(null)
  const [storageError, setStorageError] = useState('')
  const [detail, setDetail] = useState(readDetail)
  const params = new URLSearchParams({ fromMonth: state.fromMonth, toMonth: state.toMonth })
  for (const field of ['customer', 'product', 'warehouse'] as const) for (const id of [...(state.filters[field] ?? [])].sort()) params.append(`${field}Id`, id)
  const queryKey = params.toString()
  const validation = rangeError(state.fromMonth, state.toMonth)
  const data = response?.key === queryKey && !validation ? response.data : null
  const currentError = error?.key === queryKey ? error.message : ''
  const reload = useCallback(() => setNonce((value) => value + 1), [])

  useEffect(() => { writeAnalysisUrl(state, viewId); drafts.current.set(viewId, state) }, [state, viewId])
  useEffect(() => {
    const restore = () => {
      const id = new URLSearchParams(window.location.search).get('paView')
      const nextId = presets.some((entry) => entry.id === id) || views.some((entry) => entry.id === id) ? id! : presets[0].id
      setViewId(nextId); setState(readAnalysisUrl(views.find((entry) => entry.id === nextId)?.state ?? fallback)); setDetail(readDetail())
    }
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [fallback, views])
  useEffect(() => {
    if (validation) return
    const controller = new AbortController()
    setLoading(true); setError(null)
    void requestJson<PlanAnalysisPayload>(`/api/plan-analysis?${queryKey}`, { signal: controller.signal })
      .then((payload) => { if (!controller.signal.aborted) { const normalized = normalizeResponse(payload); if (normalized.fromMonth !== state.fromMonth || normalized.toMonth !== state.toMonth) throw new Error('Mismatched plan analysis range'); setResponse({ key: queryKey, data: normalized, readAt: new Date() }) } })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        const status = requestErrorStatus(cause)
        const rejected = status !== null && status >= 400 && status < 500
        if (rejected) setResponse(null)
        setError({ key: queryKey, message: status === 403 ? '当前账号无权读取这份计划与订单，请联系管理员核对权限。' : status === 400 ? '当前范围无法完整分析，请缩短月份或筛选客户、产品、仓库后重试。' : status === 409 ? '计划与订单来源尚未就绪，请先核对飞书连接与同步结果。' : '计划与订单读取失败，请重试。' })
      }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [queryKey, state.fromMonth, state.toMonth, nonce, validation])
  useEffect(() => {
    const changed = (event: Event) => { const reason = (event as CustomEvent<StokaDataChangedEventDetail>).detail?.reason; if (!reason || reason === 'feishu-sync' || reason === 'planning-products') reload() }
    const revoked = () => { setResponse(null); setDetail(null) }
    window.addEventListener(STOKA_DATA_CHANGED_EVENT, changed); window.addEventListener(SESSION_EXPIRED_EVENT, revoked)
    return () => { window.removeEventListener(STOKA_DATA_CHANGED_EVENT, changed); window.removeEventListener(SESSION_EXPIRED_EVENT, revoked) }
  }, [reload])

  function openDetail(selection: DetailSelection | null) {
    setDetail(selection)
    const url = new URL(window.location.href)
    if (selection) url.searchParams.set('paDetail', JSON.stringify(selection)); else url.searchParams.delete('paDetail')
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
  }
  function update(patch: Partial<ViewState>) { setState((current) => ({ ...current, ...patch })); if ('fromMonth' in patch || 'toMonth' in patch) openDetail(null) }
  function selectView(id: string) {
    const preset = presets.find((entry) => entry.id === id)
    const next = drafts.current.get(id) ?? views.find((entry) => entry.id === id)?.state ?? { ...defaultView(fallback.toMonth, preset), fromMonth: state.fromMonth, toMonth: state.toMonth }
    setViewId(id); setState(next); setTool(null); openDetail(null)
  }
  function persistViews(next: AnalysisView[]) {
    if (isReadOnlyPreviewActive()) return false
    try { localStorage.setItem(viewStorageKey(user.id), JSON.stringify(next)); setViews(next); setStorageError(''); return true }
    catch { setStorageError('个人视图未能保存，请检查浏览器存储设置后重试。'); return false }
  }
  function saveView() {
    const name = viewName.trim()
    if (!name || (!renameId && views.length >= 50)) return
    const id = renameId ?? `view-${crypto.randomUUID()}`
    const next = renameId ? views.map((entry) => entry.id === renameId ? { ...entry, name } : entry) : [...views, { id, name, state }]
    if (!persistViews(next)) return
    if (!renameId) { drafts.current.set(id, state); setViewId(id) }
    setViewsOpen(false); setRenameId(null); setViewName('')
  }
  const allRows = useMemo(() => data?.rows ?? [], [data])
  const filtered = useMemo(() => filterRows(allRows, state), [allRows, state])
  const rows = useMemo(() => sortRows(filtered, state), [filtered, state])
  const totals = useMemo(() => summarize(filtered), [filtered])
  const groups = useMemo(() => groupSummaries(rows, state.groupBy), [rows, state.groupBy])
  const pivot = useMemo(() => buildPivot(rows, state), [rows, state])
  const detailRows = useMemo(() => detail ? filtered.filter((row) => dimensions.every((field) => !detail[field] || dimensionKey(row, field) === detail[field])) : [], [detail, filtered])
  const options = useMemo(() => {
    const reference: Record<Dimension, Array<[string, string]>> = {
      customer: (referenceData?.customers ?? []).map((row) => [row.id, row.customer_name]),
      product: (referenceData ? planningProducts(referenceData) : []).map((row) => [row.id, `${row.product_name}${row.product_code ? ` / ${row.product_code}` : ''}`]),
      warehouse: (referenceData?.warehouses ?? []).map((row) => [row.id, row.warehouse_name]), month: [],
    }
    return Object.fromEntries(dimensions.map((field) => [field, [...new Map([...reference[field], ...allRows.map((row): [string, string] => [dimensionKey(row, field), dimensionText(row, field)])]).entries()].map(([value, label]) => ({ value, label }))])) as Record<Dimension, Array<{ value: string; label: string }>>
  }, [allRows, referenceData])
  const missingBaselineMonths = [...new Set(filtered.filter((row) => row.periodStatus !== 'future' && row.baseline.mode === 'latest_plan_fallback').map((row) => row.month))]
  const closedCount = filtered.filter((row) => row.periodStatus === 'closed').length
  const filterChips: TableFilterChip[] = [
    ...(state.search ? [{ key: 'search', label: `搜索：${state.search}`, onClear: () => update({ search: '' }) }] : []),
    ...Object.entries(state.filters).filter(([, values]) => values?.length).map(([field, values]) => ({ key: field, label: `${dimensionLabels[field as Dimension] ?? (field === 'status' ? '计划落实' : '计划基准')} ${values!.length}`, onClear: () => update({ filters: { ...state.filters, [field]: [] } }) })),
    ...metrics.filter((field) => isNumberFilterActive(state.numbers[field])).map((field) => ({ key: field, label: `${metricLabels[field]}已筛选`, onClear: () => update({ numbers: { ...state.numbers, [field]: undefined } }) })),
  ]
  function toggleSort(field: string) {
    const current = state.sort.find((entry) => entry.field === field)
    const sort = state.sort.filter((entry) => entry.field !== field)
    if (current?.direction !== 'desc') sort.push({ field: field as ViewState['sort'][number]['field'], direction: current ? 'desc' : 'asc' })
    update({ sort })
  }
  const columns: DataTableColumn<DisplayRow>[] = [
    ...dimensions.map((field): DataTableColumn<DisplayRow> => ({ key: field, title: dimensionLabels[field], width: field === 'month' ? 'date' : 'identity', pixelWidth: dimensionWidths[field], pinned: field === 'customer', required: field === 'customer', sortField: field, render: (row) => dimensionText(row, field), footer: field === 'customer' ? `合计，${totals.count} 项` : undefined,
      filterActive: Boolean(state.filters[field]?.length), filterControl: <TableFilterSelect label={dimensionLabels[field]} value={state.filters[field] ?? []} options={options[field]} allowMultiSelect onChange={(values) => update({ filters: { ...state.filters, [field]: Array.isArray(values) ? values : [values] } })} /> })),
    ...displayMetrics.map((field): DataTableColumn<DisplayRow> => ({ key: field, title: `${metricLabels[field]}${field.endsWith('Ton') ? '（吨）' : ''}`, width: 'quantity', pixelWidth: 96, sortField: field, render: (row) => <NumberCell metric={field} value={row[field]} onClick={() => openDetail(Object.fromEntries(dimensions.map((dimension) => [dimension, dimensionKey(row, dimension)])))} />, footer: <NumberCell metric={field} value={totals[field]} />, filterActive: isNumberFilterActive(state.numbers[field]), filterControl: <TableFilterNumber value={state.numbers[field] ?? null} onChange={(value) => update({ numbers: { ...state.numbers, [field]: value ?? undefined } })} /> })),
    { key: 'status', title: '计划落实', width: 'status', sortField: 'status', render: (row) => <span className={`plan-analysis-status plan-analysis-status--${row.status}`}>{statusLabels[row.status] ?? '待确认'}</span>, filterActive: Boolean(state.filters.status?.length), filterControl: <TableFilterSelect label="计划落实" value={state.filters.status ?? []} options={Object.entries(statusLabels).map(([value, label]) => ({ value, label }))} allowMultiSelect onChange={(values) => update({ filters: { ...state.filters, status: Array.isArray(values) ? values : [values] } })} /> },
    { key: 'periodStatus', title: '周期', width: 'status', render: (row) => periodLabels[row.periodStatus] },
    { key: 'baseline', title: '计划基准', width: 'status', render: (row) => <span className={row.baseline.mode === 'latest_plan_fallback' && row.periodStatus !== 'future' ? 'plan-analysis-baseline-warning' : ''}>{baselineLabels[row.baseline.mode]}</span>, filterActive: Boolean(state.filters.baseline?.length), filterControl: <TableFilterSelect label="计划基准" value={state.filters.baseline ?? []} options={Object.entries(baselineLabels).map(([value, label]) => ({ value, label }))} allowMultiSelect onChange={(values) => update({ filters: { ...state.filters, baseline: Array.isArray(values) ? values : [values] } })} /> },
  ]
  type PivotDisplayRow = typeof pivot.rows[number] & Record<string, unknown>
  const pivotColumns: DataTableColumn<PivotDisplayRow>[] = [
    ...pivot.fields.map((field, index): DataTableColumn<PivotDisplayRow> => ({ key: field, title: dimensionLabels[field], width: field === 'month' ? 'date' : 'identity', pinned: index === 0, required: index === 0, render: (row) => dimensionText(row.row, field), footer: index === 0 ? `合计，${totals.count} 项` : undefined })),
    ...pivot.columns.map(([key, label]): DataTableColumn<PivotDisplayRow> => ({ key: `pivot:${key}`, title: label, groupTitle: `${metricLabels[state.pivotMetric]}${state.pivotMetric.endsWith('Ton') ? '（吨）' : ''}`, width: 'quantity', render: (row) => { const atoms = row.cells.get(key) ?? []; return <NumberCell metric={state.pivotMetric} value={summarize(atoms)[state.pivotMetric]} onClick={atoms.length ? () => openDetail({ ...Object.fromEntries(pivot.fields.map((field) => [field, dimensionKey(row.row, field)])), [state.pivotColumn]: key }) : undefined} /> }, footer: <NumberCell metric={state.pivotMetric} value={summarize(filtered.filter((row) => dimensionKey(row, state.pivotColumn) === key))[state.pivotMetric]} /> })),
    { key: 'total', title: '合计', width: 'quantity', render: (row) => <NumberCell metric={state.pivotMetric} value={summarize(row.atoms)[state.pivotMetric]} onClick={() => openDetail(Object.fromEntries(pivot.fields.map((field) => [field, dimensionKey(row.row, field)])))} />, footer: <NumberCell metric={state.pivotMetric} value={totals[state.pivotMetric]} /> },
  ]
  const shownColumns = state.layout === 'table' ? columns : pivotColumns
  function exportCsv() {
    const values: unknown[][] = state.layout === 'table'
      ? [[...dimensions.map((field) => dimensionLabels[field]), ...metrics.map((field) => `${metricLabels[field]}${field.endsWith('Ton') ? '（吨）' : '（%）'}`), '计划落实', '周期', '计划基准'], ...rows.map((row) => [...dimensions.map((field) => dimensionText(row, field)), ...metrics.map((field) => row[field]), statusLabels[row.status], periodLabels[row.periodStatus], baselineLabels[row.baseline.mode]])]
      : [[...pivot.fields.map((field) => dimensionLabels[field]), ...pivot.columns.map(([, label]) => `${label}，${metricLabels[state.pivotMetric]}`), '合计'], ...pivot.rows.map((row) => [...pivot.fields.map((field) => dimensionText(row.row, field)), ...pivot.columns.map(([key]) => summarize(row.cells.get(key) ?? [])[state.pivotMetric]), summarize(row.atoms)[state.pivotMetric]])]
    const blob = new Blob(['\uFEFF', values.map((row) => row.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = `计划分析-${state.fromMonth}-${state.toMonth}.csv`; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const detailsTotals = summarize(detailRows)
  const detailSources = detailRows.flatMap((row) => [
    ...row.planDetails.map((source) => ({ key: `plan:${atomKey(row)}:${source.splitId}`, kind: '计划', ...Object.fromEntries(dimensions.map((field) => [field, dimensionText(row, field)])), period: `${source.planStartDate} ~ ${source.planEndDate}`, qty: source.qtyTon, basis: baselineLabels[row.baseline.mode], frozenAt: row.baseline.frozenAt })),
    ...row.orderDetails.map((source) => ({ key: `order:${source.orderId}`, kind: '订单', ...Object.fromEntries(dimensions.map((field) => [field, dimensionText(row, field)])), period: source.arrivalDate, qty: source.qtyTon, basis: '已登记叫货', frozenAt: null })),
  ])
  return <div className="plan-analysis-workspace"><WorkspaceTabsPage title="计划分析" label="计划分析视图" value={viewId} onChange={selectView}
    options={[...presets.map((preset) => { const Icon = viewIcons[preset.id as keyof typeof viewIcons]; return { value: preset.id, label: preset.name, icon: <Icon size={15} /> } }), ...views.map((view) => ({ value: view.id, label: view.name, icon: <Table2 size={15} /> }))]}
    actions={<Button disabled={isReadOnlyPreviewActive()} icon={<Plus size={15} />} onClick={() => { setViewsOpen(true); setRenameId(null); setViewName('') }}>个人视图</Button>}>
    <Stack>
      <div className="plan-analysis-toolbar">
        <div className="plan-analysis-basis"><span>100% 原始计划</span><HelpTip label="计划分析口径" content={`计划固定使用未放大的完整数量。计划落实显示超出、正好或不足及差额；未结束月份为截至目前。优先采用月初冻结计划；没有冻结证据的月份按最新计划回看。订单按预计到货日期归月，代表叫货而非实际发货。`} /></div>
        <div className="plan-analysis-month-range"><Field label="开始月份" type="month" value={state.fromMonth} onChange={(fromMonth) => update({ fromMonth })} /><span aria-hidden="true">—</span><Field label="结束月份" type="month" value={state.toMonth} onChange={(toMonth) => update({ toMonth })} /></div>
        <div className="plan-analysis-toolbar-spacer" />
        <DataSyncStatus loading={loading && !validation} error={currentError} lastSyncedAt={response?.key === queryKey ? response.readAt : null} onRetry={reload} />
        <Button icon={<RefreshCw size={15} />} disabled={loading || Boolean(validation)} onClick={reload}>刷新</Button>
      </div>
      <div className="plan-analysis-tools" role="toolbar" aria-label="视图工具">
        <SegmentedControl label="表格形式" value={state.layout} options={[{ value: 'table', label: '分组表格' }, { value: 'pivot', label: '交叉表' }]} onChange={(layout) => update({ layout: layout as ViewState['layout'] })} />
        <Button icon={<Filter size={15} />} aria-expanded={tool === 'filter'} onClick={() => setTool(tool === 'filter' ? null : 'filter')}>筛选{filterCount(state) ? ` ${filterCount(state)}` : ''}</Button>
        <Button icon={<FolderTree size={15} />} aria-expanded={tool === 'group'} onClick={() => setTool(tool === 'group' ? null : 'group')}>分组{state.groupBy.length ? ` ${state.groupBy.length}` : ''}</Button>
        <Button icon={<ArrowDown size={15} />} aria-expanded={tool === 'sort'} onClick={() => setTool(tool === 'sort' ? null : 'sort')}>排序{state.sort.length ? ` ${state.sort.length}` : ''}</Button>
        <Button icon={<Columns3 size={15} />} onClick={() => setColumnsOpen(true)}>字段配置</Button>
        <div className="plan-analysis-toolbar-spacer" />
        <SearchField ariaLabel="搜索计划分析" value={state.search} onValueChange={(search) => update({ search })} placeholder="搜索客户、产品或仓库" size="compact" />
        <Button icon={<Download size={15} />} disabled={!rows.length || Boolean(currentError)} onClick={exportCsv}>导出</Button>
      </div>
      {tool ? <div className="plan-analysis-tool-panel" aria-label={`${tool === 'filter' ? '筛选' : tool === 'group' ? '分组' : '排序'}设置`}>
        {tool === 'filter' ? <div className="plan-analysis-filter-fields">{dimensions.map((field) => <ChoiceSelectField key={field} label={dimensionLabels[field]} selectedValues={state.filters[field] ?? []} onSelectedValuesChange={(values) => update({ filters: { ...state.filters, [field]: values } })} options={options[field]} allLabel="全部" allowMultiSelect />)}<ChoiceSelectField label="计划落实" selectedValues={state.filters.status ?? []} onSelectedValuesChange={(values) => update({ filters: { ...state.filters, status: values } })} options={Object.entries(statusLabels).map(([value, label]) => ({ value, label }))} allLabel="全部" allowMultiSelect /><Button onClick={() => update({ filters: {}, numbers: {}, search: '' })}>清除筛选</Button></div> : null}
        {tool === 'group' ? <><div className="plan-analysis-group-editor">{state.groupBy.map((field, index) => <div className="plan-analysis-group-line" key={field}><span>{index + 1}</span><ChoiceSelectControl label={`第${index + 1}级分组`} selectedValues={[field]} options={dimensions.filter((item) => !state.groupBy.includes(item) || item === field).map((value) => ({ value, label: dimensionLabels[value] }))} onSelectedValuesChange={(values) => { if (values[0]) update({ groupBy: state.groupBy.map((entry, position) => position === index ? values[0] as Dimension : entry), collapsed: [] }) }} /><Button aria-label={`上移${dimensionLabels[field]}分组`} disabled={index === 0} icon={<ArrowUp size={14} />} onClick={() => { const next = [...state.groupBy]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; update({ groupBy: next, collapsed: [] }) }}>上移</Button><Button aria-label={`取消${dimensionLabels[field]}分组`} icon={<X size={14} />} onClick={() => update({ groupBy: state.groupBy.filter((entry) => entry !== field), collapsed: [] })}>取消</Button></div>)}</div><PageActions><ChoiceSelectControl label="添加分组" selectedValues={[]} onSelectedValuesChange={(values) => { if (values[0]) update({ groupBy: [...state.groupBy, values[0] as Dimension], collapsed: [] }) }} options={dimensions.filter((field) => !state.groupBy.includes(field)).map((value) => ({ value, label: dimensionLabels[value] }))} allLabel="添加分组" disabled={state.groupBy.length === 4} /><Button onClick={() => update({ collapsed: [...groups.keys()] })} disabled={state.layout === 'pivot'}>收起全部</Button><Button onClick={() => update({ collapsed: [] })} disabled={state.layout === 'pivot'}>展开全部</Button><Button onClick={() => update({ groupBy: [], collapsed: [] })}>取消分组</Button></PageActions></> : null}
        {tool === 'sort' ? <><div className="plan-analysis-group-editor">{state.sort.map((entry, index) => <div className="plan-analysis-group-line" key={entry.field}><span>{index + 1}</span><span>{dimensionLabels[entry.field as Dimension] ?? metricLabels[entry.field as Metric] ?? '计划落实'}</span><ChoiceSelectControl label={`${dimensionLabels[entry.field as Dimension] ?? metricLabels[entry.field as Metric] ?? '计划落实'}排序方向`} selectedValues={[entry.direction]} options={[{ value: 'asc', label: '升序' }, { value: 'desc', label: '降序' }]} sortOptions={false} onSelectedValuesChange={(values) => update({ sort: state.sort.map((item, position) => position === index ? { ...item, direction: values[0] === 'desc' ? 'desc' : 'asc' } : item) })} /><Button aria-label={`上移排序${index + 1}`} disabled={index === 0} icon={<ArrowUp size={14} />} onClick={() => { const next = [...state.sort]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; update({ sort: next }) }}>上移</Button><Button icon={<X size={14} />} aria-label={`取消排序${index + 1}`} onClick={() => update({ sort: state.sort.filter((_, position) => position !== index) })}>取消</Button></div>)}</div><ChoiceSelectControl label="添加排序" selectedValues={[]} options={sortOptions.filter((option) => !state.sort.some((entry) => entry.field === option.value))} allLabel="添加排序" onSelectedValuesChange={(values) => { if (values[0]) update({ sort: [...state.sort, { field: values[0] as ViewState['sort'][number]['field'], direction: 'asc' }] }) }} /></> : null}
      </div> : null}
      {state.layout === 'pivot' ? <div className="plan-analysis-pivot-tools"><span>列维度</span><ChoiceSelectControl label="交叉表列维度" selectedValues={[state.pivotColumn]} options={dimensions.map((value) => ({ value, label: dimensionLabels[value] }))} onSelectedValuesChange={(values) => { if (values[0]) update({ pivotColumn: values[0] as Dimension }) }} /><span>指标</span><ChoiceSelectControl label="交叉表指标" selectedValues={[state.pivotMetric]} options={metrics.map((value) => ({ value, label: metricLabels[value] }))} onSelectedValuesChange={(values) => { if (values[0]) update({ pivotMetric: values[0] as Metric }) }} /><span className="muted">行：{pivot.fields.map((field) => dimensionLabels[field]).join(' / ')}</span><HelpTip label="交叉表汇总口径" content="百分比按各基础明细的总量和绝对偏差重新计算，不平均百分比；空白交叉位置没有记录，显示破折号。" /></div> : null}
      {validation ? <ErrorState message={validation} /> : null}
      {loading && !data && !validation ? <LoadingState message="正在读取计划与订单" /> : null}
      {currentError ? <ErrorState title={data ? '数据待确认' : '计划分析读取失败'} message={data ? `当前保留上次结果。${currentError}` : currentError} action={<Button onClick={reload}>重试</Button>} /> : null}
      {data ? <>
        <div className="plan-analysis-result-note"><span>{rows.length} 项，全周期 {closedCount} 项，截至目前 {rows.length - closedCount} 项</span><span>准确率：仅全周期</span>{missingBaselineMonths.length ? <span className="plan-analysis-baseline-warning">{missingBaselineMonths.length} 个月缺少月初冻结记录，按最新计划回看<HelpTip label="缺少冻结记录的月份" content={`${missingBaselineMonths.join('、')}。这些月份的准确率仅供回看，不能证明当时的计划预测水平。`} /></span> : null}<span className="plan-analysis-toolbar-spacer" /><HelpTip label="达成率与准确率" content={metricHelp} /></div>
        {state.layout === 'table' ? <DataTable ariaLabel="计划分析明细" columns={columns as DataTableColumn[]} rows={rows as DisplayRow[]} empty={allRows.length ? '没有匹配结果，请调整筛选条件' : '所选月份暂无计划与订单，请核对月份和飞书同步结果'} compact sort={state.sort} onSort={toggleSort} columnSettings={state.columns} onColumnResize={(key, pixelWidth) => update({ columns: { ...state.columns, columns: { ...state.columns.columns, [key]: { ...state.columns.columns?.[key], pixelWidth } } } })} controlsPosition="bottom" controlSummary={<TableControlSummary sortLabel="按分组顺序" sortChips={state.sort.map((entry) => ({ key: entry.field, label: dimensionLabels[entry.field as Dimension] ?? metricLabels[entry.field as Metric] ?? '计划落实', direction: entry.direction, onClear: () => update({ sort: state.sort.filter((item) => item.field !== entry.field) }) }))} filters={filterChips} />} rowGroupPath={(record) => state.groupBy.map((field, index) => { const row = record as DisplayRow; const key = groupKey(row, state.groupBy.slice(0, index + 1)); const summary = groups.get(key)!; return { key, label: `${dimensionLabels[field]}，${dimensionText(row, field)}`, summary: <span className="plan-analysis-group-summary">{summary.count} 项 <span>计划 {numberText(summary.planQtyTon)} 吨</span><span>订单 {numberText(summary.orderQtyTon)} 吨</span><span>差额 {numberText(summary.varianceQtyTon)} 吨</span><span>达成 {numberText(summary.attainmentRatePct, true)}</span><span>准确 {numberText(summary.accuracyRatePct, true)}</span></span> } })} collapsedGroupKeys={state.collapsed} onToggleGroup={(key) => update({ collapsed: state.collapsed.includes(key) ? state.collapsed.filter((item) => item !== key) : [...state.collapsed, key] })} virtualRows={{ height: 560, rowHeight: 36 }} onRowClick={(row) => openDetail(Object.fromEntries(dimensions.map((field) => [field, dimensionKey(row as DisplayRow, field)])))} />
          : <DataTable ariaLabel="计划分析交叉表" columns={pivotColumns as DataTableColumn[]} rows={pivot.rows as PivotDisplayRow[]} columnSettings={state.columns} onColumnResize={(key, pixelWidth) => update({ columns: { ...state.columns, columns: { ...state.columns.columns, [key]: { ...state.columns.columns?.[key], pixelWidth } } } })} compact empty="没有匹配结果，请调整月份或筛选条件" horizontalWindow virtualRows={{ height: 560, rowHeight: 36 }} />}
      </> : null}
    </Stack>
  </WorkspaceTabsPage>
  <TableColumnSettings open={columnsOpen} onClose={() => setColumnsOpen(false)} columns={shownColumns.map((column) => ({ key: column.key, label: column.title, group: column.groupTitle, required: column.required, pinned: column.pinned, pixelWidth: defaultTableColumnWidth(column) }))} value={state.columns} onChange={(columns) => update({ columns })} />
  <Modal title="个人视图" open={viewsOpen} onClose={() => setViewsOpen(false)}><Stack><Field label="视图名称" value={viewName} onChange={setViewName} maxLength={40} placeholder="例如：华东客户月度复盘" /><HelpTip label="个人视图保存范围" content="保存当前筛选、分组、排序、月份、布局和字段设置，仅在此浏览器的当前账号下使用，不保存业务结果。重命名只修改名称。" />{storageError ? <ErrorState message={storageError} /> : null}{views.length >= 50 && !renameId ? <ErrorState message="最多保存50个视图，请先移除不再使用的视图。" /> : null}<ModalActions><Button icon={<Save size={15} />} disabled={!viewName.trim() || (!renameId && views.length >= 50)} onClick={saveView}>{renameId ? '保存名称' : '保存为新视图'}</Button></ModalActions>{views.map((view) => <div className="plan-analysis-saved-view" key={view.id}><strong>{view.name}</strong><PageActions><Button onClick={() => { selectView(view.id); setViewsOpen(false) }}>打开</Button><Button icon={<Save size={14} />} onClick={() => { if (persistViews(views.map((entry) => entry.id === view.id ? { ...entry, state } : entry))) { drafts.current.set(view.id, state); setViewId(view.id); setViewsOpen(false) } }}>用当前配置更新</Button><Button icon={<Settings2 size={14} />} onClick={() => { setRenameId(view.id); setViewName(view.name) }}>重命名</Button><Button variant="danger" icon={<X size={14} />} aria-label={`删除视图${view.name}`} onClick={() => { if (persistViews(views.filter((entry) => entry.id !== view.id))) { drafts.current.delete(view.id); if (viewId === view.id) selectView(presets[0].id) } }}>删除</Button></PageActions></div>)}</Stack></Modal>
  <Modal title="计划与订单明细" open={Boolean(detail && data)} onClose={() => openDetail(null)}><Stack>{detailRows.length ? <><div className="plan-analysis-detail-title">{dimensions.filter((field) => detail?.[field]).map((field) => dimensionText(detailRows[0], field)).join(' / ')}</div><div className="plan-analysis-detail-metrics">{metrics.map((field) => <div key={field}><span>{metricLabels[field]}{field.endsWith('Ton') ? '（吨）' : ''}</span><strong>{metricText(detailsTotals, field)}</strong></div>)}</div>{detailRows.some((row) => row.planQtyTon === 0) ? <p className="plan-analysis-baseline-warning">含无计划基数的明细，其百分比不计算；计划外订单仍计入整体偏差。</p> : null}{detailRows.some((row) => row.periodStatus !== 'closed') ? <p className="muted">包含截至目前的未结束月份；订单为已登记预计到货，非实际发货，结果会随登记更新。</p> : null}{detailRows.some((row) => row.periodStatus !== 'future' && row.baseline.mode === 'latest_plan_fallback') ? <p className="plan-analysis-baseline-warning">缺少月初冻结记录的部分按最新计划回看。</p> : null}<DataTable ariaLabel="对比来源明细" compact rows={detailSources} columns={[{ key: 'kind', title: '来源', width: 'status', render: (row) => String(row.kind) }, ...dimensions.map((field): DataTableColumn => ({ key: field, title: dimensionLabels[field], width: field === 'month' ? 'date' : 'identity', render: (row) => String(row[field] ?? '待关联') })), { key: 'period', title: '计划周期 / 到货日期', width: 'content', render: (row) => String(row.period) }, { key: 'qty', title: '本月数量（吨）', width: 'quantity', render: (row) => numberText(Number(row.qty)) }, { key: 'basis', title: '依据', width: 'status', render: (row) => String(row.basis) }, { key: 'frozenAt', title: '冻结时间', width: 'date', render: (row) => typeof row.frozenAt === 'string' ? new Date(row.frozenAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—' }]} virtualRows={{ height: 360 }} /></> : <EmptyState title="当前范围内已无对应明细" message="计划或订单已更新，请关闭明细后重新选择。" />}</Stack></Modal>
  </div>
}
