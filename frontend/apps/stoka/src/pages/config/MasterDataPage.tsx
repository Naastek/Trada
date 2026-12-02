import { PageActions } from '@trada/ui/layout'
import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { replaceSearchParams } from '@trada/shared/navigationState'
import { type AppData, type Product, type WarehouseRow } from '../../types'
import { n, boxRate, formatWarehouseName, formatWarehouseType, kg, productPackageUnit } from '../../utils/format'
import { productQuantityText, productSpecification } from '../../productSpecification'
import { Button, DataTable, Field, FormActions, FormGrid, Modal, Page, Panel, Stack, TableActions, TextAction } from '../../components/Primitives'
import { Badge, SupplyBadge } from '../../components/Badge'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { EmptyState, ErrorState } from '@trada/ui/states'
import { FolioRecordEditorModal, type FolioRecord } from '../../../../../integrations/folioCatalog'
import { requestErrorMessage, patchJson, postJson, requestErrorStatus } from '../../api/client'
import './productManagement.css'

type MasterDataSection = 'products' | 'warehouses'

function readSelectedProductId(search?: string) {
  return new URLSearchParams(search ?? window.location.search).get('productId')?.trim() ?? ''
}

function readProductFamily(search?: string) {
  return new URLSearchParams(search ?? window.location.search).get('productFamily')?.trim() ?? ''
}

function productFamily(row: Product) {
  return row.product_family.trim() || '待分类'
}

function resolveProductSelection(products: Product[], id: string, family: string) {
  const validFamily = products.some((row) => productFamily(row) === family) ? family : 'all'
  const selected = products.find((row) => row.id === id)
    ?? products.find((row) => validFamily === 'all' || productFamily(row) === validFamily)
  return { id: selected?.id ?? '', family: selected && validFamily !== 'all' ? productFamily(selected) : 'all' }
}

type BusinessSettingsTarget =
  | { kind: 'product'; row: Product }
  | { kind: 'warehouse'; row: WarehouseRow }

type FolioEditorTarget = {
  catalogKey: 'products' | 'locations'
  resource: 'products' | 'warehouses'
  recordId?: string | null
}

type PendingAdoption = {
  resource: 'products' | 'warehouses'
  recordId: string
  label: string
  error: string
  submitting: boolean
  needsConfig: boolean
  portName: string
  warehouseType: string
}

