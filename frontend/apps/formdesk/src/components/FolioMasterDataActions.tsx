import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button } from '@trada/ui/controls'
import { CheckboxField, FilterGrid, SelectField, Field as TextField } from '@trada/ui/form'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import type { ToastTone } from '@trada/ui/toast'
import { requestErrorMessage, requestJson } from '../api/client'
import type { BootstrapPayload } from '../../shared/types'
import { formatCustomerName } from '../workspaceModel'
import { createFolioRecord } from './folioSessionApi'
import {
  emptyFolioCatalog,
  folioCreateKind,
  folioFieldText,
  folioViewLabels,
  parseFolioCatalog,
  type FolioCatalogPayload,
  type FolioCatalogRecord,
  type FolioViewResource,
} from './folioCatalog'

const CONTENT_UNITS = ['kg', 'g', 'MT', 'mL', 'L'] as const
const PACKAGE_UNITS = ['箱', '桶', '瓶', '袋', '罐', '托盘', '车'] as const
const NET_WEIGHT_UNITS = ['g', 'kg', 'MT'] as const
const GROUP_TYPES = ['集团', '品牌'] as const
const RECORD_STATUS = ['使用中', '停用'] as const

type Draft = {
  集团名称: string
  集团类型: string
  简称: string
  往来角色: string[]
  全名: string
  主体用途: string[]
  所属集团: string
  税号: string
  登记地址: string
  产品名称: string
  品牌: string
  仓库名称: string
  所在地区: string
  详细地址: string
  联系人: string
  联系电话: string
  资料状态: string
  每包装净含量: string
  计量单位: string
  包装单位: string
  每包装净重: string
  净重单位: string
  customerId: string
}

const emptyDraft: Draft = {
  集团名称: '',
  集团类型: '',
  简称: '',
  往来角色: [],
  全名: '',
  主体用途: [],
  所属集团: '',
  税号: '',
  登记地址: '',
  产品名称: '',
  品牌: '',
  仓库名称: '',
  所在地区: '',
  详细地址: '',
  联系人: '',
  联系电话: '',
  资料状态: '使用中',
  每包装净含量: '',
  计量单位: '',
  包装单位: '',
  每包装净重: '',
  净重单位: '',
  customerId: '',
}

function initialDraft(resource: FolioViewResource, bootstrap: BootstrapPayload): Draft {
  const draft = { ...emptyDraft }
  if (resource === 'customers') draft.往来角色 = ['客户']
  if (resource === 'serviceCompanies') draft.主体用途 = ['我方主体']
  if (resource === 'upstreamCompanies') draft.主体用途 = ['往来主体']
  if (resource === 'warehouses') draft.customerId = bootstrap.masterData.customers[0]?.id ?? ''
  return draft
}

function optionalText(value: string): string | null {
  const trimmed = value.trim()
  return trimmed || null
}

function optionalNumber(value: string, label: string): number | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  if (!/^[+]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed) || !Number.isFinite(Number(trimmed))) {
    throw new Error(`${label}必须是非负数字`)
  }
  const amount = Number(trimmed)
  if (amount < 0) throw new Error(`${label}必须是非负数字`)
  return amount
}

function toggleValue(values: string[], option: string, checked: boolean) {
  if (checked) return values.includes(option) ? values : [...values, option]
  return values.filter((item) => item !== option)
}

function CheckboxOptionCluster({
  legend,
  options,
  values,
  onToggle,
}: {
  legend: string
  options: readonly { value: string; label: string }[]
  values: string[]
  onToggle: (value: string, checked: boolean) => void
}) {
  return (
    <fieldset className="field form-checkbox-cluster">
      <legend>{legend}</legend>
      <div className="form-checkbox-cluster__options">
        {options.map((option) => (
          <CheckboxField
            key={option.value}
            checked={values.includes(option.value)}
            label={option.label}
            onCheckedChange={(checked) => onToggle(option.value, checked)}
          />
        ))}
      </div>
    </fieldset>
  )
}

