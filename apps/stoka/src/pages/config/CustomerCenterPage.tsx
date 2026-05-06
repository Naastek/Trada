import { useEffect, useState } from 'react'
import { Edit3, Plus, Trash2 } from 'lucide-react'
import { Customer, CustomerDc, RouteRow, AppData } from '../../types'
import { postJson, patchJson, deleteJson } from '../../api/client'
import { numberInputText, ratio, productSpec, parameterInputText, activeStatusOptions, productName, customerName, cleanDcDisplay, dcName, formatWarehouseName, warehouseName, activeProducts, activeCustomers, activeWarehouses, includeSelectedById, allCustomerDcs, optionLabel } from '../../utils/format'
import { Page, Panel, CollapsiblePanel, Modal, DataTable, TableFilterSelect, TableFilterChip, TableControlSummary, Field, SelectField, Message } from '../../components/Primitives'
import { filterAndSortCustomerDcRouteRows, CustomerDcRouteSortField, CustomerDcRouteTableFilters, CustomerDcRouteTableRow, CustomerDcRouteTableSort } from '../../customerDcRouteTable'
import { nextTableSort } from '../../tableControls'
import { Badge } from '../../components/Badge'
export function CustomerCenterPage({ data, reload, title = '客户中心' }: { data: AppData; reload: () => Promise<void>; title?: string }) {
  type CustomerForm = {
    id: string
    customerCode: string
    customerName: string
    demandMode: string
    defaultForecastMethod: string
  }
  type BindingForm = {
    productId: string
    customerId: string
  }
  type DcForm = {
    id: string
    customerId: string
    dcCode: string
    dcName: string
    region: string
    safetyStockRatio: string
    demandSplitRatio: string
    status: string
  }
  type RouteForm = {
    customerId: string
    dcId: string
    warehouseId: string
    routeRole: string
    priority: string
    transportDays: string
    status: string
  }
  type DcRouteRow = CustomerDc & CustomerDcRouteTableRow & {
    route: RouteRow | null
  }

  const [selectedCustomerId, setSelectedCustomerId] = useState(data.customers[0]?.id ?? '')
  const blankCustomer: CustomerForm = { id: '', customerCode: '', customerName: '', demandMode: 'estimated_precise', defaultForecastMethod: '' }
  const blankBinding: BindingForm = { productId: '', customerId: selectedCustomerId }
  const blankDc: DcForm = {
    id: '',
    customerId: selectedCustomerId,
    dcCode: '',
    dcName: '',
    region: '未分区',
    safetyStockRatio: parameterInputText(data, 'safety_stock_ratio', 0),
    demandSplitRatio: '0',
    status: 'active',
  }
  const blankRoute: RouteForm = { customerId: selectedCustomerId, dcId: '', warehouseId: '', routeRole: 'default', priority: '1', transportDays: '2', status: 'active' }
  const [customer, setCustomer] = useState(blankCustomer)
  const [binding, setBinding] = useState(blankBinding)
  const [dc, setDc] = useState(blankDc)
  const [route, setRoute] = useState(blankRoute)
  const [editingCustomerId, setEditingCustomerId] = useState<string | null>(null)
  const [editingDcId, setEditingDcId] = useState<string | null>(null)
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null)
  const [showCustomerModal, setShowCustomerModal] = useState(false)
  const [showBindingModal, setShowBindingModal] = useState(false)
  const [showDcModal, setShowDcModal] = useState(false)
  const [routeFilters, setRouteFilters] = useState<CustomerDcRouteTableFilters>({ query: '', warehouseId: '', status: '' })
  const [routeSort, setRouteSort] = useState<CustomerDcRouteTableSort>({ field: 'dc', direction: 'asc' })
  const [message, setMessage] = useState('')
  const activeCustomerOptions = activeCustomers(data)
  const activeProductOptions = activeProducts(data)
  const activeWarehouseOptions = activeWarehouses(data)

  useEffect(() => {
    if (selectedCustomerId && data.customers.some((customerRow) => customerRow.id === selectedCustomerId)) {
      return
    }
    if (data.customers[0]) {
      setSelectedCustomerId(data.customers[0].id)
    } else if (selectedCustomerId) {
      setSelectedCustomerId('')
    }
  }, [data.customers, selectedCustomerId])

  useEffect(() => {
    setBinding((prev) => ({ ...prev, customerId: selectedCustomerId }))
    setDc((prev) => ({ ...prev, customerId: selectedCustomerId }))
    setRoute((prev) => ({ ...prev, customerId: selectedCustomerId, dcId: '' }))
  }, [selectedCustomerId])

  const selectedCustomer = data.customers.find((row) => row.id === selectedCustomerId)
  const selectedDcs = allCustomerDcs(data, selectedCustomerId)
	  const selectedBindings = data.bindings.filter((row) =>
	    row.customer_id === selectedCustomerId &&
	    data.products.some((product) => product.id === row.product_id && product.status === 'active'),
	  )
  const selectedRoutes = data.routes.filter((row) => row.customer_id === selectedCustomerId && row.route_role === 'default')
  const selectedActiveRoutes = selectedRoutes.filter((row) => row.status === 'active')
  const bindingCustomerOptions = includeSelectedById(activeCustomerOptions, data.customers, binding.customerId)
  const bindingProductOptions = includeSelectedById(activeProductOptions, data.products, binding.productId)
  const dcCustomerOptions = includeSelectedById(activeCustomerOptions, data.customers, dc.customerId)
  const routeWarehouseOptions = includeSelectedById(activeWarehouseOptions, data.warehouses, route.warehouseId)
  const selectedActiveRoutesByDc = new Map(
    selectedActiveRoutes.map((routeRow) => [routeRow.dc_id, routeRow]),
  )
  const selectedDcRouteRows: DcRouteRow[] = selectedDcs.map((dcRow) => {
    const routeRow = selectedActiveRoutesByDc.get(dcRow.id) ?? null
    return {
      ...dcRow,
      warehouse_id: routeRow?.warehouse_id ?? null,
      warehouse_name: routeRow ? warehouseName(data, routeRow.warehouse_id) : '',
      transport_days: routeRow?.transport_days ?? null,
      route: routeRow,
    }
  })
  const visibleDcRouteRows = filterAndSortCustomerDcRouteRows(
    selectedDcRouteRows.map((row) => ({
      ...row,
      dc_name: cleanDcDisplay(row.dc_name, selectedCustomer?.customer_name),
    })),
    { filters: routeFilters, sort: routeSort },
  )
  const routeSortLabels: Record<CustomerDcRouteSortField, string> = {
    dc: 'DC',
    warehouse: '默认供应商/供货仓',
    transportDays: '运输天数',
    safetyStock: '安全库存',
    demandSplit: '预估分摊',
    status: 'DC 状态',
  }
  const activeRouteFilters = [
    routeFilters.query
      ? {
          key: 'query',
          label: `关键词：${routeFilters.query}`,
          onClear: () => setRouteFilters((prev) => ({ ...prev, query: '' })),
        }
      : null,
    routeFilters.warehouseId
      ? {
          key: 'warehouse',
          label: `供货仓：${warehouseName(data, routeFilters.warehouseId)}`,
          onClear: () => setRouteFilters((prev) => ({ ...prev, warehouseId: '' })),
        }
      : null,
    routeFilters.status
      ? {
          key: 'status',
          label: `状态：${optionLabel(activeStatusOptions, routeFilters.status)}`,
          onClear: () => setRouteFilters((prev) => ({ ...prev, status: '' })),
        }
      : null,
  ].filter((filter): filter is TableFilterChip => Boolean(filter))
  const hasRouteControls = Boolean(
    routeFilters.query ||
      routeFilters.warehouseId ||
      routeFilters.status ||
      routeSort.field !== 'dc' ||
      routeSort.direction !== 'asc',
  )
  function openCustomer(row?: Customer) {
    setEditingCustomerId(row?.id ?? null)
    setCustomer(
      row
        ? {
            id: row.id,
            customerCode: row.customer_code,
            customerName: row.customer_name,
            demandMode: row.demand_mode,
            defaultForecastMethod: row.default_forecast_method ?? '',
          }
        : blankCustomer,
    )
    if (!row) setShowCustomerModal(true)
  }

  function openBinding() {
    setBinding(
      { ...blankBinding, customerId: selectedCustomerId, productId: activeProductOptions[0]?.id ?? '' },
    )
    setShowBindingModal(true)
  }

  function openDc(row?: CustomerDc) {
    setEditingDcId(row?.id ?? null)
    setDc(
      row
        ? {
            id: row.id,
            customerId: row.customer_id,
            dcCode: row.dc_code,
            dcName: cleanDcDisplay(row.dc_name, customerName(data, row.customer_id)),
            region: row.region,
            safetyStockRatio: numberInputText(row.safety_stock_ratio),
            demandSplitRatio: numberInputText(row.demand_split_ratio),
            status: row.status,
          }
        : { ...blankDc, customerId: selectedCustomerId },
    )
    if (!row) setShowDcModal(true)
  }

  function openRouteForDc(dcRow: CustomerDc, routeRow?: RouteRow | null) {
    setEditingDcId(dcRow.id)
    setDc({
      id: dcRow.id,
      customerId: dcRow.customer_id,
      dcCode: dcRow.dc_code,
      dcName: cleanDcDisplay(dcRow.dc_name, customerName(data, dcRow.customer_id)),
      region: dcRow.region,
      safetyStockRatio: numberInputText(dcRow.safety_stock_ratio),
      demandSplitRatio: numberInputText(dcRow.demand_split_ratio),
      status: dcRow.status,
    })
    setEditingRouteId(null)
    setRoute({
      ...blankRoute,
      customerId: dcRow.customer_id,
      dcId: dcRow.id,
      warehouseId: routeRow?.warehouse_id ?? activeWarehouseOptions[0]?.id ?? '',
      priority: String(routeRow?.priority ?? 1),
      transportDays: String(routeRow?.transport_days ?? 2),
      status: routeRow?.status ?? 'active',
    })
    setEditingRouteId(routeRow?.id ?? null)
  }

  async function submit(endpoint: string, payload: Record<string, unknown>, reset: () => void, success: string) {
    setMessage('')
    try {
      await postJson(endpoint, payload)
      reset()
      await reload()
      setMessage(success)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function patch(endpoint: string, payload: Record<string, unknown>, success: string, after?: () => void) {
    setMessage('')
    try {
      await patchJson(endpoint, payload)
      await reload()
      after?.()
      setMessage(success)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function saveCustomerRow() {
    if (!editingCustomerId) return
    setMessage('')
    try {
      if (!customer.customerName.trim()) throw new Error('请填写客户名称')
      await patchJson(`/api/customers/${editingCustomerId}`, customer)
      await reload()
      setEditingCustomerId(null)
      setMessage('客户信息已更新')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function remove(endpoint: string, success: string) {
    setMessage('')
    if (!window.confirm('确认删除这条记录？')) return
    try {
      await deleteJson(endpoint)
      await reload()
      setMessage(success)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
  }

  function dcPayloadForSave() {
    const current = editingDcId ? data.dcs.find((row) => row.id === editingDcId) : undefined
    const currentDisplay = current ? cleanDcDisplay(current.dc_name, customerName(data, current.customer_id)) : ''
    const nextName = dc.dcName.trim()
    const dcNameForSave = current && nextName === currentDisplay ? current.dc_name : nextName
    return { ...dc, dcName: dcNameForSave, region: '未分区' }
  }

  async function saveDcRouteRow() {
    if (!editingDcId) return
    setMessage('')
    try {
      if (!dc.dcName.trim()) throw new Error('请填写 DC 名称')
      if (dc.status === 'active' && !route.warehouseId) throw new Error('请选择默认供货仓')
      const routePayload = { ...route, routeRole: 'default', status: dc.status === 'active' ? 'active' : 'inactive' }
      if (editingRouteId && dc.status !== 'active') {
        await patchJson(`/api/customer-dc-warehouse-routes/${editingRouteId}`, routePayload)
      }
      await patchJson(`/api/customer-dcs/${editingDcId}`, dcPayloadForSave())
      if (dc.status === 'active') {
        if (editingRouteId) {
          await patchJson(`/api/customer-dc-warehouse-routes/${editingRouteId}`, routePayload)
        } else {
          await postJson('/api/customer-dc-warehouse-routes', routePayload)
        }
      }
      await reload()
      setEditingDcId(null)
      setEditingRouteId(null)
      setMessage('客户 DC 与默认供货仓已更新')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  return (
    <Page
      eyebrow="CUSTOMER"
      title={title}
    >
      <div className="stack customer-center-layout">
        <Modal title={editingCustomerId ? '编辑客户' : '新增客户'} open={showCustomerModal} onClose={() => setShowCustomerModal(false)}>
          <form className="form-grid form-grid--compact" onSubmit={(event) => {
              event.preventDefault()
              if (editingCustomerId) {
                void patch(`/api/customers/${editingCustomerId}`, customer, '客户信息已更新', () => setShowCustomerModal(false))
              } else {
                void submit('/api/customers', customer, () => {
                  setCustomer(blankCustomer)
                  setShowCustomerModal(false)
                }, '客户已保存')
              }
            }}>
              <Field label="客户名称" required value={customer.customerName} onChange={(customerName) => setCustomer({ ...customer, customerName })} />
              <SelectField label="需求模式" value={customer.demandMode} onChange={(demandMode) => setCustomer({ ...customer, demandMode })} options={[
                { value: 'estimated_precise', label: '预估 + 精确' },
                { value: 'historical_manual', label: '历史预测 + 人工调整' },
              ]} />
              <div className="form-actions">
                <button className="primary-button">{editingCustomerId ? '保存客户' : '新增客户'}</button>
                <button className="secondary-button" type="button" onClick={() => setShowCustomerModal(false)}>取消</button>
              </div>
            </form>
        </Modal>

        <Modal title="添加供应产品" open={showBindingModal} onClose={() => setShowBindingModal(false)}>
          <form className="form-grid form-grid--compact" onSubmit={(event) => {
            event.preventDefault()
            void submit('/api/product-customer-bindings', binding, () => {
              setBinding({ ...blankBinding, customerId: selectedCustomerId, productId: '' })
              setShowBindingModal(false)
            }, '供应产品已添加')
          }}>
            <SelectField label="客户" required value={binding.customerId} onChange={(customerId) => setBinding({ ...binding, customerId })} options={bindingCustomerOptions.map((row) => ({ value: row.id, label: row.customer_name }))} />
            <SelectField label="产品" required value={binding.productId} onChange={(productId) => setBinding({ ...binding, productId })} options={bindingProductOptions.map((row) => ({ value: row.id, label: `${row.product_name} / ${productSpec(row)}` }))} />
            <div className="form-actions">
              <button className="primary-button">添加供应产品</button>
              <button className="secondary-button" type="button" onClick={() => setShowBindingModal(false)}>取消</button>
            </div>
          </form>
        </Modal>

        <Modal title={editingDcId ? '编辑客户 DC' : '新建客户 DC'} open={showDcModal} onClose={() => setShowDcModal(false)}>
          <form className="form-grid form-grid--compact" onSubmit={(event) => {
            event.preventDefault()
            const dcPayload = dcPayloadForSave()
            if (editingDcId) {
              void patch(`/api/customer-dcs/${editingDcId}`, dcPayload, '客户 DC 已更新', () => setShowDcModal(false))
            } else {
              void submit('/api/customer-dcs', dcPayload, () => {
                setDc({ ...blankDc, customerId: selectedCustomerId })
                setShowDcModal(false)
              }, '客户 DC 已保存')
            }
          }}>
            <SelectField label="所属客户" required value={dc.customerId} onChange={(customerId) => setDc({ ...dc, customerId })} options={dcCustomerOptions.map((row) => ({ value: row.id, label: row.customer_name }))} />
            <Field label="DC 名称" required value={dc.dcName} onChange={(dcName) => setDc({ ...dc, dcName })} />
            <Field label="安全库存%" type="number" value={dc.safetyStockRatio} onChange={(safetyStockRatio) => setDc({ ...dc, safetyStockRatio })} />
            <Field label="预估分摊%" type="number" value={dc.demandSplitRatio} onChange={(demandSplitRatio) => setDc({ ...dc, demandSplitRatio })} />
            <SelectField label="状态" value={dc.status} onChange={(status) => setDc({ ...dc, status })} options={activeStatusOptions} />
            <div className="form-actions">
              <button className="primary-button">{editingDcId ? '保存 DC' : '新建 DC'}</button>
              <button className="secondary-button" type="button" onClick={() => setShowDcModal(false)}>取消</button>
            </div>
          </form>
        </Modal>

        <Panel
          title="客户列表"
          hint="先维护客户主数据，再在下方选择客户查看配置"
          actions={<button className="primary-button" type="button" onClick={() => openCustomer()}><Plus size={15} />新增客户</button>}
        >
            <DataTable rows={data.customers as unknown as Record<string, unknown>[]} columns={[
              { key: 'name', title: '客户名称', render: (row) => editingCustomerId === row.id ? (
                <input className="table-input table-input--wide" required value={customer.customerName} onChange={(event) => setCustomer({ ...customer, customerName: event.target.value })} />
              ) : String(row.customer_name) },
              { key: 'mode', title: '需求模式', render: (row) => editingCustomerId === row.id ? (
                <select className="table-input table-input--wide" value={customer.demandMode} onChange={(event) => setCustomer({ ...customer, demandMode: event.target.value })}>
                  <option value="estimated_precise">预估 + 精确</option>
                  <option value="historical_manual">历史预测 + 人工调整</option>
                </select>
              ) : row.demand_mode === 'historical_manual' ? '历史预测 + 人工调整' : '预估 + 精确' },
              { key: 'action', title: '操作', render: (row) => editingCustomerId === row.id ? (
                <span className="table-actions">
                  <button className="text-action" type="button" onClick={() => void saveCustomerRow()}>保存</button>
                  <button className="text-action" type="button" onClick={() => setEditingCustomerId(null)}>取消</button>
                </span>
              ) : (
                <span className="table-actions">
                  <button
                    className="text-action"
                    type="button"
                    aria-label={`在客户列表选择 ${String(row.customer_name)}`}
                    aria-pressed={selectedCustomerId === row.id}
                    onClick={() => setSelectedCustomerId(String(row.id))}
                  >
                    {selectedCustomerId === row.id ? '当前' : '选择'}
                  </button>
                  <button className="text-action" type="button" onClick={() => openCustomer(row as unknown as Customer)}><Edit3 size={13} />编辑</button>
                  <button className="text-action text-action--danger" type="button" onClick={() => void remove(`/api/customers/${String(row.id)}`, '客户已删除')}><Trash2 size={13} />删除</button>
                </span>
              ) },
            ]} />
        </Panel>

        <Panel title="切换客户" hint="控制下方配置与映射显示">
          <Message value={message} />
          <div className="customer-switcher" role="group" aria-label="切换客户">
            {data.customers.length === 0 ? (
              <p className="empty-inline">暂无客户，请先新增客户</p>
            ) : data.customers.map((row) => (
              <button
                key={row.id}
                className={selectedCustomerId === row.id ? 'customer-switch-option customer-switch-option--active' : 'customer-switch-option'}
                type="button"
                aria-label={`切换客户到 ${row.customer_name}`}
                aria-pressed={selectedCustomerId === row.id}
                onClick={() => setSelectedCustomerId(row.id)}
              >
                <strong>{row.customer_name}</strong>
                <span>{row.customer_code}</span>
              </button>
            ))}
          </div>
        </Panel>

        <Panel title={selectedCustomer ? `${selectedCustomer.customer_name} 配置` : '客户配置'} hint="当前客户的供应产品、客户 DC 与默认供货仓">
          <div className="section-heading-row">
            <strong>正在供应产品</strong>
            <button className="primary-button" type="button" onClick={() => openBinding()}><Plus size={15} />添加供应产品</button>
          </div>
            <DataTable rows={selectedBindings as unknown as Record<string, unknown>[]} columns={[
              { key: 'product', title: '产品', render: (row) => productName(data, String(row.product_id)) },
              { key: 'spec', title: '规格', render: (row) => productSpec(data.products.find((product) => product.id === row.product_id)) },
              { key: 'action', title: '操作', render: (row) => (
                <span className="table-actions">
                  <button className="text-action text-action--danger" type="button" onClick={() => void remove(`/api/product-customer-bindings/${String(row.id)}`, '供应产品已移除')}><Trash2 size={13} />删除</button>
                </span>
              ) },
            ]} />
        </Panel>

        <Panel
          title="客户 DC 与默认供应商映射"
          hint={`显示 ${visibleDcRouteRows.length} / ${selectedDcRouteRows.length} 条`}
          actions={(
            <>
              <button
                className="secondary-button"
                type="button"
                disabled={!hasRouteControls}
                onClick={() => {
                  setRouteFilters({ query: '', warehouseId: '', status: '' })
                  setRouteSort({ field: 'dc', direction: 'asc' })
                }}
              >
                清除
              </button>
              <button className="secondary-button" type="button" onClick={() => openDc()}><Plus size={15} />新建 DC</button>
            </>
          )}
        >
          <DataTable
            rows={visibleDcRouteRows as unknown as Record<string, unknown>[]}
            controlMode
            sort={routeSort}
            onSort={(field) => setRouteSort((prev) => nextTableSort(prev, field as CustomerDcRouteSortField))}
            controlSummary={(
              <TableControlSummary
                sortLabel={`${routeSortLabels[routeSort.field]}${routeSort.direction === 'asc' ? '升序' : '降序'}`}
                filters={activeRouteFilters}
              />
            )}
            columns={[
            {
              key: 'name',
              title: 'DC 名称',
              sortField: 'dc',
              filterActive: Boolean(routeFilters.query),
              filterControl: (
                <input
                  aria-label="筛选 DC / 仓库 / 状态"
                  value={routeFilters.query}
                  onChange={(event) => setRouteFilters((prev) => ({ ...prev, query: event.target.value }))}
                  placeholder="输入 DC / 仓库 / 状态"
                />
              ),
              render: (row) => editingDcId === row.id ? (
                <input className="table-input table-input--wide" required value={dc.dcName} onChange={(event) => setDc({ ...dc, dcName: event.target.value })} />
              ) : String(row.dc_name),
            },
            { key: 'warehouse', title: '默认供应商/供货仓', sortField: 'warehouse', filterActive: Boolean(routeFilters.warehouseId), filterControl: (
              <TableFilterSelect
                label="筛选默认供应商/供货仓"
                value={routeFilters.warehouseId}
                onChange={(warehouseId) => setRouteFilters((prev) => ({ ...prev, warehouseId }))}
                options={data.warehouses.map((row) => ({ value: row.id, label: formatWarehouseName(row) }))}
                allLabel="全部供应商/供货仓"
              />
            ), render: (row) => {
              const routeRow = row.route as RouteRow | null
              return editingDcId === row.id ? (
                <select className="table-input table-input--wide" required value={route.warehouseId} onChange={(event) => setRoute({ ...route, warehouseId: event.target.value })}>
                  {routeWarehouseOptions.map((warehouseRow) => <option key={warehouseRow.id} value={warehouseRow.id}>{formatWarehouseName(warehouseRow)}</option>)}
                </select>
              ) : routeRow ? warehouseName(data, routeRow.warehouse_id) : <span className="muted">未配置</span>
            } },
            { key: 'days', title: '运输天数', sortField: 'transportDays', render: (row) => {
              const routeRow = row.route as RouteRow | null
              return editingDcId === row.id ? (
                <input className="table-input table-input--number" type="number" value={route.transportDays} onChange={(event) => setRoute({ ...route, transportDays: event.target.value })} />
              ) : routeRow ? `${routeRow.transport_days} 天` : '-'
            } },
            { key: 'safety', title: '安全库存%', sortField: 'safetyStock', render: (row) => editingDcId === row.id ? (
              <input className="table-input table-input--number" type="number" value={dc.safetyStockRatio} onChange={(event) => setDc({ ...dc, safetyStockRatio: event.target.value })} />
            ) : ratio(row.safety_stock_ratio) },
            { key: 'demandSplit', title: '预估分摊%', sortField: 'demandSplit', render: (row) => editingDcId === row.id ? (
              <input className="table-input table-input--number" type="number" value={dc.demandSplitRatio} onChange={(event) => setDc({ ...dc, demandSplitRatio: event.target.value })} />
            ) : ratio(row.demand_split_ratio) },
            { key: 'status', title: 'DC 状态', sortField: 'status', filterActive: Boolean(routeFilters.status), filterControl: (
              <TableFilterSelect
                label="筛选 DC 状态"
                value={routeFilters.status}
                onChange={(status) => setRouteFilters((prev) => ({ ...prev, status }))}
                options={activeStatusOptions}
                allLabel="全部状态"
              />
            ), render: (row) => editingDcId === row.id ? (
              <select className="table-input" value={dc.status} onChange={(event) => setDc({ ...dc, status: event.target.value })}>
                {activeStatusOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            ) : <Badge value={String(row.status)} /> },
            { key: 'action', title: '操作', render: (row) => {
              const routeRow = row.route as RouteRow | null
              const dcRow = row as unknown as CustomerDc
              return editingDcId === row.id ? (
                <span className="table-actions">
                  <button className="text-action" type="button" onClick={() => void saveDcRouteRow()}>保存</button>
                  <button className="text-action" type="button" onClick={() => {
                    setEditingDcId(null)
                    setEditingRouteId(null)
                  }}>取消</button>
                </span>
              ) : (
                <span className="table-actions">
                  <button className="text-action" type="button" onClick={() => openRouteForDc(dcRow, routeRow)}><Edit3 size={13} />编辑</button>
                  <button className="text-action text-action--danger" type="button" onClick={() => void remove(`/api/customer-dcs/${String(row.id)}`, '客户 DC 已删除')}><Trash2 size={13} />删除</button>
                </span>
              )
            } },
          ]} />
        </Panel>

        <CollapsiblePanel title="当前客户全部映射记录" defaultOpen={false}>
          <DataTable rows={selectedRoutes as unknown as Record<string, unknown>[]} columns={[
            { key: 'dc', title: 'DC', render: (row) => dcName(data, String(row.dc_id)) },
            { key: 'warehouse', title: '仓库', render: (row) => warehouseName(data, String(row.warehouse_id)) },
            { key: 'role', title: '角色', render: (row) => String(row.route_role) },
            { key: 'priority', title: '优先级', render: (row) => String(row.priority) },
            { key: 'days', title: '运输天数', render: (row) => `${String(row.transport_days)} 天` },
            { key: 'status', title: '映射状态', render: (row) => <Badge value={String(row.status)} /> },
          ]} />
        </CollapsiblePanel>
      </div>
    </Page>
  )
}
