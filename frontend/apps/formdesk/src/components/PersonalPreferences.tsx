import { useState } from 'react'
import { Button } from '@trada/ui/controls'
import { Field, SelectField } from '@trada/ui/form'
import { Stack } from '@trada/ui/layout'
import { Page, Panel } from '@trada/ui/surfaces'
import { ErrorState } from '@trada/ui/states'
import type { BootstrapPayload } from '../../shared/types'
import { requestJson, requestErrorMessage, requestErrorStatus } from '../api/client'
import { useMasterDataPreferences, localPreferenceKeys, isPreferenceVisible, preferenceResources } from './masterDataPreferences'
import { MasterDataPreferenceControls } from './MasterDataPreferenceControls'
import { preferenceOptions } from './preferenceOptions'

export function PersonalPreferences({ bootstrap, onBootstrapChange, embedded = false }: { bootstrap: BootstrapPayload; onBootstrapChange: (value: BootstrapPayload) => void; embedded?: boolean }) {
  const [query, setQuery] = useState('')
  const [customerId, setCustomerId] = useState('')
  const [pickup, setPickup] = useState('')
  const [delivery, setDelivery] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const preferences = useMasterDataPreferences()
  const customers = bootstrap.masterData.customers.filter(row => `${row.name} ${row.shortName}`.includes(query.trim()))
  const companies = bootstrap.masterData.serviceCompanies
  const displayOptions = Object.fromEntries(preferenceResources.map(resource => [resource, preferenceOptions(resource, bootstrap.masterData).map(option => ({ ...option, keys: preferences.options?.[resource].find(candidate => candidate.keys.some(key => option.keys.includes(key)))?.keys ?? option.keys }))])) as NonNullable<Parameters<typeof MasterDataPreferenceControls>[0]['allOptions']>
  function chooseCustomer(id: string) {
    setSaved(false)
    setCustomerId(id)
    const defaults = bootstrap.customerHeaderDefaults?.[id]
    setPickup(defaults?.pickupServiceCompanyId ?? '')
    setDelivery(defaults?.deliveryServiceCompanyId ?? '')
    setError('')
  }
  const invalid = [pickup, delivery].filter(Boolean).some(id => !companies.some(row => row.id === id) || !isPreferenceVisible(preferences.hiddenKeys, 'serviceCompanies', (preferences.options?.serviceCompanies.find(option => option.keys.includes(`local:${id}`))?.keys ?? localPreferenceKeys(id))))
  async function save() {
    setSaved(false)
    setSaving(true)
    try {
      const result = await requestJson<{ defaults: NonNullable<BootstrapPayload['customerHeaderDefaults']> }>(`/api/customer-header-preferences/${encodeURIComponent(customerId)}`, {
        method: 'PUT', body: JSON.stringify({ pickupServiceCompanyId: pickup, deliveryServiceCompanyId: delivery }),
      })
      onBootstrapChange({ ...bootstrap, customerHeaderDefaults: result.defaults })
      setError('')
      setSaved(true)
    } catch (cause) { const status = requestErrorStatus(cause); setError(status && status >= 400 && status < 500 ? requestErrorMessage(cause, '默认抬头保存失败，请重试。') : '默认抬头保存失败，请重试。') }
    finally { setSaving(false) }
  }
  const content = (
    <Stack>
      <Panel title="按客户设置默认抬头">
        <Stack>
          <p>保存仅影响以后新建或切换客户的单据，不修改当前草稿和历史单据。未配置时每次手选。</p>
          <Field readOnly={saving} label="搜索客户 / 往来主体" value={query} onChange={setQuery} />
          <SelectField showEmptyOption={false} disabled={saving || preferences.readOnly} ariaLabel="配置客户" label="配置客户" value={customerId} emptyLabel="请选择客户" options={customers.map(row => ({ value: row.id, label: row.shortName || row.name }))} onChange={chooseCustomer} />
          <SelectField showEmptyOption={false} disabled={saving || preferences.readOnly} ariaLabel="默认提货抬头" label="默认提货抬头" value={pickup} emptyLabel="每次手选" options={companies.map(row => ({ value: row.id, label: row.shortName || row.name }))} onChange={value => { setPickup(value); setSaved(false) }} />
          <SelectField showEmptyOption={false} disabled={saving || preferences.readOnly} ariaLabel="默认送货抬头" label="默认送货抬头" value={delivery} emptyLabel="每次手选" options={companies.map(row => ({ value: row.id, label: row.shortName || row.name }))} onChange={value => { setDelivery(value); setSaved(false) }} />
          {invalid ? <ErrorState message="默认抬头已隐藏、归档或失效，请恢复显示或重新选择；已有草稿不会改变。" /> : null}
          {saved ? <p role="status">我的默认已保存，当前草稿保持原样。</p> : null}
          {error ? <ErrorState message={error} /> : null}
          <Button disabled={!customerId || saving || preferences.readOnly || invalid} onClick={() => void save()}>保存我的默认</Button>
        </Stack>
      </Panel>
      <Panel title="我的资料显示">
        <Stack>
          <p>取消勾选仅对我隐藏，其他用户不受影响；合同选单仍限原业务权限。</p>
          <MasterDataPreferenceControls allOptions={displayOptions} />
        </Stack>
      </Panel>
    </Stack>
  )
  return embedded ? content : <Page title="个人偏好">{content}</Page>
}