function FieldPair({ children }: { children: ReactNode }) {
  return <div className="form-field-pair">{children}</div>
}

function selectOptions(values: readonly string[]) {
  return values.map((value) => ({ value, label: value }))
}

function groupOptions(catalog: FolioCatalogPayload) {
  return catalog.records
    .filter((record) => record.kind === 'groups')
    .map((record) => ({ value: record.id, label: folioFieldText(record, '集团名称') || '未命名集团' }))
}

function packagingFilled(draft: Draft) {
  return Boolean(draft.每包装净含量.trim() || draft.计量单位 || draft.包装单位 || draft.每包装净重.trim() || draft.净重单位)
}

function buildFolioFields(resource: FolioViewResource, draft: Draft): Record<string, unknown> {
  switch (resource) {
    case 'customers': {
      const name = draft.集团名称.trim()
      if (!name) throw new Error('集团名称为必填项')
      if (!draft.往来角色.includes('客户')) throw new Error('往来角色必须包含客户')
      return {
        集团名称: name,
        集团类型: optionalText(draft.集团类型),
        简称: optionalText(draft.简称),
        往来角色: [...draft.往来角色],
        资料状态: optionalText(draft.资料状态),
      }
    }
    case 'serviceCompanies':
    case 'upstreamCompanies': {
      const name = draft.全名.trim()
      if (!name) throw new Error('全名为必填项')
      const expected = resource === 'serviceCompanies' ? '我方主体' : '往来主体'
      if (!draft.主体用途.includes(expected)) throw new Error(`主体用途必须包含${expected}`)
      return {
        全名: name,
        简称: optionalText(draft.简称),
        主体用途: [...draft.主体用途],
        所属集团: draft.所属集团 ? [draft.所属集团] : [],
        税号: optionalText(draft.税号),
        登记地址: optionalText(draft.登记地址),
        资料状态: optionalText(draft.资料状态),
      }
    }
    case 'products': {
      const name = draft.产品名称.trim()
      if (!name) throw new Error('产品名称为必填项')
      return {
        产品名称: name,
        品牌: optionalText(draft.品牌),
        资料状态: optionalText(draft.资料状态),
      }
    }
    case 'warehouses': {
      const name = draft.仓库名称.trim()
      if (!name) throw new Error('仓库名称为必填项')
      return {
        仓库名称: name,
        所属集团: draft.所属集团 ? [draft.所属集团] : [],
        所在地区: optionalText(draft.所在地区),
        详细地址: optionalText(draft.详细地址),
        联系人: optionalText(draft.联系人),
        联系电话: optionalText(draft.联系电话),
        资料状态: optionalText(draft.资料状态),
      }
    }
    default: {
      const exhaustive: never = resource
      return exhaustive
    }
  }
}

function buildSkuFields(productId: string, draft: Draft): Record<string, unknown> {
  return {
    所属产品: [productId],
    每包装净含量: optionalNumber(draft.每包装净含量, '每包装净含量'),
    计量单位: optionalText(draft.计量单位),
    包装单位: optionalText(draft.包装单位),
    每包装净重: optionalNumber(draft.每包装净重, '每包装净重'),
    净重单位: optionalText(draft.净重单位),
    资料状态: optionalText(draft.资料状态),
  }
}

