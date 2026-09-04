import { useState } from 'react'
import { Edit3, Plus, Trash2 } from 'lucide-react'
import { OWNED_WAREHOUSE_TYPE, Product, WarehouseRow, AppData } from '../../types'
import { postJson, patchJson, deleteJson } from '../../api/client'
import { n, numberInputText, kg, boxRate, activeStatusOptions, productSupplyStatusOptions, warehouseNameFromPort, formatWarehouseName, formatWarehouseType, productPackageUnit } from '../../utils/format'
import {
  Button,
  ChoiceSelectControl,
  DataTable,
  Field,
  FormActions,
  FormGrid,
  FormSummary,
  Message,
  Modal,
  Page,
  Panel,
  SelectField,
  Stack,
  TableActions,
  TextAction,
} from '../../components/Primitives'
import { Badge, SupplyBadge } from '../../components/Badge'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { parseNumeric12Scale3Text, parseOptionalPositiveInt32Text } from '../../businessInputValidation'
type MasterDataSection = 'products' | 'warehouses'

const PACKAGE_UNIT_OPTIONS = [
  { value: '箱', label: '箱' },
  { value: '桶', label: '桶' },
  { value: '袋', label: '袋' },
  { value: '托盘', label: '托盘' },
  { value: '车', label: '车' },
  { value: '__custom__', label: '其他单位…' },
]

function productPackageUnitForm(row?: Product) {
  const packageUnit = productPackageUnit(row)
  return {
    packageUnit: PACKAGE_UNIT_OPTIONS.some((option) => option.value === packageUnit) ? packageUnit : '__custom__',
    customPackageUnit: PACKAGE_UNIT_OPTIONS.some((option) => option.value === packageUnit) ? '' : packageUnit,
  }
}

function resolvedPackageUnit(product: { packageUnit: string; customPackageUnit: string }) {
  return product.packageUnit === '__custom__' ? product.customPackageUnit.trim() : product.packageUnit
}

