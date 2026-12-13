import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { replaceSearchParams } from '@trada/shared/navigationState'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Button, Field, FieldFrame, FilterGrid, Panel, PageActions, SelectField, Stack, TextAction, DataTable, SegmentedControl, type DataTableColumn } from '../../components/Primitives'
import { requestErrorMessage, requestErrorStatus, requestJson } from '../../api/client'
import { useAutoDataSync } from '../../hooks/useAutoDataSync'
import {
  readActiveStokaAuthUserId,
  readCachedStokaEndpoint,
  writeCachedStokaEndpoint,
} from '../../sessionDataCache'
import { planningProducts, ton } from '../../utils/format'
import { DEFAULT_PLAN_MODEL, type PlanModel } from '../../planModel'
import type { AppData } from '../../types'
import { addInventoryDays, inventoryBusinessDate, inventoryPeriods, periodBalance, readDynamicState, validInventoryDate, type DynamicInventoryResponse, type DynamicViewState, type DynamicWarehouse, type InventoryEvent } from './dynamicInventory'
import { InventoryChart } from './InventoryChart'
import './dynamicInventory.css'

const qty = (value: number | null | undefined) => value == null ? '待确认' : ton(value)
const eventNames = { inbound: '预计到货', order: '订单需求', plan: '计划需求' }

function Quantity({ value }: { value: number | null | undefined }) {
  return <span className={value == null ? 'dynamic-inventory__unknown' : value < 0 ? 'dynamic-inventory__shortage' : undefined}>{qty(value)}</span>
}

