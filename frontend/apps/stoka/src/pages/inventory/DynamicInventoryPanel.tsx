import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownToLine, AlertTriangle, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { replaceSearchParams } from '@trada/shared/navigationState'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Button, Field, FieldFrame, FilterGrid, Panel, PageActions, SelectField, Stack, TextAction, DataTable, SegmentedControl, type DataTableColumn } from '../../components/Primitives'
import { requestErrorStatus, requestJson } from '../../api/client'
import { useAutoDataSync } from '../../hooks/useAutoDataSync'
import { activeProducts, ton } from '../../utils/format'
import { DEFAULT_PLAN_MODEL, PLAN_MODEL_LABELS, type PlanModel } from '../../planModel'
import type { AppData } from '../../types'
import { addInventoryDays, inventoryBusinessDate, inventoryTimestamp, inventoryPeriods, periodBalance, readDynamicState, validInventoryDate, type DynamicInventoryResponse, type DynamicViewState, type DynamicWarehouse, type InventoryEvent } from './dynamicInventory'
import './dynamicInventory.css'

const qty = (value: number | null | undefined) => value == null ? '待确认' : ton(value)
const eventNames = { inbound: '预计到货', order: '订单需求', plan: '剩余计划需求' }

function Quantity({ value }: { value: number | null | undefined }) {
  return <span className={value == null ? 'dynamic-inventory__unknown' : value < 0 ? 'dynamic-inventory__shortage' : undefined}>{qty(value)}</span>
}

function InventoryChart({ warehouse, selectedDate, onSelect }: { warehouse: DynamicWarehouse; selectedDate: string; onSelect: (date: string) => void }) {
  const width = 920, left = 66, right = 900, top = 28, bottom = 230, laneBottom = 310
  const points = warehouse.points
  const balances = points.flatMap((point) => point.balanceQtyTon == null ? [] : [point.balanceQtyTon])
  if (!balances.length) return <EmptyState title="库存资料待确认" message="补齐有效库存基准后才能绘制余量走势；已知到货和需求仍可在明细中查看。" />
  const min = Math.min(0, ...balances), max = Math.max(1, ...balances)
  const x = (index: number) => left + index / Math.max(1, points.length - 1) * (right - left)
  const y = (value: number) => bottom - (value - min) / (max - min) * (bottom - top)
  const demandMax = Math.max(1, ...points.map((point) => Math.max(point.inboundQtyTon ?? 0, point.orderQtyTon, point.planQtyTon)))
  const selectedIndex = points.findIndex((point) => point.date === selectedDate)
  let path = ''
  let continuous = false
  points.forEach((point, index) => {
    if (point.balanceQtyTon == null) { continuous = false; return }
    path += continuous ? ` H${x(index)} V${y(point.balanceQtyTon)}` : ` M${x(index)} ${y(point.balanceQtyTon)}`
    continuous = true
  })
  const selectAt = (clientX: number, rect: DOMRect) => {
    const viewX = (clientX - rect.left) / rect.width * width
    const index = Math.min(points.length - 1, Math.max(0, Math.round((viewX - left) / (right - left) * (points.length - 1))))
    if (points[index]) onSelect(points[index].date)
  }
  return <div>
    <div className="dynamic-inventory__chart-scroll">
    <svg className="dynamic-inventory__chart" viewBox={`0 0 ${width} 350`} role="img" aria-label={`${warehouse.name}预计库存走势图，使用日期滑轨选择日期`}
      onPointerDown={(event) => { event.currentTarget.setPointerCapture?.(event.pointerId); selectAt(event.clientX, event.currentTarget.getBoundingClientRect()) }}
      onPointerMove={(event) => { if (event.buttons === 1) selectAt(event.clientX, event.currentTarget.getBoundingClientRect()) }}>
      <title>{warehouse.name}预计日末余量与到货、订单、计划需求（吨）</title>
      {(min < 0 ? [min, 0, max] : [0, max / 2, max]).map((value, index) => <g key={index}>
        <line x1={left} x2={right} y1={y(value)} y2={y(value)} className="dynamic-inventory__grid" />
        <text x={left - 10} y={y(value) + 4} textAnchor="end">{ton(value)}</text>
      </g>)}
      {min < 0 ? <rect x={left} y={y(0)} width={right - left} height={bottom - y(0)} className="dynamic-inventory__negative-area" /> : null}
      <line x1={left} x2={right} y1={y(0)} y2={y(0)} className="dynamic-inventory__zero" />
      <path d={path} fill="none" className="dynamic-inventory__line" />
      <text x={left} y={254}>当日到货与需求</text>
      {points.map((point, index) => <g key={point.date}>
        {(['inboundQtyTon', 'orderQtyTon', 'planQtyTon'] as const).map((key, category) => {
          const height = (point[key] ?? 0) / demandMax * 42
          const barWidth = Math.max(2, Math.min(6, (right - left) / points.length / 4))
          return height > 0 ? <rect key={key} x={x(index) + (category - 1.5) * barWidth} y={laneBottom - height} width={barWidth} height={height} className={`dynamic-inventory__bar--${category}`} /> : null
        })}
      </g>)}
      {[...new Set([0, Math.round((points.length - 1) / 3), Math.round((points.length - 1) * 2 / 3), points.length - 1])].map((index) => <text key={index} x={x(index)} y={337} textAnchor="middle">{points[index]?.date.slice(5)}</text>)}
      {selectedIndex >= 0 ? <line x1={x(selectedIndex)} x2={x(selectedIndex)} y1={top} y2={laneBottom + 4} className="dynamic-inventory__cursor" /> : null}
    </svg>
    </div>
    <div className="dynamic-inventory__legend"><span>━ 预计日末余量</span><span className="dynamic-inventory__inbound">■ 预计到货</span><span className="dynamic-inventory__orders">■ 订单需求</span><span className="dynamic-inventory__plans">■ 剩余计划需求</span></div>
  </div>
}