function MasterDataPage({ data, reload, section, canManage = true }: { data: AppData; reload: () => Promise<void>; section: MasterDataSection; canManage?: boolean }) {
  const [businessSettingsTarget, setBusinessSettingsTarget] = useState<BusinessSettingsTarget | null>(null)
  const [folioEditor, setFolioEditor] = useState<FolioEditorTarget | null>(null)
  const [pendingAdoption, setPendingAdoption] = useState<PendingAdoption | null>(null)
  const [selectedProductId, setSelectedProductId] = useState(() => resolveProductSelection(data.products, readSelectedProductId(), readProductFamily()).id)
  const [activeProductFamily, setActiveProductFamily] = useState(() => resolveProductSelection(data.products, readSelectedProductId(), readProductFamily()).family)
  const effectiveProductSelection = section === 'products'
    ? resolveProductSelection(data.products, selectedProductId, activeProductFamily)
    : { id: selectedProductId, family: activeProductFamily }
  const productRows = useMemo(() => [...data.products].sort((left, right) => left.product_name.localeCompare(right.product_name, 'zh-Hans-CN')), [data.products])
  const productFamilies = useMemo(() => [...new Set(productRows.map(productFamily))], [productRows])
  const visibleProductRows = useMemo(() => effectiveProductSelection.family === 'all' ? productRows : productRows.filter((row) => productFamily(row) === effectiveProductSelection.family), [effectiveProductSelection.family, productRows])
  const selectedProduct = data.products.find((row) => row.id === effectiveProductSelection.id)

  const onHistoryNavigation = useEffectEvent(() => {
    const next = resolveProductSelection(data.products, readSelectedProductId(), readProductFamily())
    setSelectedProductId(next.id)
    setActiveProductFamily(next.family)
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
    if (next.id !== selectedProductId) setSelectedProductId(next.id)
    if (next.family !== activeProductFamily) setActiveProductFamily(next.family)
  }, [activeProductFamily, data.products, section, selectedProductId])
  useEffect(() => {
    if (section === 'products') replaceSearchParams({ productId: selectedProductId || null, productFamily: activeProductFamily === 'all' ? null : activeProductFamily, productSection: null })
  }, [activeProductFamily, section, selectedProductId])

  async function adoptFolioRecord(target: PendingAdoption) {
    setPendingAdoption({ ...target, submitting: true, error: '' })
    try {
      const payload = target.resource === 'warehouses'
        ? {
            recordId: target.recordId,
            configuration: {
              portName: target.portName.trim(),
              warehouseType: target.warehouseType.trim(),
            },
          }
        : { recordId: target.recordId }
      await postJson(`/api/folio-catalog/${target.resource}/adopt`, payload)
      await reload()
      setPendingAdoption(null)
      if (target.resource === 'products') {
        setSelectedProductId(target.recordId)
      }
    } catch (reason) {
      setPendingAdoption({
        ...target,
        submitting: false,
        error: requestErrorMessage(reason, '接入 Stoka 失败，请重试'),
      })
    }
  }

  async function handleFolioSaved(record: FolioRecord) {
    const target = folioEditor
    if (!target) return
    if (target.recordId) {
      await reload()
      return
    }
    const label = target.resource === 'warehouses'
      ? String(record.fields?.['仓库名称'] ?? record.code ?? record.id)
      : String(record.fields?.['产品名称'] ?? record.fields?.['产品全名'] ?? record.code ?? record.id)
    if (target.resource === 'warehouses') {
      setPendingAdoption({
        resource: 'warehouses',
        recordId: record.id,
        label,
        error: '',
        submitting: false,
        needsConfig: true,
        portName: '',
        warehouseType: '普通仓库',
      })
      return
    }
    await adoptFolioRecord({
      resource: 'products',
      recordId: record.id,
      label,
      error: '',
      submitting: true,
      needsConfig: false,
      portName: '',
      warehouseType: '',
    })
  }

  const actions = canManage ? (
    <PageActions>
      <Button
        variant="primary"
        onClick={() => setFolioEditor({
          catalogKey: section === 'products' ? 'products' : 'locations',
          resource: section === 'products' ? 'products' : 'warehouses',
          recordId: null,
        })}
      >
        {section === 'products' ? '新增产品' : '新增仓库'}
      </Button>
    </PageActions>
  ) : undefined
  const pageContent = <Stack>
    <BusinessSettingsDialog target={businessSettingsTarget} open={Boolean(businessSettingsTarget)} onClose={() => setBusinessSettingsTarget(null)} onSaved={reload} />
    <FolioRecordEditorModal
      open={Boolean(folioEditor)}
      catalogKey={folioEditor?.catalogKey ?? 'products'}
      recordId={folioEditor?.recordId ?? null}
      toastEventName="stoka:toast"
      onClose={() => setFolioEditor(null)}
      onSaved={(record) => { void handleFolioSaved(record) }}
    />
    {pendingAdoption && !pendingAdoption.needsConfig && pendingAdoption.error ? (
      <ErrorState
        title="Folio 资料已保存，但接入 Stoka 失败"
        message={`${pendingAdoption.label}（${pendingAdoption.recordId}）：${pendingAdoption.error}`}
        action={
          <PageActions>
            <Button variant="primary" loading={pendingAdoption.submitting} onClick={() => void adoptFolioRecord(pendingAdoption)}>重试接入 Stoka</Button>
            <Button disabled={pendingAdoption.submitting} onClick={() => setPendingAdoption(null)}>关闭</Button>
          </PageActions>
        }
      />
    ) : null}
    <Modal
      mobilePresentation="sheet"
      title="补全 Stoka 仓库业务资料"
      open={Boolean(pendingAdoption?.needsConfig)}
      onClose={() => { if (!pendingAdoption?.submitting) setPendingAdoption(null) }}
    >
      {pendingAdoption?.needsConfig ? (
        <Stack>
          <p className="muted">Folio 地点「{pendingAdoption.label}」（ID：{pendingAdoption.recordId}）已保存。请填写港口与仓库类型以完成 Stoka 库存仓接入。</p>
          {pendingAdoption.error ? <ErrorState message={pendingAdoption.error} /> : null}
          <FormGrid onSubmit={(event) => { event.preventDefault(); if (!pendingAdoption.submitting) void adoptFolioRecord(pendingAdoption) }}>
            <Field
              label="港口"
              required
              value={pendingAdoption.portName}
              onChange={(portName) => setPendingAdoption((current) => current ? { ...current, portName } : current)}
            />
            <Field
              label="仓库类型"
              required
              value={pendingAdoption.warehouseType}
              onChange={(warehouseType) => setPendingAdoption((current) => current ? { ...current, warehouseType } : current)}
            />
            <FormActions>
              <Button
                type="submit"
                variant="primary"
                disabled={pendingAdoption.submitting || !pendingAdoption.portName.trim() || !pendingAdoption.warehouseType.trim()}
                loading={pendingAdoption.submitting}
              >
                {pendingAdoption.error ? '重试接入 Stoka' : '完成接入 Stoka'}
              </Button>
              <Button disabled={pendingAdoption.submitting} onClick={() => setPendingAdoption(null)}>取消</Button>
            </FormActions>
          </FormGrid>
        </Stack>
      ) : null}
    </Modal>
    {section === 'products' ? <div className="product-management-workspace">
      <div className="product-management-toolbar">
        <ChoiceSelectControl
          ariaLabel="产品系列"
          label="产品系列"
          allLabel="全部产品"
          allowMultiSelect={false}
          selectedValues={activeProductFamily === 'all' ? [] : [activeProductFamily]}
          options={productFamilies.map((family) => ({ value: family, label: family }))}
          onSelectedValuesChange={(values) => {
            const value = values[0] ?? 'all'
            setActiveProductFamily(value)
            const row = value === 'all' ? productRows[0] : productRows.find((item) => productFamily(item) === value)
            setSelectedProductId(row?.id ?? '')
          }}
        />
      </div>
      {visibleProductRows.length ? <ul className="product-management-cards" aria-label="产品列表">{visibleProductRows.map((row) => {
        const active = row.id === selectedProductId
        return <li key={row.id}><button aria-current={active ? 'true' : undefined} className={active ? 'product-management-card product-management-card--active' : 'product-management-card'} type="button" onClick={() => setSelectedProductId(row.id)}><span className="product-management-card__copy"><strong>{row.product_name}</strong><small>{productSpecification(row)}</small></span>{row.storage_state === 'pending' ? <Badge value="待配置" /> : <SupplyBadge value={row.status} />}</button></li>
      })}</ul> : <EmptyState title="还没有产品" message="点击右上角「新增产品」可直接录入 Folio 共同资料。" />}
      <div className="product-management-detail">{selectedProduct ? <>
        <Panel
          title={selectedProduct.product_name}
          actions={canManage && selectedProduct.folio_record_id ? <Button onClick={() => setFolioEditor({ catalogKey: 'products', resource: 'products', recordId: selectedProduct.folio_record_id })}>编辑 Folio 资料</Button> : undefined}
        >
          <dl className="product-management-detail-grid"><div><dt>业务产品编号</dt><dd>{selectedProduct.product_code}</dd></div><div><dt>规格说明</dt><dd>{productSpecification(selectedProduct)}</dd></div><div><dt>每包装数值</dt><dd>{kg(productQuantityText(selectedProduct))}</dd></div><div><dt>计量单位</dt><dd>{selectedProduct.measure_unit || '待配置'}</dd></div><div><dt>包装单位</dt><dd>{productPackageUnit(selectedProduct)}</dd></div></dl>
        </Panel>
        <Panel title="Stoka 业务资料" actions={canManage ? <Button disabled={selectedProduct.storage_state === 'pending'} onClick={() => setBusinessSettingsTarget({ kind: 'product', row: selectedProduct })}>编辑业务资料</Button> : undefined}><dl className="product-management-detail-grid"><div><dt>产品系列</dt><dd>{selectedProduct.product_family || '待配置'}</dd></div><div><dt>供应情况</dt><dd>{selectedProduct.storage_state === 'pending' ? <Badge value="待配置" /> : <SupplyBadge value={selectedProduct.status} />}</dd></div><div><dt>规格备注</dt><dd>{selectedProduct.specification_notes || '-'}</dd></div><div><dt>保质期</dt><dd>{selectedProduct.shelf_life_days ? `${selectedProduct.shelf_life_days} 天` : '-'}</dd></div><div><dt>最小生产量</dt><dd>{selectedProduct.min_production_qty ? `${selectedProduct.min_production_qty} 吨` : '-'}</dd></div><div><dt>包装单位/吨</dt><dd>{n(selectedProduct.box_weight_kg) > 0 ? boxRate(1000 / n(selectedProduct.box_weight_kg)) : '待配置'}</dd></div></dl></Panel>
      </> : null}</div>
    </div> : null}
    {section === 'warehouses' ? <Panel title="仓库列表" actions={actions}><DataTable tableId="stoka.warehouses.list" viewMode="full" resizable rows={data.warehouses as unknown as Record<string, unknown>[]} columns={[
      { key: 'code', title: '业务仓库编号', width: 'identity', render: (row) => String(row.warehouse_code || '—') },
      { key: 'name', title: '仓库名称', width: 'identity', render: (row) => formatWarehouseName(row as unknown as WarehouseRow) },
      { key: 'port', title: '港口', width: 'content', render: (row) => String(row.port_name || '待配置') },
      { key: 'region', title: '地区', width: 'content', render: (row) => String(row.region || '待配置') },
      { key: 'type', title: '类型', width: 'content', render: (row) => formatWarehouseType(String(row.warehouse_type ?? '')) },
      { key: 'status', title: '状态', width: 'status', render: (row) => <Badge value={String(row.status)} /> },
      { key: 'action', title: '操作', width: 'wide-actions', render: (row) => <TableActions>{canManage && row.folio_record_id ? <TextAction onClick={() => setFolioEditor({ catalogKey: 'locations', resource: 'warehouses', recordId: String(row.folio_record_id) })}>编辑 Folio 资料</TextAction> : null}{canManage ? <TextAction disabled={String(row.status) === 'pending'} onClick={() => setBusinessSettingsTarget({ kind: 'warehouse', row: row as unknown as WarehouseRow })}>编辑业务资料</TextAction> : null}</TableActions> },
    ]} /></Panel> : null}
  </Stack>
  return (
    <Page title={section === 'products' ? '产品' : '仓库'} action={section === 'products' ? actions : undefined}>
      {pageContent}
    </Page>
  )
}

