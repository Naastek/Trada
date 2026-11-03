import { WarehouseFeishuMappings } from './WarehouseFeishuMappings'
import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { replaceSearchParams } from '@trada/shared/navigationState'
import { type AppData, type Product, type WarehouseRow } from '../../types'
import { n, boxRate, formatWarehouseName, formatWarehouseType, kg, productPackageUnit } from '../../utils/format'
import { productQuantityText, productSpecification } from '../../productSpecification'
import { Button, DataTable, Field, FormActions, FormGrid, Modal, Page, Panel, Stack, TableActions, TextAction } from '../../components/Primitives'
import { Badge, SupplyBadge } from '../../components/Badge'
import { EmptyState, ErrorState } from '@trada/ui/states'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import { FolioNumber } from '../../components/FolioNumber'
import { FolioBindingDialog } from '../../components/FolioBindingDialog'
import { goToFolioCreate } from '../../components/folioNavigation'
import { patchJson, requestErrorStatus } from '../../api/client'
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

function MasterDataPage({ data, reload, section, canManage = true }: { data: AppData; reload: () => Promise<void>; section: MasterDataSection; canManage?: boolean }) {
  const [existing, setExisting] = useState<{ sourceId: string; name: string; fields: Record<string, string | null> }>();
  const associate = (table: MasterDataSection, row: Product | WarehouseRow) => {
    const fields: Record<string, string | null> = table === 'products' ? { productName: (row as Product).product_name } : { warehouseName: (row as WarehouseRow).warehouse_name, region: (row as WarehouseRow).region ?? '' };
    setExisting({ sourceId: row.id, name: table === 'products' ? (row as Product).product_name : (row as WarehouseRow).warehouse_name, fields }); setBindingTable(table);
  };
  const [bindingTable, setBindingTable] = useState<MasterDataSection | null>(null)
  const [businessSettingsTarget, setBusinessSettingsTarget] = useState<BusinessSettingsTarget | null>(null)
  const [selectedProductId, setSelectedProductId] = useState(() => resolveProductSelection(data.products, readSelectedProductId(), readProductFamily()).id)
  const [activeProductFamily, setActiveProductFamily] = useState(() => resolveProductSelection(data.products, readSelectedProductId(), readProductFamily()).family)
  const productRows = useMemo(() => [...data.products].sort((left, right) => left.product_name.localeCompare(right.product_name, 'zh-Hans-CN')), [data.products])
  const productFamilies = useMemo(() => [...new Set(productRows.map(productFamily))], [productRows])
  const visibleProductRows = useMemo(() => activeProductFamily === 'all' ? productRows : productRows.filter((row) => productFamily(row) === activeProductFamily), [activeProductFamily, productRows])
  const selectedProduct = data.products.find((row) => row.id === selectedProductId)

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

  const actions = canManage ? <TableActions><Button icon={<Plus size={15} aria-hidden="true" />} variant="primary" onClick={() => setBindingTable(section)}>选用共同资料</Button><Button onClick={() => goToFolioCreate(section === 'products' ? 'products' : 'warehouses')}>去 Folio 新增</Button></TableActions> : undefined
  const pageContent = <Stack>
    <FolioBindingDialog existing={existing} sourceTable={bindingTable} open={Boolean(bindingTable)} onClose={() => { setBindingTable(null); setExisting(undefined); }} onSaved={reload} onBound={section === 'products' ? setSelectedProductId : undefined} />
    <BusinessSettingsDialog target={businessSettingsTarget} open={Boolean(businessSettingsTarget)} onClose={() => setBusinessSettingsTarget(null)} onSaved={reload} />
    {section === 'products' ? <div className="product-management-workspace">
      {visibleProductRows.length ? <ul className="product-management-cards" aria-label="产品列表">{visibleProductRows.map((row) => {
        const active = row.id === selectedProductId
        return <li key={row.id}><button aria-current={active ? 'true' : undefined} className={active ? 'product-management-card product-management-card--active' : 'product-management-card'} type="button" onClick={() => setSelectedProductId(row.id)}><span className="product-management-card__copy"><strong>{row.product_name}</strong><small>{productSpecification(row)}</small></span>{row.storage_state === 'pending' ? <Badge value="待配置" /> : <SupplyBadge value={row.status} />}</button></li>
      })}</ul> : <EmptyState title="还没有产品规格" message="请在 Folio 新增资料，再返回选用。" />}
      <div className="product-management-detail">{selectedProduct ? <>
        <Panel title={selectedProduct.product_name}>
          <dl className="product-management-detail-grid"><div><dt>Folio 产品编号</dt><dd><FolioNumber table="products" sourceId={selectedProduct.id} kind="products" onAssociate={canManage ? () => associate('products', selectedProduct) : undefined} /></dd></div><div><dt>Folio 规格编号</dt><dd><FolioNumber table="products" sourceId={selectedProduct.id} kind="skus" onAssociate={canManage ? () => associate('products', selectedProduct) : undefined} /></dd></div><div><dt>业务产品编号</dt><dd>{selectedProduct.product_code}</dd></div><div><dt>规格说明</dt><dd>{productSpecification(selectedProduct)}</dd></div><div><dt>每包装数值</dt><dd>{kg(productQuantityText(selectedProduct))}</dd></div><div><dt>计量单位</dt><dd>{selectedProduct.measure_unit || '待配置'}</dd></div><div><dt>包装单位</dt><dd>{productPackageUnit(selectedProduct)}</dd></div></dl>
        </Panel>
        <Panel title="Stoka 业务资料" actions={canManage ? <TextAction disabled={selectedProduct.storage_state === 'pending'} onClick={() => setBusinessSettingsTarget({ kind: 'product', row: selectedProduct })}>编辑业务资料</TextAction> : undefined}><dl className="product-management-detail-grid"><div><dt>产品系列</dt><dd>{selectedProduct.product_family || '待配置'}</dd></div><div><dt>供应情况</dt><dd>{selectedProduct.storage_state === 'pending' ? <Badge value="待配置产品资料" /> : <SupplyBadge value={selectedProduct.status} />}</dd></div><div><dt>规格备注</dt><dd>{selectedProduct.specification_notes || '-'}</dd></div><div><dt>保质期</dt><dd>{selectedProduct.shelf_life_days ? `${selectedProduct.shelf_life_days} 天` : '-'}</dd></div><div><dt>最小生产量</dt><dd>{selectedProduct.min_production_qty ? `${selectedProduct.min_production_qty} 吨` : '-'}</dd></div><div><dt>包装单位/吨</dt><dd>{n(selectedProduct.box_weight_kg) > 0 ? boxRate(1000 / n(selectedProduct.box_weight_kg)) : '待配置'}</dd></div></dl></Panel>
      </> : null}</div>
    </div> : null}
    {section === 'warehouses' ? <Panel title="仓库列表" actions={actions}><DataTable rows={data.warehouses as unknown as Record<string, unknown>[]} columns={[
      { key: 'folioCode', title: 'Folio 资料编号', width: 'identity', render: (row) => <FolioNumber table="warehouses" sourceId={String(row.id)} onAssociate={canManage ? () => associate('warehouses', row as unknown as WarehouseRow) : undefined} /> },
      { key: 'code', title: '业务仓库编号', width: 'identity', render: (row) => String(row.warehouse_code || '—') },
      { key: 'name', title: '仓库名称', width: 'identity', render: (row) => formatWarehouseName(row as unknown as WarehouseRow) },
      { key: 'port', title: '港口', width: 'content', render: (row) => String(row.port_name || '待配置') },
      { key: 'region', title: '地区', width: 'content', render: (row) => String(row.region || '待配置') },
      { key: 'type', title: '类型', width: 'content', render: (row) => formatWarehouseType(String(row.warehouse_type ?? '')) },
      { key: 'status', title: '状态', width: 'status', render: (row) => <Badge value={String(row.status)} /> },
      { key: 'action', title: '操作', width: 'wide-actions', render: (row) => <TableActions>{canManage ? <TextAction disabled={String(row.status) === 'pending'} onClick={() => setBusinessSettingsTarget({ kind: 'warehouse', row: row as unknown as WarehouseRow })}>编辑业务资料</TextAction> : null}</TableActions> },
    ]} /></Panel> : null}
  </Stack>
  return section === 'products' ? <WorkspaceTabsPage title="产品" label="产品系列" value={activeProductFamily} onChange={(value) => { setActiveProductFamily(value); const row = value === 'all' ? productRows[0] : productRows.find((item) => productFamily(item) === value); setSelectedProductId(row?.id ?? '') }} options={[{ value: 'all', label: '全部产品' }, ...productFamilies.map((family) => ({ value: family, label: family }))]} actions={actions}>{pageContent}</WorkspaceTabsPage> : <Page title="仓库">{pageContent}</Page>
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
        : reason instanceof Error ? reason.message : '业务资料保存失败')
    } finally { setSaving(false) }
  }

  const product = target.kind === 'product'
  return <Modal title={product ? '编辑 Stoka 产品业务资料' : '编辑 Stoka 仓库业务资料'} open={open} onClose={onClose}>
    <Stack><FormGrid onSubmit={(event) => void submit(event)}>
      {error ? <ErrorState message={error} /> : null}
      {product ? <><Field label="产品系列" required value={productFamily} onChange={setProductFamily} /><Field label="规格备注" value={specificationNotes} onChange={setSpecificationNotes} /><Field label="保质期（天）" type="number" inputMode="numeric" value={shelfLifeDays} onChange={setShelfLifeDays} /><Field label="最小生产量（吨）" type="number" inputMode="decimal" value={minProductionQty} onChange={setMinProductionQty} /></> : <><Field label="港口" required value={portName} onChange={setPortName} /><Field label="仓库类型" required value={warehouseType} onChange={setWarehouseType} /></>}
      <FormActions><Button type="submit" variant="primary" disabled={saving || (product ? !productFamily.trim() : !portName.trim() || !warehouseType.trim())} loading={saving}>{'保存业务资料'}</Button><Button onClick={onClose}>取消</Button></FormActions>
    </FormGrid>
    {target.kind === 'warehouse' ? <WarehouseFeishuMappings warehouseId={target.row.id} /> : null}
    </Stack>
  </Modal>
}