export function DynamicInventoryPanel({ data, planModel = DEFAULT_PLAN_MODEL }: { data: AppData; planModel?: PlanModel }) {
  const today = inventoryBusinessDate()
  const [state, setState] = useState(() => readDynamicState(window.location.search, today))
  const products = activeProducts(data)
  const productId = products.some((product) => product.id === state.productId) ? state.productId : products[0]?.id ?? ''
  const [result, setResult] = useState<{ key: string; data: DynamicInventoryResponse | null; error: string }>({ key: '', data: null, error: '' })
  const [loading, setLoading] = useState(false)
  const generation = useRef(0)
  const controller = useRef<AbortController | null>(null)
  const requestKey = `${productId}:${state.days}:${planModel}`
  const load = useCallback(async () => {
    if (!productId) return
    const run = ++generation.current
    controller.current?.abort()
    const abort = new AbortController()
    controller.current = abort
    setLoading(true)
    try {
      const query = new URLSearchParams({ productId, days: String(state.days), planModel })
      const response = await requestJson<DynamicInventoryResponse>(`/api/inspection/dynamic-inventory?${query}`, { signal: abort.signal })
      if (generation.current === run) setResult({ key: requestKey, data: response, error: '' })
    } catch (error) {
      const status = requestErrorStatus(error)
      const retain = status === null || status >= 500
      if (generation.current === run && !abort.signal.aborted) setResult((previous) => ({ key: requestKey, data: retain && previous.key === requestKey ? previous.data : null, error: error instanceof Error ? error.message : '动态库存读取失败' }))
    } finally {
      if (generation.current === run) setLoading(false)
    }
  }, [productId, state.days, planModel, requestKey])
  const cancelRequests = useCallback(() => {
    generation.current++
    controller.current?.abort()
  }, [])
  useEffect(() => {
    void load()
    return cancelRequests
  }, [load, cancelRequests])
  useAutoDataSync(load)
  useEffect(() => {
    const read = () => setState(readDynamicState(window.location.search, today))
    window.addEventListener('popstate', read)
    return () => window.removeEventListener('popstate', read)
  }, [today])
  const response = result.key === requestKey ? result.data : null
  const warehouses = response?.warehouses ?? []
  const warehouse = warehouses.find((row) => row.warehouseId === state.warehouseId) ?? warehouses[0]
  const dates = warehouses[0]?.points.map((point) => point.date) ?? []
  const date = dates.includes(state.date) ? state.date : dates[0] ?? state.date
  const index = Math.max(0, dates.indexOf(date))
  const point = warehouse?.points[index]
  useEffect(() => {
    replaceSearchParams({ diSku: productId || null, diWh: warehouse?.warehouseId ?? (state.warehouseId || null), diDate: date, diDays: String(state.days), diMode: state.mode })
  }, [productId, warehouse?.warehouseId, state.warehouseId, date, state.days, state.mode])
  function change(patch: Partial<DynamicViewState>) { setState((current) => ({ ...current, ...patch })) }
  const selectDate = (value: string) => {
    if (validInventoryDate(value) && dates.length) change({ date: value < dates[0] ? dates[0] : value > dates[dates.length - 1] ? dates[dates.length - 1] : value })
  }
  const periods = useMemo(() => inventoryPeriods(response?.warehouses[0]?.points ?? [], state.mode === 'week' ? 'week' : 'day'), [response, state.mode])
  const rows = warehouses.map((row) => ({ ...row, key: row.warehouseId, point: row.points[index] }))
  const firstShortage = warehouse?.points.find((row) => row.balanceQtyTon !== null && row.balanceQtyTon < 0)
  const nextInbound = warehouse?.points.find((row) => row.date >= date && (row.inboundQtyTon ?? 0) > 0)
  const chooseWarehouse = (row: DynamicWarehouse) => change({ warehouseId: row.warehouseId })
  const snapshotColumns: DataTableColumn<typeof rows[number]>[] = [
    { key: 'warehouse', title: '港口大仓', width: 'identity', render: (row) => <TextAction onClick={() => chooseWarehouse(row)} aria-pressed={row.warehouseId === warehouse?.warehouseId}>{row.name}{row.warehouseId === warehouse?.warehouseId ? ' · 已选' : ''}</TextAction> },
    { key: 'opening', title: '当日期初', width: 'quantity', render: (row) => row.point?.isInventoryBaseline ? '—' : <Quantity value={row.point?.openingQtyTon} /> },
    { key: 'inbound', title: '预计入仓＋', width: 'quantity', render: (row) => row.point?.isInventoryBaseline ? '已含在盘点中' : qty(row.point?.inboundQtyTon) },
    { key: 'orders', title: '订单需求−', width: 'quantity', render: (row) => row.point?.isInventoryBaseline ? '不重复扣减' : qty(row.point?.orderQtyTon) },
    { key: 'plans', title: '剩余计划需求−', width: 'quantity', render: (row) => row.point?.isInventoryBaseline ? '不重复扣减' : qty(row.point?.planQtyTon) },
    { key: 'balance', title: '日末可用余量', width: 'quantity', render: (row) => <TextAction onClick={() => chooseWarehouse(row)}><Quantity value={row.point?.balanceQtyTon} /></TextAction> },
    { key: 'status', title: '数据说明', width: 'wide-content', render: (row) => row.point?.isInventoryBaseline ? '日终盘点可用基准' : row.warning ?? (row.point?.balanceQtyTon == null ? '待确认' : row.point.balanceQtyTon < 0 ? '预测缺口' : '已知数据推演') },
  ]
  const matrixColumns: DataTableColumn<typeof rows[number]>[] = [snapshotColumns[0], ...periods.map((period): DataTableColumn<typeof rows[number]> => ({
    key: period.key, title: period.label, width: 'quantity', render: (row) => {
      const value = periodBalance(row.points, period.start, period.end)
      return <TextAction onClick={() => change({ warehouseId: row.warehouseId, date: row.points[period.end].date })}>
        <span><Quantity value={value.balance} />{state.mode === 'week' && value.firstShortage ? <small className="dynamic-inventory__shortage">{value.firstShortage.slice(5)} 起曾有缺口</small> : null}</span>
      </TextAction>
    },
  }))]
  return <Stack>
    <Panel title="动态库存" hint="单位：吨；负数表示预测缺口。" titleHint="以各仓日终盘点的可用库存为基准，从次日起推演。">
      <FilterGrid>
        <SelectField label="产品 / SKU" required wrapOptionLabels value={productId} onChange={(value) => change({ productId: value })} options={products.map((product) => ({ value: product.id, label: product.product_name }))} />
        <SelectField label="推演范围" required value={String(state.days)} onChange={(value) => change({ days: value === '90' ? 90 : value === '60' ? 60 : 30 })} options={[30, 60, 90].map((days) => ({ value: String(days), label: `未来 ${days} 天` }))} sortOptions={false} />
        <SelectField label="查看仓库走势" required wrapOptionLabels value={warehouse?.warehouseId ?? ''} onChange={(value) => change({ warehouseId: value })} options={warehouses.map((row) => ({ value: row.warehouseId, label: row.name }))} />
      </FilterGrid>
      <div className="dynamic-inventory__metadata">计划口径：{PLAN_MODEL_LABELS[planModel]} · 已保存的计划放大仅作用于剩余计划</div>
    </Panel>
    {!productId ? <EmptyState title="暂无可推演的产品" /> : null}
    {result.key === requestKey && result.error ? <ErrorState message={response ? `刷新失败，当前显示上次结果，数据待确认。${result.error}` : result.error} action={<Button onClick={() => void load()}>重新读取</Button>} /> : null}
    {productId && !response && loading ? <LoadingState message="正在读取各仓库动态库存…" /> : null}
    {response ? <>
      <div className="dynamic-inventory__metadata">
        数据读取（北京时间）：{inventoryTimestamp(response.generatedAt)} · 在途快照：{response.transitSnapshot?.snapshotDate ?? '未提供，预计供给待确认'}
        {response.scoped ? <strong>当前按获准客户范围推演，不能代表整仓全部需求。</strong> : null}
        {response.transitWarning ? <strong>{response.transitWarning}</strong> : null}
      </div>
      {!warehouses.length ? <EmptyState title="暂无可推演的仓库" message="请核对仓库启用状态和当前账号可查看的产品范围。" /> : <>
        <Panel title="选择日期" hint={`${response.from} 至 ${response.to} · ${date} 预计日末余量`}>
          <div className="dynamic-inventory__date-controls">
            <Field label="所选日期" type="date" value={date} onChange={selectDate} />
            <PageActions>
              <Button icon={<ChevronLeft size={16} />} disabled={index === 0} onClick={() => selectDate(dates[index - 1])}>前一天</Button>
              <Button onClick={() => selectDate(response.today)}>今天</Button>
              <Button icon={<ChevronRight size={16} />} disabled={index >= dates.length - 1} onClick={() => selectDate(dates[index + 1])}>后一天</Button>
              <Button icon={<RefreshCw size={16} />} disabled={loading} onClick={() => void load()}>刷新数据</Button>
            </PageActions>
          </div>
          <FieldFrame label={`拖动日期 · ${date}`} className="dynamic-inventory__slider-field">
            <input type="range" min={0} max={Math.max(0, dates.length - 1)} step={1} value={index} aria-label="拖动日期" aria-valuetext={date} onChange={(event) => selectDate(dates[Number(event.target.value)])} />
          </FieldFrame>
          <div className="dynamic-inventory__markers" aria-label="选中仓库到货与缺口日期">
            {warehouse?.points.map((item, markerIndex) => {
              const shortage = item.date === firstShortage?.date
              if (!shortage && !(item.inboundQtyTon !== null && item.inboundQtyTon > 0)) return null
              const label = `${item.date} · ${shortage ? '首次预测缺口' : `预计到货 ${qty(item.inboundQtyTon)} 吨`}`
              return <TextAction key={item.date} title={label} aria-label={label} className={shortage ? 'dynamic-inventory__marker dynamic-inventory__shortage' : 'dynamic-inventory__marker dynamic-inventory__inbound'} style={{ left: `${markerIndex / Math.max(1, dates.length - 1) * 100}%`, top: shortage ? 0 : 24 + Math.floor(markerIndex / 7) % 2 * 24 }} onClick={() => selectDate(item.date)}>
                {shortage ? <AlertTriangle size={15} /> : <ArrowDownToLine size={15} />}
              </TextAction>
            })}
          </div>
          <div className="dynamic-inventory__endpoints"><span>{response.from}</span><span>{response.to}</span></div>
          <PageActions>
            {nextInbound ? <Button onClick={() => selectDate(nextInbound.date)}>{warehouse?.name}下次到货 · {nextInbound.date}</Button> : null}
            {firstShortage ? <Button onClick={() => selectDate(firstShortage.date)}>{warehouse?.name}首次缺口 · {firstShortage.date}</Button> : null}
          </PageActions>
        </Panel>
        <Panel title={state.mode === 'snapshot' ? `${date} · 各仓动态库存` : '各仓周期余量'} titleHint="点击仓库或余量查看走势与来源；日期切换不会重新起算库存。">
          <SegmentedControl label="库存展示方式" value={state.mode} onChange={(value) => change({ mode: value as DynamicViewState['mode'] })} options={[{ value: 'snapshot', label: '所选日期' }, { value: 'day', label: '按日表格' }, { value: 'week', label: '按周表格' }]} />
          <DataTable ariaLabel="各仓动态库存表" rows={rows} columns={(state.mode === 'snapshot' ? snapshotColumns : matrixColumns) as DataTableColumn[]} />
          {state.mode === 'week' ? <p className="dynamic-inventory__metadata">每格为所示周期最后一天余量；“曾有缺口”保留周内断供提示，首尾周可能不足七天。</p> : null}
        </Panel>
        {warehouse && point ? <Panel title={`${warehouse.name} · 库存走势与变动`} hint={`日终盘点基线：${warehouse.inventoryDate ?? '待确认'} · 预测起算日：${warehouse.projectionStartDate ?? '待确认'} · 库存更新：${warehouse.inventoryUpdatedAt ? inventoryTimestamp(warehouse.inventoryUpdatedAt) : '待确认'}`}>
          {warehouse.warning ? <p className="dynamic-inventory__warning">{warehouse.warning}</p> : null}
          <p className="dynamic-inventory__metadata">可用基准为实盘库存扣除已分配与冻结量。盘点日及之前的订单、计划与到货不再计入；次日起按船期可入仓日增加在途供给，扣减订单和未被订单接管的剩余计划。当前周度船期以对应周日计入。</p>
          {warehouse.carriedInEstimate ? <div className="dynamic-inventory__equation" aria-label="今日起点推演依据">
            <strong>{warehouse.projectionStartDate === response.today ? '今天期初承接昨日盘点可用量' : '今天的期初是估算值'}</strong>
            {warehouse.projectionStartDate === response.today ? <p>从今天起计算变动，昨日及之前的需求不再扣减。</p> : <p>{warehouse.projectionStartDate} 至 {addInventoryDays(response.today, -1)} 按当前已知计划、订单和在途推演，不能作为历史实际收发记录。</p>}
            {warehouse.inventoryDate} 库存基准 {qty(warehouse.rollforwardOpeningQtyTon)} ＋ 期间到货 {qty(warehouse.rollforwardInboundQtyTon)} − 期间订单 {qty(warehouse.rollforwardOrderQtyTon)} − 期间剩余计划 {qty(warehouse.rollforwardPlanQtyTon)} ＝ 今天预计期初 <Quantity value={warehouse.openingQtyTon} /> 吨
          </div> : null}
          <InventoryChart warehouse={warehouse} selectedDate={date} onSelect={selectDate} />
          <div className="dynamic-inventory__equation" aria-live="polite">{point.isInventoryBaseline ? <>{date} 日终盘点可用基准：<Quantity value={point.balanceQtyTon} /> 吨；从 {warehouse.projectionStartDate} 起计算变动，当天需求不再扣减。</> : <>{date}：期初 {qty(point.openingQtyTon)} ＋ 入仓 {qty(point.inboundQtyTon)} − 订单 {qty(point.orderQtyTon)} − 剩余计划 {qty(point.planQtyTon)} ＝ 日末 <Quantity value={point.balanceQtyTon} /> 吨</>}</div>
          <DataTable ariaLabel="所选日期变动明细" rows={point.events.map((event, eventIndex) => ({ ...event, key: `${event.type}:${event.id}:${eventIndex}` }))} columns={[
            { key: 'type', title: '变动类型', width: 'status', render: (row) => eventNames[row.type as InventoryEvent['type']] },
            { key: 'label', title: '来源说明', width: 'wide-content', render: (row) => String(row.label) },
            { key: 'qty', title: '数量（吨）', width: 'quantity', render: (row) => `${row.type === 'inbound' ? '+' : '−'}${qty(row.qtyTon as number)}` },
          ]} />
        </Panel> : null}
      </>}
    </> : null}
  </Stack>
}
