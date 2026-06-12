import { useState } from 'react'
import { Edit3, Plus, Trash2 } from 'lucide-react'
import { OWNED_WAREHOUSE_TYPE, Product, WarehouseRow, AppData } from '../../types'
import { postJson, patchJson, deleteJson } from '../../api/client'
import { n, numberInputText, kg, boxRate, activeStatusOptions, productSupplyStatusOptions, warehouseNameFromPort, formatWarehouseName, formatWarehouseType } from '../../utils/format'
import { ChoiceSelectControl, Page, Panel, CollapsiblePanel, Modal, DataTable, Field, SelectField, Message } from '../../components/Primitives'
import { Badge, SupplyBadge } from '../../components/Badge'
import { useConfirmDialog } from '../../hooks/useConfirmDialog'
export function MasterDataPage({
  data,
  reload,
}: {
  data: AppData
  reload: () => Promise<void>
}) {
  type ProductForm = {
    id: string
    productCode: string
    productName: string
    productFamily: string
    specification: string
    boxWeightKg: string
    shelfLifeDays: string
    minProductionQty: string
    status: string
  }

  type WarehouseForm = {
    id: string
    warehouseCode: string
    warehouseName: string
    portName: string
    region: string
    warehouseType: string
    status: string
  }

  const blankProduct: ProductForm = {
    id: '',
    productCode: '',
    productName: '',
    productFamily: '起酥油系列',
    specification: '',
    boxWeightKg: '',
    shelfLifeDays: '',
    minProductionQty: '',
    status: 'active',
  }
  const blankWarehouse: WarehouseForm = {
    id: '',
    warehouseCode: '',
    warehouseName: '',
    portName: '',
    region: '未分区',
    warehouseType: OWNED_WAREHOUSE_TYPE,
    status: 'active',
  }
  const [product, setProduct] = useState(blankProduct)
  const [warehouse, setWarehouse] = useState(blankWarehouse)
  const [editingProductId, setEditingProductId] = useState<string | null>(null)
  const [editingWarehouseId, setEditingWarehouseId] = useState<string | null>(null)
  const [showProductModal, setShowProductModal] = useState(false)
  const [showWarehouseModal, setShowWarehouseModal] = useState(false)
  const [message, setMessage] = useState('')
  const { confirm, confirmDialog } = useConfirmDialog()

  function openProduct(row?: Product) {
    setEditingProductId(row?.id ?? null)
    setProduct(
      row
        ? {
            id: row.id,
            productCode: row.product_code,
            productName: row.product_name,
            productFamily: row.product_family,
            specification: row.specification,
            boxWeightKg: numberInputText(row.box_weight_kg),
            shelfLifeDays: row.shelf_life_days ? String(row.shelf_life_days) : '',
            minProductionQty: row.min_production_qty ? numberInputText(row.min_production_qty) : '',
            status: row.status,
          }
        : blankProduct,
    )
    if (!row) setShowProductModal(true)
  }

  function openWarehouse(row?: WarehouseRow) {
    setEditingWarehouseId(row?.id ?? null)
    setWarehouse(
      row
        ? {
            id: row.id,
            warehouseCode: row.warehouse_code,
            warehouseName: row.warehouse_name,
            portName: row.port_name,
            region: row.region,
            warehouseType: row.warehouse_type,
            status: row.status,
          }
        : blankWarehouse,
    )
    if (!row) setShowWarehouseModal(true)
  }

  async function saveProduct(event?: React.FormEvent) {
    event?.preventDefault()
    setMessage('')
    try {
      if (!product.productName.trim()) throw new Error('请填写产品名称')
      if (!product.boxWeightKg || n(product.boxWeightKg) <= 0) throw new Error('请填写有效的单箱重量')
      if (editingProductId) {
        await patchJson(`/api/products/${editingProductId}`, product)
      } else {
        await postJson('/api/products', product)
      }
      await reload()
      setShowProductModal(false)
      setEditingProductId(null)
      setMessage(editingProductId ? '产品规格已更新' : '产品已新增')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function saveWarehouse(event?: React.FormEvent) {
    event?.preventDefault()
    setMessage('')
    if (!warehouse.portName.trim()) {
      setMessage('请填写港口')
      return
    }
    const payload = {
      ...warehouse,
      warehouseName: warehouseNameFromPort(warehouse.portName),
      region: '未分区',
      warehouseType: OWNED_WAREHOUSE_TYPE,
    }
    try {
      if (editingWarehouseId) {
        await patchJson(`/api/warehouses/${editingWarehouseId}`, payload)
      } else {
        await postJson('/api/warehouses', payload)
      }
      await reload()
      setShowWarehouseModal(false)
      setEditingWarehouseId(null)
      setMessage(editingWarehouseId ? '仓库信息已更新' : '仓库已新增')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '保存失败')
    }
  }

  async function deleteProductRow(id: string) {
    setMessage('')
    const confirmed = await confirm({
      title: '确认删除 SKU',
      message: '确认删除这个 SKU？如果已有客户计划、客户订单、库存或船期安排，系统会拒绝删除。',
      confirmLabel: '删除 SKU',
    })
    if (!confirmed) return
    try {
      await deleteJson(`/api/products/${id}`)
      await reload()
      setMessage('产品 SKU 已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
  }

  async function deleteWarehouseRow(id: string) {
    setMessage('')
    const confirmed = await confirm({
      title: '确认删除仓库',
      message: '确认删除这个仓库？',
      confirmLabel: '删除仓库',
    })
    if (!confirmed) return
    try {
      await deleteJson(`/api/warehouses/${id}`)
      await reload()
      setMessage('仓库已删除')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除失败')
    }
  }

  return (
    <Page
      eyebrow="MASTER"
      title="产品与仓库"
      description="维护产品规格、箱规换算和港口大仓基础资料，供计划、订单、库存和船期共用。"
    >
      <div className="stack">
        <Message value={message} />
        <Modal title={editingProductId ? '编辑产品规格' : '新增产品规格'} open={showProductModal} onClose={() => setShowProductModal(false)}>
          <form className="form-grid form-grid--compact" onSubmit={(event) => void saveProduct(event)}>
              <Field label="产品名称" required value={product.productName} onChange={(productName) => setProduct({ ...product, productName })} />
              <Field label="产品系列" value={product.productFamily} onChange={(productFamily) => setProduct({ ...product, productFamily })} />
              <Field label="规格" value={product.specification} onChange={(specification) => setProduct({ ...product, specification })} placeholder="16kg/箱" />
              <Field label="单箱重量 kg" required type="number" value={product.boxWeightKg} onChange={(boxWeightKg) => setProduct({ ...product, boxWeightKg })} />
              <Field label="保质期天数" type="number" value={product.shelfLifeDays} onChange={(shelfLifeDays) => setProduct({ ...product, shelfLifeDays })} />
              <SelectField label="供应情况" value={product.status} onChange={(status) => setProduct({ ...product, status })} options={productSupplyStatusOptions} />
              <div className="form-summary">系统换算：<strong>{n(product.boxWeightKg) > 0 ? boxRate(1000 / n(product.boxWeightKg)) : '-'}</strong> 箱/吨</div>
              <div className="form-actions">
                <button className="primary-button">{editingProductId ? '保存产品' : '新增产品'}</button>
                <button className="secondary-button" type="button" onClick={() => setShowProductModal(false)}>取消</button>
              </div>
            </form>
        </Modal>
        <Modal title={editingWarehouseId ? '编辑仓库 / 港口' : '新增仓库 / 港口'} open={showWarehouseModal} onClose={() => setShowWarehouseModal(false)}>
          <form className="form-grid form-grid--compact" onSubmit={(event) => void saveWarehouse(event)}>
              <label className="field">
                <span>仓库名称</span>
                <input value={warehouseNameFromPort(warehouse.portName)} readOnly placeholder="填写港口后自动生成" />
              </label>
              <Field label="港口" required value={warehouse.portName} onChange={(portName) => setWarehouse({ ...warehouse, portName })} />
              <label className="field">
                <span>类型</span>
                <input value={OWNED_WAREHOUSE_TYPE} readOnly />
              </label>
              <SelectField label="状态" value={warehouse.status} onChange={(status) => setWarehouse({ ...warehouse, status })} options={activeStatusOptions} />
              <div className="form-actions">
                <button className="primary-button">{editingWarehouseId ? '保存仓库' : '新增仓库'}</button>
                <button className="secondary-button" type="button" onClick={() => setShowWarehouseModal(false)}>取消</button>
              </div>
            </form>
        </Modal>
        {confirmDialog}
        <CollapsiblePanel
          title="产品规格列表"
          hint="箱数换算由单箱重量自动计算"
          defaultOpen
          actions={<button className="primary-button" type="button" onClick={() => openProduct()}><Plus size={15} />新增产品</button>}
        >
          <DataTable rows={data.products as unknown as Record<string, unknown>[]} columns={[
            { key: 'name', title: '产品名称', render: (row) => editingProductId === row.id ? (
              <input className="table-input table-input--wide" required value={product.productName} onChange={(event) => setProduct({ ...product, productName: event.target.value })} />
            ) : String(row.product_name) },
            { key: 'family', title: '系列', render: (row) => editingProductId === row.id ? (
              <input className="table-input" value={product.productFamily} onChange={(event) => setProduct({ ...product, productFamily: event.target.value })} />
            ) : String(row.product_family) },
            { key: 'spec', title: '规格', render: (row) => editingProductId === row.id ? (
              <input className="table-input" value={product.specification} onChange={(event) => setProduct({ ...product, specification: event.target.value })} />
            ) : String(row.specification) },
            { key: 'weight', title: '单箱重量 kg', render: (row) => editingProductId === row.id ? (
              <input className="table-input table-input--number" required type="number" value={product.boxWeightKg} onChange={(event) => setProduct({ ...product, boxWeightKg: event.target.value })} />
            ) : kg(row.box_weight_kg) },
            { key: 'rate', title: '箱/吨', render: (row) => editingProductId === row.id ? (n(product.boxWeightKg) > 0 ? boxRate(1000 / n(product.boxWeightKg)) : '-') : boxRate(row.box_conversion_rate) },
            { key: 'shelf', title: '保质期', render: (row) => editingProductId === row.id ? (
              <input className="table-input table-input--number" type="number" value={product.shelfLifeDays} onChange={(event) => setProduct({ ...product, shelfLifeDays: event.target.value })} />
            ) : row.shelf_life_days ? `${row.shelf_life_days} 天` : '-' },
            { key: 'status', title: '供应情况', render: (row) => editingProductId === row.id ? (
              <ChoiceSelectControl
                label="供应情况"
                ariaLabel="编辑供应情况"
                selectedValues={product.status ? [product.status] : []}
                onSelectedValuesChange={(values) => setProduct({ ...product, status: values[0] ?? product.status })}
                options={productSupplyStatusOptions}
                allLabel="请选择"
                triggerClassName="choice-select-trigger table-input"
              />
            ) : <SupplyBadge value={String(row.status)} /> },
            { key: 'action', title: '操作', render: (row) => editingProductId === row.id ? (
              <span className="table-actions">
                <button className="text-action" type="button" onClick={() => void saveProduct()}>保存</button>
                <button className="text-action" type="button" onClick={() => setEditingProductId(null)}>取消</button>
              </span>
            ) : (
              <span className="table-actions">
                <button className="text-action" type="button" onClick={() => openProduct(row as unknown as Product)}><Edit3 size={13} />编辑</button>
                <button className="text-action text-action--danger" type="button" onClick={() => void deleteProductRow(String(row.id))}><Trash2 size={13} />删除</button>
              </span>
            ) },
          ]} />
        </CollapsiblePanel>
        <Panel
          title="我方仓库 / 港口列表"
          actions={<button className="secondary-button" type="button" onClick={() => openWarehouse()}><Plus size={15} />新增仓库</button>}
        >
            <DataTable rows={data.warehouses as unknown as Record<string, unknown>[]} columns={[
              { key: 'port', title: '港口', render: (row) => editingWarehouseId === row.id ? (
                <input className="table-input table-input--wide" required value={warehouse.portName} onChange={(event) => setWarehouse({ ...warehouse, portName: event.target.value })} />
              ) : String(row.port_name || '-') },
              { key: 'name', title: '仓库名称', render: (row) => editingWarehouseId === row.id ? warehouseNameFromPort(warehouse.portName) : formatWarehouseName(row as unknown as WarehouseRow) },
              { key: 'type', title: '类型', render: (row) => formatWarehouseType(String(row.warehouse_type ?? '')) },
              { key: 'status', title: '状态', render: (row) => editingWarehouseId === row.id ? (
                <ChoiceSelectControl
                  label="状态"
                  ariaLabel="编辑仓库状态"
                  selectedValues={warehouse.status ? [warehouse.status] : []}
                  onSelectedValuesChange={(values) => setWarehouse({ ...warehouse, status: values[0] ?? warehouse.status })}
                  options={activeStatusOptions}
                  allLabel="请选择"
                  triggerClassName="choice-select-trigger table-input"
                />
              ) : <Badge value={String(row.status)} /> },
              { key: 'action', title: '操作', render: (row) => editingWarehouseId === row.id ? (
                <span className="table-actions">
                  <button className="text-action" type="button" onClick={() => void saveWarehouse()}>保存</button>
                  <button className="text-action" type="button" onClick={() => setEditingWarehouseId(null)}>取消</button>
                </span>
              ) : (
                  <span className="table-actions">
                    <button className="text-action" type="button" onClick={() => openWarehouse(row as unknown as WarehouseRow)}><Edit3 size={13} />编辑</button>
                    <button className="text-action text-action--danger" type="button" onClick={() => void deleteWarehouseRow(String(row.id))}><Trash2 size={13} />删除</button>
                  </span>
                ) },
            ]} />
        </Panel>
      </div>
    </Page>
  )
}