export function FolioMasterDataActions({
  resource,
  bootstrap,
  onBootstrapChange,
  onToast,
  disabled = false,
}: {
  resource: FolioViewResource
  bootstrap: BootstrapPayload
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onToast: (text: string, tone?: ToastTone) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [catalog, setCatalog] = useState<FolioCatalogPayload>(emptyFolioCatalog())
  const [draft, setDraft] = useState<Draft>(() => initialDraft(resource, bootstrap))
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const label = folioViewLabels[resource]

  useEffect(() => {
    if (!open) return
    let active = true
    setLoading(true)
    setDraft(initialDraft(resource, bootstrap))
    void requestJson<unknown>(`/api/folio-catalog?resource=${resource}`)
      .then((payload) => {
        if (active) setCatalog(parseFolioCatalog(payload))
      })
      .catch((error) => {
        if (active) onToast(requestErrorMessage(error, 'Folio 资料加载失败。'), 'error')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [bootstrap, onToast, open, resource])

  const groups = useMemo(() => groupOptions(catalog), [catalog])

  function close() {
    if (!saving) setOpen(false)
  }

  async function bindRecord(record: FolioCatalogRecord, sku?: FolioCatalogRecord) {
    if (disabled) return
    const settings = resource === 'products'
      ? { aliasName: '', unit: '', requiresContract: true }
      : resource === 'customers'
        ? { pickupServiceCompanyId: '', deliveryServiceCompanyId: '' }
        : resource === 'warehouses'
          ? { customerId: draft.customerId }
          : {}
    if (resource === 'warehouses' && !draft.customerId) {
      throw new Error('请选择服务客户')
    }
    await requestJson(`/api/folio-bindings/${resource}`, {
      method: 'POST',
      body: JSON.stringify({
        folioRecordId: record.id,
        recordVersion: record.version,
        ...(sku ? { skuId: sku.id, skuVersion: sku.version } : {}),
        settings,
      }),
    })
  }

  async function save() {
    if (disabled) return
    setSaving(true)
    try {
      const fields = buildFolioFields(resource, draft)
      const created = await createFolioRecord(folioCreateKind[resource], fields)
      let sku: FolioCatalogRecord | undefined
      if (resource === 'products' && packagingFilled(draft)) {
        sku = await createFolioRecord('skus', buildSkuFields(created.id, draft))
      }
      await bindRecord(created, sku)
      onBootstrapChange(await requestJson<BootstrapPayload>('/api/bootstrap'))
      setOpen(false)
      onToast(`${label}已保存。`, 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '保存失败，请检查输入后重试。'), 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="form-actions">
        <Button disabled={disabled} variant="primary" onClick={() => setOpen(true)}>新建{label}</Button>
      </div>
      <Modal open={open} title={`新建${label}`} onClose={close}>
        {loading ? <p role="status">正在加载 Folio 资料…</p> : (
          <div className="settings-inline-grid"><FilterGrid>
            {resource === 'customers' ? (
              <>
                <TextField required label="集团名称" value={draft.集团名称} onChange={(value) => setDraft((current) => ({ ...current, 集团名称: value }))} />
                <SelectField ariaLabel="集团类型" emptyLabel="不指定" label="集团类型" options={selectOptions(GROUP_TYPES)} sortOptions={false} value={draft.集团类型} onChange={(value) => setDraft((current) => ({ ...current, 集团类型: value }))} />
                <TextField label="简称" value={draft.简称} onChange={(value) => setDraft((current) => ({ ...current, 简称: value }))} />
                <CheckboxOptionCluster
                  legend="往来角色"
                  options={[{ value: '客户', label: '客户' }, { value: '供应商', label: '供应商' }]}
                  values={draft.往来角色}
                  onToggle={(option, checked) => setDraft((current) => ({ ...current, 往来角色: toggleValue(current.往来角色, option, checked) }))}
                />
              </>
            ) : null}
            {resource === 'serviceCompanies' || resource === 'upstreamCompanies' ? (
              <>
                <TextField required label="全名" value={draft.全名} onChange={(value) => setDraft((current) => ({ ...current, 全名: value }))} />
                <TextField label="简称" value={draft.简称} onChange={(value) => setDraft((current) => ({ ...current, 简称: value }))} />
                <CheckboxOptionCluster
                  legend="主体用途"
                  options={[{ value: '我方主体', label: '我方主体' }, { value: '往来主体', label: '往来主体' }]}
                  values={draft.主体用途}
                  onToggle={(option, checked) => setDraft((current) => ({ ...current, 主体用途: toggleValue(current.主体用途, option, checked) }))}
                />
                <SelectField ariaLabel="所属集团" emptyLabel="不指定" label="所属集团" options={groups} sortOptions={false} value={draft.所属集团} onChange={(value) => setDraft((current) => ({ ...current, 所属集团: value }))} />
                <TextField label="税号" value={draft.税号} onChange={(value) => setDraft((current) => ({ ...current, 税号: value }))} />
                <TextField label="登记地址" value={draft.登记地址} onChange={(value) => setDraft((current) => ({ ...current, 登记地址: value }))} />
              </>
            ) : null}
            {resource === 'products' ? (
              <>
                <TextField required label="产品名称" value={draft.产品名称} onChange={(value) => setDraft((current) => ({ ...current, 产品名称: value }))} />
                <TextField label="品牌" value={draft.品牌} onChange={(value) => setDraft((current) => ({ ...current, 品牌: value }))} />
                <FieldPair>
                  <TextField inputMode="decimal" label="每包装净含量" value={draft.每包装净含量} onChange={(value) => setDraft((current) => ({ ...current, 每包装净含量: value }))} />
                  <SelectField ariaLabel="计量单位" emptyLabel="不指定" label="计量单位" options={selectOptions(CONTENT_UNITS)} sortOptions={false} value={draft.计量单位} onChange={(value) => setDraft((current) => ({ ...current, 计量单位: value }))} />
                </FieldPair>
                <SelectField ariaLabel="包装单位" emptyLabel="不指定" label="包装单位" options={selectOptions(PACKAGE_UNITS)} sortOptions={false} value={draft.包装单位} onChange={(value) => setDraft((current) => ({ ...current, 包装单位: value }))} />
                <FieldPair>
                  <TextField inputMode="decimal" label="每包装净重" value={draft.每包装净重} onChange={(value) => setDraft((current) => ({ ...current, 每包装净重: value }))} />
                  <SelectField ariaLabel="净重单位" emptyLabel="不指定" label="净重单位" options={selectOptions(NET_WEIGHT_UNITS)} sortOptions={false} value={draft.净重单位} onChange={(value) => setDraft((current) => ({ ...current, 净重单位: value }))} />
                </FieldPair>
              </>
            ) : null}
            {resource === 'warehouses' ? (
              <>
                <TextField required label="仓库名称" value={draft.仓库名称} onChange={(value) => setDraft((current) => ({ ...current, 仓库名称: value }))} />
                <SelectField ariaLabel="所属集团" emptyLabel="不指定" label="所属集团" options={groups} sortOptions={false} value={draft.所属集团} onChange={(value) => setDraft((current) => ({ ...current, 所属集团: value }))} />
                <TextField label="所在地区" value={draft.所在地区} onChange={(value) => setDraft((current) => ({ ...current, 所在地区: value }))} />
                <TextField label="详细地址" value={draft.详细地址} onChange={(value) => setDraft((current) => ({ ...current, 详细地址: value }))} />
                <TextField label="联系人" value={draft.联系人} onChange={(value) => setDraft((current) => ({ ...current, 联系人: value }))} />
                <TextField label="联系电话" value={draft.联系电话} onChange={(value) => setDraft((current) => ({ ...current, 联系电话: value }))} />
                <SelectField ariaLabel="服务客户" emptyLabel="请选择" label="服务客户" options={bootstrap.masterData.customers.map((item) => ({ value: item.id, label: formatCustomerName(item) }))} sortOptions={false} value={draft.customerId} onChange={(value) => setDraft((current) => ({ ...current, customerId: value }))} />
              </>
            ) : null}
            <SelectField ariaLabel="资料状态" emptyLabel="待确认" label="资料状态" options={selectOptions(RECORD_STATUS)} sortOptions={false} value={draft.资料状态} onChange={(value) => setDraft((current) => ({ ...current, 资料状态: value }))} />
          </FilterGrid></div>
        )}
        <ModalActions>
          <Button disabled={disabled || saving} onClick={close}>取消</Button>
          <Button disabled={disabled || loading || saving} variant="primary" onClick={() => void save()}>{saving ? '正在保存…' : '保存'}</Button>
        </ModalActions>
      </Modal>
    </>
  )
}