function MasterDataPage({
  data,
  reload,
  section,
}: {
  data: AppData
  reload: () => Promise<void>
  section: MasterDataSection
}) {
  type ProductForm = {
    id: string
    productCode: string
    productName: string
    productFamily: string
    specification: string
    packageUnit: string
    customPackageUnit: string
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
    packageUnit: '箱',
    customPackageUnit: '',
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
            ...productPackageUnitForm(row),
            boxWeightKg: numberInputText(row.box_weight_kg),
            shelfLifeDays: row.shelf_life_days ? String(row.shelf_life_days) : '',
            minProductionQty: row.min_production_qty ? numberInputText(row.min_production_qty) : '',
            status: row.status,
          }
        : blankProduct,
    )
    setShowProductModal(true)
  }

  function closeProductModal() {
    setShowProductModal(false)
    setEditingProductId(null)
    setProduct(blankProduct)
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
      const packageUnit = resolvedPackageUnit(product)
      if (!packageUnit) throw new Error('请填写包装单位')
      const boxWeight = parseNumeric12Scale3Text(product.boxWeightKg, '每包装净重', false)
      if (!boxWeight.ok) throw new Error(boxWeight.message)
      const shelfLife = parseOptionalPositiveInt32Text(product.shelfLifeDays, '保质期天数')
      if (!shelfLife.ok) throw new Error(shelfLife.message)
      const minProduction = product.minProductionQty
        ? parseNumeric12Scale3Text(product.minProductionQty, '最小生产量', true)
        : { ok: true as const, value: null }
      if (!minProduction.ok) throw new Error(minProduction.message)
      const payload = {
        id: product.id,
        productCode: product.productCode,
        productName: product.productName,
        productFamily: product.productFamily,
        specification: product.specification,
        packageUnit,
        boxWeightKg: boxWeight.value,
        shelfLifeDays: shelfLife.value,
        minProductionQty: minProduction.value,
        status: product.status,
      }
      if (editingProductId) {
        await patchJson(`/api/products/${editingProductId}`, payload)
      } else {
        await postJson('/api/products', payload)
      }
      await reload()
      closeProductModal()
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
      message: '确认删除这个仓库？如果已有客户计划、客户订单、库存或船期安排，系统会拒绝删除。',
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
    <Page title={section === 'products' ? '产品管理' : '仓库管理'}>
      <Stack>
        <Message value={message} />
        {section === 'products' ? <Modal title={editingProductId ? '编辑产品规格' : '新增产品规格'} open={showProductModal} onClose={closeProductModal}>
          <FormGrid variant="compact" onSubmit={(event) => void saveProduct(event)}>
              <Field label="产品名称" required value={product.productName} onChange={(productName) => setProduct({ ...product, productName })} />
              <Field label="产品系列" value={product.productFamily} onChange={(productFamily) => setProduct({ ...product, productFamily })} />
              <Field label="规格说明" value={product.specification} onChange={(specification) => setProduct({ ...product, specification })} placeholder={`例如：16kg/${resolvedPackageUnit(product) || '箱'}`} />
              <SelectField label="包装单位" value={product.packageUnit} onChange={(packageUnit) => setProduct({ ...product, packageUnit })} options={PACKAGE_UNIT_OPTIONS} sortOptions={false} />
              {product.packageUnit === '__custom__' ? <Field label="自定义包装单位" required value={product.customPackageUnit} onChange={(customPackageUnit) => setProduct({ ...product, customPackageUnit })} placeholder="例如：罐" /> : null}
              <label className="field">
                <span>每包装净重 kg</span>
                <input required aria-label="每包装净重 kg" type="number" min="0.001" max="999999999.999" step="0.001" value={product.boxWeightKg} onChange={(event) => setProduct({ ...product, boxWeightKg: event.target.value })} />
              </label>
              <label className="field">
                <span>保质期天数</span>
                <input aria-label="保质期天数" type="number" min="1" max="2147483647" step="1" value={product.shelfLifeDays} onChange={(event) => setProduct({ ...product, shelfLifeDays: event.target.value })} />
              </label>
              <SelectField label="供应情况" value={product.status} onChange={(status) => setProduct({ ...product, status })} options={productSupplyStatusOptions} />
              <FormSummary>系统换算：<strong>{n(product.boxWeightKg) > 0 ? boxRate(1000 / n(product.boxWeightKg)) : '-'}</strong> {resolvedPackageUnit(product) || '包装单位'}/吨。每个 SKU 必须单独维护固定净重；“车”只有固定装载重量时才可用于自动换算。</FormSummary>
              <FormActions>
                <Button type="submit" variant="primary">{editingProductId ? '保存产品' : '新增产品'}</Button>
                <Button onClick={closeProductModal}>取消</Button>
              </FormActions>
            </FormGrid>
        </Modal> : null}
        {section === 'warehouses' ? <Modal title={editingWarehouseId ? '编辑仓库 / 港口' : '新增仓库 / 港口'} open={showWarehouseModal} onClose={() => setShowWarehouseModal(false)}>
          <FormGrid variant="compact" onSubmit={(event) => void saveWarehouse(event)}>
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
              <FormActions>
                <Button type="submit" variant="primary">{editingWarehouseId ? '保存仓库' : '新增仓库'}</Button>
                <Button onClick={() => setShowWarehouseModal(false)}>取消</Button>
              </FormActions>
            </FormGrid>
        </Modal> : null}
        {confirmDialog}
        {section === 'products' ? <Panel
          title="产品规格列表"
          hint="按 SKU 的包装单位与每包装净重自动换算；不同包装规格请建立不同 SKU"
          actions={<Button icon={<Plus size={15} />} variant="primary" onClick={() => openProduct()}>新增产品</Button>}
        >
          <DataTable rows={data.products as unknown as Record<string, unknown>[]} columns={[
            { key: 'name', title: '产品名称', width: 'identity', render: (row) => editingProductId === row.id ? (
              <input className="table-input table-input--wide" required value={product.productName} onChange={(event) => setProduct({ ...product, productName: event.target.value })} />
            ) : String(row.product_name) },
            { key: 'family', title: '系列', width: 'content', render: (row) => editingProductId === row.id ? (
              <input className="table-input" value={product.productFamily} onChange={(event) => setProduct({ ...product, productFamily: event.target.value })} />
            ) : String(row.product_family) },
            { key: 'spec', title: '规格说明', width: 'content', render: (row) => editingProductId === row.id ? (
              <input className="table-input" value={product.specification} onChange={(event) => setProduct({ ...product, specification: event.target.value })} />
            ) : String(row.specification) },
            { key: 'unit', title: '包装单位', width: 'content', render: (row) => editingProductId === row.id ? (
              <ChoiceSelectControl
                label="包装单位"
                ariaLabel="编辑包装单位"
                selectedValues={product.packageUnit ? [product.packageUnit] : []}
                onSelectedValuesChange={(values) => setProduct({ ...product, packageUnit: values[0] ?? product.packageUnit })}
                options={PACKAGE_UNIT_OPTIONS}
                allLabel="请选择"
                sortOptions={false}
                triggerClassName="choice-select-trigger table-input"
              />
            ) : productPackageUnit(row as unknown as Product) },
            { key: 'weight', title: '每包装净重 kg', width: 'quantity', render: (row) => editingProductId === row.id ? (
              <input className="table-input table-input--number" required type="number" min="0.001" max="999999999.999" step="0.001" value={product.boxWeightKg} onChange={(event) => setProduct({ ...product, boxWeightKg: event.target.value })} />
            ) : kg(row.box_weight_kg) },
            { key: 'rate', title: '包装单位/吨', width: 'quantity', render: (row) => editingProductId === row.id ? (n(product.boxWeightKg) > 0 ? boxRate(1000 / n(product.boxWeightKg)) : '-') : (n(row.box_weight_kg) > 0 ? boxRate(1000 / n(row.box_weight_kg)) : '-') },
            { key: 'shelf', title: '保质期', width: 'quantity', render: (row) => editingProductId === row.id ? (
              <input className="table-input table-input--number" type="number" min="1" max="2147483647" step="1" value={product.shelfLifeDays} onChange={(event) => setProduct({ ...product, shelfLifeDays: event.target.value })} />
            ) : row.shelf_life_days ? `${row.shelf_life_days} 天` : '-' },
            { key: 'status', title: '供应情况', width: 'status', render: (row) => editingProductId === row.id ? (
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
            { key: 'action', title: '操作', width: 'wide-actions', render: (row) => editingProductId === row.id ? (
              <TableActions>
                <TextAction onClick={() => void saveProduct()}>保存</TextAction>
                <TextAction onClick={() => setEditingProductId(null)}>取消</TextAction>
              </TableActions>
            ) : (
              <TableActions>
                <TextAction icon={<Edit3 size={13} />} onClick={() => openProduct(row as unknown as Product)}>编辑</TextAction>
                <TextAction danger icon={<Trash2 size={13} />} onClick={() => void deleteProductRow(String(row.id))}>删除</TextAction>
              </TableActions>
            ) },
          ]} />
        </Panel> : null}
        {section === 'warehouses' ? <Panel
          title="我方仓库 / 港口列表"
          actions={<Button icon={<Plus size={15} />} onClick={() => openWarehouse()}>新增仓库</Button>}
        >
            <DataTable rows={data.warehouses as unknown as Record<string, unknown>[]} columns={[
              { key: 'port', title: '港口', width: 'identity', render: (row) => editingWarehouseId === row.id ? (
                <input className="table-input table-input--wide" required value={warehouse.portName} onChange={(event) => setWarehouse({ ...warehouse, portName: event.target.value })} />
              ) : String(row.port_name || '-') },
              { key: 'name', title: '仓库名称', width: 'identity', render: (row) => editingWarehouseId === row.id ? warehouseNameFromPort(warehouse.portName) : formatWarehouseName(row as unknown as WarehouseRow) },
              { key: 'type', title: '类型', width: 'content', render: (row) => formatWarehouseType(String(row.warehouse_type ?? '')) },
              { key: 'status', title: '状态', width: 'status', render: (row) => editingWarehouseId === row.id ? (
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
              { key: 'action', title: '操作', width: 'wide-actions', render: (row) => editingWarehouseId === row.id ? (
                <TableActions>
                  <TextAction onClick={() => void saveWarehouse()}>保存</TextAction>
                  <TextAction onClick={() => setEditingWarehouseId(null)}>取消</TextAction>
                </TableActions>
              ) : (
                  <TableActions>
                    <TextAction icon={<Edit3 size={13} />} onClick={() => openWarehouse(row as unknown as WarehouseRow)}>编辑</TextAction>
                    <TextAction danger icon={<Trash2 size={13} />} onClick={() => void deleteWarehouseRow(String(row.id))}>删除</TextAction>
                  </TableActions>
                ) },
            ]} />
        </Panel> : null}
      </Stack>
    </Page>
  )
}

type MasterDataPageProps = {
  data: AppData
  reload: () => Promise<void>
}

export function ProductPage(props: MasterDataPageProps) {
  return <MasterDataPage {...props} section="products" />
}

export function WarehousePage(props: MasterDataPageProps) {
  return <MasterDataPage {...props} section="warehouses" />
}
