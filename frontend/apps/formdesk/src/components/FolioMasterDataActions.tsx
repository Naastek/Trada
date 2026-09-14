import { useEffect, useMemo, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { Button, TextActionLink } from '@trada/ui/controls'
import { CheckboxField, SelectField, Field as TextField } from '@trada/ui/form'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import type { ToastTone } from '@trada/ui/toast'
import { requestErrorMessage, requestJson } from '../api/client'
import type { BootstrapPayload, MasterDataResourceName } from '../../shared/types'
import { formatCustomerName } from '../workspaceModel'

type Resource = Exclude<MasterDataResourceName, 'contracts'>
type FolioRecord = {
  id: string
  kind: string
  version: number
  availability: 'available' | 'archived'
  fields: Record<string, unknown>
}
type CatalogPayload = { records: FolioRecord[]; boundRecordIds: string[] }

const labels: Record<Resource, string> = {
  customers: '客户',
  serviceCompanies: '主体',
  upstreamCompanies: '上游公司',
  products: '产品',
  warehouses: '仓库',
}

const folioKinds: Record<Resource, string> = {
  customers: 'entities',
  serviceCompanies: 'entities',
  upstreamCompanies: 'entities',
  products: 'products',
  warehouses: 'locations',
}

function field(record: FolioRecord | undefined, name: string): string {
  const value = record?.fields[name]
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string').join('、')
  return typeof value === 'string' ? value : ''
}

function recordLabel(resource: Resource, record: FolioRecord): string {
  if (resource === 'products') return field(record, '产品名称') || '未命名产品'
  if (resource === 'warehouses') return field(record, '仓库名称') || '未命名仓库'
  return field(record, '全名') || field(record, '集团名称') || '未命名资料'
}

function folioOrigin() {
  return import.meta.env.DEV ? (import.meta.env.VITE_FOLIO_WEB_ORIGIN || 'http://127.0.0.1:5173') : window.location.origin
}

export function FolioMasterDataActions({
  resource,
  bootstrap,
  onBootstrapChange,
  onToast,
}: {
  resource: Resource
  bootstrap: BootstrapPayload
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const [open, setOpen] = useState(false)
  const [catalog, setCatalog] = useState<CatalogPayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [selectedRecordId, setSelectedRecordId] = useState('')
  const [selectedSkuId, setSelectedSkuId] = useState('')
  const [aliasName, setAliasName] = useState('')
  const [unit, setUnit] = useState('')
  const [requiresContract, setRequiresContract] = useState(true)
  const [pickupServiceCompanyId, setPickupServiceCompanyId] = useState('')
  const [deliveryServiceCompanyId, setDeliveryServiceCompanyId] = useState('')
  const [customerId, setCustomerId] = useState('')

  useEffect(() => {
    if (!open) return
    let active = true
    setLoading(true)
    setCatalog(null)
    setSelectedRecordId('')
    setSelectedSkuId('')
    void requestJson<CatalogPayload>(`/api/folio-catalog?resource=${resource}`)
      .then((payload) => {
        if (active) setCatalog(payload)
      })
      .catch((error) => {
        if (active) onToast(requestErrorMessage(error, 'Folio 资料加载失败。'), 'error')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [onToast, open, resource])

  const selectableRecords = useMemo(() => {
    if (!catalog) return []
    const bound = new Set(catalog.boundRecordIds)
    return catalog.records.filter((record) => record.kind === folioKinds[resource] && !bound.has(record.id))
  }, [catalog, resource])
  const selectedRecord = selectableRecords.find((record) => record.id === selectedRecordId)
  const skuOptions = useMemo(() => {
    if (resource !== 'products' || !catalog || !selectedRecord) return []
    return catalog.records.filter((record) =>
      record.kind === 'skus' &&
      Array.isArray(record.fields['所属产品']) &&
      record.fields['所属产品'].includes(selectedRecord.id),
    )
  }, [catalog, resource, selectedRecord])

  const createHref = `${folioOrigin()}/trada/folio/?${new URLSearchParams({ kind: folioKinds[resource], action: 'create' })}`

  async function bind() {
    if (!selectedRecord) {
      onToast(`请选择要用于制单的${labels[resource]}。`, 'error')
      return
    }
    const selectedSku = skuOptions.find((record) => record.id === selectedSkuId)
    const settings = resource === 'products'
      ? { aliasName, unit, requiresContract }
      : resource === 'customers'
        ? { pickupServiceCompanyId, deliveryServiceCompanyId }
        : resource === 'warehouses'
          ? { customerId }
          : {}
    setSaving(true)
    try {
      await requestJson(`/api/folio-bindings/${resource}`, {
        method: 'POST',
        body: JSON.stringify({
          folioRecordId: selectedRecord.id,
          recordVersion: selectedRecord.version,
          ...(resource === 'products' && selectedSku
            ? { skuId: selectedSku.id, skuVersion: selectedSku.version }
            : {}),
          settings,
        }),
      })
      onBootstrapChange(await requestJson<BootstrapPayload>('/api/bootstrap'))
      setOpen(false)
      onToast(`${labels[resource]}已用于制单。`, 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '资料接入失败。'), 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="form-actions">
        <TextActionLink href={createHref} target="_blank" rel="noopener noreferrer" icon={<ExternalLink aria-hidden="true" size={13} />}>
          在 Folio 新建{labels[resource]}
        </TextActionLink>
        <Button onClick={() => setOpen(true)}>选用 Folio {labels[resource]}</Button>
      </div>
      <Modal open={open} title={`选用 Folio ${labels[resource]}`} onClose={() => !saving && setOpen(false)}>
        {loading ? <p role="status">正在加载 Folio 资料…</p> : (
          <div className="form-grid settings-inline-grid">
            <SelectField
              ariaLabel={`选择${labels[resource]}`}
              emptyLabel="请选择"
              label={`选择${labels[resource]}`}
              options={selectableRecords.map((record) => ({ value: record.id, label: recordLabel(resource, record) }))}
              sortOptions={false}
              value={selectedRecordId}
              onChange={setSelectedRecordId}
            />
            {resource === 'products' ? (
              <>
                <SelectField
                  ariaLabel="选择规格"
                  emptyLabel="不指定规格"
                  label="选择规格"
                  options={skuOptions.map((record) => ({ value: record.id, label: field(record, '规格名称') || '未命名规格' }))}
                  sortOptions={false}
                  value={selectedSkuId}
                  onChange={setSelectedSkuId}
                />
                <TextField label="内部别称" value={aliasName} onChange={setAliasName} />
                <TextField label="制单单位" value={unit} onChange={setUnit} />
                <CheckboxField checked={requiresContract} label="该产品有合同，制单时必须填写" onCheckedChange={setRequiresContract} />
              </>
            ) : null}
            {resource === 'customers' ? (
              <>
                <SelectField ariaLabel="默认提货抬头" emptyLabel="不指定" label="默认提货抬头" options={bootstrap.masterData.serviceCompanies.map((item) => ({ value: item.id, label: item.shortName || item.name }))} sortOptions={false} value={pickupServiceCompanyId} onChange={setPickupServiceCompanyId} />
                <SelectField ariaLabel="默认送货抬头" emptyLabel="不指定" label="默认送货抬头" options={bootstrap.masterData.serviceCompanies.map((item) => ({ value: item.id, label: item.shortName || item.name }))} sortOptions={false} value={deliveryServiceCompanyId} onChange={setDeliveryServiceCompanyId} />
              </>
            ) : null}
            {resource === 'warehouses' ? <SelectField ariaLabel="服务客户" emptyLabel="请选择" label="服务客户" options={bootstrap.masterData.customers.map((item) => ({ value: item.id, label: formatCustomerName(item) }))} sortOptions={false} value={customerId} onChange={setCustomerId} /> : null}
          </div>
        )}
        <ModalActions>
          <Button onClick={() => setOpen(false)} disabled={saving}>取消</Button>
          <Button variant="primary" onClick={() => void bind()} disabled={loading || saving}>{saving ? '正在接入…' : '用于制单'}</Button>
        </ModalActions>
      </Modal>
    </>
  )
}