type MasterDataPageProps = { data: AppData; reload: () => Promise<void>; canManage?: boolean }
export function ProductPage(props: MasterDataPageProps) { return <MasterDataPage {...props} section="products" /> }
export function WarehousePage(props: MasterDataPageProps) { return <MasterDataPage {...props} section="warehouses" /> }

function BusinessSettingsDialog({ target, open, onClose, onSaved }: { target: BusinessSettingsTarget | null; open: boolean; onClose: () => void; onSaved: () => Promise<void> }) {
  const [productFamily, setProductFamily] = useState('')
  const [specificationNotes, setSpecificationNotes] = useState('')
  const [shelfLifeDays, setShelfLifeDays] = useState('')
  const [minProductionQty, setMinProductionQty] = useState('')
  const [portName, setPortName] = useState('')
  const [warehouseType, setWarehouseType] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!target || !open) return
    setError('')
    if (target.kind === 'product') {
      setProductFamily(target.row.product_family)
      setSpecificationNotes(target.row.specification_notes ?? '')
      setShelfLifeDays(target.row.shelf_life_days?.toString() ?? '')
      setMinProductionQty(target.row.min_production_qty ?? '')
    } else {
      setPortName(target.row.port_name ?? '')
      setWarehouseType(target.row.warehouse_type ?? '')
    }
  }, [open, target])

  if (!target) return null
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (saving) return
    setSaving(true); setError('')
    try {
      if (target.kind === 'product') {
        await patchJson(`/api/products/${target.row.id}/business-settings`, {
          productFamily,
          specificationNotes,
          shelfLifeDays: shelfLifeDays === '' ? null : Number(shelfLifeDays),
          minProductionQty: minProductionQty === '' ? null : minProductionQty,
        })
      } else {
        await patchJson(`/api/warehouses/${target.row.id}/business-settings`, { portName, warehouseType })
      }
      await onSaved(); onClose()
    } catch (reason) {
      setError(requestErrorStatus(reason) === 403
        ? '无权修改 Stoka 业务资料。请确认已开通 Stoka 资料维护权限。'
        : requestErrorMessage(reason, '业务资料保存失败'))
    } finally { setSaving(false) }
  }

  const product = target.kind === 'product'
  return <Modal mobilePresentation="sheet" title={product ? '编辑 Stoka 产品业务资料' : '编辑 Stoka 仓库业务资料'} open={open} onClose={onClose}>
    <Stack><FormGrid onSubmit={(event) => void submit(event)}>
      {error ? <ErrorState message={error} /> : null}
      {product ? <><Field label="产品系列" required value={productFamily} onChange={setProductFamily} /><Field label="规格备注" value={specificationNotes} onChange={setSpecificationNotes} /><Field label="保质期（天）" type="number" inputMode="numeric" value={shelfLifeDays} onChange={setShelfLifeDays} /><Field label="最小生产量（吨）" type="number" inputMode="decimal" value={minProductionQty} onChange={setMinProductionQty} /></> : <><Field label="港口" required value={portName} onChange={setPortName} /><Field label="仓库类型" required value={warehouseType} onChange={setWarehouseType} /></>}
      <FormActions><Button type="submit" variant="primary" disabled={saving || (product ? !productFamily.trim() : !portName.trim() || !warehouseType.trim())} loading={saving}>{'保存业务资料'}</Button><Button onClick={onClose}>取消</Button></FormActions>
    </FormGrid>
    </Stack>
  </Modal>
}
