import { useEffect, useMemo, useState } from 'react'
import { Edit3, Plus, Trash2 } from 'lucide-react'
import { DemandRow, AppData } from '../../types'
import { postJson, patchJson, deleteJson } from '../../api/client'
import { dateOnly, todayLocalDate, n, numberInputText, ton, box, demandRangeText, customerName, cleanDcDisplay, activeCustomers, includeSelectedById, customerDcs, allCustomerDcs, customerProducts, demandSourceLabel, demandTierLabel, granularityLabel } from '../../utils/format'
import { Page, Panel, Modal, DataTable, Field, SelectField, Message } from '../../components/Primitives'
import { pruneSelection, toggleAllSelection, toggleSelection } from '../../demandBulkSelection'
import { Badge } from '../../components/Badge'
export function DemandPage({ data, reload, onOpenOutbound }: { data: AppData; reload: () => Promise<void>; onOpenOutbound?: () => void }) {
  const customerOptions = activeCustomers(data)
  const defaultCustomerId = customerOptions[0]?.id ?? ''
  const defaultHistoricalCustomerId = customerOptions.find((row) => row.demand_mode === 'historical_manual')?.id ?? defaultCustomerId
  const blankForm = {
    id: '',
    customerId: defaultCustomerId,
    dcId: '',
    productId: '',
    demandTier: 'rough_midterm',
    granularity: 'month',
    demandStartDate: todayLocalDate(),
    demandEndDate: todayLocalDate(),
    quantityTon: '',
  }
  const blankHistoricalForm = {
    customerId: defaultHistoricalCustomerId,
    dcId: '',
    productId: '',
    demandStartDate: todayLocalDate(),
    demandEndDate: todayLocalDate(),
    lastYearQtyTon: '',
    twoYearsAgoQtyTon: '',
    manualAdjustmentRate: '0',
  }
  const [form, setForm] = useState(blankForm)
  const [historicalForm, setHistoricalForm] = useState(blankHistoricalForm)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [activeDemandSection, setActiveDemandSection] = useState<'plan' | 'actual'>('plan')
  const [activeDemandTab, setActiveDemandTab] = useState<'rough_midterm' | 'detailed_nearterm' | 'actual_pickup' | 'effective'>('rough_midterm')
  const [showModal, setShowModal] = useState(false)
  const [showHistoricalModal, setShowHistoricalModal] = useState(false)
  const [message, setMessage] = useState('')
  const [selectedDemandIds, setSelectedDemandIds] = useState<string[]>([])
  const demandCustomerOptions = includeSelectedById(customerOptions, data.customers, form.customerId)
  const dcOptions = includeSelectedById(customerDcs(data, form.customerId), allCustomerDcs(data, form.customerId), form.dcId)
  const productOptions = includeSelectedById(customerProducts(data, form.customerId), data.products, form.productId)
  const isCustomerTotalEstimate = !editingId && form.demandTier === 'rough_midterm'
  const historicalDcOptions = customerDcs(data, historicalForm.customerId)
  const historicalProductOptions = customerProducts(data, historicalForm.customerId)
  const historicalBase = (n(historicalForm.lastYearQtyTon) + n(historicalForm.twoYearsAgoQtyTon)) / 2
  const historicalFinal = historicalBase * (1 + n(historicalForm.manualAdjustmentRate) / 100)
  const rowsByDate = useMemo(
    () => [...data.demands].sort((a, b) => `${a.demand_start_date ?? a.demand_date}${a.customer_name}${a.dc_name}`.localeCompare(`${b.demand_start_date ?? b.demand_date}${b.customer_name}${b.dc_name}`)),
    [data.demands],
  )
  const visibleDemandRows = useMemo(
    () => activeDemandSection === 'actual'
      ? rowsByDate.filter((row) => row.demand_tier === 'actual_pickup')
      : activeDemandTab === 'effective'
        ? []
        : rowsByDate.filter((row) => row.demand_tier === activeDemandTab),
    [activeDemandSection, activeDemandTab, rowsByDate],
  )
  const visibleDemandIds = useMemo(() => visibleDemandRows.map((row) => row.id), [visibleDemandRows])
  const selectedDemandCount = selectedDemandIds.length
  const allVisibleDemandsSelected = visibleDemandIds.length > 0 && visibleDemandIds.every((id) => selectedDemandIds.includes(id))

  useEffect(() => {
    if (!form.customerId && customerOptions[0]) {
      setForm((prev) => ({ ...prev, customerId: customerOptions[0].id }))
    }
  }, [customerOptions, form.customerId])

  useEffect(() => {
    if (!historicalForm.customerId && defaultHistoricalCustomerId) {
      setHistoricalForm((prev) => ({ ...prev, customerId: defaultHistoricalCustomerId }))
    }
  }, [defaultHistoricalCustomerId, historicalForm.customerId])

  useEffect(() => {
    const availableIds = data.demands.map((row) => row.id)
    setSelectedDemandIds((prev) => {
      const next = pruneSelection(prev, availableIds)
      return next.length === prev.length ? prev : next
    })
  }, [data.demands])

  function openCreate() {
    setEditingId(null)
    const demandTier = activeDemandTab === 'effective' ? 'rough_midterm' : activeDemandTab
    setForm({
      ...blankForm,
      customerId: defaultCustomerId,
      demandTier,
      granularity: demandTier === 'rough_midterm' ? 'month' : demandTier === 'detailed_nearterm' ? 'week' : 'day',
      demandStartDate: todayLocalDate(),
      demandEndDate: todayLocalDate(),
    })
    setShowModal(true)
  }

  function openHistoricalCreate() {
    setHistoricalForm({
      ...blankHistoricalForm,
      customerId: defaultHistoricalCustomerId,
      demandStartDate: todayLocalDate(),
      demandEndDate: todayLocalDate(),
    })
    setShowHistoricalModal(true)
  }

  function openEdit(row: DemandRow) {
    setEditingId(row.id)
    setForm({
      id: row.id,
      customerId: row.customer_id,
      dcId: row.dc_id,
      productId: row.product_id,
      demandTier: row.demand_tier ?? (row.demand_type === 'estimated' ? 'rough_midterm' : 'detailed_nearterm'),
      granularity: row.granularity ?? 'day',
      demandStartDate: dateOnly(row.demand_start_date ?? row.demand_date),
      demandEndDate: dateOnly(row.demand_end_date ?? row.demand_date),
      quantityTon: numberInputText(row.quantity_ton),
    })
    setShowModal(true)
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    try {
      const payload = {
        customerId: form.customerId,
        dcId: isCustomerTotalEstimate ? undefined : form.dcId,
        productId: form.productId,
        demandTier: form.demandTier,
        granularity: form.granularity,
        demandStartDate: form.demandStartDate,
        demandEndDate: form.demandEndDate,
        quantityTon: form.quantityTon,
      }
      if (editingId) {
        await patchJson(`/api/demands/${editingId}`, payload)
      } else {
        await postJson('/api/demands', payload)
      }
      await reload()
      setShowModal(false)
      setMessage(editingId ? '需求已更新' : isCustomerTotalEstimate ? '预估需求已分摊到 DC' : '需求已新增')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function submitHistorical(event: React.FormEvent) {
    event.preventDefault()
    setMessage('')
    try {
      await postJson('/api/historical-forecasts', historicalForm)
      await reload()
      setShowHistoricalModal(false)
      setMessage('历史预测需求已生成')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function deleteDemand(row: DemandRow) {
    setMessage('')
    if (!window.confirm(`确认删除 ${row.customer_name} ${demandRangeText(row)} 的需求？`)) return
    try {
      await deleteJson(`/api/demands/${row.id}`)
      await reload()
      setMessage('需求已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
  }

  async function deleteSelectedDemands() {
    setMessage('')
    if (selectedDemandIds.length === 0) return
    const idsToDelete = [...selectedDemandIds]
    if (!window.confirm(`确认删除选中的 ${idsToDelete.length} 条客户需求？`)) return
    try {
      await Promise.all(idsToDelete.map((id) => deleteJson(`/api/demands/${id}`)))
      await reload()
      setSelectedDemandIds([])
      setMessage(`已删除 ${idsToDelete.length} 条需求`)
    } catch (error) {
      await reload().catch(() => null)
      setMessage(error instanceof Error ? error.message : '批量删除失败')
    }
  }

  return (
    <Page
      eyebrow="DEMAND"
      title="客户需求管理"
      action={(
        <div className="page-actions">
          {activeDemandSection === 'plan' ? (
            <>
              <button className="secondary-button" type="button" onClick={openHistoricalCreate}><Plus size={15} />历史/人工调整</button>
              <button className="primary-button" type="button" onClick={openCreate}><Plus size={15} />新增需求</button>
            </>
          ) : (
            <button className="primary-button" type="button" onClick={onOpenOutbound}><Plus size={15} />打开出库登记</button>
          )}
        </div>
      )}
    >
      <div className="stack">
        <Message value={message} />
        <div className="result-tabs" role="tablist" aria-label="需求模块">
          {[
            { id: 'plan', label: '计划录入' },
            { id: 'actual', label: '实际提货' },
          ].map((tab) => (
            <button
              key={tab.id}
              className={activeDemandSection === tab.id ? 'result-tab result-tab--active' : 'result-tab'}
              type="button"
              role="tab"
              aria-selected={activeDemandSection === tab.id}
              onClick={() => setActiveDemandSection(tab.id as typeof activeDemandSection)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <Modal title={editingId ? '编辑客户需求' : '新增客户需求'} open={showModal} onClose={() => setShowModal(false)}>
          <form className="form-grid" onSubmit={(event) => void submit(event)}>
            <SelectField
              label="客户"
              required
              value={form.customerId}
              onChange={(customerId) => setForm({ ...form, customerId, dcId: '', productId: '' })}
              options={demandCustomerOptions.map((row) => ({ value: row.id, label: row.customer_name }))}
            />
            {!isCustomerTotalEstimate ? (
              <SelectField
                label="客户 DC"
                required
                value={form.dcId}
                onChange={(dcId) => setForm({ ...form, dcId })}
                options={dcOptions.map((row) => ({ value: row.id, label: cleanDcDisplay(row.dc_name, customerName(data, row.customer_id)) }))}
              />
            ) : null}
            <SelectField
              label="产品"
              required
              value={form.productId}
              onChange={(productId) => setForm({ ...form, productId })}
              options={productOptions.map((row) => ({ value: row.id, label: row.product_name }))}
            />
            <SelectField
              label="需求档位"
              value={form.demandTier}
              onChange={(demandTier) => setForm({ ...form, demandTier, dcId: !editingId && demandTier === 'rough_midterm' ? '' : form.dcId })}
              options={[
                { value: 'rough_midterm', label: '粗略中期' },
                { value: 'detailed_nearterm', label: '详细近期' },
                { value: 'actual_pickup', label: '实际提货' },
              ]}
            />
            <SelectField
              label="颗粒度"
              value={form.granularity}
              onChange={(granularity) => setForm({ ...form, granularity })}
              options={[
                { value: 'quarter', label: '季度' },
                { value: 'month', label: '月' },
                { value: 'week', label: '周' },
                { value: 'day', label: '日' },
              ]}
            />
            <Field label="需求开始日期" required type="date" value={form.demandStartDate} onChange={(demandStartDate) => setForm({ ...form, demandStartDate })} />
            <Field label="需求结束日期" required type="date" value={form.demandEndDate} onChange={(demandEndDate) => setForm({ ...form, demandEndDate })} />
            <Field label="吨数" required type="number" value={form.quantityTon} onChange={(quantityTon) => setForm({ ...form, quantityTon })} />
            <div className="form-actions">
              <button className="primary-button" type="submit">{editingId ? '保存修改' : '新增需求'}</button>
              <button className="secondary-button" type="button" onClick={() => setShowModal(false)}>取消</button>
            </div>
          </form>
        </Modal>
        <Modal title="历史预测 + 人工调整" open={showHistoricalModal} onClose={() => setShowHistoricalModal(false)}>
          <form className="form-grid" onSubmit={(event) => void submitHistorical(event)}>
            <SelectField
              label="客户"
              required
              value={historicalForm.customerId}
              onChange={(customerId) => setHistoricalForm({ ...historicalForm, customerId, dcId: '', productId: '' })}
              options={customerOptions.map((row) => ({ value: row.id, label: row.customer_name }))}
            />
            <SelectField
              label="客户 DC"
              required
              value={historicalForm.dcId}
              onChange={(dcId) => setHistoricalForm({ ...historicalForm, dcId })}
              options={historicalDcOptions.map((row) => ({ value: row.id, label: cleanDcDisplay(row.dc_name, customerName(data, row.customer_id)) }))}
            />
            <SelectField
              label="产品"
              required
              value={historicalForm.productId}
              onChange={(productId) => setHistoricalForm({ ...historicalForm, productId })}
              options={historicalProductOptions.map((row) => ({ value: row.id, label: row.product_name }))}
            />
            <Field label="需求开始日期" required type="date" value={historicalForm.demandStartDate} onChange={(demandStartDate) => setHistoricalForm({ ...historicalForm, demandStartDate })} />
            <Field label="需求结束日期" required type="date" value={historicalForm.demandEndDate} onChange={(demandEndDate) => setHistoricalForm({ ...historicalForm, demandEndDate })} />
            <Field label="去年同期吨数" required type="number" value={historicalForm.lastYearQtyTon} onChange={(lastYearQtyTon) => setHistoricalForm({ ...historicalForm, lastYearQtyTon })} />
            <Field label="前年同期吨数" required type="number" value={historicalForm.twoYearsAgoQtyTon} onChange={(twoYearsAgoQtyTon) => setHistoricalForm({ ...historicalForm, twoYearsAgoQtyTon })} />
            <Field label="人工调整%" type="number" value={historicalForm.manualAdjustmentRate} onChange={(manualAdjustmentRate) => setHistoricalForm({ ...historicalForm, manualAdjustmentRate })} />
            <div className="form-summary">系统预测：<strong>{ton(historicalBase)}</strong> 吨；调整后：<strong>{ton(historicalFinal)}</strong> 吨</div>
            <div className="form-actions">
              <button className="primary-button" type="submit">生成需求</button>
              <button className="secondary-button" type="button" onClick={() => setShowHistoricalModal(false)}>取消</button>
            </div>
          </form>
        </Modal>
        {activeDemandSection === 'plan' ? (
        <div className="result-tabs" role="tablist" aria-label="计划需求视图">
          {[
            { id: 'rough_midterm', label: '粗略中期' },
            { id: 'detailed_nearterm', label: '详细近期' },
            { id: 'effective', label: '生效需求' },
          ].map((tab) => (
            <button
              key={tab.id}
              className={activeDemandTab === tab.id ? 'result-tab result-tab--active' : 'result-tab'}
              type="button"
              role="tab"
              aria-selected={activeDemandTab === tab.id}
              onClick={() => setActiveDemandTab(tab.id as typeof activeDemandTab)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        ) : null}
        <Panel
          title={activeDemandSection === 'actual' ? '实际提货需求' : activeDemandTab === 'effective' ? '生效需求' : `${demandTierLabel(activeDemandTab)}需求`}
          hint={activeDemandSection === 'actual' ? '实际提货由出库登记生成，作为最高优先级覆盖计划需求' : activeDemandTab === 'effective' ? `显示 ${data.effectiveDemands.length} 条每日生效需求` : '同客户、DC、产品、同档位重叠时保留最新；旧行会标记为已覆盖'}
          actions={activeDemandSection === 'plan' && activeDemandTab !== 'effective' ? (
            <div className="bulk-actions">
              <label className="bulk-select">
                <input
                  type="checkbox"
                  checked={allVisibleDemandsSelected}
                  disabled={visibleDemandIds.length === 0}
                  onChange={() => setSelectedDemandIds((prev) => toggleAllSelection(prev, visibleDemandIds))}
                />
                <span>全选当前列表</span>
              </label>
              <span className="muted">已选 {selectedDemandCount} 项</span>
              <button className="danger-button" type="button" disabled={selectedDemandCount === 0} onClick={() => void deleteSelectedDemands()}>
                <Trash2 size={14} />批量删除
              </button>
            </div>
          ) : undefined}
        >
          {activeDemandSection === 'actual' || activeDemandTab !== 'effective' ? (
            <DataTable
              rows={visibleDemandRows as unknown as Record<string, unknown>[]}
              columns={[
              {
                key: 'select',
                title: '选择',
                render: (row) => {
                  const id = String(row.id)
                  return (
                    <input
                      className="row-checkbox"
                      type="checkbox"
                      aria-label={`选择 ${String(row.customer_name)} ${demandRangeText(row)}`}
                      checked={selectedDemandIds.includes(id)}
                      onChange={() => setSelectedDemandIds((prev) => toggleSelection(prev, id))}
                    />
                  )
                },
              },
              { key: 'date', title: '需求周期', render: (row) => demandRangeText(row) },
              { key: 'customer', title: '客户', render: (row) => String(row.customer_name) },
              { key: 'dc', title: 'DC', render: (row) => cleanDcDisplay(String(row.dc_name), String(row.customer_name)) },
              { key: 'product', title: '产品', render: (row) => String(row.product_name) },
              { key: 'tier', title: '档位', render: (row) => demandTierLabel(row.demand_tier) },
              { key: 'granularity', title: '颗粒度', render: (row) => granularityLabel(row.granularity) },
              { key: 'source', title: '来源', render: (row) => demandSourceLabel(row.source) },
              { key: 'qty', title: '吨数', render: (row) => ton(row.quantity_ton) },
              { key: 'box', title: '箱数', render: (row) => box(row.quantity_ton, data.products.find((product) => product.id === row.product_id)) },
              { key: 'status', title: '状态', render: (row) => <Badge value={String(row.status)} /> },
              {
                key: 'action',
                title: '操作',
                render: (row) => row.source === 'outbound_registration' ? (
                  <span className="muted">由出库登记维护</span>
                ) : (
                    <span className="table-actions">
                      <button className="text-action" type="button" onClick={() => openEdit(row as unknown as DemandRow)}><Edit3 size={13} />编辑</button>
                      <button className="text-action text-action--danger" type="button" onClick={() => void deleteDemand(row as unknown as DemandRow)}><Trash2 size={13} />删除</button>
                    </span>
                  ),
              },
              ]}
            />
          ) : (
            <DataTable
              rows={data.effectiveDemands as unknown as Record<string, unknown>[]}
              columns={[
                { key: 'date', title: '日期', render: (row) => dateOnly(String(row.demand_date)) },
                { key: 'customer', title: '客户', render: (row) => String(row.customer_name) },
                { key: 'dc', title: 'DC', render: (row) => cleanDcDisplay(String(row.dc_name), String(row.customer_name)) },
                { key: 'product', title: '产品', render: (row) => String(row.product_name) },
                { key: 'tier', title: '生效档位', render: (row) => demandTierLabel(row.source_tier) },
                { key: 'qty', title: '日吨数', render: (row) => ton(row.quantity_ton) },
                { key: 'sourceDemand', title: '来源需求', render: (row) => String(row.source_demand_id) },
              ]}
            />
          )}
        </Panel>
      </div>
    </Page>
  )
}
