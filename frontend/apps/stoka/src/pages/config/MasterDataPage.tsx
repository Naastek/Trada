import { HelpTip } from '@trada/ui/surfaces'
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { Edit3, Plus, Trash2 } from 'lucide-react'
import { replaceSearchParams } from '@trada/shared/navigationState'
import { Product, WarehouseRow, AppData } from '../../types'
import { postJson, patchJson, deleteJson, rows } from '../../api/client'
import { n, numberInputText, kg, boxRate, activeStatusOptions, productSupplyStatusOptions, formatWarehouseName, formatWarehouseType, productPackageUnit } from '../../utils/format'
import {
  Button,
  ChoiceSelectControl,
  DataTable,
  Field,
  DisplayField,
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
import { EmptyState, ErrorState } from '@trada/ui/states'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import { parseNumeric12Scale3Text, parseOptionalPositiveInt32Text } from '../../businessInputValidation'
import { DEFAULT_PRODUCT_UNITS, normalizeMeasureUnit, packageWeightPreview, productQuantityText, productSpecification, specificationText, type ProductUnit } from '../../productSpecification'
import './productManagement.css'
import { FolioSourceLink } from '../../components/FolioSourceLink'
import { useFolioSource } from '../../components/useFolioSource'
type MasterDataSection = 'products' | 'warehouses'

function readSelectedProductId(search?: string) {
  return new URLSearchParams(search ?? window.location.search).get('productId')?.trim() ?? ''
}

function readProductFamily(search?: string) {
  return new URLSearchParams(search ?? window.location.search).get('productFamily')?.trim() ?? ''
}

function productFamily(row: Product) {
  return row.product_family.trim() || '未分类'
}

function resolveProductSelection(products: Product[], id: string, family: string) {
  const validFamily = products.some((row) => productFamily(row) === family) ? family : 'all'
  const selected = products.find((row) => row.id === id)
    ?? products.find((row) => validFamily === 'all' || productFamily(row) === validFamily)
  return {
    id: selected?.id ?? '',
    family: selected && validFamily !== 'all' ? productFamily(selected) : 'all',
  }
}

function MasterDataPage({
  data,
  reload,
  section,
  canManage = true,
}: {
  data: AppData
  reload: () => Promise<void>
  section: MasterDataSection
  canManage?: boolean
}) {
  type ProductForm = {
    id: string
    productCode: string
    productName: string
    productFamily: string
    specificationNotes: string
    packageUnit: string
    measureUnit: string
    packageQuantity: string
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
    specificationNotes: '',
    packageUnit: '箱',
    measureUnit: 'kg',
    packageQuantity: '',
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
    warehouseType: '普通仓库',
    status: 'active',
  }
  const [product, setProduct] = useState(blankProduct)
  const [warehouse, setWarehouse] = useState(blankWarehouse)
  const [editingProductId, setEditingProductId] = useState<string | null>(null)
  const [editingWarehouseId, setEditingWarehouseId] = useState<string | null>(null)
  const productFolio = useFolioSource('products', editingProductId ?? '', 'products')
  const warehouseFolio = useFolioSource('warehouses', editingWarehouseId ?? '')
  const productFolioStatus = productFolio.status
  const warehouseFolioStatus = warehouseFolio.status
  const productCommonReadOnly = Boolean(editingProductId) && (productFolioStatus === 'mapped' ? productFolio.managedFields.includes('productName') : productFolioStatus !== 'unknown')
  const warehouseCommonReadOnly = Boolean(editingWarehouseId) && (warehouseFolioStatus === 'mapped' ? warehouseFolio.managedFields.includes('warehouseName') : warehouseFolioStatus !== 'unknown')
  const [showProductEditor, setShowProductEditor] = useState(false)
  const [showWarehouseModal, setShowWarehouseModal] = useState(false)
  const [addingWarehouseType, setAddingWarehouseType] = useState(false)
  const [savingWarehouse, setSavingWarehouse] = useState(false)
  const warehouseTypeOptions = [...new Set(['普通仓库', ...data.warehouses.map((row) => row.warehouse_type), warehouse.warehouseType].filter(Boolean))]
    .map((value) => ({ value, label: value }))
  const [message, setMessage] = useState('')
  const [productError, setProductError] = useState('')
  const [productListError, setProductListError] = useState('')
  const [savingProduct, setSavingProduct] = useState(false)
  const [units, setUnits] = useState<ProductUnit[]>([])
  const [unitLoadError, setUnitLoadError] = useState('')
  const [addingUnit, setAddingUnit] = useState<ProductUnit['kind'] | null>(null)
  const [unitName, setUnitName] = useState('')
  const [unitError, setUnitError] = useState('')
  const [savingUnit, setSavingUnit] = useState(false)
  const [selectedProductId, setSelectedProductId] = useState(() => {
    return resolveProductSelection(data.products, readSelectedProductId(), readProductFamily()).id
  })
  const [activeProductFamily, setActiveProductFamily] = useState(() => resolveProductSelection(data.products, readSelectedProductId(), readProductFamily()).family)
  const productErrorRef = useRef<HTMLDivElement>(null)
  const unitInputRef = useRef<HTMLInputElement>(null)
  const [productDraftSnapshot, setProductDraftSnapshot] = useState('')
  const { confirm, confirmDialog } = useConfirmDialog()
  const selectionPending = useRef(false)

  const selectedProduct = section === 'products' ? data.products.find((row) => row.id === selectedProductId) : undefined
  const productRows = useMemo(
    () => [...data.products].sort((left, right) => left.product_name.localeCompare(right.product_name, 'zh-Hans-CN')),
    [data.products],
  )
  const productFamilies = useMemo(() => [...new Set(productRows.map((row) => row.product_family.trim() || '未分类'))], [productRows])
  const visibleProductRows = useMemo(() => activeProductFamily === 'all'
    ? productRows
    : productRows.filter((row) => (row.product_family.trim() || '未分类') === activeProductFamily), [activeProductFamily, productRows])
  const hasUnsavedProductDraft = showProductEditor && (productDraftSnapshot !== JSON.stringify(product) || Boolean(addingUnit && unitName.trim()))

  const onHistoryNavigation = useEffectEvent(() => {
    const next = resolveProductSelection(data.products, readSelectedProductId(), readProductFamily())
    // Keep the current identity in the URL while the user decides about their draft.
    replaceSearchParams({ productId: selectedProductId || null, productFamily: activeProductFamily === 'all' ? null : activeProductFamily })
    void requestProductSelection(next.id, next.family)
  })

  useEffect(() => {
    if (section !== 'products') return
    const onPopState = () => onHistoryNavigation()
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [section])

  useEffect(() => {
    if (section !== 'products') return
    const next = resolveProductSelection(data.products, selectedProductId, activeProductFamily)
    const current = data.products.find((row) => row.id === selectedProductId)
    if (activeProductFamily !== 'all' && current) next.family = productFamily(current)
    if (next.id !== selectedProductId) setSelectedProductId(next.id)
    if (next.family !== activeProductFamily) setActiveProductFamily(next.family)
  }, [activeProductFamily, data.products, section, selectedProductId])

  useEffect(() => {
    if (section !== 'products') return
    replaceSearchParams({ productId: selectedProductId || null, productFamily: activeProductFamily === 'all' ? null : activeProductFamily, productSection: null })
  }, [activeProductFamily, section, selectedProductId])

  useEffect(() => {
    if (!hasUnsavedProductDraft) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [hasUnsavedProductDraft])

  useEffect(() => {
    if (canManage) return
    setShowProductEditor(false)
    setEditingProductId(null)
    setAddingUnit(null)
  }, [canManage])

  useEffect(() => {
    if (section !== 'products') return
    const controller = new AbortController()
    rows<ProductUnit>('/api/product-units', { signal: controller.signal }).then((values) => {
      if (!controller.signal.aborted) { setUnits(values); setUnitLoadError('') }
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setUnitLoadError(error instanceof Error ? error.message : '单位列表加载失败')
    })
    return () => controller.abort()
  }, [section])

  useEffect(() => {
    if (addingUnit) unitInputRef.current?.focus()
  }, [addingUnit])

  const weightPreview = packageWeightPreview(product.packageQuantity, product.measureUnit)
  const specification = specificationText(product.packageQuantity, product.measureUnit, product.packageUnit)
  function unitOptions(kind: ProductUnit['kind']) {
    const names = new Set([
      ...DEFAULT_PRODUCT_UNITS.filter((unit) => unit.kind === kind).map((unit) => unit.name),
      ...units.filter((unit) => unit.kind === kind).map((unit) => unit.name),
      ...data.products.map((row) => kind === 'measure' ? row.measure_unit || 'kg' : productPackageUnit(row)),
      kind === 'measure' ? product.measureUnit : product.packageUnit,
    ])
    return [...names].filter(Boolean).map((name) => ({ value: name, label: name }))
  }

  function startUnitCreation(kind: ProductUnit['kind']) {
    setUnitError('')
    setUnitName('')
    setAddingUnit(kind)
  }

  async function saveUnit() {
    if (!addingUnit || savingUnit) return
    const kind = addingUnit
    setSavingUnit(true)
    setUnitError('')
    try {
      const { row } = await postJson<{ row: ProductUnit }>('/api/product-units', { kind, name: unitName.trim() })
      setUnits((current) => [...current.filter((unit) => unit.kind !== row.kind || unit.name !== row.name), row])
      setProduct((current) => ({ ...current, [kind === 'measure' ? 'measureUnit' : 'packageUnit']: row.name }))
      setAddingUnit(null)
      setUnitName('')
    } catch (error) {
      setUnitError(error instanceof Error ? error.message : '新增单位失败')
    } finally {
      setSavingUnit(false)
    }
  }

  async function openProduct(row?: Product) {
    if (!canManage || savingProduct || savingUnit || selectionPending.current) return
    if (!await confirmProductDraftDiscard()) return
    setProductError('')
    setAddingUnit(null)
    setEditingProductId(row?.id ?? null)
    const nextProduct =
      row
        ? {
            id: row.id,
            productCode: row.product_code,
            productName: row.product_name,
            productFamily: row.product_family,
            specificationNotes: row.specification_notes || (row.package_quantity == null ? row.specification : ''),
            packageUnit: productPackageUnit(row),
            measureUnit: row.measure_unit || 'kg',
            packageQuantity: numberInputText(productQuantityText(row)),
            shelfLifeDays: row.shelf_life_days ? String(row.shelf_life_days) : '',
            minProductionQty: row.min_production_qty ? numberInputText(row.min_production_qty) : '',
            status: row.status,
        }
        : blankProduct
    setProduct(nextProduct)
    setProductDraftSnapshot(JSON.stringify(nextProduct))
    setShowProductEditor(true)
  }

  function closeProductEditor() {
    if (savingProduct || savingUnit) return
    setShowProductEditor(false)
    setAddingUnit(null)
    setEditingProductId(null)
    setProduct(blankProduct)
    setProductDraftSnapshot(JSON.stringify(blankProduct))
  }

  async function confirmProductDraftDiscard() {
    if (!hasUnsavedProductDraft) return true
    selectionPending.current = true
    try {
      return await confirm({
        title: '放弃未保存的产品修改？',
        message: '切换产品系列、SKU 或新建产品后，当前编辑内容会丢失。',
        confirmLabel: '放弃并继续',
      })
    } finally {
      selectionPending.current = false
    }
  }

  async function requestProductSelection(nextProductId: string, nextFamily = activeProductFamily) {
    if (savingProduct || savingUnit || selectionPending.current) return
    if (nextProductId === selectedProductId && nextFamily === activeProductFamily) return
    if (!await confirmProductDraftDiscard()) return
    closeProductEditor()
    setActiveProductFamily(nextFamily)
    setSelectedProductId(nextProductId)
  }

  async function requestProductFamily(nextFamily: string) {
    const nextRows = nextFamily === 'all' ? productRows : productRows.filter((row) => (row.product_family.trim() || '未分类') === nextFamily)
    const nextProductId = nextRows.some((row) => row.id === selectedProductId) ? selectedProductId : nextRows[0]?.id ?? ''
    await requestProductSelection(nextProductId, nextFamily)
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
    setAddingWarehouseType(false)
    setMessage('')
    if (!row) setShowWarehouseModal(true)
  }

  async function saveProduct(event?: React.FormEvent) {
    event?.preventDefault()
    if (!canManage || savingProduct || addingUnit || savingUnit) return
    setMessage('')
    setProductError('')
    setSavingProduct(true)
    try {
      if (!product.productName.trim()) throw new Error('请填写产品名称')
      const packageUnit = product.packageUnit.trim()
      if (!packageUnit) throw new Error('请填写包装单位')
      if (!product.measureUnit.trim()) throw new Error('请选择计量单位')
      const quantity = parseNumeric12Scale3Text(product.packageQuantity, '每包装数值', false)
      if (!quantity.ok) throw new Error(quantity.message)
      if (weightPreview.error) throw new Error(weightPreview.error)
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
        specificationNotes: product.specificationNotes,
        packageUnit,
        packageQuantity: quantity.value,
        measureUnit: normalizeMeasureUnit(product.measureUnit),
        shelfLifeDays: shelfLife.value,
        minProductionQty: minProduction.value,
        status: product.status,
      }
      if (editingProductId) {
        await patchJson(`/api/products/${editingProductId}`, payload)
      } else {
        await postJson('/api/products', payload)
      }
      setShowProductEditor(false)
      setEditingProductId(null)
      setProduct(blankProduct)
      setProductDraftSnapshot(JSON.stringify(blankProduct))
      setMessage(editingProductId ? '产品规格已更新' : '产品已新增')
      try {
        await reload()
        setProductListError('')
      } catch {
        setProductListError('产品已保存，但列表刷新失败，请刷新页面；无需重复新增。')
      }
    } catch (error) {
      setProductError(error instanceof Error ? error.message : '保存失败')
      requestAnimationFrame(() => productErrorRef.current?.focus())
    } finally {
      setSavingProduct(false)
    }
  }

  async function saveWarehouse(event?: React.FormEvent) {
    event?.preventDefault()
    if (!canManage || savingWarehouse) return
    setMessage('')
    if (!warehouse.warehouseName.trim() || !warehouse.warehouseType.trim()) {
      setMessage('请填写仓库名称和类型')
      return
    }
    const payload = {
      ...warehouse,
      warehouseName: warehouse.warehouseName.trim(),
      warehouseCode: warehouse.warehouseCode.trim(),
      warehouseType: warehouse.warehouseType.trim(),
    }
    setSavingWarehouse(true)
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
    } finally {
      setSavingWarehouse(false)
    }
  }

  async function deleteProductRow(id: string) {
    if (!canManage || savingProduct || savingUnit) return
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
      if (selectedProductId === id) setSelectedProductId(data.products.find((row) => row.id !== id)?.id ?? '')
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

  const warehouseTypeEditor = (compact = false) => addingWarehouseType ? (
    <Stack compact>
      <Field label="新类型名称" required value={warehouse.warehouseType} onChange={(warehouseType) => setWarehouse({ ...warehouse, warehouseType })} />
      <TextAction onClick={() => { setAddingWarehouseType(false); setWarehouse({ ...warehouse, warehouseType: '普通仓库' }) }}>返回选择</TextAction>
    </Stack>
  ) : compact ? <ChoiceSelectControl label="类型" ariaLabel="选择类型" selectedValues={warehouse.warehouseType ? [warehouse.warehouseType] : []}
    onSelectedValuesChange={(values) => setWarehouse({ ...warehouse, warehouseType: values[0] ?? warehouse.warehouseType })}
    options={warehouseTypeOptions} triggerClassName="choice-select-trigger table-input"
    createAction={{ label: '新增仓库类型', onSelect: () => { setAddingWarehouseType(true); setWarehouse({ ...warehouse, warehouseType: '' }) } }}
  /> : <SelectField label="类型" required value={warehouse.warehouseType} onChange={(warehouseType) => setWarehouse({ ...warehouse, warehouseType })}
    options={warehouseTypeOptions} createAction={{ label: '新增仓库类型', onSelect: () => { setAddingWarehouseType(true); setWarehouse({ ...warehouse, warehouseType: '' }) } }} />

  const pageContent = (
      <Stack>
        <Message value={message} />
        {section === 'products' && productListError ? <ErrorState message={productListError} action={<Button onClick={() => void reload().then(() => setProductListError('')).catch(() => setProductListError('产品已保存，但列表仍未刷新，请稍后重试。'))}>重新加载列表</Button>} /> : null}
        {section === 'warehouses' ? <Modal title={editingWarehouseId ? '编辑仓库' : '新增仓库'} open={showWarehouseModal} onClose={() => setShowWarehouseModal(false)}>
          <FormGrid variant="compact" onSubmit={(event) => void saveWarehouse(event)}>
              <Field label="仓库编号" value={warehouse.warehouseCode} onChange={(warehouseCode) => setWarehouse({ ...warehouse, warehouseCode })} placeholder="留空自动生成" />
              <Field label="仓库名称" required readOnly={warehouseCommonReadOnly} value={warehouse.warehouseName} onChange={(warehouseName) => setWarehouse({ ...warehouse, warehouseName })} placeholder="例如上海仓" />
              {warehouseTypeEditor()}
              {message ? <ErrorState message={message} /> : null}
              <SelectField label="状态" value={warehouse.status} onChange={(status) => setWarehouse({ ...warehouse, status })} options={activeStatusOptions} />
              <FormActions>
                <Button type="submit" variant="primary" disabled={savingWarehouse}>{editingWarehouseId ? '保存仓库' : '新增仓库'}</Button>
                <Button onClick={() => setShowWarehouseModal(false)}>取消</Button>
              </FormActions>
            </FormGrid>
        </Modal> : null}
        {confirmDialog}
        {section === 'products' ? <div className="product-management-workspace">
          {visibleProductRows.length ? <ul className="product-management-cards" aria-label="产品列表">
            {visibleProductRows.map((row) => {
              const active = row.id === selectedProductId
              return <li key={row.id}><button aria-current={active ? 'true' : undefined} className={active ? 'product-management-card product-management-card--active' : 'product-management-card'} type="button" onClick={() => void requestProductSelection(row.id)}>
                <span className="product-management-card__copy"><strong>{row.product_name}</strong><small>{productSpecification(row)}</small></span>
                {row.storage_state === 'pending' ? <Badge value="待配置" /> : <SupplyBadge value={row.status} />}
              </button></li>
            })}
          </ul> : <EmptyState title="该产品系列还没有 SKU" message="新增产品后，即可配置包装规格、换算和供应状态。" />}
          <div className="product-management-detail">
            {canManage && showProductEditor ? <Panel title={editingProductId ? '编辑产品规格' : '新增产品规格'} titleHint="在当前工作区直接编辑，保存后保留产品系列与 SKU 定位。">
              <FormGrid variant="compact" onSubmit={(event) => void saveProduct(event)}>
                {editingProductId ? <div className="product-form-feedback"><FolioSourceLink table="products" sourceId={editingProductId} kind="products" label="管理产品" status={productFolioStatus} />{productFolioStatus === 'loading' ? <span role="status">正在核对共同资料…</span> : null}</div> : null}
                {productError ? <div className="product-form-feedback" ref={productErrorRef} tabIndex={-1}><ErrorState message={productError} /></div> : null}
                {unitLoadError ? <div className="product-form-feedback"><ErrorState message={`单位列表加载失败：${unitLoadError}。已保存的产品单位仍可选择，请重新打开页面重试。`} /></div> : null}
                <section className="product-form-group"><div className="product-form-group__heading"><strong>基本资料</strong></div><div className="product-form-group__fields"><Field label="产品名称" required readOnly={productCommonReadOnly} value={product.productName} onChange={(productName) => setProduct({ ...product, productName })} /><Field label="产品系列" value={product.productFamily} onChange={(productFamily) => setProduct({ ...product, productFamily })} /><Field label="备注" value={product.specificationNotes} onChange={(specificationNotes) => setProduct({ ...product, specificationNotes })} /></div></section>
                <section className="product-form-group"><div className="product-form-group__heading"><strong>包装与换算</strong><HelpTip label="包装与换算说明" content="规格由每包装数值、计量单位和包装单位自动生成。" /></div><div className="product-form-group__fields"><label className="field"><span>每包装数值</span><input required aria-label="每包装数值" inputMode="decimal" value={product.packageQuantity} onChange={(event) => setProduct({ ...product, packageQuantity: event.target.value })} aria-describedby={weightPreview.error ? 'product-weight-error' : undefined} aria-invalid={Boolean(weightPreview.error)} />{weightPreview.error ? <span id="product-weight-error" role="alert">{weightPreview.error}</span> : null}</label><SelectField label="计量单位" required value={product.measureUnit} onChange={(measureUnit) => setProduct({ ...product, measureUnit })} options={unitOptions('measure')} sortOptions={false} disabled={savingUnit} createAction={{ label: '新增计量单位', onSelect: () => startUnitCreation('measure'), disabled: savingUnit }} /><SelectField label="包装单位" required value={product.packageUnit} onChange={(packageUnit) => setProduct({ ...product, packageUnit })} options={unitOptions('package')} sortOptions={false} disabled={savingUnit} createAction={{ label: '新增包装单位', onSelect: () => startUnitCreation('package'), disabled: savingUnit }} /><DisplayField label="规格说明" value={specification || '填写数值并选择单位后自动生成'} /></div>
                  {addingUnit ? <Stack compact><label className="field"><span>{addingUnit === 'measure' ? '新增计量单位名称' : '新增包装单位名称'}</span><input ref={unitInputRef} aria-label={addingUnit === 'measure' ? '新增计量单位名称' : '新增包装单位名称'} maxLength={12} value={unitName} disabled={savingUnit} onChange={(event) => setUnitName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); if (unitName.trim()) void saveUnit() } if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!savingUnit) setAddingUnit(null) } }} /></label>{unitError ? <ErrorState message={unitError} /> : null}<FormActions><Button disabled={!unitName.trim() || savingUnit} onClick={() => void saveUnit()}>{savingUnit ? '正在保存…' : '新增并选中'}</Button><Button disabled={savingUnit} onClick={() => setAddingUnit(null)}>取消新增</Button></FormActions></Stack> : null}
                </section>
                <section className="product-form-group"><div className="product-form-group__heading"><strong>供应信息</strong><HelpTip label="供应信息说明" content="供应状态决定产品是否可进入库存、计划和订单流程。" /></div><div className="product-form-group__fields"><label className="field"><span>保质期天数</span><input aria-label="保质期天数" type="number" min="1" max="2147483647" step="1" value={product.shelfLifeDays} onChange={(event) => setProduct({ ...product, shelfLifeDays: event.target.value })} /></label><label className="field"><span>最小生产量</span><input aria-label="最小生产量" inputMode="decimal" value={product.minProductionQty} onChange={(event) => setProduct({ ...product, minProductionQty: event.target.value })} /></label><SelectField label="供应情况" value={product.status} onChange={(status) => setProduct({ ...product, status })} options={productSupplyStatusOptions} /></div></section>
                <div className="product-form-feedback"><FormSummary>{weightPreview.weightKg ? <>系统换算：<strong>{boxRate(1000 / weightPreview.weightKg)}</strong> {product.packageUnit || '包装单位'}/吨。待配置资料保存后转为正常产品。</> : product.packageQuantity && !weightPreview.error ? '重量换算待配置：新资料保存为待配置产品，不进入库存、计划或订单。以后选择可换算单位并保存即可启用；正常产品不能改为未知重量，请另建待配置资料。' : '填写每包装数值后显示换算结果。'} 每个产品规格单独维护；已有业务记录时不能改变实际包装或净重。</FormSummary></div>
                <div className="product-form-actions"><FormActions><Button type="submit" variant="primary" disabled={savingProduct || savingUnit || Boolean(addingUnit)}>{savingProduct ? '正在保存…' : editingProductId ? '保存产品' : '新增产品'}</Button><Button disabled={savingProduct || savingUnit} onClick={closeProductEditor}>取消</Button></FormActions></div>
              </FormGrid>
            </Panel> : null}
            {!showProductEditor && selectedProduct ? <>
              <Panel title={selectedProduct.product_name} titleHint={`${selectedProduct.product_code} · 当前 SKU`} actions={canManage ? <TableActions>
                <FolioSourceLink table="products" sourceId={selectedProduct.id} kind="products" label="管理产品" />
                <TextAction icon={<Edit3 size={13} aria-hidden="true" />} onClick={() => openProduct(selectedProduct)}>编辑</TextAction>
                <TextAction danger icon={<Trash2 size={13} aria-hidden="true" />} onClick={() => void deleteProductRow(selectedProduct.id)}>删除</TextAction>
              </TableActions> : undefined}>
                <div className="product-management-summary" aria-label={`${selectedProduct.product_name} 摘要`}>
                  <span><small>规格</small><strong>{productSpecification(selectedProduct)}</strong></span>
                  <span><small>产品系列</small><strong>{selectedProduct.product_family || '-'}</strong></span>
                  <span><small>供应情况</small><strong>{selectedProduct.storage_state === 'pending' ? '待配置' : selectedProduct.status === 'active' ? '供应中' : '已停供'}</strong></span>
                </div>
              </Panel>
              <Panel title="基本资料"><dl className="product-management-detail-grid">
                <div><dt>产品编号</dt><dd>{selectedProduct.product_code}</dd></div>
                <div><dt>产品系列</dt><dd>{selectedProduct.product_family || '-'}</dd></div>
                <div className="product-management-detail-grid__wide"><dt>备注</dt><dd>{selectedProduct.specification_notes || '-'}</dd></div>
              </dl></Panel>
              <Panel title="包装与换算"><dl className="product-management-detail-grid">
                <div><dt>规格说明</dt><dd>{productSpecification(selectedProduct)}</dd></div>
                <div><dt>每包装数值</dt><dd>{kg(productQuantityText(selectedProduct))}</dd></div>
                <div><dt>计量单位</dt><dd>{selectedProduct.measure_unit || 'kg'}</dd></div>
                <div><dt>包装单位</dt><dd>{productPackageUnit(selectedProduct)}</dd></div>
                <div><dt>包装单位/吨</dt><dd>{n(selectedProduct.box_weight_kg) > 0 ? boxRate(1000 / n(selectedProduct.box_weight_kg)) : '待配置'}</dd></div>
              </dl></Panel>
              <Panel title="供应信息"><dl className="product-management-detail-grid">
                <div><dt>供应情况</dt><dd>{selectedProduct.storage_state === 'pending' ? <Badge value="待配置产品资料" /> : <SupplyBadge value={selectedProduct.status} />}</dd></div>
                <div><dt>保质期</dt><dd>{selectedProduct.shelf_life_days ? `${selectedProduct.shelf_life_days} 天` : '-'}</dd></div>
                <div><dt>最小生产量</dt><dd>{selectedProduct.min_production_qty ? `${selectedProduct.min_production_qty} 吨` : '-'}</dd></div>
              </dl></Panel>
            </> : !showProductEditor ? <EmptyState title="还没有产品" message="新增产品后，即可配置包装规格、换算和供应状态。" /> : null}
          </div>
        </div> : null}
        {section === 'warehouses' ? <Panel
          title="仓库列表"
          actions={canManage ? <Button icon={<Plus size={15} />} onClick={() => openWarehouse()}>新增仓库</Button> : undefined}
        >
            <DataTable rows={data.warehouses as unknown as Record<string, unknown>[]} columns={[
              { key: 'code', title: '仓库编号', width: 'identity', render: (row) => String(row.warehouse_code || row.id) },
              { key: 'name', title: '仓库名称', width: 'identity', render: (row) => editingWarehouseId === row.id ? (
                <input aria-label="编辑仓库名称" className="table-input table-input--wide" required readOnly={warehouseCommonReadOnly} value={warehouse.warehouseName} onChange={(event) => setWarehouse({ ...warehouse, warehouseName: event.target.value })} />
              ) : formatWarehouseName(row as unknown as WarehouseRow) },
              { key: 'type', title: '类型', width: 'content', render: (row) => editingWarehouseId === row.id ? warehouseTypeEditor(true) : formatWarehouseType(String(row.warehouse_type ?? '')) },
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
              { key: 'action', title: '操作', width: 'wide-actions', render: (row) => !canManage ? null : editingWarehouseId === row.id ? (
                <TableActions>
                  <FolioSourceLink table="warehouses" sourceId={String(row.id)} status={warehouseFolioStatus} />
                  {warehouseFolioStatus === 'loading' ? <span role="status">正在核对共同资料…</span> : null}
                  <TextAction disabled={savingWarehouse} onClick={() => void saveWarehouse()}>保存</TextAction>
                  <TextAction disabled={savingWarehouse} onClick={() => setEditingWarehouseId(null)}>取消</TextAction>
                </TableActions>
              ) : (
                  <TableActions>
                    <FolioSourceLink table="warehouses" sourceId={String(row.id)} />
                    <TextAction icon={<Edit3 size={13} />} onClick={() => openWarehouse(row as unknown as WarehouseRow)}>编辑</TextAction>
                    <TextAction danger icon={<Trash2 size={13} />} onClick={() => void deleteWarehouseRow(String(row.id))}>删除</TextAction>
                  </TableActions>
                ) },
            ]} />
        </Panel> : null}
      </Stack>
  )

  return section === 'products' ? (
    <WorkspaceTabsPage
      title="产品管理"
      label="产品系列"
      value={activeProductFamily}
      onChange={(value) => void requestProductFamily(value)}
      options={[{ value: 'all', label: '全部产品' }, ...productFamilies.map((family) => ({ value: family, label: family }))]}
      actions={canManage ? <Button disabled={savingProduct || savingUnit} icon={<Plus size={15} />} variant="primary" onClick={() => void openProduct()}>新增产品</Button> : undefined}
    >
      {pageContent}
    </WorkspaceTabsPage>
  ) : <Page title="仓库管理">{pageContent}</Page>
}

type MasterDataPageProps = {
  data: AppData
  reload: () => Promise<void>
  canManage?: boolean
}

export function ProductPage(props: MasterDataPageProps) {
  return <MasterDataPage {...props} section="products" />
}

export function WarehousePage(props: MasterDataPageProps) {
  return <MasterDataPage {...props} section="warehouses" />
}