export function DynamicInventoryPanel({ data, planModel = DEFAULT_PLAN_MODEL }: { data: AppData; planModel?: PlanModel }) {
  const today = inventoryBusinessDate()
  const [state, setState] = useState(() => readDynamicState(window.location.search, today))
  const products = planningProducts(data)
  const productId = products.some((product) => product.id === state.productId) ? state.productId : products[0]?.id ?? ''
  const requestKey = `${productId}:${state.days}:${planModel}`
  const cacheEndpointKey = productId ? `/api/inspection/dynamic-inventory:${requestKey}` : ''
  const [result, setResult] = useState<{ key: string; data: DynamicInventoryResponse | null; error: string }>(() => {
    if (!cacheEndpointKey) return { key: '', data: null, error: '' }
    const cached = readCachedStokaEndpoint<DynamicInventoryResponse>(readActiveStokaAuthUserId(), cacheEndpointKey)
    return cached ? { key: requestKey, data: cached.data, error: '' } : { key: '', data: null, error: '' }
  })
  const [loading, setLoading] = useState(false)
  const generation = useRef(0)
  const controller = useRef<AbortController | null>(null)
  const load = useCallback(async () => {
    if (!productId) return
    const run = ++generation.current
    controller.current?.abort()
    const abort = new AbortController()
    controller.current = abort
    const authUserId = readActiveStokaAuthUserId()
    const cached = readCachedStokaEndpoint<DynamicInventoryResponse>(authUserId, cacheEndpointKey)
    if (cached) {
      setResult((previous) => (previous.key === requestKey && previous.data ? previous : { key: requestKey, data: cached.data, error: '' }))
    } else {
      setLoading(true)
    }
    try {
      const query = new URLSearchParams({ productId, days: String(state.days), planModel })
      const response = await requestJson<DynamicInventoryResponse>(`/api/inspection/dynamic-inventory?${query}`, { signal: abort.signal })
      if (generation.current === run) {
        writeCachedStokaEndpoint(readActiveStokaAuthUserId(), cacheEndpointKey, response)
        setResult({ key: requestKey, data: response, error: '' })
      }
    } catch (error) {
      const status = requestErrorStatus(error)
      const retain = status === null || status >= 500
      if (generation.current === run && !abort.signal.aborted) setResult((previous) => ({ key: requestKey, data: retain && previous.key === requestKey ? previous.data : null, error: requestErrorMessage(error, '动态库存读取失败') }))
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
    { key: 'warehouse', title: '港口大仓', width: 'identity', render: (row) => <><TextAction onClick={() => chooseWarehouse(row)} aria-pressed={row.warehouseId === warehouse?.warehouseId}>{row.name}{row.warehouseId === warehouse?.warehouseId ? '，已选' : ''}</TextAction>{row.warning ? <span className="dynamic-inventory__row-status" title={row.warning}><span>{row.point?.balanceQtyTon == null ? '资料待确认' : '含历史估算'}</span></span> : null}</> },
    { key: 'opening', title: '当日期初', width: 'quantity', numeric: true, render: (row) => row.point?.isInventoryBaseline ? '—' : <Quantity value={row.point?.openingQtyTon} /> },
    { key: 'inbound', title: '预计入仓＋', width: 'quantity', numeric: true, render: (row) => row.point?.isInventoryBaseline ? '已含在盘点中' : qty(row.point?.inboundQtyTon) },
    { key: 'orders', title: '订单需求−', width: 'quantity', numeric: true, render: (row) => row.point?.isInventoryBaseline ? '不重复扣减' : qty(row.point?.orderQtyTon) },
    { key: 'plans', title: '计划需求−', width: 'quantity', numeric: true, render: (row) => row.point?.isInventoryBaseline ? '不重复扣减' : qty(row.point?.planQtyTon) },
    { key: 'balance', title: '日末可用余量', width: 'quantity', numeric: true, render: (row) => <><TextAction onClick={() => chooseWarehouse(row)}><Quantity value={row.point?.balanceQtyTon} /></TextAction>{row.point?.isInventoryBaseline ? <small className="dynamic-inventory__baseline">日终盘点库存</small> : null}</> },
  ]
  const matrixColumns: DataTableColumn<typeof rows[number]>[] = [snapshotColumns[0], ...periods.map((period): DataTableColumn<typeof rows[number]> => ({
    key: period.key, title: period.label, width: 'quantity', numeric: true, render: (row) => {
      const value = periodBalance(row.points, period.start, period.end)
      return <TextAction onClick={() => change({ warehouseId: row.warehouseId, date: row.points[period.end].date })}>
        <span><Quantity value={value.balance} />{state.mode === 'week' && value.firstShortage ? <small className="dynamic-inventory__shortage">{value.firstShortage.slice(5)} 起曾有缺口</small> : null}</span>
      </TextAction>
    },
  }))]
  return <Stack>
    <Panel title="库存预测">
      <FilterGrid>
        <SelectField label="产品 / SKU" required wrapOptionLabels sortOptions={false} value={productId} onChange={(value) => change({ productId: value })} options={products.map((product) => ({ value: product.id, label: product.product_name }))} />
        <SelectField label="推演范围" required value={String(state.days)} onChange={(value) => change({ days: value === '90' ? 90 : value === '60' ? 60 : 30 })} options={[30, 60, 90].map((days) => ({ value: String(days), label: `未来 ${days} 天` }))} sortOptions={false} />
        <SelectField label="查看仓库走势" required wrapOptionLabels value={warehouse?.warehouseId ?? ''} onChange={(value) => change({ warehouseId: value })} options={warehouses.map((row) => ({ value: row.warehouseId, label: row.name }))} />
      </FilterGrid>
    </Panel>
    {!productId ? <EmptyState title="暂无可推演的产品" /> : null}
    {result.key === requestKey && result.error ? <ErrorState message={response ? `刷新失败，当前显示上次结果，数据待确认。${result.error}` : result.error} action={<Button onClick={() => void load()}>重新读取</Button>} /> : null}
    {productId && !response && loading ? <LoadingState message="正在读取各仓库动态库存…" /> : null}
    {response ? <>
      {(response.scoped || response.transitWarning) ? (
        <div className="dynamic-inventory__metadata">
          {response.scoped ? <strong>当前按获准客户范围推演，不能代表整仓全部需求。</strong> : null}
          {response.transitWarning ? <strong>{response.transitWarning}</strong> : null}
        </div>
      ) : null}
      {!warehouses.length ? <EmptyState title="暂无可推演的仓库" message="请核对仓库启用状态和当前账号可查看的产品范围。" /> : <>
        <Panel title={`${warehouse?.name}，库存走势与变动`} hint={`日终盘点基线：${warehouse?.inventoryDate ?? '待确认'}，预测起算日：${warehouse?.projectionStartDate ?? '待确认'}`}>
          <div className="dynamic-inventory__date-controls">
            <Field label="所选日期" type="date" value={date} onChange={selectDate} />
            <PageActions>
              <Button icon={<ChevronLeft size={16} />} disabled={index === 0} onClick={() => selectDate(dates[index - 1])}>前一天</Button>
              <Button onClick={() => selectDate(response.today)}>今天</Button>
              <Button icon={<ChevronRight size={16} />} disabled={index >= dates.length - 1} onClick={() => selectDate(dates[index + 1])}>后一天</Button>
              <Button icon={<RefreshCw size={16} />} disabled={loading} onClick={() => void load()}>刷新数据</Button>
            </PageActions>
          </div>
          <FieldFrame label={`拖动日期，${date}`} className="dynamic-inventory__slider-field">
            <input type="range" min={0} max={Math.max(0, dates.length - 1)} step={1} value={index} aria-label="拖动日期" aria-valuetext={date} onChange={(event) => selectDate(dates[Number(event.target.value)])} />
          </FieldFrame>
          {warehouse ? <InventoryChart warehouse={warehouse} selectedDate={date} onSelect={selectDate} /> : null}
          <PageActions>
            {nextInbound ? <Button onClick={() => selectDate(nextInbound.date)}>{warehouse?.name}下次到货，{nextInbound.date}</Button> : null}
            {firstShortage ? <Button onClick={() => selectDate(firstShortage.date)}>{warehouse?.name}首次缺口，{firstShortage.date}</Button> : null}
          </PageActions>
        </Panel>
        <Panel title={state.mode === 'snapshot' ? `${date}，各仓动态库存` : '各仓周期余量'}>
          <SegmentedControl ariaLabel="库存展示方式" mode="group" value={state.mode} onChange={(value) => change({ mode: value as DynamicViewState['mode'] })} options={[{ value: 'snapshot', label: '所选日期' }, { value: 'day', label: '按日表格' }, { value: 'week', label: '按周表格' }]} />
          <DataTable tableId="stoka.inventory_forecast.matrix" viewMode="full" resizable ariaLabel="各仓动态库存表" rows={rows} columns={(state.mode === 'snapshot' ? snapshotColumns : matrixColumns) as DataTableColumn[]} />
        </Panel>
        {warehouse && point ? <Panel title={`${date}，库存变动明细`}>
          {warehouse.warning ? <p className="dynamic-inventory__warning">{warehouse.warning}</p> : null}
          {warehouse.carriedInEstimate ? <div className="dynamic-inventory__equation" aria-label="今日起点推演依据">
            <strong>{warehouse.projectionStartDate === response.today ? '今天期初承接昨日盘点库存' : '今天的期初是估算值'}</strong>
            {warehouse.projectionStartDate === response.today ? <p>从今天起计算变动，昨日及之前的需求不再扣减。</p> : <p>{warehouse.projectionStartDate} 至 {addInventoryDays(response.today, -1)} 按当前已知计划、订单和在途推演，不能作为历史实际收发记录。</p>}
            {warehouse.inventoryDate} 日终库存 {qty(warehouse.rollforwardOpeningQtyTon)} ＋ 期间到货 {qty(warehouse.rollforwardInboundQtyTon)} − 期间订单 {qty(warehouse.rollforwardOrderQtyTon)} − 期间剩余计划 {qty(warehouse.rollforwardPlanQtyTon)} ＝ 今天预计期初 <Quantity value={warehouse.openingQtyTon} /> 吨
          </div> : null}
          <div className="dynamic-inventory__equation" aria-live="polite">{point.isInventoryBaseline ? <>{date} 日终盘点库存：<Quantity value={point.balanceQtyTon} /> 吨；从 {warehouse.projectionStartDate} 起计算变动，当天需求不再扣减。</> : <>{date}：期初 {qty(point.openingQtyTon)} ＋ 入仓 {qty(point.inboundQtyTon)} − 订单 {qty(point.orderQtyTon)} − 剩余计划 {qty(point.planQtyTon)} ＝ 日末 <Quantity value={point.balanceQtyTon} /> 吨</>}</div>
          <DataTable tableId="stoka.inventory_forecast.events" viewMode="compact" ariaLabel="所选日期变动明细" rows={point.events.map((event, eventIndex) => ({ ...event, key: `${event.type}:${event.id}:${eventIndex}` }))} columns={[
            { key: 'type', title: '变动类型', width: 'status', render: (row) => eventNames[row.type as InventoryEvent['type']] },
            { key: 'label', title: '来源说明', width: 'wide-content', render: (row) => String(row.label) },
            { key: 'qty', title: '数量（吨）', width: 'quantity', numeric: true, render: (row) => `${row.type === 'inbound' ? '+' : '−'}${qty(row.qtyTon as number)}` },
          ]} />
        </Panel> : null}
      </>}
    </> : null}
  </Stack>
}
